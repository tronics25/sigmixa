import type { CanFrame } from '../../core/frame/canFrame';
import { assertCanFrame } from '../../core/frame/canFrame';
import type { Diagnostic } from '../../core/diagnostics/diagnostic';
import { createDiagnostic } from '../../core/diagnostics/diagnostic';
import { parseCanId } from '../../core/frame/canId';
import { parseAscDate } from '../../core/time/timeFormat';
import { busEventDiagnostic, CAN_CORE_ERROR_TYPES, stateFromCounters, type BusEvent, type BusEventKind } from '../../core/frame/busEvent';

export type AscNumericBase = 'hex' | 'dec';

export interface AscParseContext {
  readonly sourceId: string;
  readonly line: number;
  readonly sequence: number;
  readonly base: AscNumericBase;
}

export type AscLineResult =
  | { readonly type: 'frame'; readonly frame: CanFrame }
  | { readonly type: 'base'; readonly base: AscNumericBase }
  /** The measurement start written on the `date` line, in clock seconds. */
  | { readonly type: 'date'; readonly start: number }
  | { readonly type: 'ignored' }
  | { readonly type: 'diagnostic'; readonly diagnostic: Diagnostic };

/**
 * Header, footer and other non-frame lines that Vector ASC writers (CANoe, CANalyzer, python-can) put in every file:
 * comments (`// version 9.0.0`), `internal events logged` / `no internal events logged`, `timestamps absolute|relative`,
 * `Begin Triggerblock` (with the measurement date or without), `<time> Start of measurement` and `End TriggerBlock`.
 * They carry no frame and are read without a warning. Each is matched as the whole line: a line that only begins like
 * one (`Begin Triggerblock` followed by other words) is not one of them, and is reported as an unsupported row.
 */
const META_RE = /^(?:\/\/.*|(?:no\s+)?internal\s+events\s+logged|timestamps\s+(?:absolute|relative)|begin\s+triggerblock|end\s+triggerblock|(?:[+\-]?\d+(?:\.\d+)?\s+)?start\s+of\s+measurement)$/i;
/** `Begin Triggerblock <date>`: the date written as on the `date` line. */
const TRIGGERBLOCK_DATE_RE = /^begin\s+triggerblock\s+(.+)$/i;
/** The `base` line, as a whole: `base hex|dec`, usually followed by `timestamps absolute|relative`. */
const BASE_RE = /^base\s+(hex|dec)(?:\s+timestamps\s+(?:absolute|relative))?$/i;
/**
 * Rows CANoe and CANalyzer write about the measurement rather than traffic: a channel's bus statistics
 * (`<time> <channel> Statistic: D 0 R 0 XD 0 XR 0 E 0 O 0 B 0.00%`), system variables (`<time> SV: …`) and trigger events
 * (`<time> TriggerEvent: …`), and J1939 transport protocol messages put together from the frames that are logged as well
 * (`<time> <channel> J1939TP FEE3p …`). They are read without a warning.
 */
const MEASUREMENT_ROW_RE = /^[+\-]?\d+(?:\.\d+)?\s+(?:\d+\s+(?:Statistic:|J1939TP\s)|SV:|TriggerEvent:)/i;
/** `<time> <channel> ErrorFrame [details]`, as CANoe, CANalyzer and python-can write an error frame. */
const ERROR_FRAME_RE = /^\s*([+\-]?\d+(?:\.\d+)?)\s+(\d+)\s+ErrorFrame\b\s*(.*)$/i;
/** `<time> CAN <channel> Status:chip status error passive - TxErr: 128 RxErr: 0`: a controller's error state. */
const STATUS_RE = /^\s*([+\-]?\d+(?:\.\d+)?)\s+CAN\s+(\d+)\s+Status:\s*(.*)$/i;
/** A remote frame may be written without its DLC (`<time> 3 200 Tx r Length = …`, as older CANalyzer versions do). */
const CLASSIC_RE = /^\s*([+\-]?\d+(?:\.\d+)?)\s+(\d+)\s+([0-9A-Fa-f]+x?)\s+(Rx|Tx)\s+(?:d\s+(\d+)|r(?:\s+(\d+))?)(?=\s|$)\s*(.*)$/;
/**
 * `<time> <channel> <id> TxRq d <dlc> …`: a transmit request of the application, logged before the frame is on the bus
 * (the frame itself follows as `Tx` once sent). It is not traffic, and is read without a warning.
 */
const TX_REQUEST_RE = /^\s*[+\-]?\d+(?:\.\d+)?\s+\d+\s+[0-9A-Fa-f]+x?\s+TxRq\s/;
const FD_RE = /^\s*([+\-]?\d+(?:\.\d+)?)\s+CANFD\s+(.+)$/i;

function parseId(value: string, base: AscNumericBase): { canId: number; extended: boolean } | undefined {
  return parseCanId(value, base);
}

function diagnostic(context: AscParseContext, code: string, message: string): AscLineResult {
  return {
    type: 'diagnostic',
    diagnostic: createDiagnostic({
      source: 'parser', code, severity: 'warning', message,
      location: { sourceId: context.sourceId, line: context.line },
    }),
  };
}

function unsupportedRow(context: AscParseContext): AscLineResult {
  return diagnostic(context, 'ASC_UNSUPPORTED_ROW', 'Unsupported ASC row was not imported.');
}

/** Text the log writes beside an event, kept to a length a table cell can show. */
function detailText(text: string): string | undefined {
  const trimmed = text.trim().replace(/\s+/g, ' ');
  return trimmed ? (trimmed.length > 120 ? `${trimmed.slice(0, 120)}…` : trimmed) : undefined;
}

/** The error code of an SJA1000 `ECC` register (bits 7–6), as python-can and CANoe write it (`ECC: 10100010`). */
const ECC_ERROR_TYPES = ['Bit error', 'Form error', 'Stuff error', 'Other error'];
/** Vector's error frame details (`Flags = 0xe CodeExt = 0x20a2 Code = 0x82 ID = 0x400 DLC = 8 Position = 5 Length = 11300 …`): the same fields as BLF CanErrorFrameExt. */
/** `<Key> = <number>`, the number in hex (`0x…`) or decimal (`x` after an extended ID), Data with several. */
const ERROR_DETAIL_FIELD_RE = /(\w+)\s*=\s*((?:0x[0-9a-f]+|\d+)x?(?=\s|$)(?:\s+(?:0x[0-9a-f]+|\d+)(?=\s|$))*)/gi;
const ERROR_DETAIL_KEYS: ReadonlySet<string> = new Set(['flags', 'codeext', 'code', 'id', 'dlc', 'position', 'length', 'bitcount', 'data']);

/**
 * What the text after `ErrorFrame` tells: the CAN ID, direction, error and bit position when the log gives them in one of
 * the forms above; any other text is kept as written.
 */
function errorFrameDetails(text: string): Partial<BusEvent> {
  const ecc = /^ECC:\s*([01]{8})\s*$/i.exec(text.trim());
  if (ecc) { const value = Number.parseInt(ecc[1], 2); return { errorType: ECC_ERROR_TYPES[value >> 6], direction: value & 0x20 ? 'Rx' : 'Tx' }; }
  const fields = new Map<string, string>();
  for (const match of text.matchAll(ERROR_DETAIL_FIELD_RE)) fields.set(match[1].toLowerCase(), match[2]);
  if (!fields.has('flags') || !fields.has('codeext')) { const kept = detailText(text); return kept ? { text: kept } : {}; }
  const number = (value: string | undefined) => value === undefined ? Number.NaN : Number(value.replace(/x$/i, ''));
  const flags = number(fields.get('flags')); const codeExt = number(fields.get('codeext'));
  const result: { -readonly [K in keyof BusEvent]?: BusEvent[K] } = {};
  if (Number.isInteger(flags) && Number.isInteger(codeExt) && flags & 0x2) {
    const id = fields.get('id'); const canId = number(id?.split(/\s+/)[0]);
    if (Number.isInteger(canId) && canId >= 0 && canId <= 0x1fffffff) { result.canId = canId; result.extended = /x$/i.test(id!.split(/\s+/)[0]) || canId > 0x7ff; }
    result.direction = codeExt & 0x20 ? 'Rx' : 'Tx';
    const code = (codeExt >> 6) & 0x3f; const errorType = CAN_CORE_ERROR_TYPES[code];
    if (errorType) result.errorType = errorType; else result.text = `Error code ${code}`;
  }
  const position = number(fields.get('position'));
  if (Number.isInteger(flags) && flags & 0x4 && Number.isInteger(position)) result.position = position;
  // Words the log adds that are not one of the fields (kept as written).
  const rest = detailText(text.replace(ERROR_DETAIL_FIELD_RE, (whole, key: string) => ERROR_DETAIL_KEYS.has(key.toLowerCase()) ? '' : whole));
  if (rest) result.text = result.text ? `${result.text} · ${rest}` : rest;
  return result;
}

function busEvent(context: AscParseContext, event: BusEvent): AscLineResult {
  return { type: 'diagnostic', diagnostic: busEventDiagnostic(event, context.sourceId, context.line) };
}

function parseStatus(timestampText: string, channelText: string, text: string, context: AscParseContext): AscLineResult | undefined {
  const tec = /\bTx\s*Err(?:or)?s?\s*[:=]\s*(\d+)/i.exec(text); const rec = /\bRx\s*Err(?:or)?s?\s*[:=]\s*(\d+)/i.exec(text);
  const counters = tec && rec ? { tec: Number(tec[1]), rec: Number(rec[1]) } : {};
  const kind: BusEventKind | undefined = /bus\s*-?\s*off/i.test(text) ? 'busOff' : /passive/i.test(text) ? 'errorPassive' : /warning/i.test(text) ? 'errorWarning' : /active/i.test(text) ? 'errorActive'
    : tec && rec ? stateFromCounters(Number(tec[1]), Number(rec[1])) : undefined;
  if (!kind) return undefined;
  return busEvent(context, { timestamp: Number(timestampText), channel: Number.parseInt(channelText, 10), kind, ...counters });
}

function frameId(context: AscParseContext): string {
  return `${context.sourceId}:${context.sequence}`;
}

function bytes(tokens: readonly string[], length: number): Uint8Array | undefined {
  if (tokens.length < length) return undefined;
  const data = new Uint8Array(length);
  for (let i = 0; i < length; i++) {
    if (!/^[0-9A-Fa-f]{1,2}$/.test(tokens[i])) return undefined;
    data[i] = Number.parseInt(tokens[i], 16);
  }
  return data;
}

function parseFd(timestampText: string, rest: string, context: AscParseContext): AscLineResult {
  const tokens = rest.trim().split(/\s+/);
  const channel = Number.parseInt(tokens[0] ?? '', 10);
  const direction = tokens[1];
  // `<time> CANFD <channel> <dir> ErrorFrame [<error text>] <numbers…>`: the words before the numbers name the error.
  if (/^errorframe$/i.test(tokens[2] ?? '') && Number.isInteger(channel) && (direction === 'Rx' || direction === 'Tx')) {
    const words: string[] = []; for (const token of tokens.slice(3)) { if (!/^[A-Za-z][A-Za-z-]*$/.test(token)) break; words.push(token); }
    const errorType = words.length ? words.join(' ').replace(/^(\w)(.*)$/, (_, first: string, others: string) => first.toUpperCase() + others.toLowerCase()) : undefined;
    return busEvent(context, { timestamp: Number(timestampText), channel, kind: 'errorFrame', direction, ...(errorType ? { errorType } : {}) });
  }
  const id = parseId(tokens[2] ?? '', context.base);
  if (!Number.isInteger(channel) || (direction !== 'Rx' && direction !== 'Tx') || !id) {
    return diagnostic(context, 'ASC_FD_HEADER', 'Unsupported or malformed CAN FD row.');
  }
  let index = 3;
  if (tokens[index] && !/^\d+$/.test(tokens[index])) index++;
  const brs = tokens[index++];
  const esi = tokens[index++];
  const dlcText = tokens[index++];
  const lengthText = tokens[index++];
  if (!/^\d+$/.test(brs ?? '') || !/^\d+$/.test(esi ?? '')) {
    return diagnostic(context, 'ASC_FD_FLAGS', 'CAN FD BRS/ESI flags are malformed.');
  }
  const dlcCode = Number.parseInt(dlcText ?? '', context.base === 'hex' ? 16 : 10);
  const dataLength = Number.parseInt(lengthText ?? '', 10);
  if (!Number.isInteger(dlcCode) || dlcCode < 0 || dlcCode > 15 || !Number.isInteger(dataLength) || dataLength < 0 || dataLength > 64) {
    return diagnostic(context, 'ASC_FD_LENGTH', 'CAN FD DLC or payload length is invalid.');
  }
  const data = bytes(tokens.slice(index), dataLength);
  if (!data) return diagnostic(context, 'ASC_FD_PAYLOAD', 'CAN FD payload is shorter than its declared length or contains invalid bytes.');
  const frame: CanFrame = {
    id: frameId(context), sourceId: context.sourceId, timestamp: Number(timestampText),
    canId: id.canId, extended: id.extended, direction, channel,
    dlcCode, dataLength, data,
  };
  try { assertCanFrame(frame); } catch (error) { return diagnostic(context, 'ASC_FD_RANGE', (error as Error).message); }
  return { type: 'frame', frame };
}

export function parseAscLine(line: string, context: AscParseContext): AscLineResult {
  const trimmed = line.trim();
  if (!trimmed) return { type: 'ignored' };
  const base = BASE_RE.exec(trimmed);
  if (base) return { type: 'base', base: base[1].toLowerCase() === 'dec' ? 'dec' : 'hex' };
  // A `date` line whose date cannot be read is reported like the unreadable `Begin Triggerblock <date>` line below:
  // the log then shows seconds only, and the list says why.
  if (/^date\s/i.test(trimmed)) { const start = parseAscDate(trimmed); return start === undefined ? unsupportedRow(context) : { type: 'date', start }; }
  if (META_RE.test(trimmed) || MEASUREMENT_ROW_RE.test(trimmed)) return { type: 'ignored' };
  const triggerblock = TRIGGERBLOCK_DATE_RE.exec(trimmed);
  if (triggerblock && parseAscDate(`date ${triggerblock[1]}`) !== undefined) return { type: 'ignored' };
  const error = ERROR_FRAME_RE.exec(line);
  if (error) return busEvent(context, { timestamp: Number(error[1]), channel: Number.parseInt(error[2], 10), kind: 'errorFrame', ...errorFrameDetails(error[3]) });
  const status = STATUS_RE.exec(line);
  if (status) { const result = parseStatus(status[1], status[2], status[3], context); if (result) return result; }
  const fd = FD_RE.exec(line);
  if (fd) return parseFd(fd[1], fd[2], context);
  const classic = CLASSIC_RE.exec(line);
  if (!classic) return TX_REQUEST_RE.test(line) ? { type: 'ignored' } : unsupportedRow(context);
  const [, timestampText, channelText, idText, direction, dataDlcText, remoteDlcText, payloadText] = classic;
  const frameType = dataDlcText === undefined ? 'r' : 'd';
  const id = parseId(idText, context.base);
  const channel = Number.parseInt(channelText, 10);
  const dlcCode = Number.parseInt(dataDlcText ?? remoteDlcText ?? '0', 10);
  if (!id || !Number.isInteger(channel) || !Number.isInteger(dlcCode) || dlcCode < 0 || dlcCode > 8) {
    return diagnostic(context, 'ASC_CLASSIC_HEADER', 'Classic CAN header is malformed.');
  }
  const dataLength = frameType === 'r' ? 0 : dlcCode;
  const data = bytes(payloadText.trim() ? payloadText.trim().split(/\s+/) : [], dataLength);
  if (!data) return diagnostic(context, 'ASC_CLASSIC_PAYLOAD', 'Classic CAN payload is shorter than its DLC or contains invalid bytes.');
  const frame: CanFrame = {
    id: frameId(context), sourceId: context.sourceId, timestamp: Number(timestampText),
    canId: id.canId, extended: id.extended, direction: direction as 'Rx' | 'Tx', channel,
    dlcCode, dataLength, data,
  };
  try { assertCanFrame(frame); } catch (error) { return diagnostic(context, 'ASC_CLASSIC_RANGE', (error as Error).message); }
  return { type: 'frame', frame };
}

const HEX = new Int8Array(128).fill(-1);
for (let code = 0; code < 128; code++) { const char = String.fromCharCode(code); if (/[0-9A-Fa-f]/.test(char)) HEX[code] = Number.parseInt(char, 16); }

/** Word positions of the line being read (reused: reading is synchronous). */
const HEADER_WORDS = 12;
const wordStart = new Int32Array(HEADER_WORDS); const wordEnd = new Int32Array(HEADER_WORDS);

/**
 * The common frame rows, read straight from the file's bytes `[start, end)` (one line without its line break): plain
 * ASCII, words separated by spaces or tabs, every field well formed. No string is made per word. Anything else returns
 * undefined, and the line then goes through `parseAscLine`, which gives the same frame for every row this accepts.
 */
export function parseAscFrameBytes(bytes: Buffer, start: number, end: number, context: AscParseContext): CanFrame | undefined {
  if (context.base !== 'hex') return undefined;
  // Words of the header (at most HEADER_WORDS); the payload after them is read in place below.
  let words = 0; let wordAt = -1; let scanned = start;
  for (; scanned < end && words < HEADER_WORDS; scanned++) {
    const code = bytes[scanned];
    if (code === 32 || code === 9) { if (wordAt >= 0) { wordStart[words] = wordAt; wordEnd[words++] = scanned; wordAt = -1; } }
    else if (code < 33 || code > 126) return undefined;
    else if (wordAt < 0) wordAt = scanned;
  }
  if (wordAt >= 0 && scanned === end) { wordStart[words] = wordAt; wordEnd[words++] = end; wordAt = -1; }
  // Words beyond the header start where the scan stopped (inside a word when it stopped there).
  const restStart = wordAt >= 0 ? wordAt : scanned;
  if (words < 6) return undefined;
  const timestamp = timestampOf(bytes, wordStart[0], wordEnd[0]); if (timestamp === undefined) return undefined;
  const fd = wordEnd[1] - wordStart[1] === 5 && upper(bytes, wordStart[1]) === 67 && upper(bytes, wordStart[1] + 1) === 65 && upper(bytes, wordStart[1] + 2) === 78 && upper(bytes, wordStart[1] + 3) === 70 && upper(bytes, wordStart[1] + 4) === 68;
  let channel: number; let direction: 'Rx' | 'Tx'; let idWord: number; let dlcCode: number; let dataLength: number; let at: number;
  if (fd) {
    channel = smallNumber(bytes, 2, words); if (channel < 0) return undefined;
    const found = directionOf(bytes, 3); if (!found) return undefined; direction = found;
    idWord = 4; at = 5; if (at < words && !digits(bytes, at, words)) at++;
    const brs = at++; const esi = at++; const dlcWord = at++; const lengthWord = at++;
    if (!digits(bytes, brs, words) || !digits(bytes, esi, words) || dlcWord >= words || lengthWord >= words || wordEnd[dlcWord] - wordStart[dlcWord] > 2) return undefined;
    dlcCode = 0; for (let index = wordStart[dlcWord]; index < wordEnd[dlcWord]; index++) { const value = HEX[bytes[index]]; if (value < 0) return undefined; dlcCode = dlcCode * 16 + value; }
    dataLength = smallNumber(bytes, lengthWord, words);
    if (dlcCode > 15 || dataLength < 0 || dataLength > 64) return undefined;
  } else {
    channel = smallNumber(bytes, 1, words); if (channel < 0) return undefined;
    idWord = 2;
    const found = directionOf(bytes, 3); if (!found) return undefined; direction = found;
    const remote = is1(bytes, 4, 114); if (!remote && !is1(bytes, 4, 100)) return undefined;
    dlcCode = smallNumber(bytes, 5, words); if (dlcCode < 0 || dlcCode > 8) return undefined;
    dataLength = remote ? 0 : dlcCode; at = 6;
  }
  // Hex CAN ID, optionally ending in x (extended; for CAN FD rows also X); a 0x prefix is left to the full rules.
  let idEnd = wordEnd[idWord]; const last = bytes[idEnd - 1];
  const extendedMark = last === 120 || (last === 88 && fd); if (extendedMark) idEnd--;
  const idDigits = idEnd - wordStart[idWord];
  if (idDigits < 1 || idDigits > 8) return undefined;
  let canId = 0;
  for (let index = wordStart[idWord]; index < idEnd; index++) { const value = HEX[bytes[index]]; if (value < 0) return undefined; canId = canId * 16 + value; }
  if (canId > 0x1fffffff) return undefined;
  // Payload: `dataLength` words of one or two hex digits from word `at` on; whatever follows is not read, but must still be
  // plain words for the full rules to see the same words.
  const data = new Uint8Array(dataLength);
  let position = at < words ? wordStart[at] : restStart;
  for (let index = 0; index < dataLength; index++) {
    while (position < end && (bytes[position] === 32 || bytes[position] === 9)) position++;
    if (position >= end) return undefined;
    const high = HEX[bytes[position]]; if (high === undefined || high < 0) return undefined;
    const second = position + 1 < end ? bytes[position + 1] : 32;
    if (second === 32 || second === 9) { data[index] = high; position += 1; continue; }
    const low = HEX[second]; if (low === undefined || low < 0) return undefined;
    const third = position + 2 < end ? bytes[position + 2] : 32;
    if (third !== 32 && third !== 9) return undefined;
    data[index] = high * 16 + low; position += 2;
  }
  for (; position < end; position++) { const code = bytes[position]; if ((code < 32 && code !== 9) || code > 126) return undefined; }
  const frame: CanFrame = { id: frameId(context), sourceId: context.sourceId, timestamp, canId, extended: extendedMark || canId > 0x7ff, direction, channel, dlcCode, dataLength, data };
  try { assertCanFrame(frame); } catch { return undefined; }
  return frame;
}

function digits(bytes: Buffer, word: number, words: number): boolean {
  if (word >= words) return false;
  for (let index = wordStart[word]; index < wordEnd[word]; index++) { const code = bytes[index]; if (code < 48 || code > 57) return false; }
  return true;
}
/** A word of 1 to 9 digits as a number, or -1. */
function smallNumber(bytes: Buffer, word: number, words: number): number {
  if (!digits(bytes, word, words) || wordEnd[word] - wordStart[word] > 9) return -1;
  let value = 0; for (let index = wordStart[word]; index < wordEnd[word]; index++) value = value * 10 + bytes[index] - 48;
  return value;
}
function is1(bytes: Buffer, word: number, code: number): boolean { return wordEnd[word] - wordStart[word] === 1 && bytes[wordStart[word]] === code; }
function directionOf(bytes: Buffer, word: number): 'Rx' | 'Tx' | undefined {
  if (wordEnd[word] - wordStart[word] !== 2 || bytes[wordStart[word] + 1] !== 120) return undefined;
  const first = bytes[wordStart[word]]; return first === 82 ? 'Rx' : first === 84 ? 'Tx' : undefined;
}
function upper(bytes: Buffer, index: number): number { return bytes[index] >= 97 && bytes[index] <= 122 ? bytes[index] - 32 : bytes[index]; }

/**
 * `Number()` of a timestamp word `[+-]digits[.digits]`, or undefined when it is not one. With up to 15 digits it is the
 * digits divided by a power of ten: both are exact doubles, so the quotient is the same correctly rounded value.
 */
function timestampOf(bytes: Buffer, start: number, end: number): number | undefined {
  let index = start; const sign = bytes[index];
  if (sign === 43 || sign === 45) index++;
  let integer = 0; let mantissa = 0; let count = 0;
  while (index < end && bytes[index] >= 48 && bytes[index] <= 57) { mantissa = mantissa * 10 + bytes[index] - 48; index++; integer++; }
  if (!integer) return undefined;
  let fraction = 0;
  if (index < end) {
    if (bytes[index] !== 46) return undefined; index++;
    while (index < end && bytes[index] >= 48 && bytes[index] <= 57) { mantissa = mantissa * 10 + bytes[index] - 48; index++; fraction++; }
    if (!fraction || index < end) return undefined;
  }
  count = integer + fraction;
  if (count > 15) return Number(bytes.toString('latin1', start, end));
  const value = fraction ? mantissa / POWERS_OF_TEN[fraction] : mantissa;
  return sign === 45 ? -value : value;
}
const POWERS_OF_TEN = Array.from({ length: 16 }, (_, power) => 10 ** power);

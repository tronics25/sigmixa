import { TAGS_PER_FRAME_LIMIT } from '../frame/frameTags';
import type { SendMode } from '../timing/sendingPattern';
import { createDiagnostic, type Diagnostic } from '../diagnostics/diagnostic';
import type { ManualFrameDefinition, ManualSignalDefinition, DbcAttributeValue } from '../manual/manualDefinition';
import type { DbcAttributeDefinition, DbcSourceEncoding } from './database';
import { usesJ1939 } from '../frame/j1939';

/** The raw ID of VECTOR__INDEPENDENT_SIG_MSG: the pseudo-Frame holding Signals that no Frame sends. */
export const INDEPENDENT_SIGNALS_ID = 0xc0000000;
export const INDEPENDENT_SIGNALS_NAME = 'VECTOR__INDEPENDENT_SIG_MSG';
/** The node written where a DBC requires one and none is given. */
export const NO_NODE = 'Vector__XXX';
/** DBC names longer than this are written shortened, with the full name in a System…LongSymbol attribute (as CANdb++ does). */
export const DBC_NAME_LIMIT = 32;
/** The name of an object whose name is no DBC identifier (such as a Japanese name): written by SigMixa next to an ASCII name, read back as the name. */
export const ORIGINAL_NAME = 'SigMixaOriginalName';
export const SIGNAL_ACTIVE_WHEN = 'SigMixaActiveWhen';
/** BO_ INT -1..255: the source address of a J1939 Frame, written by test versions. Read and dropped: the CAN ID gives it. */
export const J1939_SOURCE = 'SigMixaJ1939Source';
/** BO_ STRING: the source addresses of a J1939 Frame with their nodes ("03 Engine,05 Engine"), where its CAN ID and its nodes do not say them. */
export const J1939_SOURCES = 'SigMixaJ1939Sources';
/** BO_ STRING: "00" for a J1939 Frame of destination address 00 alone; 00 in its CAN ID is any destination. */
export const J1939_DESTINATION = 'SigMixaJ1939Destination';
/** BO_ STRING: the user's tags of a Frame, separated by commas. */
export const FRAME_TAGS = 'SigMixaTags';
/** Why tags of a DBC are not in the Frame. */
export const tagsLimitMessage = (frame: string, dropped: readonly string[]) => `Frame “${frame}” can have ${TAGS_PER_FRAME_LIMIT} tags; these were not imported: ${dropped.join(', ')}.`;
export const LONG_SYMBOL = { node: 'SystemNodeLongSymbol', frame: 'SystemMessageLongSymbol', signal: 'SystemSignalLongSymbol', environmentVariable: 'SystemEnvVarLongSymbol' } as const;

/** The GenMsgSendType values written on export, in this order. */
export const SEND_TYPES = ['Cyclic', 'Spontaneous', 'CyclicAndSpontaneous', 'NoMsgSendType'] as const;
/** A GenMsgSendType value as a send mode: the many tool-specific names come down to cyclic, spontaneous (events) or both. */
export function sendModeOfDbc(name: string): SendMode | undefined {
  const value = name.toLowerCase(); const cyclic = value.includes('cyclic') || value.includes('periodic'); const events = value.includes('spontan') || value.includes('event') || value === 'ifactive';
  return cyclic && events ? 'mixed' : cyclic ? 'periodic' : events ? 'event' : undefined;
}
// Vector's VFrameFormat values: 0 StandardCAN, 1 ExtendedCAN, 14 StandardCAN_FD, 15 ExtendedCAN_FD.
export const FRAME_FORMATS = ['StandardCAN', 'ExtendedCAN', 'reserved', 'J1939PG', 'reserved', 'reserved', 'reserved', 'reserved', 'reserved', 'reserved', 'reserved', 'reserved', 'reserved', 'reserved', 'StandardCAN_FD', 'ExtendedCAN_FD'];
/** Format written by the DBC exporter when describing a Frame. */
export function dbcFrameFormat(frame: ManualFrameDefinition): DbcAttributeValue {
  if (usesJ1939(frame)) return 'J1939PG';
  return frame.attributes?.VFrameFormat ?? ((frame.extended ? 'ExtendedCAN' : 'StandardCAN') + (frame.frameLength > 8 || frame.canFd ? '_FD' : ''));
}

export function frameFormatName(value: DbcAttributeValue | undefined, definition: DbcAttributeDefinition | undefined): string | undefined {
  if (value === undefined) return undefined;
  return typeof value === 'string' ? value : (definition?.values ?? FRAME_FORMATS)[value];
}

/** The VFrameFormat values kept as Frame fields (`extended`, `canFd`); any other value stays an attribute. */
export const CONSUMED_FRAME_FORMATS: Readonly<Record<string, { readonly extended: boolean; readonly fd: boolean }>> = {
  StandardCAN: { extended: false, fd: false }, ExtendedCAN: { extended: true, fd: false }, StandardCAN_FD: { extended: false, fd: true }, ExtendedCAN_FD: { extended: true, fd: true },
};

/**
 * DBC files have no encoding declaration: tools on Japanese Windows write Shift_JIS, others UTF-8 or Windows-1252.
 * Valid UTF-8 is read as UTF-8. Otherwise the text is read as Shift_JIS only when it reads as Japanese; most
 * Windows-1252 text (such as "°C" or "Länge") is also valid Shift_JIS, but turns into stray half-width katakana or lone rare kanji.
 */
export function decodeDbcBytes(bytes: Uint8Array): string { return decodeDbcText(bytes).text; }

/** As `decodeDbcBytes`, also saying which encoding the text was read in. */
export function decodeDbcText(bytes: Uint8Array): { readonly text: string; readonly encoding: DbcSourceEncoding } {
  try { return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'utf-8' }; } catch { /* not UTF-8 */ }
  let japanese: string | undefined;
  try { japanese = new TextDecoder('shift_jis', { fatal: true }).decode(bytes); } catch { /* not Shift_JIS */ }
  return japanese !== undefined && (readsAsJapanese(japanese) || hasCommonKanji(bytes)) ? { text: japanese, encoding: 'shift_jis' } : { text: new TextDecoder('windows-1252').decode(bytes), encoding: 'windows-1252' };
}

const encoderTables = new Map<DbcSourceEncoding, ReadonlyMap<string, readonly number[]>>();
/** The bytes of each character in an encoding, found by decoding every byte sequence it has. */
function encoderTable(encoding: Exclude<DbcSourceEncoding, 'utf-8'>): ReadonlyMap<string, readonly number[]> {
  let table = encoderTables.get(encoding);
  if (table) return table;
  const result = new Map<string, number[]>();
  const decoder = new TextDecoder(encoding, { fatal: true });
  const add = (bytes: number[]) => {
    let text: string;
    try { text = decoder.decode(new Uint8Array(bytes)); } catch { return; }
    // A character with two codes keeps the first, as encoders do (NEC rows 0xED-0xEE come after the IBM ones they repeat).
    if (text.length && text !== '\ufffd' && !result.has(text)) result.set(text, bytes);
  };
  for (let byte = 0; byte < 0x80; byte++) result.set(String.fromCharCode(byte), [byte]);
  if (encoding === 'windows-1252') for (let byte = 0x80; byte < 0x100; byte++) add([byte]);
  else {
    for (let byte = 0xa1; byte <= 0xdf; byte++) add([byte]);
    const leads = [...range(0x81, 0x9f), ...range(0xe0, 0xec), ...range(0xef, 0xfc), 0xed, 0xee];
    for (const lead of leads) for (const trail of [...range(0x40, 0x7e), ...range(0x80, 0xfc)]) add([lead, trail]);
  }
  table = result; encoderTables.set(encoding, table);
  return table;
}
function range(from: number, to: number): number[] { return Array.from({ length: to - from + 1 }, (_, index) => from + index); }

/** The DBC text in the chosen encoding, or the first character it cannot write. */
export function encodeDbcText(text: string, encoding: DbcSourceEncoding = 'utf-8'): { readonly bytes: Uint8Array } | { readonly unsupported: string } {
  if (encoding === 'utf-8') return { bytes: new TextEncoder().encode(text) };
  const table = encoderTable(encoding);
  const bytes: number[] = [];
  for (const character of text) {
    const code = table.get(character);
    if (!code) return { unsupported: character };
    bytes.push(...code);
  }
  return { bytes: Uint8Array.from(bytes) };
}

/**
 * A common (JIS level 1) kanji, such as a unit written as "秒" alone: its lead byte 0x88-0x9F is, in Windows-1252, a
 * rarely used punctuation mark (the "•" of "•b"), while Windows-1252 letters such as "ä" fall on other lead bytes.
 */
function hasCommonKanji(bytes: Uint8Array): boolean {
  for (let index = 0; index < bytes.length; index++) {
    const byte = bytes[index];
    if (byte < 0x81 || (byte >= 0xa0 && byte < 0xe0)) continue;
    if (byte >= 0x88 && byte <= 0x9f) return true;
    index++; // skip the trail byte of any other double-byte character
  }
  return false;
}

/** Kana, Japanese punctuation and full-width forms, two or more kanji in a row, or three or more half-width katakana in a row. */
function readsAsJapanese(text: string): boolean {
  return /[\u3000-\u30ff\uff01-\uff5e\u2103]|[\u4e00-\u9fff]{2}|[\uff61-\uff9f]{3}/.test(text);
}

export function dbcStartToManual(startBit: number, byteOrder: 'little' | 'big'): Pick<ManualSignalDefinition, 'byteOffset' | 'bitOffset'> {
  return { byteOffset: Math.floor(startBit / 8), bitOffset: byteOrder === 'little' ? startBit % 8 : 7 - (startBit % 8) };
}

export function manualStartToDbc(byteOffset: number, bitOffset: number, byteOrder: 'little' | 'big'): number {
  return byteOffset * 8 + (byteOrder === 'little' ? bitOffset : 7 - bitOffset);
}

export function decodeDbcMessageId(rawId: number): { canId: number; extended: boolean } | undefined {
  if (!Number.isInteger(rawId) || rawId < 0 || rawId > 0xffffffff) return undefined;
  const flagged = rawId >= 0x80000000; const canId = flagged ? rawId - 0x80000000 : rawId;
  if (canId > 0x1fffffff) return undefined;
  return { canId, extended: flagged || canId > 0x7ff };
}

export function frameKey(canId: number, extended: boolean): string { return `${extended ? 'e' : 's'}:${canId}`; }
export function slug(value: string): string { return value.replace(/[^a-z0-9._-]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'signal'; }
export function numberText(value: number): string { return Object.is(value, -0) ? '0' : String(value); }
export function unescapeDbc(value: string): string { return value.replace(/\\(["\\])/g, '$1'); }
export function escapeDbc(value: string): string { return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"'); }
export function quoteDbc(value: string): string { return `"${escapeDbc(value)}"`; }
export function dbcDiagnostic(sourceId: string, line: number | undefined, code: string, message: string, severity: 'info' | 'warning' | 'error' = 'error'): Diagnostic {
  return createDiagnostic({ source: 'definition', code, severity, message, location: { sourceId, ...(line === undefined ? {} : { line }) } });
}

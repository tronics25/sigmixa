import { promises as fs } from 'fs';
import * as zlib from 'zlib';
import type { Diagnostic } from '../../core/diagnostics/diagnostic';
import type { CanFrame } from '../../core/frame/canFrame';
import type { TimeReference } from '../../core/time/timeFormat';
import { ByteGather, ReadBudget } from '../readBudget';
import { BUS_EVENT_CODE, BUS_EVENT_LABELS, CAN_CORE_ERROR_TYPES, stateFromCounters, type BusEvent } from '../../core/frame/busEvent';

export const LOG_CONTAINER = 10;
const CAN_MESSAGE = 1;
const CAN_MESSAGE_2 = 86;
const CAN_FD_MESSAGE = 100;
const CAN_FD_MESSAGE_64 = 101;
/** Error and overload frames, and the driver's error counters, are read as bus events. */
const CAN_ERROR = 2;
const CAN_OVERLOAD = 3;
const CAN_DRIVER_ERROR = 31;
const CAN_ERROR_EXT = 73;
const CAN_DRIVER_ERROR_EXT = 74;
const CAN_FD_ERROR_64 = 104;
/** CanErrorFrameExt / CanFdErrorFrame64 `flags`: the Vector CAN core error code (in `flagsExt`) and the error position are valid. */
const CORE_CODE_VALID = 0x2;
const CORE_POSITION_VALID = 0x4;
/**
 * Objects that only describe the measurement, not traffic on a bus: CAN_STATISTIC (4), APP_TRIGGER (5), ENV_* (6–9),
 * REALTIMECLOCK (51), APP_TEXT (65), GLOBAL_MARKER (96), and RESTORE_POINT_CONTAINER (115, file structure written after
 * the containers). Every other object that is not imported is reported.
 */
const DESCRIPTIVE_OBJECTS: ReadonlySet<number> = new Set([4, 5, 6, 7, 8, 9, 51, 65, 96, 115]);
/** Classic CAN flags: the frame is a remote frame (no data bytes). */
const REMOTE_FLAG = 0x80;
const TEN_MICROSECONDS = 0x1;
const NANOSECONDS = 0x2;
const EXTENDED_ID = 0x80000000;
const TX_FLAG = 0x1;

interface BaseObjectHeader {
  readonly offset: number;
  readonly headerSize: number;
  readonly objectSize: number;
  readonly objectType: number;
}

interface ObjectHeader extends BaseObjectHeader {
  readonly flags: number;
  readonly timestamp: bigint;
}

export interface BlfParseProgress {
  readonly framesParsed: number;
  readonly bytesRead: number;
  readonly totalBytes: number;
}

export interface BlfParseSummary {
  readonly bytesRead: number;
  readonly totalBytes: number;
  readonly linesRead: 0;
  readonly framesParsed: number;
  readonly diagnostics: number;
  readonly cancelled: boolean;
  /** Undefined when the file header has no valid start time: its timestamps are then shown as seconds only. */
  readonly timeReference?: TimeReference;
}

export interface BlfParseOptions {
  readonly sourceId: string;
  readonly signal?: AbortSignal;
  onFrames(frame: readonly CanFrame[]): void;
  onDiagnostics(diagnostics: readonly Diagnostic[]): void;
  onProgress?(progress: BlfParseProgress): void;
  /** Called once, before any frames, when the file header gives the measurement start. */
  onTimeReference?(reference: TimeReference): void;
}

/** Vector BLF reader for Classic CAN and CAN FD objects. */
export function parseBlfBuffer(buffer: Buffer, options: BlfParseOptions): BlfParseSummary {
  let framesParsed = 0;
  let diagnosticCount = 0;
  let sequence = 0;
  let bytesRead = 0;
  const budget = new ReadBudget(options.signal);
  // What a container leaves for the next one (an object that continues there), gathered until it is whole.
  const containerTail = new ContainerTail(budget);
  const startTimestamp = fileStartTimestamp(buffer);
  // BLF timestamps already include the header's start time, so they are clock seconds as they are.
  const timeReference: TimeReference | undefined = startTimestamp ? { start: startTimestamp, offset: 0 } : undefined;
  if (timeReference) options.onTimeReference?.(timeReference);
  const pendingFrames: CanFrame[] = [];
  const flushFrames = () => { if (pendingFrames.length) options.onFrames(pendingFrames.splice(0)); };
  const report = (code: string, severity: Diagnostic['severity'], message: string, offset?: number, details?: Diagnostic['details']) => {
    diagnosticCount++;
    options.onDiagnostics([{
      id: `${options.sourceId}:blf:${code}:${offset ?? diagnosticCount}`,
      source: 'parser', code, severity, message, location: { sourceId: options.sourceId },
      details: { ...(offset === undefined ? {} : { byteOffset: offset }), ...details },
    }]);
  };

  const appendFrame = (frame: Omit<CanFrame, 'id' | 'sourceId'>) => {
    const normalized = { ...frame, id: `${options.sourceId}:blf:${sequence++}`, sourceId: options.sourceId };
    pendingFrames.push(normalized);
    if (pendingFrames.length >= 1000) flushFrames();
    framesParsed++;
  };

  if (buffer.length < 8 || buffer.toString('ascii', 0, 4) !== 'LOGG') {
    report('BLF_SIGNATURE', 'error', 'The file does not contain a Vector BLF LOGG signature.', 0);
    return summary(buffer.length, bytesRead, framesParsed, diagnosticCount, false);
  }
  const fileHeaderSize = buffer.readUInt32LE(4);
  if (fileHeaderSize < 8 || fileHeaderSize > buffer.length) {
    report('BLF_FILE_HEADER', 'error', 'The BLF file header size is invalid.', 4, { fileHeaderSize });
    return summary(buffer.length, bytesRead, framesParsed, diagnosticCount, false);
  }

  let offset = findObjectOffset(buffer, fileHeaderSize) ?? fileHeaderSize;
  while (offset + 16 <= buffer.length && !budget.cancelled) {
    const header = readBaseObjectHeader(buffer, offset);
    if (!header) {
      report('BLF_OBJECT_HEADER', 'error', 'A BLF object header is invalid; parsing stopped to avoid misreading later bytes.', offset);
      break;
    }
    if (offset + header.objectSize > buffer.length) {
      report('BLF_OBJECT_TRUNCATED', 'error', 'A BLF object extends beyond the end of the file; parsing stopped.', offset, { objectType: header.objectType });
      break;
    }
    if (header.objectType === LOG_CONTAINER) {
      const containerOffset = offset + header.headerSize;
      if (containerOffset + 16 > offset + header.objectSize) {
        report('BLF_CONTAINER_HEADER', 'error', 'A LogContainer header is truncated.', offset);
      } else {
        const method = buffer.readUInt16LE(containerOffset);
        const expectedSize = buffer.readUInt32LE(containerOffset + 8);
        const compressed = buffer.subarray(containerOffset + 16, offset + header.objectSize);
        try {
          let contents = containerContents(method, compressed, budget);
          if (!contents) {
            report('BLF_COMPRESSION_UNSUPPORTED', 'warning', `LogContainer compression method ${method} is not supported.`, offset, { compressionMethod: method });
            contents = Buffer.alloc(0);
          }
          if (expectedSize && contents.length !== expectedSize) {
            report('BLF_CONTAINER_SIZE', 'warning', 'The expanded LogContainer size differs from the declared size.', offset, { expectedSize, actualSize: contents.length });
          }
          const combined = containerTail.add(contents, report);
          if (combined) containerTail.keep(parseObjects(combined, startTimestamp, options, report, appendFrame));
        } catch (error) {
          report('BLF_CONTAINER_DECOMPRESSION', 'error', `LogContainer decompression failed: ${(error as Error).message}`, offset);
        }
      }
    } else {
      // An object outside any LogContainer (an uncompressed BLF) is read the same way as one inside, and reported when it is not imported.
      parseObjects(buffer.subarray(offset, offset + header.objectSize), startTimestamp, options, report, appendFrame);
    }
    bytesRead = Math.min(buffer.length, offset + header.objectSize);
    options.onProgress?.({ framesParsed, bytesRead, totalBytes: buffer.length });
    const objectEnd = offset + header.objectSize;
    const nextOffset = findObjectOffset(buffer, objectEnd);
    if (nextOffset === undefined) { offset = objectEnd; break; }
    offset = nextOffset;
  }
  const tail = containerTail.take();
  if (!budget.cancelled && tail.some((byte) => byte !== 0)) {
    report('BLF_INNER_OBJECT_TRUNCATED', 'error', 'The final LogContainer ends with an incomplete BLF object.', undefined, { remainingBytes: tail.length });
  }
  if (!budget.cancelled && offset < buffer.length && buffer.subarray(offset).some((byte) => byte !== 0)) {
    report('BLF_TRAILING_BYTES', 'warning', 'Non-padding bytes remain after the last complete BLF object.', offset);
  }
  flushFrames();
  return summary(buffer.length, bytesRead, framesParsed, diagnosticCount, budget.cancelled, timeReference);
}

export async function parseBlfFile(filePath: string, options: BlfParseOptions): Promise<BlfParseSummary> {
  if (options.signal?.aborted) return summary(0, 0, 0, 0, true);
  const buffer = await fs.readFile(filePath);
  return parseBlfBuffer(buffer, options);
}

/** A LogContainer's objects, expanded: undefined for a compression method SigMixa cannot read. */
export function containerContents(method: number, compressed: Buffer, budget: ReadBudget): Buffer | undefined {
  if (method === 0) return compressed;
  // A container is expanded whole: never beyond what one piece may take, whatever its data claims.
  if (method === 2) return zlib.inflateSync(compressed, { maxOutputLength: budget.limits.pieceBytes });
  return undefined;
}

/**
 * The bytes a LogContainer leaves for the next one (an object that continues there), gathered with the containers after
 * it until the object is whole, and then read with them: so an object spanning many containers costs its size once. An
 * object larger than one piece may be is reported, and its bytes are let go.
 */
export class ContainerTail {
  private readonly gather = new ByteGather();
  /** The size of the object the gathered bytes start (16 while its header is not whole). */
  private need = 0;
  /** Bytes of an object too large to read that are still to come, to be skipped. */
  private skip = 0;
  constructor(private readonly budget: ReadBudget) {}
  get length(): number { return this.gather.length; }
  /** Starts again with `rest`, what reading the joined bytes left. */
  keep(rest: Buffer): void { const header = rest.length >= 16 ? readBaseObjectHeader(rest, 0) : undefined; this.need = header ? header.objectSize : 16; this.gather.keep(rest, this.need); }
  /** Adds a container's contents: the bytes to read now (what was left, followed by them), or undefined to wait for more. */
  add(contents: Buffer, report: BlfReport): Buffer | undefined {
    if (this.skip) {
      if (contents.length <= this.skip) { this.skip -= contents.length; return undefined; }
      contents = contents.subarray(this.skip); this.skip = 0;
    }
    // An object larger than a piece is let go before its bytes are joined; what follows it is read as usual.
    if (this.gather.length > 0 && !this.budget.fitsPiece(this.need)) {
      report('BLF_INNER_OBJECT_TRUNCATED', 'error', 'An object inside the LogContainers is larger than SigMixa reads; its bytes were skipped.', undefined, { remainingBytes: this.gather.length, objectSize: this.need });
      this.skip = this.need - this.gather.length; this.gather.keep(Buffer.alloc(0), 0); this.need = 0;
      return this.add(contents, report);
    }
    const joined = this.gather.add(contents);
    if (!joined && !this.budget.fitsPiece(this.gather.length)) {
      report('BLF_INNER_OBJECT_TRUNCATED', 'error', 'An object inside the LogContainers is larger than SigMixa reads; its bytes were skipped.', undefined, { remainingBytes: this.gather.length });
      this.gather.keep(Buffer.alloc(0), 0); this.need = 0;
    }
    return joined;
  }
  /** What is left, joined (at the end). */
  take(): Buffer { return this.gather.take(); }
  /** Bytes of an object too large to read still to be skipped in the containers that follow (see `skipNext`). */
  get skipping(): number { return this.skip; }
  /** Skips the next `bytes` bytes of the containers to come: the rest of a too-large object a reader before this one found. */
  skipNext(bytes: number): void { this.skip = bytes; }
}

export type BlfReport = (code: string, severity: Diagnostic['severity'], message: string, offset?: number, details?: Diagnostic['details']) => void;

function parseObjects(
  buffer: Buffer,
  startTimestamp: number,
  options: BlfParseOptions,
  report: BlfReport,
  append: (frame: Omit<CanFrame, 'id' | 'sourceId'>) => void
): Buffer {
  return parseBlfObjects(buffer, startTimestamp, options.signal, report, append).rest;
}

/**
 * Reads the objects in `buffer` (the expanded contents of a LogContainer, after what the one before left). `rest`: the
 * bytes of an object that continues in the next container; `stopped` when an invalid object ended the container.
 */
export function parseBlfObjects(
  buffer: Buffer,
  startTimestamp: number,
  signal: AbortSignal | undefined,
  report: BlfReport,
  append: (frame: Omit<CanFrame, 'id' | 'sourceId'>) => void
): { readonly rest: Buffer; readonly stopped: boolean } {
  let offset = 0;
  while (!signal?.aborted) {
    if (offset + 16 > buffer.length) return { rest: buffer.subarray(offset), stopped: false };
    const objectOffset = findObjectOffset(buffer, offset);
    if (objectOffset === undefined) {
      // The rest of a stopped container is let go, as below: the next container is read from its own start.
      if (buffer.length - offset > 7) { report('BLF_INNER_OBJECT_HEADER', 'error', 'An object inside a LogContainer is invalid; this container was stopped.', offset); return { rest: Buffer.alloc(0), stopped: true }; }
      return { rest: buffer.subarray(offset), stopped: false };
    }
    offset = objectOffset;
    const base = readBaseObjectHeader(buffer, offset);
    if (!base) {
      report('BLF_INNER_OBJECT_HEADER', 'error', 'An object inside a LogContainer is invalid; this container was stopped.', offset);
      return { rest: Buffer.alloc(0), stopped: true };
    }
    if (offset + base.objectSize > buffer.length) {
      return { rest: buffer.subarray(offset), stopped: false };
    }
    const header = readObjectHeader(buffer, offset);
    if (!header) {
      report('BLF_INNER_OBJECT_HEADER', 'error', 'An object inside a LogContainer has an unsupported timed header and was skipped.', offset, { objectType: base.objectType });
      offset += base.objectSize;
      continue;
    }
    const frame = header.objectType === CAN_MESSAGE || header.objectType === CAN_MESSAGE_2
      ? classicFrame(buffer, header, startTimestamp)
      : header.objectType === CAN_FD_MESSAGE
        ? fdFrame(buffer, header, startTimestamp)
        : header.objectType === CAN_FD_MESSAGE_64
          ? fd64Frame(buffer, header, startTimestamp)
          : undefined;
    if (frame === null) report('BLF_MESSAGE_TRUNCATED', 'warning', `BLF CAN object ${header.objectType} is shorter than its public layout and was skipped.`, offset, { objectType: header.objectType });
    else if (frame) append(frame);
    else if (BUS_EVENT_OBJECTS.has(header.objectType)) {
      const event = busEvent(buffer, header, startTimestamp);
      if (event) report(BUS_EVENT_CODE, 'info', BUS_EVENT_LABELS[event.kind], offset, event as unknown as Record<string, string | number | boolean>);
      else report('BLF_MESSAGE_TRUNCATED', 'warning', `BLF CAN object ${header.objectType} is shorter than its public layout and was skipped.`, offset, { objectType: header.objectType });
    }
    else if (!DESCRIPTIVE_OBJECTS.has(header.objectType)) report('BLF_OBJECT_UNSUPPORTED', 'warning', `BLF object type ${header.objectType} was not imported.`, offset, { objectType: header.objectType });
    offset += header.objectSize;
  }
  return { rest: buffer.subarray(offset), stopped: false };
}

const BUS_EVENT_OBJECTS: ReadonlySet<number> = new Set([CAN_ERROR, CAN_OVERLOAD, CAN_DRIVER_ERROR, CAN_ERROR_EXT, CAN_DRIVER_ERROR_EXT, CAN_FD_ERROR_64]);

/** The bus event a BLF object records (layouts as the Vector BLF library documents them); undefined when the object is too short. */
function busEvent(buffer: Buffer, header: ObjectHeader, startTimestamp: number): BusEvent | undefined {
  const p = header.offset + header.headerSize; const size = header.offset + header.objectSize - p;
  const timestamp = startTimestamp + timestampSeconds(header.timestamp, header.flags);
  const coreFields = (flags: number, codeExt: number, position: number) => ({
    ...(flags & CORE_CODE_VALID && CAN_CORE_ERROR_TYPES[(codeExt >> 6) & 0x3f] ? { errorType: CAN_CORE_ERROR_TYPES[(codeExt >> 6) & 0x3f] } : {}),
    ...(flags & CORE_POSITION_VALID ? { position } : {}),
  });
  switch (header.objectType) {
    // CanErrorFrame / CanOverloadFrame: <H channel, H length / reserved, L reserved>.
    case CAN_ERROR: case CAN_OVERLOAD:
      return size < 2 ? undefined : { timestamp, channel: buffer.readUInt16LE(p), kind: header.objectType === CAN_ERROR ? 'errorFrame' : 'overloadFrame' };
    // CanDriverError(Ext): <H channel, B TX errors, B RX errors, L error code, …>: the counters give the state.
    case CAN_DRIVER_ERROR: case CAN_DRIVER_ERROR_EXT: {
      if (size < 4) return undefined;
      const tec = buffer.readUInt8(p + 2); const rec = buffer.readUInt8(p + 3);
      return { timestamp, channel: buffer.readUInt16LE(p), kind: stateFromCounters(tec, rec), tec, rec };
    }
    // CanErrorFrameExt: <H channel, H length, L flags, B ecc, B position, B dlc, x, L frame length ns, L id, H flagsExt, …>.
    case CAN_ERROR_EXT: {
      if (size < 22) return undefined;
      const flags = buffer.readUInt32LE(p + 4); const flagsExt = buffer.readUInt16LE(p + 20); const id = buffer.readUInt32LE(p + 16);
      return { timestamp, channel: buffer.readUInt16LE(p), kind: 'errorFrame', ...(flags & CORE_CODE_VALID ? { ...decodeCanId(id), direction: flagsExt & 0x20 ? 'Rx' : 'Tx' } : {}), ...coreFields(flags, flagsExt, buffer.readUInt8(p + 9)) };
    }
    // CanFdErrorFrame64: <B channel, B dlc, B valid bytes, B ecc, H flags, H errorCodeExt, H extFlags, B, B, L id, …, H errorPosition at 40>.
    case CAN_FD_ERROR_64: {
      if (size < 16) return undefined;
      const flags = buffer.readUInt16LE(p + 4); const codeExt = buffer.readUInt16LE(p + 6); const extFlags = buffer.readUInt16LE(p + 8);
      const position = size >= 42 ? buffer.readUInt16LE(p + 40) : undefined;
      return {
        timestamp, channel: buffer.readUInt8(p), kind: 'errorFrame',
        ...(flags & CORE_CODE_VALID ? { ...decodeCanId(buffer.readUInt32LE(p + 12)), direction: codeExt & 0x20 ? 'Rx' : 'Tx', phase: extFlags & 0x1f ? 'Data' : 'Arbitration' } : {}),
        ...coreFields(position === undefined ? flags & ~CORE_POSITION_VALID : flags, codeExt, position ?? 0),
      };
    }
    default: return undefined;
  }
}

function classicFrame(buffer: Buffer, header: ObjectHeader, startTimestamp: number): Omit<CanFrame, 'id' | 'sourceId'> | null {
  const p = header.offset + header.headerSize;
  if (p + 16 > header.offset + header.objectSize) return null;
  const dlcCode = buffer.readUInt8(p + 3);
  const id = decodeCanId(buffer.readUInt32LE(p + 4));
  // A remote frame keeps its DLC but carries no data, as an ASC "r" row.
  const dataLength = buffer.readUInt8(p + 2) & REMOTE_FLAG ? 0 : Math.min(dlcCode, 8);
  return frame(header, startTimestamp, id, buffer.readUInt16LE(p), buffer.readUInt8(p + 2) & TX_FLAG ? 'Tx' : 'Rx', dlcCode, buffer.subarray(p + 8, p + 8 + dataLength));
}

function fdFrame(buffer: Buffer, header: ObjectHeader, startTimestamp: number): Omit<CanFrame, 'id' | 'sourceId'> | null {
  const p = header.offset + header.headerSize;
  if (p + 84 > header.offset + header.objectSize) return null;
  const dlcCode = buffer.readUInt8(p + 3);
  const validDataBytes = Math.min(buffer.readUInt8(p + 14), 64);
  return frame(header, startTimestamp, decodeCanId(buffer.readUInt32LE(p + 4)), buffer.readUInt16LE(p), buffer.readUInt8(p + 2) & TX_FLAG ? 'Tx' : 'Rx', dlcCode, buffer.subarray(p + 20, p + 20 + validDataBytes));
}

// Public CAN_FD_MESSAGE_64 layout: <BBBBLLLLLLLHBBL>, followed by payload.
function fd64Frame(buffer: Buffer, header: ObjectHeader, startTimestamp: number): Omit<CanFrame, 'id' | 'sourceId'> | null {
  const p = header.offset + header.headerSize;
  if (p + 40 > header.offset + header.objectSize) return null;
  const dlcCode = buffer.readUInt8(p + 1);
  const validDataBytes = Math.min(buffer.readUInt8(p + 2), 64);
  const extDataOffset = buffer.readUInt8(p + 35);
  const dataBoundary = header.offset + (extDataOffset || header.objectSize);
  const availableBytes = Math.max(0, Math.min(header.offset + header.objectSize, dataBoundary) - (p + 40));
  const dataLength = Math.min(validDataBytes, availableBytes);
  const data = Buffer.alloc(validDataBytes);
  buffer.copy(data, 0, p + 40, p + 40 + dataLength);
  return frame(header, startTimestamp, decodeCanId(buffer.readUInt32LE(p + 4)), buffer.readUInt8(p), buffer.readUInt8(p + 34) & TX_FLAG ? 'Tx' : 'Rx', dlcCode, data);
}

function frame(header: ObjectHeader, startTimestamp: number, id: { canId: number; extended: boolean }, channel: number, direction: 'Rx' | 'Tx', dlcCode: number, bytes: Uint8Array): Omit<CanFrame, 'id' | 'sourceId'> {
  const data = Uint8Array.from(bytes);
  return { timestamp: startTimestamp + timestampSeconds(header.timestamp, header.flags), ...id, direction, channel, dlcCode: Math.min(dlcCode, 15), dataLength: data.length, data };
}

export function readBaseObjectHeader(buffer: Buffer, offset: number): BaseObjectHeader | undefined {
  if (offset + 16 > buffer.length || buffer.toString('ascii', offset, offset + 4) !== 'LOBJ') return undefined;
  const headerSize = buffer.readUInt16LE(offset + 4);
  const objectSize = buffer.readUInt32LE(offset + 8);
  const objectType = buffer.readUInt32LE(offset + 12);
  if (headerSize < 16 || objectSize < headerSize) return undefined;
  return { offset, headerSize, objectSize, objectType };
}

function readObjectHeader(buffer: Buffer, offset: number): ObjectHeader | undefined {
  const base = readBaseObjectHeader(buffer, offset);
  if (!base) return undefined;
  const version = buffer.readUInt16LE(offset + 6);
  const minimum = version === 1 ? 32 : version === 2 ? 40 : Number.MAX_SAFE_INTEGER;
  if (base.headerSize < minimum) return undefined;
  const flags = buffer.readUInt32LE(offset + 16);
  const timestamp = buffer.readBigUInt64LE(offset + 24);
  return { ...base, flags, timestamp };
}

function timestampSeconds(value: bigint, flags: number): number {
  if (flags & TEN_MICROSECONDS) return Number(value) * 1e-5;
  if (flags & NANOSECONDS) return Number(value) * 1e-9;
  return Number(value) * 1e-9;
}

function decodeCanId(raw: number): { canId: number; extended: boolean } {
  return { canId: raw & 0x1fffffff, extended: (raw & EXTENDED_ID) !== 0 };
}

export function findObjectOffset(buffer: Buffer, offset: number): number | undefined {
  const found = buffer.indexOf('LOBJ', offset, 'ascii');
  return found >= offset && found < Math.min(buffer.length, offset + 8) ? found : undefined;
}

export function fileStartTimestamp(buffer: Buffer): number {
  if (buffer.length < 72 || buffer.readUInt32LE(4) < 72) return 0;
  const year = buffer.readUInt16LE(40); const month = buffer.readUInt16LE(42); const day = buffer.readUInt16LE(46);
  const hour = buffer.readUInt16LE(48); const minute = buffer.readUInt16LE(50); const second = buffer.readUInt16LE(52); const milliseconds = buffer.readUInt16LE(54);
  if (!year || month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59 || milliseconds > 999) return 0;
  const value = Date.UTC(year, month - 1, day, hour, minute, second, milliseconds) / 1000;
  return Number.isFinite(value) ? value : 0;
}

function summary(totalBytes: number, bytesRead: number, framesParsed: number, diagnostics: number, cancelled: boolean, timeReference?: TimeReference): BlfParseSummary {
  return { totalBytes, bytesRead, linesRead: 0, framesParsed, diagnostics, cancelled, ...(timeReference ? { timeReference } : {}) };
}

import { closeSync, fstatSync, openSync, readSync, rmSync, writeSync } from 'fs';
import { mkdtemp, rm, statfs } from 'fs/promises';
import os from 'os';
import path from 'path';
import { ReadBudget } from '../readBudget';

/**
 * CANedge compressed logs (.MFC): an MF4 file compressed with heatshrink, behind a 28-byte header and before a 4-byte
 * footer. The file is expanded to a temporary MF4 file, which is then read as any other MF4 log.
 *
 * Header (big-endian): "Generic File" (12 bytes ASCII), 4 bytes (00 00 22 01 in the files seen), the device ID (u32),
 * the lookahead as log2 (u32, 4 in the files seen) and the window size in bytes (u32: 256, 512, 1024...).
 * Footer: 4 bytes (probably a CRC-32; what it covers is not known, so it is not checked).
 *
 * heatshrink: bits MSB first. A flag bit 1 is followed by a literal byte; 0 by a back reference of `index` (window bits)
 * and `count` (lookahead bits), which copies count + 1 bytes from index + 1 bytes back. Before the start of the output
 * the window holds zeros. The stream ends where the input ends (a partial tag there is padding).
 *
 * Encrypted CANedge logs (.MFE) are not read.
 *
 * A small crafted file can expand to far more than any CANedge log (back references of zeros), enough to fill the disk.
 * So the expansion stops and asks (`confirm`) when the output grows past `ratioLimit` times the file's size, and when the
 * disk's free space falls under `minFreeBytes`; without `confirm` it stops there.
 */

export const MFC_MAGIC = 'Generic File';
export const MFC_HEADER_BYTES = 28;
export const MFC_FOOTER_BYTES = 4;

export function isMfcFileName(name: string): boolean { return /\.mfc$/i.test(name); }
export function isMfeFileName(name: string): boolean { return /\.mfe$/i.test(name); }

export interface MfcHeader {
  readonly deviceId: number;
  readonly windowBits: number;
  readonly lookaheadBits: number;
}

/** The header of a .MFC file; throws, with a reason for the user, when it is not one this reader expands. */
export function readMfcHeader(bytes: Uint8Array): MfcHeader {
  if (bytes.length < MFC_HEADER_BYTES || Buffer.from(bytes.buffer, bytes.byteOffset, MFC_MAGIC.length).toString('latin1') !== MFC_MAGIC) {
    throw new Error('Not a CANedge compressed log (.MFC): the file does not start with the "Generic File" header.');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, MFC_HEADER_BYTES);
  const deviceId = view.getUint32(16); const lookahead = view.getUint32(20); const window = view.getUint32(24);
  // The window is given in bytes, a power of two from 16 to 32 KiB (heatshrink's window_sz2 of 4 to 15).
  const windowBits = Math.log2(window);
  if (!Number.isInteger(windowBits) || windowBits < 4 || windowBits > 15) throw new Error(`Unsupported CANedge compressed log (.MFC): window size ${window} in the header.`);
  // The lookahead is given as log2 (heatshrink's lookahead_sz2), at least 3 and less than the window's.
  if (lookahead < 3 || lookahead >= windowBits) throw new Error(`Unsupported CANedge compressed log (.MFC): lookahead ${lookahead} in the header.`);
  return { deviceId, windowBits, lookaheadBits: lookahead };
}

/**
 * Expands heatshrink data a piece at a time. `push` takes the next input bytes and calls `write` with expanded bytes
 * (a view into the decoder's buffer, valid only during the call); `finish` ends the stream.
 */
export class HeatshrinkDecoder {
  private readonly history: number;
  private readonly buffer: Buffer;
  /** Where the next output byte goes; bytes before `history` are the window kept from earlier output. */
  private out: number;
  /** Input bytes not yet decoded (with zeros after them, so three bytes can always be read), and the bit to start at. */
  private input = Buffer.alloc(0);
  private inputBytes = 0;
  private bit = 0;
  private finished = false;

  constructor(readonly windowBits: number, readonly lookaheadBits: number, private readonly write: (bytes: Buffer) => void, outputBytes = 4 << 20) {
    if (!Number.isInteger(windowBits) || windowBits < 4 || windowBits > 15 || !Number.isInteger(lookaheadBits) || lookaheadBits < 3 || lookaheadBits >= windowBits) throw new Error('Invalid heatshrink parameters.');
    this.history = 1 << windowBits;
    // Room for at least one longest copy past the flush point.
    this.buffer = Buffer.alloc(this.history + Math.max(outputBytes, 2 << lookaheadBits));
    this.out = this.history;
  }

  push(chunk: Uint8Array): void {
    if (this.finished) throw new Error('The heatshrink stream has ended.');
    // Bytes left over from the last piece (a tag that runs on) go first.
    const kept = this.inputBytes - (this.bit >>> 3);
    const needed = kept + chunk.length + 4;
    if (this.input.length < needed) {
      const next = Buffer.alloc(Math.max(needed, this.input.length * 2));
      this.input.copy(next, 0, this.bit >>> 3, this.inputBytes);
      this.input = next;
    } else this.input.copyWithin(0, this.bit >>> 3, this.inputBytes);
    this.input.set(chunk, kept);
    this.input.fill(0, kept + chunk.length, kept + chunk.length + 4);
    this.inputBytes = kept + chunk.length;
    this.bit &= 7;
    this.decode(false);
  }

  finish(): void {
    if (this.finished) return;
    this.decode(true);
    this.flush();
    this.finished = true;
  }

  private decode(last: boolean): void {
    const input = this.input; const buffer = this.buffer;
    const W = this.windowBits; const L = this.lookaheadBits;
    const literalShift = 24 - 9; // bits of the flag and the literal, read from three bytes
    const windowMask = (1 << W) - 1; const countMask = (1 << L) - 1;
    const endBits = this.inputBytes * 8;
    // Tags that start before `safe` are wholly in the input; past it, only on the last piece and checked one by one.
    const longest = 1 + W + L;
    const safe = endBits - longest;
    const flushAt = buffer.length - (1 << L);
    let bit = this.bit; let out = this.out;
    for (;;) {
      if (bit > safe) {
        if (!last) break;
        // The last tags: each must fit in what is left, otherwise the rest is padding.
        if (bit + 1 > endBits) break;
        const flag = (input[bit >>> 3] >>> (7 - (bit & 7))) & 1;
        if (flag ? bit + 9 > endBits : bit + longest > endBits) break;
      }
      if (out > flushAt) { this.out = out; this.flush(); out = this.out; }
      let at = bit >>> 3; let shift = bit & 7;
      let word = (input[at] << 16) | (input[at + 1] << 8) | input[at + 2];
      if ((word << shift) & 0x800000) {
        buffer[out++] = (word >>> (literalShift - shift)) & 0xff;
        bit += 9;
        continue;
      }
      bit += 1;
      at = bit >>> 3; shift = bit & 7;
      word = (input[at] << 16) | (input[at + 1] << 8) | input[at + 2];
      const index = (word >>> (24 - W - shift)) & windowMask;
      bit += W;
      at = bit >>> 3; shift = bit & 7;
      word = (input[at] << 16) | (input[at + 1] << 8) | input[at + 2];
      const count = ((word >>> (24 - L - shift)) & countMask) + 1;
      bit += L;
      let from = out - index - 1;
      const end = out + count;
      while (out < end) buffer[out++] = buffer[from++];
    }
    this.bit = bit; this.out = out;
  }

  /** Hands on the output since the last flush and keeps the window's worth of it for back references. */
  private flush(): void {
    const start = this.history;
    if (this.out > start) this.write(this.buffer.subarray(start, this.out));
    this.buffer.copyWithin(0, this.out - this.history, this.out);
    this.out = this.history;
  }
}

/** Expands bytes of heatshrink data whole (for tests and small files). */
export function expandHeatshrink(data: Uint8Array, windowBits: number, lookaheadBits: number): Buffer {
  const parts: Buffer[] = [];
  const decoder = new HeatshrinkDecoder(windowBits, lookaheadBits, (bytes) => parts.push(Buffer.from(bytes)));
  decoder.push(data); decoder.finish();
  return Buffer.concat(parts);
}

/** A CANedge log expands to a few times its size; past this many times it is asked whether to go on. */
export const MFC_RATIO_LIMIT = 50;
/** Under this much free disk space it is asked whether to go on. */
export const MFC_MIN_FREE_BYTES = 1024 ** 3;
/** The free space is looked at again after this many more bytes are written. */
export const MFC_DISK_CHECK_BYTES = 64 << 20;

/** Why the expansion stopped to ask: the output passed `ratioLimit` times the file's size, or the disk is nearly full. */
export interface MfcExpandCheck {
  readonly reason: 'ratio' | 'disk';
  readonly bytesRead: number;
  readonly totalBytes: number;
  readonly bytesWritten: number;
  /** For 'disk': the free space left. */
  readonly freeBytes?: number;
}

export interface MfcExpandOptions {
  readonly signal?: AbortSignal;
  /** Input bytes per read (made smaller when the header allows a high ratio, so the checks come often enough). */
  readonly pieceBytes?: number;
  onProgress?(progress: { readonly bytesRead: number; readonly totalBytes: number }): void;
  /** Asked whether to go on (true) or cancel (false); without it the expansion is cancelled at the first check that fails. */
  confirm?(check: MfcExpandCheck): Promise<boolean>;
  /** Default MFC_RATIO_LIMIT. Asked once per file. */
  readonly ratioLimit?: number;
  /** Default MFC_MIN_FREE_BYTES. */
  readonly minFreeBytes?: number;
  /** Default MFC_DISK_CHECK_BYTES. */
  readonly diskCheckBytes?: number;
  /** The free bytes on the disk that holds `folder`; undefined when not known (the disk check is then skipped). */
  freeSpace?(folder: string): Promise<number | undefined>;
}

async function freeSpaceOf(folder: string): Promise<number | undefined> {
  try { const stats = await statfs(folder); return stats.bavail * stats.bsize; } catch { return undefined; }
}

export interface MfcExpandResult {
  readonly header: MfcHeader;
  readonly bytesRead: number;
  readonly bytesWritten: number;
  readonly cancelled: boolean;
}

/**
 * Expands a .MFC file to `target` (an MF4 file), a piece at a time, letting other work run now and then.
 * Throws when the file is not a CANedge compressed log or does not expand to an MF4 file.
 */
export async function expandMfcFile(source: string, target: string, options: MfcExpandOptions = {}): Promise<MfcExpandResult> {
  const budget = new ReadBudget(options.signal);
  const ratioLimit = options.ratioLimit ?? MFC_RATIO_LIMIT;
  const minFreeBytes = options.minFreeBytes ?? MFC_MIN_FREE_BYTES;
  const diskCheckBytes = options.diskCheckBytes ?? MFC_DISK_CHECK_BYTES;
  const freeSpace = options.freeSpace ?? freeSpaceOf;
  const confirm = options.confirm ?? (async () => false);
  const input = openSync(source, 'r');
  let output: number | undefined;
  try {
    const totalBytes = fstatSync(input).size;
    const headerBytes = Buffer.alloc(MFC_HEADER_BYTES);
    if (readSync(input, headerBytes, 0, MFC_HEADER_BYTES, 0) < MFC_HEADER_BYTES || totalBytes < MFC_HEADER_BYTES + MFC_FOOTER_BYTES) throw new Error('Not a CANedge compressed log (.MFC): the file is shorter than its header.');
    const header = readMfcHeader(headerBytes);
    // One input byte expands to at most this many bytes (a back reference of the longest count per tag's bits).
    const maxRatio = Math.ceil((2 ** header.lookaheadBits) * 8 / (1 + header.windowBits + header.lookaheadBits));
    const pieceBytes = Math.min(options.pieceBytes ?? 1 << 20, Math.max(4096, Math.floor(diskCheckBytes / maxRatio)));
    output = openSync(target, 'w');
    const fd = output;
    let bytesWritten = 0;
    const decoder = new HeatshrinkDecoder(header.windowBits, header.lookaheadBits, (bytes) => {
      if (bytesWritten === 0) checkMf4Start(bytes);
      let done = 0; while (done < bytes.length) done += writeSync(fd, bytes, done, bytes.length - done);
      bytesWritten += bytes.length;
    });
    const end = totalBytes - MFC_FOOTER_BYTES;
    const piece = Buffer.alloc(pieceBytes);
    let position = MFC_HEADER_BYTES;
    // The checks, before the first write and after each piece: false to cancel.
    const folder = path.dirname(target);
    let ratioAllowed = false;
    let diskCheckedAt = -Infinity;
    let diskAllowedAt: number | undefined; // the free space when going on was last allowed
    const ask = async (check: MfcExpandCheck) => await confirm(check) && !options.signal?.aborted;
    const guard = async (): Promise<boolean> => {
      if (!ratioAllowed && bytesWritten > ratioLimit * totalBytes) {
        if (!await ask({ reason: 'ratio', bytesRead: position, totalBytes, bytesWritten })) return false;
        ratioAllowed = true;
      }
      if (bytesWritten - diskCheckedAt >= diskCheckBytes) {
        diskCheckedAt = bytesWritten;
        const freeBytes = await freeSpace(folder);
        // Once allowed, asked again only after the free space drops by another half of the limit.
        if (freeBytes !== undefined && freeBytes < minFreeBytes && (diskAllowedAt === undefined || freeBytes < diskAllowedAt - minFreeBytes / 2)) {
          if (!await ask({ reason: 'disk', bytesRead: position, totalBytes, bytesWritten, freeBytes })) return false;
          diskAllowedAt = freeBytes;
        }
      }
      return true;
    };
    const cancelled = () => ({ header, bytesRead: position, bytesWritten, cancelled: true });
    if (!await guard()) return cancelled();
    while (position < end) {
      if (!await budget.pause()) return cancelled();
      const read = readSync(input, piece, 0, Math.min(pieceBytes, end - position), position);
      if (read <= 0) throw new Error('The CANedge compressed log (.MFC) ended while it was read.');
      decoder.push(piece.subarray(0, read));
      position += read;
      options.onProgress?.({ bytesRead: position, totalBytes });
      if (!await guard()) return cancelled();
    }
    decoder.finish();
    if (bytesWritten === 0) throw new Error('The CANedge compressed log (.MFC) holds no data.');
    if (bytesWritten < 64) throw new Error('The CANedge compressed log (.MFC) expands to less than an MF4 header.');
    return { header, bytesRead: totalBytes, bytesWritten, cancelled: false };
  } finally {
    closeSync(input);
    if (output !== undefined) closeSync(output);
  }
}

function checkMf4Start(bytes: Buffer): void {
  const start = bytes.subarray(0, 8).toString('latin1');
  if (!start.startsWith('MDF') && !start.startsWith('UnFinMF')) throw new Error('The CANedge compressed log (.MFC) does not expand to an MF4 file.');
}

/** An expanded copy of a .MFC file, removed with `remove` (or when the extension ends: `removeExpandedMfcFiles`). */
export interface ExpandedMfc {
  readonly filePath: string;
  readonly bytesWritten: number;
  remove(): Promise<void>;
}

const expandedFolders = new Set<string>();

/**
 * Expands a .MFC file into a new folder under the system's temporary folder (`sigmixa-mfc-…/<name>.mf4`).
 * Undefined when cancelled; on cancel or error nothing is left behind.
 */
export async function expandMfcToTemp(source: string, options: MfcExpandOptions = {}): Promise<ExpandedMfc | undefined> {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'sigmixa-mfc-'));
  expandedFolders.add(folder);
  // Kept in the list until the copy is really gone, so the end of the extension still removes one half-removed or not removable now.
  const remove = async () => { try { await rm(folder, { recursive: true, force: true }); expandedFolders.delete(folder); } catch { /* tried again when the extension ends */ } };
  const filePath = path.join(folder, `${path.basename(source).replace(/\.mfc$/i, '')}.mf4`);
  try {
    const result = await expandMfcFile(source, filePath, options);
    if (result.cancelled) { await remove(); return undefined; }
    return { filePath, bytesWritten: result.bytesWritten, remove };
  } catch (error) { await remove(); throw error; }
}

/** Removes every expanded copy still there (when the extension ends). */
export function removeExpandedMfcFiles(): void {
  for (const folder of expandedFolders) { try { rmSync(folder, { recursive: true, force: true }); } catch { /* left for the system */ } }
  expandedFolders.clear();
}

/**
 * A heatshrink encoder for tests (greedy, with a short hash chain): bits MSB first; flag 1 + 8-bit literal, or flag 0 +
 * index (window bits, distance - 1) + count (lookahead bits, length - 1). The window starts as zeros, so a reference may
 * reach before the start; this encoder never makes one.
 */
export function encodeHeatshrink(data: Uint8Array, windowBits: number, lookaheadBits: number): Buffer {
  const out = new BitWriter();
  const window = 1 << windowBits; const longest = 1 << lookaheadBits;
  const heads = new Int32Array(1 << 16).fill(-1); const chain = new Int32Array(data.length).fill(-1);
  const hash = (at: number) => ((data[at] << 8) ^ (data[at + 1] << 4) ^ data[at + 2]) & 0xffff;
  const insert = (at: number) => { if (at + 2 < data.length) { const key = hash(at); chain[at] = heads[key]; heads[key] = at; } };
  let at = 0;
  while (at < data.length) {
    let bestLength = 0; let bestDistance = 0;
    if (at + 2 < data.length) {
      for (let candidate = heads[hash(at)], tries = 0; candidate >= 0 && at - candidate <= window && tries < 32; candidate = chain[candidate], tries++) {
        let length = 0; const limit = Math.min(longest, data.length - at);
        while (length < limit && data[candidate + length] === data[at + length]) length++;
        if (length > bestLength) { bestLength = length; bestDistance = at - candidate; if (length === limit) break; }
      }
    }
    if (bestLength >= 2) {
      out.write(0, 1); out.write(bestDistance - 1, windowBits); out.write(bestLength - 1, lookaheadBits);
      for (let index = 0; index < bestLength; index++) insert(at + index);
      at += bestLength;
    } else { out.write(1, 1); out.write(data[at], 8); insert(at); at++; }
  }
  return out.finish();
}

/** Writes bits MSB first. */
export class BitWriter {
  private bytes: number[] = [];
  private current = 0;
  private used = 0;
  write(value: number, bits: number): void {
    for (let bit = bits - 1; bit >= 0; bit--) {
      this.current = (this.current << 1) | ((value >>> bit) & 1);
      if (++this.used === 8) { this.bytes.push(this.current); this.current = 0; this.used = 0; }
    }
  }
  /** The bytes written, the last one padded with zero bits. */
  finish(): Buffer { return Buffer.from(this.used ? [...this.bytes, this.current << (8 - this.used)] : this.bytes); }
}

/** A .MFC file: the 28-byte header, the heatshrink stream and a 4-byte footer (zeros here; it is not checked). */
export function mfcFile(stream: Uint8Array, options: { readonly deviceId?: number; readonly lookahead?: number; readonly window?: number } = {}): Buffer {
  const header = Buffer.alloc(28);
  header.write('Generic File', 0, 'latin1');
  header.set([0x00, 0x00, 0x22, 0x01], 12);
  header.writeUInt32BE(options.deviceId ?? 0x2f6913db, 16);
  header.writeUInt32BE(options.lookahead ?? 4, 20);
  header.writeUInt32BE(options.window ?? 1024, 24);
  return Buffer.concat([header, stream, Buffer.alloc(4)]);
}

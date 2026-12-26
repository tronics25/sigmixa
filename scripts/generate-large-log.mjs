// Writes a large BLF log to look at how SigMixa behaves while a log loads: the basic sample, repeated end to end, with the
// vehicle's path (CAN ID 0x184) growing from round to round. An existing file is not replaced. Keep the log out of git.
//   node scripts/generate-large-log.mjs <output.blf> [frames, default 10000000]
import { closeSync, openSync, readFileSync, writeSync } from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const [target, wanted = '10000000'] = process.argv.slice(2); const total = Number(wanted);
if (!target || !/\.blf$/i.test(target) || !Number.isInteger(total) || total < 1) { console.error('Usage: node scripts/generate-large-log.mjs <output.blf> [frames]'); process.exit(1); }
const objects = []; const times = []; const positions = [];
for (const line of readFileSync(new URL('../sample/basic/sigmixa-basic.asc', import.meta.url), 'utf8').split(/\r?\n/)) {
  const fields = line.trim().split(/\s+/); if (!fields[0] || !Number.isFinite(Number(fields[0]))) continue;
  const isFd = fields[1] === 'CANFD'; const parsed = isFd ? parseFd(fields) : parseClassic(fields); if (!parsed) continue;
  const { channel, direction, canId, extended, dlc, data } = parsed; const tx = direction === 'Tx'; const time = timestamp(fields[0]);
  const dataAt = 32 + (!isFd ? 8 : data.length === 64 ? 40 : 20);
  if (canId === 0x184 && !extended && data.length >= 10) positions.push({ index: objects.length, at: dataAt + 4, xyz: [0, 2, 4].map((offset) => Buffer.from(data).readInt16LE(4 + offset)) });
  objects.push(!isFd ? object(1, classic(channel, tx, canId, extended, data), time) : data.length === 64 ? object(101, fd64(channel, tx, canId, extended, dlc, data), time) : object(100, fd(channel, tx, canId, extended, dlc, data), time));
  times.push(time);
}
const period = times.at(-1) + 50_000_000n; const contents = Buffer.concat(objects); const starts = []; let start = 0;
for (const item of objects) { starts.push(start); start += item.length; }
const file = openSync(path.resolve(target), 'wx');
const header = Buffer.alloc(144); header.write('LOGG'); header.writeUInt32LE(header.length, 4); writeSync(file, header);
for (let written = 0, round = 0n; written < total; written += objects.length, round++) {
  const count = Math.min(objects.length, total - written); const used = contents.subarray(0, count < objects.length ? starts[count] : contents.length);
  for (let index = 0; index < count; index++) contents.writeBigUInt64LE(times[index] + round * period, starts[index] + 24);
  const size = 0.1 + 0.9 * Math.min(1, (written + count) / total);
  for (const { index, at, xyz } of positions) xyz.forEach((value, axis) => contents.writeInt16LE(Math.round(value * size), starts[index] + at + axis * 2));
  const compressed = zlib.deflateSync(used, { level: 1 }); const container = Buffer.alloc(16 + compressed.length);
  container.writeUInt16LE(2, 0); container.writeUInt32LE(used.length, 8); compressed.copy(container, 16); writeSync(file, containerObject(container));
}
closeSync(file);
console.log(`Wrote ${total.toLocaleString('en')} frames to ${path.resolve(target)}`);

function parseClassic(fields) {
  if (fields.length < 6 || fields[4] !== 'd') return undefined;
  const dataLength = Number(fields[5]);
  if (!Number.isInteger(dataLength) || fields.length < 6 + dataLength) return undefined;
  const id = parseCanId(fields[2]);
  if (!id) return undefined;
  return {
    channel: Number(fields[1]), canId: id.canId, extended: id.extended,
    direction: fields[3], data: fields.slice(6, 6 + dataLength).map(hexByte),
  };
}

function parseFd(fields) {
  if (fields.length < 10) return undefined;
  let lengthIndex = -1;
  for (let index = 5; index < fields.length; index++) {
    const candidate = Number(fields[index]);
    if (Number.isInteger(candidate) && candidate >= 0 && fields.length - index - 1 === candidate) {
      lengthIndex = index;
      break;
    }
  }
  if (lengthIndex < 1) return undefined;
  const id = parseCanId(fields[4]);
  if (!id) return undefined;
  return {
    channel: Number(fields[2]), canId: id.canId, extended: id.extended,
    direction: fields[3], dlc: Number.parseInt(fields[lengthIndex - 1], 16),
    data: fields.slice(lengthIndex + 1).map(hexByte),
  };
}

function parseCanId(text) {
  const extended = text.toLowerCase().endsWith('x') || text.replace(/x$/i, '').length > 3;
  const canId = Number.parseInt(text.replace(/x$/i, ''), 16);
  return Number.isInteger(canId) ? { canId, extended } : undefined;
}

function timestamp(text) { return BigInt(Math.round(Number(text) * 1_000_000_000)); }
function hexByte(text) { return Number.parseInt(text, 16); }
function align4(value) { return Math.ceil(value / 4) * 4; }
function encodedId(canId, extended) { return extended ? (canId | 0x80000000) >>> 0 : canId >>> 0; }

function object(type, payload, time) {
  const size = 32 + payload.length;
  const result = Buffer.alloc(align4(size));
  result.write('LOBJ'); result.writeUInt16LE(32, 4); result.writeUInt16LE(1, 6);
  result.writeUInt32LE(size, 8); result.writeUInt32LE(type, 12);
  result.writeUInt32LE(0x2, 16); result.writeBigUInt64LE(time, 24);
  payload.copy(result, 32);
  return result;
}

function containerObject(payload) {
  const size = 16 + payload.length;
  const result = Buffer.alloc(size + size % 4);
  result.write('LOBJ'); result.writeUInt16LE(16, 4); result.writeUInt16LE(1, 6);
  result.writeUInt32LE(size, 8); result.writeUInt32LE(10, 12);
  payload.copy(result, 16);
  return result;
}

function classic(channel, tx, canId, extended, data) {
  const payload = Buffer.alloc(16);
  payload.writeUInt16LE(channel, 0); payload.writeUInt8(tx ? 1 : 0, 2);
  payload.writeUInt8(data.length, 3); payload.writeUInt32LE(encodedId(canId, extended), 4);
  Buffer.from(data).copy(payload, 8);
  return payload;
}

function fd(channel, tx, canId, extended, dlc, data) {
  const payload = Buffer.alloc(84);
  payload.writeUInt16LE(channel, 0); payload.writeUInt8(tx ? 1 : 0, 2);
  payload.writeUInt8(dlc, 3); payload.writeUInt32LE(encodedId(canId, extended), 4);
  payload.writeUInt8(data.length, 14); Buffer.from(data).copy(payload, 20);
  return payload;
}

function fd64(channel, tx, canId, extended, dlc, data) {
  const payload = Buffer.alloc(40 + data.length);
  payload.writeUInt8(channel, 0); payload.writeUInt8(dlc, 1); payload.writeUInt8(data.length, 2);
  payload.writeUInt32LE(encodedId(canId, extended), 4); payload.writeUInt8(tx ? 1 : 0, 34);
  Buffer.from(data).copy(payload, 40);
  return payload;
}

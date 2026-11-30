import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { brakeFrame, extracted, persistFrame } from './sample-frames.mjs';
import { frameTiming, graph, logView, pinned, TRACE_COLUMNS } from './sample-views.mjs';

// A log with bus trouble, as ASC and BLF: the brake node `300` sends every 20 ms, the door module `3C0` every 100 ms,
// and the logger itself sends `7E0` every 100 ms. From 4 s a fault on the bus (a loose connector) destroys frames:
// error frames come faster and faster, the logger's transmit error counter climbs through Error Warning (96) and Error
// Passive (128) to Bus Off (above 255). While it is off the bus it logs nothing; it is back at 6.6 s (Error Active).
// The BLF also has an overload frame at 7.4 s (ASC has no row for one). Everything is synthetic.
const folder = path.resolve('sample/bus-errors');
mkdirSync(folder, { recursive: true });

const ERROR_TYPES = [['Stuff error', 2], ['Form error', 1], ['CRC error', 4], ['Bit error', 0]];
const events = [];
// Error frames: every 120 ms from 4.0 s, then every 40 ms; each raises the logger's transmit counter.
let tec = 0; let rec = 0;
const errorTimes = [];
for (let time = 4.012; time < 4.6; time += 0.12) errorTimes.push(time);
for (let time = 4.6; time < 5.31; time += 0.04) errorTimes.push(time);
let state = 'active';
errorTimes.forEach((time, index) => {
  // Off the bus, the logger sees no more errors.
  if (state === 'busoff') return;
  const [errorType, code] = ERROR_TYPES[index % ERROR_TYPES.length];
  const id = index % 3 === 0 ? 0x7e0 : index % 3 === 1 ? 0x300 : 0x3c0;
  tec += id === 0x7e0 ? 16 : 12; rec += 1;
  events.push({ time, kind: 'error', errorType, code, id, position: 10 + (index * 7) % 50, tx: id === 0x7e0 });
  const next = tec > 255 ? 'busoff' : tec >= 128 ? 'passive' : tec >= 96 ? 'warning' : 'active';
  if (next !== state) { state = next; events.push({ time: time + 0.0002, kind: 'state', state, tec: Math.min(tec, 256), rec }); }
});
const BUS_OFF_START = events.find((event) => event.kind === 'state' && event.state === 'busoff').time;
const BUS_OFF_END = 6.6;
events.push({ time: BUS_OFF_END, kind: 'state', state: 'active', tec: 0, rec: 0 });
events.push({ time: 7.4013, kind: 'overload' });

function le16(value) { const raw = Math.max(0, Math.min(0xffff, Math.round(value))); return [raw & 0xff, raw >> 8]; }
const frames = [];
const speedAt = (time) => 50 + 10 * Math.sin(time / 3);
for (let index = 0; index * 0.02 <= 10; index++) { const time = index * 0.02 + 0.003; frames.push({ time, id: 0x300, tx: false, data: [0, 0, 0, 0, ...le16(speedAt(time) / 0.01), ...le16(speedAt(time) / 0.01)] }); }
for (let index = 0; 0.05 + index * 0.1 <= 10; index++) frames.push({ time: 0.05 + index * 0.1, id: 0x3c0, tx: false, data: [index & 0xff, 1, 0, 0, 0, 0, 0, 0] });
for (let index = 0; 0.08 + index * 0.1 <= 10; index++) frames.push({ time: 0.08 + index * 0.1, id: 0x7e0, tx: true, data: [0x02, 0x3e, 0x00, 0, 0, 0, 0, 0] });
// Off the bus, the logger sees nothing.
const logged = frames.filter((frame) => frame.time < BUS_OFF_START || frame.time >= BUS_OFF_END).sort((a, b) => a.time - b.time);

// ---- ASC ----
const hex = (value) => value.toString(16).toUpperCase().padStart(2, '0');
const stamp = (time) => time.toFixed(6).padStart(11);
const STATE_TEXT = { active: 'error active', warning: 'warning level', passive: 'error passive', busoff: 'busoff' };
const rows = [
  ...logged.map((frame) => ({ time: frame.time, line: `${stamp(frame.time)} 1  ${frame.id.toString(16).toUpperCase().padEnd(15)} ${frame.tx ? 'Tx' : 'Rx'}   d 8 ${frame.data.map(hex).join(' ')}` })),
  // ASC has no row for an overload frame: it is in the BLF only.
  ...events.filter((event) => event.kind !== 'overload').map((event) => ({
    time: event.time,
    line: event.kind === 'error' ? `${stamp(event.time)} 1  ErrorFrame`
      : `${stamp(event.time)} CAN 1 Status:chip status ${STATE_TEXT[event.state]}${event.state === 'busoff' ? '' : ` - TxErr: ${event.tec} RxErr: ${event.rec}`}`,
  })),
].sort((a, b) => a.time - b.time);
const asc = ['date Sun Aug 30 14:00:00.000 2026', 'base hex  timestamps absolute', 'internal events logged', '// Bus trouble: error frames, Error Warning, Error Passive and Bus Off of the logger, then recovery.', 'Begin Triggerblock Sun Aug 30 14:00:00.000 2026', '   0.000000 Start of measurement', ...rows.map((row) => row.line), 'End TriggerBlock', ''];
writeFileSync(path.join(folder, 'bus-errors.asc'), asc.join('\n'), 'utf8');

// ---- BLF ----
const objects = [];
const align4 = (value) => Math.ceil(value / 4) * 4;
function object(type, payload, time) {
  const size = 32 + payload.length; const result = Buffer.alloc(align4(size));
  result.write('LOBJ'); result.writeUInt16LE(32, 4); result.writeUInt16LE(1, 6); result.writeUInt32LE(size, 8); result.writeUInt32LE(type, 12);
  result.writeUInt32LE(0x2, 16); result.writeBigUInt64LE(BigInt(Math.round(time * 1e9)), 24); payload.copy(result, 32);
  return result;
}
const timeline = [...logged.map((frame) => ({ time: frame.time, frame })), ...events.map((event) => ({ time: event.time, event }))].sort((a, b) => a.time - b.time);
for (const item of timeline) {
  if (item.frame) {
    const payload = Buffer.alloc(16); payload.writeUInt16LE(1, 0); payload.writeUInt8(item.frame.tx ? 1 : 0, 2); payload.writeUInt8(8, 3); payload.writeUInt32LE(item.frame.id, 4); Buffer.from(item.frame.data).copy(payload, 8);
    objects.push(object(1, payload, item.time)); continue;
  }
  const event = item.event;
  if (event.kind === 'error') {
    // CanErrorFrameExt: CAN core error code and position valid (flags 2 | 4); flagsExt holds the code (bits 6-11) and Rx (bit 5).
    const payload = Buffer.alloc(32); payload.writeUInt16LE(1, 0); payload.writeUInt32LE(0x6, 4); payload.writeUInt8(event.position, 9); payload.writeUInt32LE(event.id, 16); payload.writeUInt16LE((event.code << 6) | (event.tx ? 0 : 0x20), 20);
    objects.push(object(73, payload, item.time));
  } else if (event.kind === 'overload') {
    const payload = Buffer.alloc(8); payload.writeUInt16LE(1, 0); objects.push(object(3, payload, item.time));
  } else {
    // CanDriverError: the counters (a byte each, so Bus Off itself cannot be told from them).
    const payload = Buffer.alloc(8); payload.writeUInt16LE(1, 0); payload.writeUInt8(Math.min(255, event.tec), 2); payload.writeUInt8(Math.min(255, event.rec), 3);
    objects.push(object(31, payload, item.time));
  }
}
const contents = Buffer.concat(objects); const compressed = zlib.deflateSync(contents);
const container = Buffer.alloc(16 + compressed.length); container.writeUInt16LE(2, 0); container.writeUInt32LE(contents.length, 8); compressed.copy(container, 16);
const containerSize = 16 + container.length; const containerObject = Buffer.alloc(containerSize + containerSize % 4);
containerObject.write('LOBJ'); containerObject.writeUInt16LE(16, 4); containerObject.writeUInt16LE(1, 6); containerObject.writeUInt32LE(containerSize, 8); containerObject.writeUInt32LE(10, 12); container.copy(containerObject, 16);
const fileHeader = Buffer.alloc(144); fileHeader.write('LOGG'); fileHeader.writeUInt32LE(fileHeader.length, 4);
writeFileSync(path.join(folder, 'bus-errors.blf'), Buffer.concat([fileHeader, containerObject]));
console.log(`Generated ${folder}: ${logged.length} Frames, ${events.length} bus events`);

// ---- The folder is an analysis group, like every sample folder: its Frames and the views its logs share ----
const manual = (id, canId, name, signals) => ({ id, canId, extended: false, name, frameLength: 8, origin: { type: 'manual' }, signals, derivedSignals: [] });
const project = {
  schemaVersion: 4, plugins: [], pluginBindings: [], externalCsvSources: [], clips: [], lookupTables: [], calculations: [],
  frames: [
    { ...brakeFrame(), expectedPeriodMs: 20 },
    { ...manual('ff-bus-3c0', 0x3c0, 'Door Module Status', [extracted('sig-door-alive', 'Door Alive Counter', '', 0, 8, 1), extracted('sig-door-state', 'Door State', '', 1, 8, 1, 0, { valueLabels: { 0: 'Closed', 1: 'Open' } })]), expectedPeriodMs: 100 },
    { ...manual('ff-bus-7e0', 0x7e0, 'Logger Tester Present', [extracted('sig-logger-service', 'Logger Service ID', '', 1, 8, 1)]), expectedPeriodMs: 100 },
  ].map(persistFrame),
  viewStates: {
    // The frames stop while the logger is off the bus; the bus events are lines across the graph.
    'group-view': logView([
      frameTiming('view-bus-timing', 'Frame Timing'),
      graph('view-bus-wheel-speed', 'Front Wheel Speeds', ['sig-wheel-speed-fl', 'sig-wheel-speed-fr'], ['family:speed'], 200),
    ], { traceSettings: { pinnedIds: pinned(0x300, 0x3c0, 0x7e0), defaultMode: 'decoded', columns: TRACE_COLUMNS, sort: 'canId', descending: false } }),
  },
};
mkdirSync(path.join(folder, '.sigmixa'), { recursive: true });
writeFileSync(path.join(folder, '.sigmixa', 'project.json'), `${JSON.stringify(project, null, 2)}\n`, 'utf8');
console.log(`Generated ${path.join(folder, '.sigmixa', 'project.json')}`);

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { extracted, persistFrame } from './sample-frames.mjs';
import { frameTiming, graph, logView, pinned, TRACE_COLUMNS } from './sample-views.mjs';

// sample/e2e-check: ten seconds of three AUTOSAR E2E protected Frames, each with a few deliberate faults, to show the
// E2E check. 150 uses profile P01, 250 profile P05 and 350 a plain alive counter.
const folder = path.resolve('sample/e2e-check');
const DURATION = 10;

// CRC routines of the AUTOSAR CRC library, as E2E profiles chain them (see src/core/e2e/e2e.ts).
const table8 = (poly) => Array.from({ length: 256 }, (_, value) => { let crc = value; for (let bit = 0; bit < 8; bit++) crc = crc & 0x80 ? ((crc << 1) ^ poly) & 0xff : (crc << 1) & 0xff; return crc; });
const J1850 = table8(0x1d);
const CCITT = Array.from({ length: 256 }, (_, value) => { let crc = value << 8; for (let bit = 0; bit < 8; bit++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff; return crc; });
/** P01, Data ID mode Both: CRC8 SAE J1850 from 0x00 over the Data ID (low, high byte) and every byte but the CRC (byte 0). */
const p01Crc = (data, dataId) => { let crc = J1850[J1850[dataId & 0xff] ^ (dataId >> 8)]; for (let index = 1; index < data.length; index++) crc = J1850[crc ^ data[index]]; return crc; };
/** P05: CRC-16 CCITT-FALSE over every byte but the CRC (bytes 0-1), then the Data ID low and high byte. */
const p05Crc = (data, dataId) => { let crc = 0xffff; for (const byte of [...data.slice(2), dataId & 0xff, dataId >> 8]) crc = ((crc << 8) & 0xffff) ^ CCITT[((crc >> 8) ^ byte) & 0xff]; return crc; };

const lines = []; const hex = (data) => data.map((value) => value.toString(16).padStart(2, '0')).join(' ');
const frameLine = (time, id, data) => lines.push({ time, line: `${time.toFixed(6)} 1 ${id} Rx d ${data.length} ${hex(data)}` });
const near = (time, at, period) => Math.abs(time - at) < period / 2;

// 150 Steering Status, P01 (Data ID 0x150), every 10 ms: a CRC fault at 3.2 s, a repeated counter at 5.1 s, two frames lost at 7.0 s.
for (let index = 0, counter = 0; index * 0.01 <= DURATION + 1e-9; index++) {
  const time = index * 0.01; if (near(time, 7.0, 0.01) || near(time, 7.01, 0.01)) { counter = (counter + 1) % 15; continue; }
  const angle = Math.round((Math.sin(time * 0.9) * 180 + 720) * 10);
  const data = [0, counter, angle & 0xff, angle >> 8, 0, 0, 0, 0]; data[0] = p01Crc(data, 0x150);
  if (near(time, 3.2, 0.01)) data[0] ^= 0x5a;
  frameLine(time + 0.001, '150', data);
  if (!near(time, 5.1, 0.01)) counter = (counter + 1) % 15;
}
// 250 Brake Torque, P05 (Data ID 0x250), every 20 ms: a CRC fault at 4.0 s, three frames lost at 8.5 s.
for (let index = 0, counter = 0; index * 0.02 <= DURATION + 1e-9; index++) {
  const time = index * 0.02; if (time > 8.49 && time < 8.55) { counter = (counter + 1) % 256; continue; }
  const torque = Math.round(Math.max(0, Math.sin(time * 0.7)) * 1500);
  const data = [0, 0, counter, torque & 0xff, torque >> 8, 0, 0, 0]; const crc = p05Crc(data, 0x250); data[0] = crc & 0xff; data[1] = crc >> 8;
  if (near(time, 4.0, 0.02)) data[3] ^= 0x01;
  frameLine(time + 0.004, '250', data); counter = (counter + 1) % 256;
}
// 350 Body Heartbeat, a 4-bit alive counter, every 100 ms: the counter repeats at 6.0 s.
for (let index = 0, counter = 0; index * 0.1 <= DURATION + 1e-9; index++) {
  const time = index * 0.1; frameLine(time + 0.007, '350', [counter, 1]);
  if (!near(time, 6.0, 0.1)) counter = (counter + 1) % 16;
}
lines.sort((a, b) => a.time - b.time);
mkdirSync(path.join(folder, '.sigmixa'), { recursive: true });
const header = ['date Sat Sep 5 11:00:00.000 2026', 'base hex  timestamps absolute', 'internal events logged', '// E2E check: P01, P05 and an alive counter, each with deliberate faults.'];
writeFileSync(path.join(folder, 'e2e.asc'), [...header, ...lines.map((item) => item.line), ''].join('\n'), 'utf8');
console.log(`Generated ${path.join(folder, 'e2e.asc')}: ${lines.length} Frames`);

const manual = (id, canId, name, signals, extra) => ({ id, canId, extended: false, name, frameLength: 8, origin: { type: 'manual' }, derivedSignals: [], signals, ...extra });
const steering = manual('ff-e2e-150', 0x150, 'Steering Status', [
  extracted('sig-e2e-steering-crc', 'Steering CRC', '', 0, 8, 1), extracted('sig-e2e-steering-counter', 'Steering Alive Counter', '', 1, 4, 1),
  extracted('sig-e2e-steering-angle', 'Steering Wheel Angle', '°', 2, 16, 0.1, -720),
], { expectedPeriodMs: 10, e2e: { profile: 'P01', crcSignalId: 'sig-e2e-steering-crc', counterSignalId: 'sig-e2e-steering-counter', dataId: 0x150 } });
const brake = manual('ff-e2e-250', 0x250, 'Brake Torque', [
  extracted('sig-e2e-brake-crc', 'Brake CRC', '', 0, 16, 1), extracted('sig-e2e-brake-counter', 'Brake Counter', '', 2, 8, 1),
  extracted('sig-e2e-brake-torque', 'Brake Torque Request', 'Nm', 3, 16, 1),
], { expectedPeriodMs: 20, e2e: { profile: 'P05', crcSignalId: 'sig-e2e-brake-crc', counterSignalId: 'sig-e2e-brake-counter', dataId: 0x250 } });
const heartbeat = { ...manual('ff-e2e-350', 0x350, 'Body Heartbeat', [
  extracted('sig-e2e-heartbeat-counter', 'Heartbeat Counter', '', 0, 4, 1), extracted('sig-e2e-body-state', 'Body State', '', 1, 8, 1, 0, { valueLabels: { 0: 'Sleep', 1: 'Awake' } }),
], { expectedPeriodMs: 100, e2e: { profile: 'counter', counterSignalId: 'sig-e2e-heartbeat-counter' } }), frameLength: 2 };
const project = {
  schemaVersion: 4, frames: [steering, brake, heartbeat].map(persistFrame), plugins: [], pluginBindings: [], externalCsvSources: [], lookupTables: [], calculations: [], clips: [],
  viewStates: {
    'group-view': logView([
      frameTiming('view-e2e-timing', 'Frame Timing'),
      graph('view-e2e-steering', 'Steering Wheel Angle', ['sig-e2e-steering-angle'], ['family:angle'], 200),
      graph('view-e2e-brake', 'Brake Torque Request', ['sig-e2e-brake-torque'], ['family:torque'], 200),
    ], { traceSettings: { pinnedIds: pinned(0x150), defaultMode: 'decoded', columns: [...TRACE_COLUMNS, 'e2e'], sort: 'canId', descending: false } }),
  },
};
writeFileSync(path.join(folder, '.sigmixa', 'project.json'), `${JSON.stringify(project, null, 2)}\n`, 'utf8');
console.log(`Generated ${path.join(folder, '.sigmixa', 'project.json')}`);

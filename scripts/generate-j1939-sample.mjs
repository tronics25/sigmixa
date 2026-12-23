import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { extracted, persistFrame } from './sample-frames.mjs';
import { canKey, frameTiming, graph, logView, stateTimeline, TRACE_COLUMNS } from './sample-views.mjs';

// A minute of an imaginary twin-engine crane truck on a J1939 bus (250 kbit/s): engine 1 (SA 00) drives the wheels up
// through the gears, engine 2 (SA 01) runs the hydraulic pump at a steady 1500 rpm. Everything is synthetic.
// - F004 EEC1 comes from both engines, with a definition for each source.
// - FEF1 CCVS1 comes from engine 1 and the brakes (SA 0B, 4 % lower), with one definition for any source.
// - `120` is a standard Frame, `18FF6121` an extended one defined by its CAN ID.
// - F005 ETC2 (the gear, from SA 03) has no definition on purpose: it is the one to register by hand.
// The nodes and their source addresses belong to the workspace: scripts/generate-sample-project.mjs.
const folder = path.resolve('sample/j1939');
mkdirSync(path.join(folder, '.sigmixa'), { recursive: true });

const DURATION = 60;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
/** [time s, speed km/h]: parked, away through the gears, steady, slower for a bend, on again, and to a stop. */
const DRIVE = [[0, 0], [5, 0], [23, 62], [32, 62], [38, 38], [47, 56], [50, 56], [57, 0], [DURATION, 0]];
const speedAt = (time) => {
  const next = DRIVE.findIndex(([at]) => at >= time); if (next <= 0) return DRIVE[0][1];
  const [fromTime, from] = DRIVE[next - 1]; const [toTime, to] = DRIVE[next];
  return from + (to - from) * (time - fromTime) / (toTime - fromTime);
};
/** The highest speed of each gear, 1 to 6. */
const GEAR_TOP = [10, 18, 28, 40, 54, Infinity];
const RPM_PER_KMH = [190, 110, 72, 50, 37, 28];
const gearAt = (time) => speedAt(time) <= 0 ? 0 : 1 + GEAR_TOP.findIndex((top) => speedAt(time) <= top);
const engine1At = (time) => gearAt(time) === 0 ? 650 : Math.max(650, speedAt(time) * RPM_PER_KMH[gearAt(time) - 1]);
const engine2At = (time) => 1500 + 6 * Math.sin(time * 1.7);
const torque1At = (time) => { const rise = speedAt(Math.min(DURATION, time + 0.25)) - speedAt(Math.max(0, time - 0.25)); return gearAt(time) === 0 ? 8 : clamp(Math.round(25 + rise * 30), 0, 95); };
const brakingAt = (time) => speedAt(Math.min(DURATION, time + 0.1)) < speedAt(time) - 0.3;

const le16 = (value) => { const raw = clamp(Math.round(value), 0, 0xffff); return [raw & 0xff, raw >> 8]; };
const NA = 0xff;
/** SPN 899 torque mode, 512/513 torque (offset -125 %), 190 engine speed (0.125 rpm); the rest is not available. */
const eec1 = (rpm, torque) => [0xf1, torque + 125, torque + 125, ...le16(rpm / 0.125), NA, NA, NA];
/** SPN 84 wheel-based speed (1/256 km/h) and 597 brake switch; the rest is not available. */
const ccvs1 = (speed, braking) => [NA, ...le16(speed * 256), 0xcf | (braking ? 0x10 : 0), NA, NA, NA, NA];
/** SPN 524 selected gear, 526 gear ratio (0.001) and 523 current gear (offset -125: 125 is neutral). */
const etc2 = (gear) => [gear + 125, ...le16([0, 6.8, 3.9, 2.6, 1.8, 1.3, 1][gear] * 1000), gear + 125, NA, NA, NA, NA];

const frames = [];
/** Every `period` seconds from `start`, as a bus sends. */
const every = (period, start, id, extended, data) => { for (let index = 0; start + index * period < DURATION; index++) { const time = start + index * period; frames.push({ time, id, extended, data: data(time, index) }); } };
every(0.05, 0.0021, 0x0cf00400, true, (time) => eec1(engine1At(time), torque1At(time)));
every(0.05, 0.0113, 0x0cf00401, true, (time) => eec1(engine2At(time), 40));
every(0.1, 0.0204, 0x18fef100, true, (time) => ccvs1(speedAt(time), brakingAt(time)));
every(0.1, 0.0307, 0x18fef10b, true, (time) => ccvs1(speedAt(time) * 0.96, brakingAt(time)));
every(0.1, 0.0405, 0x18f00503, true, (time) => etc2(gearAt(time)));
every(0.1, 0.0452, 0x120, false, (time) => [...le16((180 + 12 * Math.sin(time / 4)) / 0.1), Math.round(48 + time / 10) + 40, 0, 0, 0, 0, 0]);
every(1, 0.0476, 0x18ff6121, true, (time) => [Math.round((24 - 2 * time / DURATION + 40) / 0.5), 2, 0, 0, 0, 0, 0, 0]);
frames.sort((a, b) => a.time - b.time);

const hex = (value, digits = 2) => value.toString(16).toUpperCase().padStart(digits, '0');
const line = (frame) => `${frame.time.toFixed(6).padStart(11)} 1  ${`${hex(frame.id, 3)}${frame.extended ? 'x' : ''}`.padEnd(15)} Rx   d 8 ${frame.data.map((byte) => hex(byte)).join(' ')}`;
const date = 'Sun Sep 13 09:00:00.000 2026';
writeFileSync(path.join(folder, 'twin-engine.asc'), [`date ${date}`, 'base hex  timestamps absolute', 'internal events logged', '// J1939: the same PGNs from several sources, a standard Frame, an extended one, and a PGN left to register (F005).', `Begin Triggerblock ${date}`, '   0.000000 Start of measurement', ...frames.map(line), 'End TriggerBlock', ''].join('\n'), 'utf8');

// ---- The folder is an analysis group: its Frames and the views its logs share ----
const frame = (id, canId, extended, name, signals, expectedPeriodMs, extra = {}) => ({ id, canId, extended, name, frameLength: 8, origin: { type: 'manual' }, signals, derivedSignals: [], expectedPeriodMs, ...extra });
const engine = (number, source) => frame(`ff-j1939-eec1-${number}`, 0x0cf00400 + source, true, `EEC1 Engine ${number}`, [
  extracted(`sig-j1939-engine-${number}-speed`, `Engine ${number} Speed`, 'rpm', 3, 16, 0.125),
  extracted(`sig-j1939-engine-${number}-torque`, `Engine ${number} Actual Torque`, '%', 2, 8, 1, -125),
], 50, { j1939: true, j1939Source: source, transmitter: `Engine${number}`, tags: ['Powertrain'] });
const project = {
  schemaVersion: 4, plugins: [], pluginBindings: [], externalCsvSources: [], clips: [], lookupTables: [], calculations: [],
  frames: [
    engine(1, 0x00), engine(2, 0x01),
    // Any source: FE in the CAN ID, no j1939Source.
    frame('ff-j1939-ccvs1', 0x18fef1fe, true, 'CCVS1', [
      extracted('sig-j1939-wheel-speed', 'Wheel-Based Vehicle Speed', 'km/h', 1, 16, 1 / 256),
      extracted('sig-j1939-brake-switch', 'Brake Switch', '', 3, 2, 1, 0, { bitOffset: 4, valueLabels: { 0: 'Released', 1: 'Pressed', 2: 'Error', 3: 'Not Available' } }),
    ], 100, { j1939: true, tags: ['Chassis'] }),
    frame('ff-j1939-pump', 0x120, false, 'Hydraulic Pump Status', [
      extracted('sig-j1939-pump-pressure', 'Pump Pressure', 'bar', 0, 16, 0.1), extracted('sig-j1939-oil-temp', 'Hydraulic Oil Temperature', '°C', 2, 8, 1, -40),
    ], 100, { tags: ['Hydraulics'] }),
    frame('ff-j1939-climate', 0x18ff6121, true, 'Cab Climate', [
      extracted('sig-j1939-cab-temp', 'Cab Temperature', '°C', 0, 8, 0.5, -40), extracted('sig-j1939-fan', 'Fan Level', '', 1, 8, 1),
    ], 1000, { tags: ['Cab'] }),
  ].map(persistFrame),
  viewStates: {
    // A Signal of a Frame for any source is kept apart per received CAN ID: `<Signal>@<CAN ID>`.
    'group-view': logView([
      graph('view-j1939-engines', 'Engine Speeds', ['sig-j1939-engine-1-speed', 'sig-j1939-engine-2-speed'], ['family:rotational-speed'], 260),
      graph('view-j1939-speed', 'Vehicle Speed', ['sig-j1939-wheel-speed@18FEF100', 'sig-j1939-wheel-speed@18FEF10B'], ['family:speed'], 220),
      stateTimeline('view-j1939-brake', 'Brake Switch', ['sig-j1939-brake-switch@18FEF100', 'sig-j1939-brake-switch@18FEF10B']),
      frameTiming('view-j1939-timing', 'Frame Timing'),
    ], { traceSettings: { pinnedIds: [...[0x0cf00400, 0x0cf00401, 0x18fef100, 0x18fef10b, 0x18f00503].map((id) => canKey(id, true)), canKey(0x120)], defaultMode: 'decoded', columns: TRACE_COLUMNS, sort: 'canId', descending: false } }),
  },
};
writeFileSync(path.join(folder, '.sigmixa', 'project.json'), `${JSON.stringify(project, null, 2)}\n`, 'utf8');
console.log(`Generated ${folder}: ${frames.length} Frames, ${project.frames.length} definitions`);

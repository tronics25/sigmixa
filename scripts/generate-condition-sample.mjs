import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { extracted, persistFrame } from './sample-frames.mjs';
import { graph, logView, pinned, TRACE_COLUMNS } from './sample-views.mjs';

// A log short enough to check every row by eye, for trying conditions: two engine controllers with the same Signals
// (one of them on two channels), a gearbox, a Frame named like a Signal, and one error frame. Everything is synthetic.
const folder = path.resolve('sample/condition-search');
mkdirSync(path.join(folder, '.sigmixa'), { recursive: true });

// CAN ID 100 is left to the two networks of sample/networks, which define it on both channels.
const ROWS = [
  [1, 1, 0x300, 1], // TCU: Gear N
  [2, 1, 0x101, 60, 10], // EEC1: Speed, Torque
  [3, 1, 0x200, 40, 80], // EEC2
  [4, 1, 0x300, 2], // TCU: Gear D
  [5, 1, 0x101, 70, 90],
  [5.5, 1], // an error frame
  [6, 1, 0x400, 0], // the Frame named Speed
  [7, 2, 0x200, 80, 20], // EEC2 on channel 2
];
const hex = (value) => value.toString(16).toUpperCase().padStart(2, '0');
const line = ([time, channel, id, ...bytes]) => `${time.toFixed(6).padStart(11)} ${channel}  ${id === undefined ? 'ErrorFrame' : `${id.toString(16).toUpperCase().padEnd(15)} Rx   d 8 ${Array.from({ length: 8 }, (_, index) => hex(bytes[index] ?? 0)).join(' ')}`}`;
writeFileSync(path.join(folder, 'conditions.asc'), ['date Sun Aug 30 14:00:00.000 2026', 'base hex  timestamps absolute', 'internal events logged', '// Seven frames and an error frame, for trying conditions.', 'Begin Triggerblock Sun Aug 30 14:00:00.000 2026', '   0.000000 Start of measurement', ...ROWS.map(line), 'End TriggerBlock', ''].join('\n'), 'utf8');

const frame = (id, canId, name, tags, signals) => ({ id, canId, extended: false, name, frameLength: 8, origin: { type: 'manual' }, ...(tags.length ? { tags } : {}), signals, derivedSignals: [] });
const engine = (id) => [extracted(`sig-${id}-speed`, 'Speed', 'km/h', 0, 8, 1), extracted(`sig-${id}-torque`, 'Torque', '%', 1, 8, 1)];
const project = {
  schemaVersion: 4, plugins: [], pluginBindings: [], externalCsvSources: [], clips: [], lookupTables: [], calculations: [],
  frames: [
    frame('ff-cond-eec1', 0x101, 'EEC1', ['Engine'], engine('eec1')),
    frame('ff-cond-eec2', 0x200, 'EEC2', ['Engine', 'Important'], engine('eec2')),
    frame('ff-cond-tcu', 0x300, 'TCU', ['Gearbox'], [extracted('sig-tcu-gear', 'Gear', '', 0, 8, 1, 0, { valueLabels: { 1: 'N', 2: 'D' } })]),
    frame('ff-cond-speed', 0x400, 'Speed', [], [extracted('sig-cond-x', 'X', '', 0, 8, 1)]),
  ].map(persistFrame),
  viewStates: {
    'group-view': logView([
      graph('view-cond-speed', 'Speeds', ['sig-eec1-speed', 'sig-eec2-speed'], ['family:speed'], 200),
    ], { traceSettings: { pinnedIds: pinned(0x101, 0x200, 0x300), defaultMode: 'decoded', columns: TRACE_COLUMNS, sort: 'canId', descending: false } }),
  },
};
writeFileSync(path.join(folder, '.sigmixa', 'project.json'), `${JSON.stringify(project, null, 2)}\n`, 'utf8');
console.log(`Generated ${folder}: ${ROWS.length} rows`);

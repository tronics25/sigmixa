import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { extracted, persistFrame } from './sample-frames.mjs';
import { graph, logView, pinned, TRACE_COLUMNS } from './sample-views.mjs';

// sample/event-sending: a Frame sent on events, not in a cycle. Each value is sent three times 50 ms apart, then nothing
// comes for up to 28 s, to show the receive points of a graph: a dot at both ends of a stretch without values. The same
// Signal is drawn with gaps connected and not connected (then a line joins the three values of an event and stops before the next).
const folder = path.resolve('sample/event-sending');
const REPEATS = 3; const REPEAT_INTERVAL = 0.05;
/** [time of the first of the three, Request Level] */
const SENDS = [[0, 2], [4, 2], [12, 2], [12.4, 0], [20, 0], [28, 0], [40, 0], [68, 15], [68.5, 0], [69.5, 2], [80, 2], [92, 2], [100, 2]];

const lines = SENDS.flatMap(([start, value]) => Array.from({ length: REPEATS }, (_, index) => `${(start + index * REPEAT_INTERVAL).toFixed(6)} 1 410 Rx d 1 ${value.toString(16).padStart(2, '0')}`));
mkdirSync(path.join(folder, '.sigmixa'), { recursive: true });
const header = ['date Sat Sep 5 11:00:00.000 2026', 'base hex  timestamps absolute', 'internal events logged', '// Event sending: each value three times 50 ms apart, then silence.'];
writeFileSync(path.join(folder, 'event-sending.asc'), [...header, ...lines, ''].join('\n'), 'utf8');
console.log(`Generated ${path.join(folder, 'event-sending.asc')}: ${lines.length} Frames`);

const request = { id: 'ff-event-410', canId: 0x410, extended: false, name: 'Level Request', frameLength: 1, origin: { type: 'manual' }, signals: [extracted('sig-request-level', 'Request Level', '', 0, 8, 1)], derivedSignals: [] };
const connected = graph('view-request-level', 'Request Level', ['sig-request-level'], ['empty']);
const separate = graph('view-request-level-values', 'Request Level, gaps not connected', ['sig-request-level'], ['empty']);
const project = {
  schemaVersion: 4, frames: [persistFrame(request)], plugins: [], pluginBindings: [], externalCsvSources: [], lookupTables: [], calculations: [], clips: [],
  viewStates: {
    'group-view': logView([connected, { ...separate, settings: { ...separate.settings, chartConnectGaps: false } }],
      { traceSettings: { pinnedIds: pinned(0x410), defaultMode: 'decoded', columns: TRACE_COLUMNS, sort: 'canId', descending: false } }),
  },
};
writeFileSync(path.join(folder, '.sigmixa', 'project.json'), `${JSON.stringify(project, null, 2)}\n`, 'utf8');
console.log(`Generated ${path.join(folder, '.sigmixa', 'project.json')}`);

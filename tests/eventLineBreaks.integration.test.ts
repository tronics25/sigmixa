import test from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { RawLogDocument } from '../src/extension/editors/rawLogDocument';
import { PluginRegistry } from '../src/core/plugin/pluginHost';
import { emptyProject, type SigMixaProject } from '../src/core/project/schema';
import type { ManualFrameDefinition } from '../src/core/manual/manualDefinition';
import { laneRuns } from '../src/webview/shared/chartLanes';

const SENDS = [0, 4, 12, 12.4, 20, 28, 40, 68, 68.5, 69.5, 80, 92, 100];
/** One frame each, 60 times over 100 s, with waits of every length. */
const SINGLE = (() => { const waits = Array.from({ length: 60 }, (_, index) => 1.06 ** ((index * 37) % 60)); const scale = 100 / waits.reduce((sum, value) => sum + value, 0); let time = 0; return waits.map((wait) => { time += wait * scale; return time; }); })();
const frame = (canId: number, extra: Partial<ManualFrameDefinition> = {}): ManualFrameDefinition => ({ id: `f${canId}`, canId, extended: false, name: `F${canId}`, frameLength: 1, signals: [{ id: `s${canId}`, name: 'Level', unit: '', byteOffset: 0, bitOffset: 0, lengthBits: 8, signedness: 'unsigned', byteOrder: 'little', conversion: { type: 'scale-offset', lsb: 1, lsbText: '1', offset: 0 } }], ...extra });

test('a log with a frame sent on events: gaps not connected, only the received values are drawn, and frame timing counts no dropouts', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigmixa-event-lines-'));
  (vscode.workspace as any).workspaceFolders = [{ uri: vscode.Uri.file(root) }];
  (vscode.workspace as any).getWorkspaceFolder = () => vscode.workspace.workspaceFolders![0];
  // 0x410 sends each value three times 50 ms apart; 0x411 one frame per event; 0x412 comes three times in all; 0x100 every 100 ms, silent from 50 s to 52 s.
  const rows: [number, string][] = [...SENDS.flatMap((time) => [0, 0.05, 0.1].map((offset): [number, string] => [time + offset, '410'])), ...SINGLE.map((time): [number, string] => [time, '411']), [1, '412'], [41, '412'], [69, '412'],
    ...Array.from({ length: 1000 }, (_, index): [number, string] => [index * 0.1 + 0.02, '100']).filter(([time]) => time < 50 || time > 52)];
  const file = path.join(root, 'events.asc');
  fs.writeFileSync(file, ['base hex timestamps absolute', ...rows.sort((a, b) => a[0] - b[0]).map(([time, id]) => `${time.toFixed(6)} 1 ${id} Rx d 1 0f`), ''].join('\n'));
  const open = async (frames: ManualFrameDefinition[], check: (doc: RawLogDocument) => void) => {
    const project: SigMixaProject = { ...emptyProject(), frames }; const doc = new RawLogDocument(vscode.Uri.file(file), file, project, 1, new PluginRegistry());
    try { await doc.whenReady(); check(doc); } finally { doc.dispose(); }
  };
  const lines = (doc: RawLogDocument, id: string, connect: boolean) => laneRuns(doc.signalSeries([id], undefined).series[0], (value) => value, connect).map((run) => run.length);
  try {
    for (const sendMode of [undefined, 'event'] as const) await open([frame(0x410, { sendMode }), frame(0x411, { sendMode }), frame(0x412), frame(0x100)], (doc) => {
      assert.deepEqual(lines(doc, 's1040', false), Array(39).fill(1), 'no line, also between the three frames of one event');
      assert.deepEqual(lines(doc, 's1041', false), SINGLE.map(() => 1), 'one frame per event: no line');
      assert.deepEqual(lines(doc, 's1042', false), [1, 1, 1], 'too few frames to tell how it is sent: no line either');
      assert.deepEqual(lines(doc, 's256', false), [500, 480], 'a periodic frame breaks only at its dropout');
      for (const [id, count] of [['s1040', 39], ['s1041', 60], ['s1042', 3], ['s256', 980]] as const) assert.deepEqual(lines(doc, id, true), [count], 'Connect gaps draws one line');
      assert.deepEqual(laneRuns(doc.signalSeries(['s1040'], { start: 41, end: 67 }).series[0], (value) => value, false).map((run) => run.length), [1, 1], 'zoomed into the wait');
      assert.deepEqual(doc.signalSeries(['s1040'], undefined).series[0].gaps, [], 'no gaps: a trajectory, which reads them, stays connected');
      const timing = doc.frameTiming(undefined, 400, 1000).rows;
      assert.deepEqual(['s:1040', 's:1041', 's:256'].map((key) => { const row = timing.find((item) => item.key === key)!; return [row.mode, row.gapCount]; }), [['event', 0], ['event', 0], ['periodic', 1]]);
    });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

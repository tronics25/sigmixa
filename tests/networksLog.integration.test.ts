import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { RawLogDocument } from '../src/extension/editors/rawLogDocument';
import { PluginRegistry } from '../src/core/plugin/pluginHost';
import { emptyProject, type SigMixaProject } from '../src/core/project/schema';
import { resolveGroupProject } from '../src/core/project/analysisGroups';
import type { ManualFrameDefinition } from '../src/core/manual/manualDefinition';
import { parallelLoadSettings } from '../src/parsers/parallel/parallelLoad';

const frame = (id: string, networkId?: string): ManualFrameDefinition => ({ id, name: id, canId: 0x100, extended: false, frameLength: 8, ...(networkId ? { networkId } : {}), origin: { type: 'manual' }, derivedSignals: [],
  signals: [{ id: `${id}-v`, name: `${id}Value`, unit: '', byteOffset: networkId ? 1 : 0, bitOffset: 0, lengthBits: 8, signedness: 'unsigned', byteOrder: 'little', conversion: { type: 'scale-offset', lsb: 1, lsbText: '1', offset: 0 } }] });
const project: SigMixaProject = { ...emptyProject(), networks: [{ id: 'a', name: 'Powertrain', channels: [1] }, { id: 'b', name: 'Body', channels: [2] }], frames: [frame('Speed'), frame('Door', 'b')],
  analysisGroups: [{ id: 'G', name: 'G', folder: 'G', sourcePaths: [], frames: [], networkChannels: { a: [2], b: [1] } }] };
const COUNT = 3000;
/** 0x100 on CH 1 every 10 ms, on CH 2 every 30 ms, and on CH 3, which no network has; 0x200 on all. */
function writeLog(root: string): string {
  const file = path.join(root, 'log.asc'); const lines = ['base hex timestamps absolute'];
  for (let i = 0; i < COUNT; i++) {
    const time = (i / 100).toFixed(4); lines.push(`${time} 1 100 Rx d 8 11 22 00 00 00 00 00 00`);
    if (i % 3 === 0) lines.push(`${time} 2 100 Rx d 8 33 44 00 00 00 00 00 00`, `${time} 1 200 Rx d 8 00 00 00 00 00 00 00 00`, `${time} 2 200 Rx d 8 00 00 00 00 00 00 00 00`);
    if (i % 30 === 0) lines.push(`${time} 3 100 Rx d 8 55 66 00 00 00 00 00 00`);
  }
  fs.writeFileSync(file, lines.join('\n') + '\n'); return file;
}

for (const onWorkers of [false, true]) test(`one CAN ID with another meaning on each channel (${onWorkers ? 'workers' : 'main thread'})`, async () => {
  const saved = { ...parallelLoadSettings };
  if (onWorkers) Object.assign(parallelLoadSettings, { minBytes: 0, ascRangeBytes: 3000, workers: 3, minStoredFrames: 0, storedPieceFrames: 250, workerScript: path.join(__dirname, 'logWorker.js') });
  else Object.assign(parallelLoadSettings, { minBytes: Infinity, minStoredFrames: Infinity });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigmixa-networks-')); const file = writeLog(root);
  const doc = new RawLogDocument(vscode.Uri.file(file), file, project, 1, new PluginRegistry());
  const values = (id: string) => { const page = doc.signalTablePage([id], 0, 1); return [page.total, page.rows[0]?.values.get(id)?.value]; };
  try {
    await doc.whenReady();
    assert.deepEqual([values('Speed-v'), values('Door-v')], [[COUNT, 0x11], [COUNT / 3, 0x44]]);
    const rows = doc.query({ offset: 0, limit: 6, filter: {} }, project, 1).rows; const names = (channel: number) => rows.find((row) => row.channel === channel && row.canIdValue === 0x100)?.name;
    assert.deepEqual([names(1), names(2), names(3)], ['Speed', 'Door', '']);
    // The timing of the CAN ID is told apart by channel; that of an ID with one meaning is not.
    const timing = doc.frameTiming(undefined, 100, 150).rows;
    assert.deepEqual(timing.map((row) => [row.canId, row.total]), [['100 CH1', COUNT], ['100 CH2', COUNT / 3], ['100 CH3', COUNT / 30], ['200', COUNT / 3 * 2]]);
    assert.ok(Math.abs(timing[0].periodMs! - 10) < 0.1 && Math.abs(timing[1].periodMs! - 30) < 0.1);
    // The channels the other way round, as in a group: each definition reads the other channel, also when only that changes.
    await doc.rebuildSignals(resolveGroupProject(project, 'G'), 2, true);
    assert.deepEqual([values('Speed-v'), values('Door-v')], [[COUNT / 3, 0x33], [COUNT, 0x22]]);
    // One network for every channel: one definition, one line of timing, as without networks.
    const one: SigMixaProject = { ...emptyProject(), frames: [frame('Speed')] };
    await doc.rebuildSignals(one, 3, true);
    assert.equal(values('Speed-v')[0], COUNT + COUNT / 3 + COUNT / 30);
    assert.deepEqual(doc.frameTiming(undefined, 100, 150).rows.map((row) => row.canId), ['100', '200']);
  } finally { doc.dispose(); fs.rmSync(root, { recursive: true, force: true }); Object.assign(parallelLoadSettings, saved); }
});

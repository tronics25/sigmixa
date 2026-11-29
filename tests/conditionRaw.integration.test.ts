import test from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { RawLogDocument } from '../src/extension/editors/rawLogDocument';
import { PluginRegistry } from '../src/core/plugin/pluginHost';
import { emptyProject } from '../src/core/project/schema';

const signal = (id: string, name: string, byteOffset: number) => ({ id, name, unit: '', byteOffset, bitOffset: 0, lengthBits: 8, signedness: 'unsigned', byteOrder: 'big', conversion: { type: 'scale-offset', lsb: 1, lsbText: '1', offset: 0 } });

test('the RAW Log keeps the rows a condition matches, reading other frames\' Signals at their last value', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigmixa-condition-raw-'));
  (vscode.workspace as any).workspaceFolders = [{ uri: vscode.Uri.file(root) }];
  (vscode.workspace as any).getWorkspaceFolder = () => vscode.workspace.workspaceFolders![0];
  const file = path.join(root, 'run.asc');
  // Engine 0x100 every 10 ms with speed = index % 200; Brake 0x200 every 100 ms, pressed in the second half of each second.
  const lines = ['base hex timestamps absolute'];
  for (let index = 0; index < 1000; index++) {
    const time = index / 100;
    lines.push(`${time.toFixed(6)} 1 100 Rx d 1 ${(index % 200).toString(16).padStart(2, '0')}`);
    if (index % 10 === 5) lines.push(`${(time + 0.001).toFixed(6)} 2 200 Tx d 2 ${(Math.floor(index / 50) % 2).toString(16).padStart(2, '0')} 80`);
  }
  fs.writeFileSync(file, lines.join('\n') + '\n');
  const project = { ...emptyProject(), frames: [
    { id: 'engine', name: 'Engine', canId: 0x100, extended: false, frameLength: 1, origin: { type: 'manual' }, signals: [signal('speed', 'Speed', 0)] },
    { id: 'brake', name: 'Brake', canId: 0x200, extended: false, frameLength: 2, origin: { type: 'manual' }, signals: [signal('pressed', 'Pressed', 0)] },
  ] } as never;
  const doc = new RawLogDocument(vscode.Uri.file(file), file, project, 1, new PluginRegistry());
  try {
    await doc.whenReady();
    const query = (condition: string, extra = {}) => doc.query({ offset: 0, limit: 2000, filter: { condition, ...extra } }, project, 1);
    const fast = query('[Engine].[Speed] > 190');
    assert.equal(fast.total, 45, 'speed 191..199 five times; only Engine rows, not every row while it holds');
    assert.ok(fast.rows.every((row) => row.canId === '100'), JSON.stringify(fast.rows[0]));
    const both = query('[Speed] > 150 and [Brake].[Pressed] == 1');
    assert.ok(both.total > 0 && both.rows.every((row) => row.canId === '100' || row.canId === '200'), 'rows of either frame, Brake read at its last value');
    assert.equal(query('[0x100].[Speed] > 190').total, 45, 'a frame can be named by its CAN ID');
    assert.equal(query('id == 0x200 and data[1] & 0x80 != 0 and dir == Tx').total, 100, 'frame fields');
    assert.equal(query('id == 0x200', { channel: 1 }).total, 0, 'with the other filters');
    assert.equal(query('[Brake].[Pressed] changes').total, 19, 'changes counts only the changes');
    assert.equal(query('[Nope] > 1').total, 0, 'an invalid condition shows nothing (the screen says why)');
    // Paging through the rows of one condition reuses what it matched: its Signals are not read again.
    const store = (doc as unknown as { signalStore: { conditionSeries: (id: string) => unknown } }).signalStore; const read = store.conditionSeries.bind(store); let reads = 0;
    store.conditionSeries = (id) => { reads++; return read(id); };
    const page = (offset: number) => doc.query({ offset, limit: 10, filter: { condition: '[Speed] > 100' } }, project, 1);
    page(0); const first = reads; page(10); page(20);
    assert.ok(first > 0); assert.equal(reads, first, 'the next pages read no Signal again');
    // The Table: rows of the chosen Signals where the condition holds, with every row's count beside.
    doc.setTableCondition('[Speed] > 190 and [Brake].[Pressed] == 1');
    const table = doc.signalTablePage(['speed', 'pressed'], 0, 2000) as { total: number; unfiltered?: number; rows: readonly { timestamp: number }[] };
    assert.ok(table.total > 0 && table.total < 100, String(table.total)); assert.equal(table.unfiltered, 1100);
    doc.setTableCondition(''); assert.equal((doc.signalTablePage(['speed', 'pressed'], 0, 1) as { total: number; unfiltered?: number }).unfiltered, undefined);
    doc.setTableCondition('[Speed] >'); assert.equal(doc.signalTablePage(['speed'], 0, 10).total, 0, 'an invalid condition shows no row');
    doc.setTableCondition('');
    assert.deepEqual(doc.conditionNames().filter((name) => !name.alias).map((name) => `${name.frame}.${name.name}`).sort(), ['Brake.Pressed', 'Engine.Speed']);
  } finally { doc.dispose(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('time in the RAW Log\'s condition is seconds from the measurement start, as the time bounds of its form are', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigmixa-condition-time-'));
  (vscode.workspace as any).workspaceFolders = [{ uri: vscode.Uri.file(root) }];
  (vscode.workspace as any).getWorkspaceFolder = () => vscode.workspace.workspaceFolders![0];
  const file = path.join(root, 'run.asc');
  const lines = ['base hex timestamps absolute'];
  for (let index = 0; index < 100; index++) lines.push(`${(5 + index / 10).toFixed(6)} 1 100 Rx d 1 00`);
  fs.writeFileSync(file, lines.join('\n') + '\n');
  const doc = new RawLogDocument(vscode.Uri.file(file), file, emptyProject(), 1, new PluginRegistry());
  try {
    await doc.whenReady();
    // As a BLF log has it: timestamps in clock seconds (offset 0), the measurement started at timestamp 5.
    (doc as unknown as { reference: unknown }).reference = { start: 5, offset: 0 };
    const total = (filter: object) => doc.query({ offset: 0, limit: 1000, filter }, emptyProject(), 1).total;
    // `time >= 2` alone: the screen sends the bound as a timestamp, 2 s from the start = 7.
    const alone = total({ timeStart: 7 }); assert.equal(alone, 80);
    assert.equal(total({ condition: 'time >= 2 or id == 0x7FF' }), alone, 'with `or` the condition reads time as the bound does');
  } finally { doc.dispose(); fs.rmSync(root, { recursive: true, force: true }); }
});

import test from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { RawLogDocument } from '../src/extension/editors/rawLogDocument';
import { PluginRegistry } from '../src/core/plugin/pluginHost';
import { emptyProject } from '../src/core/project/schema';

const signal = (id: string, name: string) => ({ id, name, unit: '', byteOffset: 0, bitOffset: 0, lengthBits: 8, signedness: 'unsigned', byteOrder: 'big', conversion: { type: 'scale-offset', lsb: 1, lsbText: '1', offset: 0 } });

test('a Table condition reads rows by their own values; `while` reads another Signal\'s changes between the shown rows', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigmixa-condition-table-'));
  (vscode.workspace as any).workspaceFolders = [{ uri: vscode.Uri.file(root) }];
  (vscode.workspace as any).getWorkspaceFolder = () => vscode.workspace.workspaceFolders![0];
  const file = path.join(root, 'run.asc');
  // The Table shows Door (0x300) at 0 s and 3 s. Speed (0x100) is positive at 0 s, 0 at 1 s and positive again at 2.5 s.
  fs.writeFileSync(file, ['base hex timestamps absolute',
    '0.000000 1 300 Rx d 1 01', '0.000000 1 100 Rx d 1 05', '1.000000 1 100 Rx d 1 00', '2.500000 1 100 Rx d 1 05', '3.000000 1 300 Rx d 1 01'].join('\n') + '\n');
  const project = { ...emptyProject(), frames: [
    { id: 'engine', name: 'Engine', canId: 0x100, extended: false, frameLength: 1, origin: { type: 'manual' }, signals: [signal('speed', 'Speed')] },
    { id: 'body', name: 'Body', canId: 0x300, extended: false, frameLength: 1, origin: { type: 'manual' }, signals: [signal('door', 'Door')] },
  ] } as never;
  const doc = new RawLogDocument(vscode.Uri.file(file), file, project, 1, new PluginRegistry());
  try {
    await doc.whenReady(); doc.conditionNames(project, 1);
    const rows = (condition: string) => { doc.setTableCondition(condition); return (doc.signalTablePage(['door'], 0, 100) as { rows: readonly { timestamp: number }[] }).rows.map((row) => row.timestamp); };
    assert.deepEqual(rows(''), [0, 3], 'the shown rows');
    assert.deepEqual(rows('[Door] while [Speed] > 0 for 3s'), [], 'Speed was 0 at 1 s: it has held only since 2.5 s at the 3 s row');
    assert.deepEqual(rows('[Door] while [Speed] > 0 for 0.5s'), [3], 'since 2.5 s it has held for 0.5 s at 3 s');
    assert.deepEqual(rows('[Speed] > 0'), [], 'no shown row carries Speed'); assert.deepEqual(rows('[Door] while [Speed] > 0'), [3], 'Speed is received after the row at 0 s');
  } finally { doc.dispose(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('the Table waits for the full duration on a log with absolute timestamps', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigmixa-condition-epoch-table-'));
  const file = path.join(root, 'run.csv');
  const start = 1_788_084_000;
  const times = [start, start + 0.0000003, start + 0.0000005];
  fs.writeFileSync(file, ['Time,Speed,Brake', ...times.map((timestamp, index) => `${timestamp},1,${index === 0 ? 0 : 1}`), ''].join('\n'));
  const doc = new RawLogDocument(vscode.Uri.file(file), file, emptyProject(), 1, new PluginRegistry());
  try {
    await doc.whenReady();
    const speed = doc.conditionNames().find((name) => name.name === 'Speed')!;
    const rows = () => doc.signalTablePage([speed.id], 0, 100).rows.map((row) => row.timestamp);
    assert.deepEqual(rows(), times);
    doc.setTableCondition('[Speed] > 0 for 0.0000004s');
    assert.deepEqual(rows(), [times[2]]);
    assert.deepEqual((await doc.findConditionIntervals({ start: '[Speed] > 0', end: '[Speed] > 0 for 0.0000004s', margin: 0 }, () => false))?.intervals,
      [{ start, end: times[2] }], 'a scheduled end falls on the first representable time at or after the deadline');
    const intervals = async (within: number) => (await doc.findConditionIntervals({ start: '[Speed] > 0', end: '[Brake] > 0', within, margin: 0 }, () => false))?.intervals;
    assert.deepEqual(await intervals(0.000000238), [{ start, end: times[1] }]);
    assert.deepEqual(await intervals(0.000000237), []);
    assert.deepEqual((await doc.findConditionIntervals({ start: 'time == 0.0000003', margin: 0 }, () => false))?.intervals,
      [{ start: times[1], end: times[2] }], 'equality ends at the next representable timestamp on an absolute clock');
  } finally { doc.dispose(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('an open Clip includes the same boundary rows in the Table and the RAW Log', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigmixa-condition-clip-table-'));
  const file = path.join(root, 'run.asc');
  fs.writeFileSync(file, [
    'base hex timestamps absolute',
    '0.1 1 100 Rx d 1 01',
    '0.2 1 100 Rx d 1 02',
    '0.3 1 100 Rx d 1 03',
    '',
  ].join('\n'));
  const project = { ...emptyProject(), frames: [
    { id: 'engine', name: 'Engine', canId: 0x100, extended: false, frameLength: 1, origin: { type: 'manual' }, signals: [signal('speed', 'Speed')] },
  ] } as never;
  const doc = new RawLogDocument(vscode.Uri.file(file), file, project, 1, new PluginRegistry(), { start: 0.1000000001, end: 0.2999999999 });
  try {
    await doc.whenReady();
    assert.deepEqual(doc.query({ offset: 0, limit: 100 }, project, 1).rows.map((row) => row.time), [0.1, 0.2, 0.3]);
    assert.deepEqual(doc.signalTablePage(['speed'], 0, 100).rows.map((row) => row.timestamp), [0.1, 0.2, 0.3]);
    const samples = await doc.signalTableWidthRows(['speed']);
    assert.ok(samples.some((row) => row.timestamp === 0.1) && samples.some((row) => row.timestamp === 0.3));
  } finally { doc.dispose(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('C198: time conditions change between samples in the Table and Visualize', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigmixa-condition-clock-boundaries-'));
  const file = path.join(root, 'clock.csv');
  fs.writeFileSync(file, 'Time,Speed\n0,1\n15,1\n20,1\n');
  const doc = new RawLogDocument(vscode.Uri.file(file), file, emptyProject(), 1, new PluginRegistry());
  try {
    await doc.whenReady();
    const speed = doc.conditionNames().find((name) => name.name === 'Speed')!;
    doc.setTableCondition('[Speed] > 0 and time >= 10 for 1s');
    assert.deepEqual(doc.signalTablePage([speed.id], 0, 100).rows.map((row) => row.timestamp), [15, 20]);

    const find = async (start: string, end?: string) => (await doc.findConditionIntervals({ start, end, margin: 0 }, () => false))?.intervals;
    assert.deepEqual(await find('time >= 10'), [{ start: 10, end: 20 }]);
    assert.deepEqual(await find('time <= 10'), [{ start: 0, end: 10.000000001 }]);
    assert.deepEqual(await find('time == 10'), [{ start: 10, end: 10.000000001 }]);
    assert.deepEqual(await find('time >= 5', '12 <= time'), [{ start: 5, end: 12 }]);
    assert.deepEqual(await find('time > 20'), []);
    assert.deepEqual(await find('time > [Speed]'), [{ start: 1.000000001, end: 20 }]);
  } finally { doc.dispose(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('C200: Table CSV uses the displayed condition and columns captured before saving', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigmixa-condition-export-'));
  const file = path.join(root, 'run.csv');
  fs.writeFileSync(file, 'Time,Speed,Brake\n0,12,0\n1,13,1\n2,14,0\n3,15,1\n');
  const doc = new RawLogDocument(vscode.Uri.file(file), file, emptyProject(), 1, new PluginRegistry());
  try {
    await doc.whenReady();
    const speed = doc.conditionNames().find((name) => name.name === 'Speed')!;
    doc.setTableCondition('[Brake] == 1');
    assert.deepEqual(doc.signalTablePage([speed.id], 0, 100).rows.map((row) => row.timestamp), [1, 3]);
    const saveFiltered = doc.prepareSignalCsv([speed.id], 'relative');

    doc.setTableCondition('[Brake] > 1');
    const saveEmpty = doc.prepareSignalCsv([speed.id], 'relative');
    const output = path.join(root, 'output.csv');
    await saveFiltered(output);
    assert.equal(fs.readFileSync(output, 'utf8'), 'TIME(S),Speed\n1,13\n3,15\n');
    await saveEmpty(output);
    assert.equal(fs.readFileSync(output, 'utf8'), 'TIME(S),Speed\n');
  } finally { doc.dispose(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('Table treats zero as present and a blank CSV cell as absent', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigmixa-table-presence-'));
  const file = path.join(root, 'run.csv');
  fs.writeFileSync(file, 'Time,Speed,Brake Pressure\n0,12,\n1,13,0\n2,14,2\n');
  const doc = new RawLogDocument(vscode.Uri.file(file), file, emptyProject(), 1, new PluginRegistry());
  try {
    await doc.whenReady();
    const ids = doc.conditionNames().map(({ id }) => id);
    const times = (text: string) => {
      doc.setTableCondition(text);
      return doc.signalTablePage(ids, 0, 100).rows.map((row) => row.timestamp);
    };
    assert.deepEqual(times('[Brake Pressure]'), [1, 2]);
    assert.deepEqual(times('not [Brake Pressure]'), [0]);
    assert.deepEqual(times('dir == Rx and [Brake Pressure]'), [], 'CSV rows have no CAN direction');

    const speed = doc.conditionNames().find((name) => name.name === 'Speed')!.id;
    doc.setTableCondition('[Brake Pressure]');
    const pressureRows = (selected: readonly string[]) => doc.signalTablePage(selected, 0, 100).rows.map((row) => row.timestamp);
    assert.deepEqual(pressureRows([speed]), [], 'no matching rows until Brake Pressure is checked');
    assert.deepEqual(pressureRows(ids), [1, 2], 'checking the Signal reevaluates the same filter');
    assert.deepEqual(pressureRows([speed]), [], 'unchecking it reevaluates the same filter again');
    const csv = path.join(root, 'filtered.csv');
    await doc.prepareSignalCsv([speed], 'relative')(csv);
    assert.equal(fs.readFileSync(csv, 'utf8'), 'TIME(S),Speed\n');
  } finally { doc.dispose(); fs.rmSync(root, { recursive: true, force: true }); }
});

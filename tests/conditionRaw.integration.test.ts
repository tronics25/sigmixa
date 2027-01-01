import test from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { RawLogDocument } from '../src/extension/editors/rawLogDocument';
import { PluginRegistry } from '../src/core/plugin/pluginHost';
import { emptyProject } from '../src/core/project/schema';
import { busEventMatches } from '../src/core/frame/busEventRows';
import type { BusEvent } from '../src/core/frame/busEvent';
import { conditionProblem } from '../src/webview/shared/conditionInput';
import { rawBoxFilter } from '../src/webview/raw/rawFormParts';
import { boxTimestamp, setTimeReference, setTimeSpanEnd } from '../src/webview/shared/timeDisplay';
import { importDbc } from '../src/core/dbc/dbc';

const signal = (id: string, name: string, byteOffset: number) => ({ id, name, unit: '', byteOffset, bitOffset: 0, lengthBits: 8, signedness: 'unsigned', byteOrder: 'big', conversion: { type: 'scale-offset', lsb: 1, lsbText: '1', offset: 0 } });

test('the RAW Log keeps the rows a condition matches, each by the values it carries', async () => {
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
    const query = async (condition: string, extra = {}) => {
      const request = { offset: 0, limit: 2000, filter: { condition, ...extra } };
      let result = doc.query(request, project, 1);
      while (result.complete === false) {
        await new Promise<void>(resolve => setImmediate(resolve));
        result = doc.query(request, project, 1);
      }
      return result;
    };
    const fast = await query('[Engine].[Speed] > 190');
    assert.equal(fast.total, 45, 'speed 191..199 five times; only Engine rows, not every row while it holds');
    assert.ok(fast.rows.every((row) => row.canId === '100'), JSON.stringify(fast.rows[0]));
    const both = await query('[Speed] > 150 and [Brake].[Pressed] == 1'); const engine = await query('[Engine] and [Speed] > 150 and [Brake].[Pressed] == 1');
    assert.deepEqual([...new Set(both.rows.map((row) => row.canId))].sort(), ['100', '200'], 'rows of both, each with the other at its last value');
    assert.ok(engine.total > 0 && engine.total < both.total && engine.rows.every((row) => row.canId === '100'), 'Engine rows alone');
    assert.equal((await query('[0x100].[Speed] > 190')).total, 45, 'a frame can be named by its CAN ID');
    assert.equal((await query('id == 0x200 and data[1] & 0x80 != 0 and dir == Tx')).total, 100, 'frame fields');
    assert.equal((await query('id == 0x200', { channel: 1 })).total, 0, 'with the other filters');
    assert.equal((await query('[Brake].[Pressed] changes')).total, 19, 'changes counts only the changes');
    assert.equal((await query('[Nope] > 1')).total, 0, 'an invalid condition shows nothing (the screen says why)');
    // Paging through the rows of one condition reuses what it matched: its Signals are not read again.
    const store = (doc as unknown as { signalStore: { rowReader: (ids: readonly string[]) => unknown } }).signalStore; const read = store.rowReader.bind(store); let reads = 0;
    store.rowReader = (ids) => { reads++; return read(ids); };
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
    assert.deepEqual(doc.conditionNames().map((name) => `${name.frame}.${name.name}`).sort(), ['Brake.Pressed', 'Engine.Speed']);
  } finally { doc.dispose(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('RAW Log and Table share PGN lookups and rebuild samples when the Frame turns PGN matching on', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigmixa-j1939-'));
  const file = path.join(root, 'j1939.asc');
  fs.writeFileSync(file, [
    'base hex timestamps absolute',
    '0 1 18F00400x Rx d 1 0A',
    '1 1 0CF00455x Rx d 1 14',
    '2 1 18F00555x Rx d 1 1E',
    '',
  ].join('\n'));
  const { frames } = importDbc(`BO_ ${(0x18f00400 | 0x80000000) >>> 0} Engine: 1 ECU\n SG_ Speed : 0|8@1+ (1,0) [0|255] "" ECU\n`);
  const project = { ...emptyProject(), frames };
  const doc = new RawLogDocument(vscode.Uri.file(file), file, project, 1, new PluginRegistry());
  try {
    await doc.whenReady();
    const request = { offset: 0, limit: 10, filter: {} };
    const table = () => doc.signalTablePage([frames[0].signals[0].id], 0, 10).total;
    assert.deepEqual(doc.query(request, project, 1).rows.map(row => row.name), ['Engine', '', '']);
    assert.equal(table(), 1);
    const node = (name: string, address: number) => ({ name, attributes: { NmStationAddress: address } });
    const next = { ...project, frames: [{ ...frames[0], j1939: true, transmitter: 'Engine', extraTransmitters: ['Trans'] }], database: { nodes: [node('Engine', 0), node('Trans', 0x55)] } };
    await doc.rebuildSignals(next, 2);
    assert.deepEqual(doc.query(request, next, 2).rows.map(row => row.name), ['Engine (18F00400)', 'Engine (0CF00455)', ''], 'one name for two CAN IDs is followed by the CAN ID');
    assert.equal(table(), 1, 'the other CAN ID has Signals of its own');
    assert.equal(doc.signalTablePage([`${frames[0].signals[0].id}@0CF00455`], 0, 10).total, 1);
    assert.deepEqual(doc.signalCatalog().map((item) => item.name), ['Speed (18F00400)', 'Speed (0CF00455)']);
  } finally { doc.dispose(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('a bracketed Signal alone matches the RAW frame that carries it, even if its value is zero', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigmixa-condition-presence-'));
  const file = path.join(root, 'presence.asc');
  fs.writeFileSync(file, [
    'base hex timestamps absolute',
    '0 1 100 Tx d 2 00 00',
    '1 1 200 Tx d 2 00 00',
    '1 1 100 Tx d 2 00 00',
    '2 1 200 Rx d 2 00 01',
    '3 1 200 Tx d 1 00',
    '4 1 200 Tx d 2 00 02',
    '',
  ].join('\n'));
  const project = { ...emptyProject(), frames: [
    { id: 'engine', name: 'Engine', canId: 0x100, extended: false, frameLength: 2, origin: { type: 'manual' }, signals: [signal('speed', 'Speed', 0)] },
    { id: 'brake', name: 'Brake', canId: 0x200, extended: false, frameLength: 2, origin: { type: 'manual' }, signals: [signal('pressure', 'Brake Pressure', 1)] },
  ] } as never;
  const doc = new RawLogDocument(vscode.Uri.file(file), file, project, 1, new PluginRegistry());
  try {
    await doc.whenReady();
    const names = doc.conditionNames();
    const text = 'dir == Tx and [Brake Pressure]';
    const box = rawBoxFilter(text, Number);
    assert.deepEqual(box, { condition: 'dir == Tx and [Brake Pressure]', direction: 'Tx' });
    assert.equal(conditionProblem(box.condition, names), undefined);
    assert.equal(conditionProblem(text, names, { frameFields: 'direction', signalPresence: true }), undefined);
    assert.ok(conditionProblem(box.condition, names, { frameFields: false }));
    const rows = (filter: { condition: string }) => doc.query({ offset: 0, limit: 100, filter }, project, 1).rows.map(({ time, canId }) => [time, canId]);
    assert.deepEqual(rows(box), [[1, '200'], [4, '200']], 'zero counts, and another frame at the same timestamp does not');
    assert.deepEqual(rows({ condition: text }), rows(box), 'same result when the direction is in the expression');
    assert.deepEqual(rows({ condition: '[Brake].[Brake Pressure]' }), [[1, '200'], [2, '200'], [4, '200']]);
    assert.deepEqual(rows({ condition: 'not [Brake Pressure]' }), [[0, '100'], [1, '100'], [3, '200']], 'no sample on the short frame');
    assert.deepEqual(rows({ condition: '[Brake Pressure] and [Brake Pressure] > 0' }), [[2, '200'], [4, '200']]);
    assert.deepEqual(rows({ condition: '[Brake Pressure] or id == 0x100' }), [[0, '100'], [1, '200'], [1, '100'], [2, '200'], [4, '200']]);
    const table = (expression: string) => {
      doc.setTableCondition(expression);
      return doc.signalTablePage(['speed', 'pressure'], 0, 100).rows.map((row) => row.timestamp);
    };
    assert.deepEqual(table('[Brake Pressure]'), [1, 2, 4]);
    assert.deepEqual(table(text), [1, 4], 'Table reads direction from each row’s frame');
    assert.deepEqual(table('not [Brake Pressure]'), [0, 1], 'the other row at the same timestamp stays separate');
    assert.equal(await doc.findConditionIntervals({ start: '[Brake Pressure]', margin: 0 }, () => false), undefined);
  } finally { doc.dispose(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('C191: in a log with a Signal named Rx, `dir == Rx` keeps the Rx rows as the direction filter does, also beside a time bound', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigmixa-condition-dir-'));
  (vscode.workspace as any).workspaceFolders = [{ uri: vscode.Uri.file(root) }];
  (vscode.workspace as any).getWorkspaceFolder = () => vscode.workspace.workspaceFolders![0];
  const file = path.join(root, 'run.asc');
  const lines = ['base hex timestamps absolute'];
  for (let index = 0; index < 200; index++) lines.push(`${(index / 10).toFixed(6)} 1 ${index % 2 ? '100 Rx' : '200 Tx'} d 1 ${(index % 50).toString(16).padStart(2, '0')}`);
  fs.writeFileSync(file, lines.join('\n') + '\n');
  const project = { ...emptyProject(), frames: [
    { id: 'link', name: 'Link', canId: 0x100, extended: false, frameLength: 1, origin: { type: 'manual' }, signals: [signal('rx', 'Rx', 0)] },
    { id: 'other', name: 'Other', canId: 0x200, extended: false, frameLength: 1, origin: { type: 'manual' }, signals: [signal('tx', 'Tx', 0)] },
  ] } as never;
  const doc = new RawLogDocument(vscode.Uri.file(file), file, project, 1, new PluginRegistry());
  try {
    await doc.whenReady();
    const total = (filter: object) => doc.query({ offset: 0, limit: 1000, filter }, project, 1).total;
    const rx = total({ direction: 'Rx' }); assert.equal(rx, 100);
    assert.equal(total({ condition: 'dir == Rx' }), rx, 'the condition means what the direction filter means');
    // `dir == Rx and time > 10` in the box: the time bound goes to the filter, `dir == Rx` stays the condition.
    assert.equal(total({ condition: 'dir == Rx', timeStart: 10, timeStartExclusive: true }), total({ direction: 'Rx', timeStart: 10, timeStartExclusive: true }));
    assert.equal(total({ condition: 'dir == Rx and time > 10' }), total({ direction: 'Rx', timeStart: 10, timeStartExclusive: true }), 'combined in the condition too');
    assert.equal(total({ condition: 'dir != Tx' }), rx);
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

test('C190: time is read by how it is written: a clock time and Unix seconds select the same rows as the same moment in seconds from the start', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigmixa-condition-clock-'));
  (vscode.workspace as any).workspaceFolders = [{ uri: vscode.Uri.file(root) }];
  (vscode.workspace as any).getWorkspaceFolder = () => vscode.workspace.workspaceFolders![0];
  const file = path.join(root, 'run.asc');
  const lines = ['base hex timestamps absolute'];
  for (let index = 0; index < 100; index++) lines.push(`${(5 + index / 10).toFixed(6)} 1 100 Rx d 1 00`);
  fs.writeFileSync(file, lines.join('\n') + '\n');
  const doc = new RawLogDocument(vscode.Uri.file(file), file, emptyProject(), 1, new PluginRegistry());
  try {
    await doc.whenReady();
    // As an ASC log with a `date` line has it: timestamps are seconds from the start, which was 2026-08-30 10:00:00.
    const start = Date.UTC(2026, 7, 30, 10, 0, 0) / 1000;
    (doc as unknown as { reference: unknown }).reference = { start, offset: start };
    const total = (condition: string) => doc.query({ offset: 0, limit: 1000, filter: { condition } }, emptyProject(), 1).total;
    for (const [operator, expected] of [['>=', 80], ['>', 79]] as const) {
      assert.equal(total(`time ${operator} 7`), expected, `time ${operator} 7`);
      for (const written of ['10:00:07', '10:00:07.000', '2026-08-30T10:00:07', String(start + 7)]) {
        assert.equal(total(`time ${operator} ${written}`), expected, `time ${operator} ${written} alone`);
        assert.equal(total(`time ${operator} ${written} or id == 0x7FF`), expected, `time ${operator} ${written} with or`);
      }
    }
    assert.equal(total('time >= 10:00:07 and time <= 10:00:07.5'), 6, 'a clock range');
    // Bus events read time the same way.
    const reference = { start, offset: start };
    const event = (timestamp: number) => ({ kind: 'errorFrame', timestamp, channel: 1 }) as BusEvent;
    assert.deepEqual([6, 7, 8].map((timestamp) => busEventMatches(event(timestamp), { condition: 'time >= 10:00:07' }, [], reference as never)), [false, true, true]);
    assert.deepEqual([6, 7, 8].map((timestamp) => busEventMatches(event(timestamp), { condition: `time >= ${start + 7} or ch == 9` }, [], reference as never)), [false, true, true]);
  } finally { doc.dispose(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('C190: in a log without a measurement start, a clock time or Unix seconds is an error, not a guess', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigmixa-condition-nostart-'));
  (vscode.workspace as any).workspaceFolders = [{ uri: vscode.Uri.file(root) }];
  (vscode.workspace as any).getWorkspaceFolder = () => vscode.workspace.workspaceFolders![0];
  const file = path.join(root, 'run.asc');
  const lines = ['base hex timestamps absolute'];
  for (let index = 0; index < 100; index++) lines.push(`${(5 + index / 10).toFixed(6)} 1 100 Rx d 1 00`);
  fs.writeFileSync(file, lines.join('\n') + '\n');
  const doc = new RawLogDocument(vscode.Uri.file(file), file, emptyProject(), 1, new PluginRegistry());
  try {
    await doc.whenReady();
    const total = (condition: string) => doc.query({ offset: 0, limit: 1000, filter: { condition } }, emptyProject(), 1).total;
    assert.equal(total('time >= 7'), 80, 'seconds are the log\'s seconds');
    for (const condition of ['time >= 10:00:07', 'time >= 10:00:07 or id == 0x7FF', 'time >= 1790000000']) {
      assert.equal(total(condition), 0, `${condition}: no row`);
      const problem = conditionProblem(condition, [], { timeReference: undefined });
      assert.ok(problem && /measurement start/.test(problem.message) && /計測開始/.test(problem.japanese), `${condition}: ${problem?.message}`);
      assert.equal(condition.slice(problem!.start, problem!.end), condition.includes(':') ? '10:00:07' : '1790000000', 'the time is marked');
    }
    assert.equal(conditionProblem('time >= 7', [], { timeReference: undefined }), undefined);
  } finally { doc.dispose(); fs.rmSync(root, { recursive: true, force: true }); }
});

/** A RAW Log of an ASC file with one frame every `step` seconds from 0 to `seconds`, started at `start` on the clock. */
async function clockLog(name: string, start: number, seconds: number, step: number, run: (total: (condition: string) => number) => void): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `sigmixa-condition-${name}-`));
  (vscode.workspace as any).workspaceFolders = [{ uri: vscode.Uri.file(root) }];
  (vscode.workspace as any).getWorkspaceFolder = () => vscode.workspace.workspaceFolders![0];
  const file = path.join(root, 'run.asc');
  const lines = ['base hex timestamps absolute'];
  for (let time = 0; time <= seconds; time += step) lines.push(`${time.toFixed(6)} 1 100 Rx d 1 00`);
  fs.writeFileSync(file, lines.join('\n') + '\n');
  const doc = new RawLogDocument(vscode.Uri.file(file), file, emptyProject(), 1, new PluginRegistry());
  try {
    await doc.whenReady();
    (doc as unknown as { reference: unknown }).reference = { start, offset: start };
    run((condition) => doc.query({ offset: 0, limit: 100_000, filter: { condition } }, emptyProject(), 1).total);
  } finally { doc.dispose(); fs.rmSync(root, { recursive: true, force: true }); }
}

test('C190: a clock time earlier than the start is on the start\'s date: `time >= 09:00` in a log from 10:00 keeps every row', async () => {
  await clockLog('morning', Date.UTC(2026, 7, 30, 10, 0, 0) / 1000, 600, 10, (total) => {
    assert.equal(total('time >= 09:00'), 61, 'every row');
    assert.equal(total('time >= 09:00 or id == 0x7FF'), 61, 'with or');
    assert.equal(total('time <= 09:00'), 0, 'no row');
    assert.equal(total('time >= 10:05'), 31, 'a time within the log');
  });
});

test('C190: in a log past midnight a clock time earlier than the start is the next day\'s, when the log reaches it', async () => {
  const eleven = Date.UTC(2026, 7, 30, 23, 0, 0) / 1000;
  // 23:00 to 01:00: 00:30 is 90 minutes after the start.
  await clockLog('midnight', eleven, 7200, 60, (total) => {
    assert.equal(total('time >= 00:30'), 31, 'the rows from 00:30 the next day');
    assert.equal(total('time >= 00:30 or id == 0x7FF'), 31, 'with or');
    assert.equal(total('time >= 23:30 and time < 00:30'), 60, 'from 23:30 to 00:30');
  });
  // 23:00 to 23:50: the log does not reach 00:30, so it is the start's date: before the start.
  await clockLog('before-midnight', eleven, 3000, 60, (total) => {
    assert.equal(total('time >= 00:30'), 51, 'every row');
    assert.equal(total('time <= 00:30'), 0, 'no row');
  });
});

test('C192: a time in the condition and a row\'s time are compared exactly: `time > 10:00:00.1` leaves out the row 0.1 s after a 10:00:00 start', async () => {
  const start = Date.UTC(2026, 7, 30, 10, 0, 0) / 1000;
  // An ASC log (timestamps from the start) and a BLF-like one (timestamps on the clock), a row every 0.1 s for 1 s.
  for (const [name, offset] of [['asc', start], ['blf', 0]] as const) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `sigmixa-condition-exact-${name}-`));
    (vscode.workspace as any).workspaceFolders = [{ uri: vscode.Uri.file(root) }];
    (vscode.workspace as any).getWorkspaceFolder = () => vscode.workspace.workspaceFolders![0];
    const file = path.join(root, 'run.asc');
    const lines = ['base hex timestamps absolute'];
    // Written as the file has them: `0.100000`, or `1788084000.100000` on the clock.
    const base = offset ? 0 : start;
    for (let index = 0; index <= 10; index++) lines.push(`${index === 10 ? `${base + 1}.000000` : `${base}.${index}00000`} 1 100 Rx d 1 00`);
    fs.writeFileSync(file, lines.join('\n') + '\n');
    const reference = { start, offset };
    const doc = new RawLogDocument(vscode.Uri.file(file), file, emptyProject(), 1, new PluginRegistry());
    try {
      await doc.whenReady();
      (doc as unknown as { reference: unknown }).reference = reference;
      assert.equal(doc.query({ offset: 0, limit: 100, filter: {} }, emptyProject(), 1).total, 11);
      const total = (filter: object) => doc.query({ offset: 0, limit: 100, filter }, emptyProject(), 1).total;
      setTimeReference(reference as never);
      try {
        for (const written of ['10:00:00.1', '10:00:00.100000', '2026-08-30T10:00:00.1', `${start}.1`, '0.1']) {
          for (const [operator, expected] of [['>', 9], ['>=', 10], ['<', 1], ['<=', 2]] as const) {
            const text = `time ${operator} ${written}`;
            assert.equal(total({ condition: text }), expected, `${name}: ${text} as a condition`);
            assert.equal(total({ condition: `${text} or id == 0x7FF` }), expected, `${name}: ${text} with or`);
            assert.equal(total(rawBoxFilter(text, boxTimestamp)), expected, `${name}: ${text} in the box (a time bound)`);
          }
          const event = (seconds: number) => ({ kind: 'errorFrame', timestamp: (offset ? 0 : start) + seconds, channel: 1 }) as BusEvent;
          assert.deepEqual([0, 0.1, 0.2].map((seconds) => busEventMatches(event(seconds), { condition: `time > ${written}` }, [], reference as never)), [false, false, true], `${name}: bus events, ${written}`);
        }
      } finally { setTimeReference(undefined); }
    } finally { doc.dispose(); fs.rmSync(root, { recursive: true, force: true }); }
  }
});

test('C193: the log\'s span is its frames, bus events and measured values: bus events after the last frame past midnight are within it', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigmixa-condition-span-'));
  (vscode.workspace as any).workspaceFolders = [{ uri: vscode.Uri.file(root) }];
  (vscode.workspace as any).getWorkspaceFolder = () => vscode.workspace.workspaceFolders![0];
  const file = path.join(root, 'run.asc');
  // Started 23:58; frames to 23:59, error frames at 00:01 and 00:03 the next day.
  const lines = ['base hex timestamps absolute', '0.000000 1 100 Rx d 1 00', '60.000000 1 100 Rx d 1 00', '180.000000 1 ErrorFrame', '300.000000 1 ErrorFrame'];
  fs.writeFileSync(file, lines.join('\n') + '\n');
  const doc = new RawLogDocument(vscode.Uri.file(file), file, emptyProject(), 1, new PluginRegistry());
  try {
    await doc.whenReady();
    const start = Date.UTC(2026, 7, 30, 23, 58, 0) / 1000;
    const reference = { start, offset: start };
    (doc as unknown as { reference: unknown }).reference = reference;
    assert.equal(doc.timeEnd, 300, 'the last record is the 00:03 error frame');
    assert.deepEqual(doc.timelineRange, { start: 0, end: 300 });
    const events = (filter: object) => doc.query({ offset: 0, limit: 100, filter: { ...filter, busEvents: true } }, emptyProject(), 1).rows.map((row) => row.time);
    assert.deepEqual(events({}), [180, 300]);
    assert.deepEqual(events({ condition: 'time >= 00:02' }), [300], '00:02 is the next day\'s: only the 00:03 event');
    assert.deepEqual(events({ condition: 'time >= 00:02 or ch == 9' }), [300], 'with or');
    // The box's bound, read with the end the screen is sent.
    setTimeReference(reference as never); setTimeSpanEnd(doc.timeEnd);
    try { assert.deepEqual(events(rawBoxFilter('time >= 00:02', boxTimestamp)), [300], 'in the box (a time bound)'); }
    finally { setTimeReference(undefined); setTimeSpanEnd(undefined); }
  } finally { doc.dispose(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('C199: a RAW hold sees clock transitions between frames and uses the received frame fields', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigmixa-raw-clock-hold-'));
  const file = path.join(root, 'run.asc');
  fs.writeFileSync(file, [
    'base hex timestamps absolute',
    '0 1 ErrorFrame',
    '2 1 100 Rx d 1 0A',
    '15 1 100 Rx d 1 0A',
    '20 1 100 Tx d 1 0A',
    '25 1 100 Rx d 1 0A',
    '',
  ].join('\n'));
  const project = emptyProject();
  const doc = new RawLogDocument(vscode.Uri.file(file), file, project, 1, new PluginRegistry());
  try {
    await doc.whenReady();
    const rows = (text: string) => doc.query({ offset: 0, limit: 100, filter: rawBoxFilter(text, Number) }, project, 1).rows.map((row) => row.time);
    assert.deepEqual(rows('time >= 10 for 1s'), [15, 20, 25]);
    assert.deepEqual(rows('dir == Rx and time >= 10 for 1s'), [15, 25], 'the Tx row between belongs to another stream');
    assert.deepEqual(rows('time >= data[0] for 1s'), [15, 25], 'the boundary can use the previously received payload of the same stream');
    assert.deepEqual(rows('time >= 0 for 1s'), [2, 15, 20, 25], 'a clock-only hold can start before the first frame');
    assert.deepEqual(rows('not dir == Tx and time >= 0 for 1s'), [2, 15, 25], 'what only chooses rows does not delay it');
  } finally { doc.dispose(); fs.rmSync(root, { recursive: true, force: true }); }
});

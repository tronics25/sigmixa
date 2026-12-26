import test from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { RawLogDocument, type FindResult } from '../src/extension/editors/rawLogDocument';
import { PluginRegistry } from '../src/core/plugin/pluginHost';
import { emptyProject } from '../src/core/project/schema';
import type { FrameFilter } from '../src/core/frame/frameStore';

const signal = (id: string, name: string, byteOffset: number) => ({ id, name, unit: '', byteOffset, bitOffset: 0, lengthBits: 8, signedness: 'unsigned', byteOrder: 'big', conversion: { type: 'scale-offset', lsb: 1, lsbText: '1', offset: 0 } });

/** Engine 0x100 every 10 ms on CH1 (speed = index % 200), Brake 0x200 on CH2 every 100 ms; `extra`: more lines. */
async function openLog(name: string, extra: (lines: string[], index: number) => void = () => {}, frames = 1000): Promise<{ doc: RawLogDocument; project: never; done(): void }> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `sigmixa-find-${name}-`));
  (vscode.workspace as any).workspaceFolders = [{ uri: vscode.Uri.file(root) }];
  (vscode.workspace as any).getWorkspaceFolder = () => vscode.workspace.workspaceFolders![0];
  const file = path.join(root, 'run.asc'); const lines = ['base hex timestamps absolute'];
  for (let index = 0; index < frames; index++) {
    const time = index / 100;
    lines.push(`${time.toFixed(6)} 1 100 Rx d 1 ${(index % 200).toString(16).padStart(2, '0')}`);
    if (index % 10 === 5) lines.push(`${(time + 0.001).toFixed(6)} 2 200 Tx d 2 ${(Math.floor(index / 50) % 2).toString(16).padStart(2, '0')} 80`);
    extra(lines, index);
  }
  fs.writeFileSync(file, lines.join('\n') + '\n');
  const project = { ...emptyProject(), frames: [
    { id: 'engine', name: 'Engine', canId: 0x100, extended: false, frameLength: 1, origin: { type: 'manual' }, signals: [signal('speed', 'Speed', 0)] },
    { id: 'brake', name: 'Brake', canId: 0x200, extended: false, frameLength: 2, origin: { type: 'manual' }, signals: [signal('pressed', 'Pressed', 0)] },
  ] } as never;
  const doc = new RawLogDocument(vscode.Uri.file(file), file, project, 1, new PluginRegistry());
  await doc.whenReady(); doc.conditionNames(project, 1);
  return { doc, project, done: () => { doc.dispose(); fs.rmSync(root, { recursive: true, force: true }); } };
}

/** The rows a page marks found, over every row of the filter. */
function foundRows(doc: RawLogDocument, project: never, filter: FrameFilter | undefined, find: FrameFilter): number[] {
  const rows: number[] = []; let offset = 0; let total = Infinity;
  while (offset < total) {
    let page = doc.query({ offset, limit: 2000, filter }, project, 1, find);
    const deadline = Date.now() + 5000;
    while (page.complete === false && page.rows.length < 2000 && Date.now() < deadline) {
      page = doc.query({ offset, limit: 2000, filter }, project, 1, find);
    }
    total = page.total;
    page.rows.forEach((row, index) => { if (row.found) rows.push(page.offset + index); });
    offset += 2000;
  }
  return rows;
}

/** A time-sliced scan can need more than one turn even on a small fixture when the test runner is busy. */
async function settledFind(read: () => FindResult): Promise<FindResult> {
  const deadline = Date.now() + 5000;
  for (;;) {
    const result = read();
    if (result.complete) return result;
    assert.ok(Date.now() < deadline, 'find scan completed');
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

/** Every match, going next from the start until it wraps. */
function walk(go: (from: number | undefined, direction: 'first' | 'next' | 'previous') => { row?: number; index?: number; total: number }): number[] {
  const rows: number[] = []; let from: number | undefined;
  for (let guard = 0; guard < 5000; guard++) {
    const result = go(from, from === undefined ? 'first' : 'next'); if (result.row === undefined || rows.includes(result.row)) break;
    assert.equal(result.index, rows.length, 'the match number counts up'); rows.push(result.row); from = result.row;
  }
  return rows;
}

test('RAW find: matches inside the filter, rows as the filter lists them, wrapping both ways', async () => {
  const { doc, project, done } = await openLog('raw');
  try {
    const filter: FrameFilter = { channel: 1 };
    const find: FrameFilter = { condition: '[Engine].[Speed] > 190' };
    const go = (from: number | undefined, direction: 'first' | 'next' | 'previous' | 'count') => doc.rawFind({ filter, find, from, direction }, project, 1);
    const first = await settledFind(() => go(0, 'first'));
    assert.equal(first.total, 45); assert.ok(first.complete); assert.equal(first.row, 191); assert.equal(first.index, 0);
    assert.equal(go(191, 'first').row, 191, 'a new search starts at the current row');
    assert.equal(go(191, 'next').row, 192);
    assert.equal(go(191, 'previous').row, 999, 'before the first match it wraps to the last');
    assert.equal(go(999, 'next').row, 191, 'after the last it wraps to the first');
    assert.deepEqual(go(192, 'count'), { total: 45, complete: true, index: 1 });
    assert.deepEqual(go(10, 'count'), { total: 45, complete: true }, 'a row that is no match has no number');
    assert.equal(go(undefined, 'previous').row, 999);
    // The rows the page marks are the rows the find goes to.
    assert.deepEqual(foundRows(doc, project, filter, find), walk(go));
    // Without the filter the Brake rows lie between: the rows shift, the count stays.
    const all = (from: number | undefined, direction: 'first' | 'next' | 'previous') => doc.rawFind({ find, from, direction }, project, 1);
    await settledFind(() => all(undefined, 'first'));
    const unfiltered = walk(all);
    assert.equal(unfiltered.length, 45); assert.deepEqual(foundRows(doc, project, undefined, find), unfiltered);
    assert.equal(doc.query({ offset: unfiltered[0], limit: 1 }, project, 1).rows[0].canId, '100');
    // A keyword, as the filter reads it.
    assert.equal((await settledFind(() => doc.rawFind({ find: { search: '200' }, direction: 'first', from: 0 }, project, 1))).total, 100);
    assert.equal(doc.rawFind({ filter, find: { search: '200' }, direction: 'first', from: 0 }, project, 1).row, undefined, 'the filter hides every match');
    assert.equal(doc.rawFind({ find: { condition: '[Nope] > 1' }, direction: 'first' }, project, 1).total, 0, 'an invalid search finds nothing');
    // The filter's own condition still pages while the find's condition is used (each keeps what it matched).
    const both = { condition: '[Speed] > 150' };
    const page = doc.query({ offset: 0, limit: 2000, filter: both }, project, 1, find);
    assert.equal((await settledFind(() => doc.rawFind({ filter: both, find, from: 0, direction: 'first' }, project, 1))).row, page.rows.findIndex((row) => row.found));
  } finally { done(); }
});

test('RAW find: bus events lie between the frames and are found by what they show', async () => {
  const { doc, project, done } = await openLog('bus', (lines, index) => { if (index % 100 === 50) lines.push(`${(index / 100 + 0.0005).toFixed(6)} 1 ErrorFrame`); });
  try {
    const filter: FrameFilter = { channel: 1 };
    const find: FrameFilter = { condition: '[Engine].[Speed] > 190' };
    const go = (from: number | undefined, direction: 'first' | 'next' | 'previous') => doc.rawFind({ filter, find, from, direction }, project, 1);
    await settledFind(() => go(undefined, 'first'));
    const rows = walk(go);
    assert.equal(rows.length, 45); assert.deepEqual(foundRows(doc, project, filter, find), rows, 'frame rows shift past the events before them');
    assert.ok(rows[0] > 191, String(rows[0]));
    const goEvent = (from: number | undefined, direction: 'first' | 'next' | 'previous') => doc.rawFind({ filter, find: { search: 'error' }, from, direction }, project, 1);
    await settledFind(() => goEvent(undefined, 'first'));
    const events = walk(goEvent);
    assert.equal(events.length, 10); assert.deepEqual(foundRows(doc, project, filter, { search: 'error' }), events);
    assert.ok(events.every((row) => doc.query({ offset: row, limit: 1, filter }, project, 1).rows[0].busEvent), 'the found rows are the events');
    // Listing bus events only, the rows are the events.
    assert.deepEqual(walk((from, direction) => doc.rawFind({ filter: { busEvents: true }, find: { search: 'error' }, from, direction }, project, 1)), Array.from({ length: 10 }, (_, index) => index));
  } finally { done(); }
});

test('RAW find uses the same bus event rows as the page when frame timestamps go backwards', async () => {
  const { doc, project, done } = await openLog('bus-order', (lines, index) => {
    if (index === 0) lines.push('0.008 1 100 Rx d 1 01', '0.004 1 100 Rx d 1 02', '0.006 1 ErrorFrame');
  });
  try {
    for (const filter of [undefined, { channel: 1 }]) {
      const event = { search: 'error' };
      const target = await settledFind(() => doc.rawFind({ filter, find: event, direction: 'first' }, project, 1));
      assert.equal(target.total, 1);
      const marked = foundRows(doc, project, filter, event);
      assert.deepEqual([target.row], marked);
      const frame = { search: '02' };
      const go = (from: number | undefined, direction: 'first' | 'next' | 'previous') => doc.rawFind({ filter, find: frame, from, direction }, project, 1);
      await settledFind(() => go(undefined, 'first'));
      assert.deepEqual(walk(go), foundRows(doc, project, filter, frame));
    }
  } finally { done(); }
});

test('Table find: the rows of the Table\'s condition the find\'s condition matches', async () => {
  const { doc, project, done } = await openLog('table');
  try {
    const ids = ['speed', 'pressed'];
    doc.setTableCondition('[Brake].[Pressed] == 1');
    const shown = doc.signalTablePage(ids, 0, 2000) as { total: number; rows: readonly { timestamp: number }[] };
    const query = 'frames while [Speed] > 190';
    const go = (from: number | undefined, direction: 'first' | 'next' | 'previous') => doc.signalTableFind(ids, query, from, direction);
    assert.equal(doc.signalTablePage(ids, 0, 20, query).found, undefined, 'paging does not evaluate the find');
    const first = (await go(undefined, 'first'))!;
    assert.ok(first.total > 0 && first.total < shown.total, `${first.total} of ${shown.total}`);
    const rows = [first.row!];
    while (rows.length < first.total) {
      const result = (await go(rows.at(-1), 'next'))!;
      assert.equal(result.index, rows.length);
      rows.push(result.row!);
    }
    const page = doc.signalTablePage(ids, 0, 2000, query);
    assert.deepEqual([...page.found!], rows, 'the page marks the rows the find goes to');
    assert.equal((await go(rows[0], 'previous'))?.row, rows.at(-1));
    assert.deepEqual(await doc.signalTableFind(ids, query, rows[1], 'count'), { total: rows.length, complete: true, index: 1 });
    doc.setTableCondition('');
    assert.equal((await doc.signalTableFind(ids, '[Speed] > 190', 0, 'first'))?.total, 45, 'without the Table\'s condition: the Engine rows');
    assert.equal((await doc.signalTableFind(ids, query, 0, 'first'))?.total, 50, '45 Engine rows and 5 Brake rows while Speed is over 190');
    assert.equal((await doc.signalTableFind(ids, '[Speed] >', 0, 'first'))?.total, 0, 'an invalid search finds nothing');
  } finally { done(); }
});


test('Table find can be cancelled between chunks and keeps pages available while it runs', async () => {
  const { doc, done } = await openLog('table-cancel', undefined, 10_000);
  try {
    const ids = ['speed'];
    const query = '[Speed] > 190';
    let stopped = false;
    const waiting = doc.signalTableFind(ids, query, undefined, 'first', () => stopped);
    const page = doc.signalTablePage(ids, 0, 20, query);
    assert.equal(page.total, 10_000);
    assert.equal(page.found, undefined);
    stopped = true;
    assert.equal(await waiting, undefined);
    const moved = doc.signalTableFind(ids, query, undefined, 'first');
    doc.setTableCondition('time >= 50');
    assert.equal((await moved)?.total, 225, 'changing the filter during the scan applies to its result');
    doc.setTableCondition('');
    assert.equal((await doc.signalTableFind(ids, query, undefined, 'first'))?.total, 450);
  } finally { done(); }
});

test('Table find respects selected Signals and the visible rows of a CSV log', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigmixa-find-csv-'));
  const file = path.join(root, 'measured.csv');
  fs.writeFileSync(file, 'Time,Speed,Brake\n0,0,0\n1,1,0\n2,2,1\n3,2,0\n');
  const doc = new RawLogDocument(vscode.Uri.file(file), file, emptyProject(), 1, new PluginRegistry());
  try {
    await doc.whenReady();
    const names = doc.conditionNames();
    const speed = names.find((item) => item.name === 'Speed')!.id;
    const brake = names.find((item) => item.name === 'Brake')!.id;
    doc.setTableCondition('time >= 2');
    assert.equal((await doc.signalTableFind([speed], '[Brake]', undefined, 'first'))?.total, 0);
    const result = await doc.signalTableFind([speed, brake], '[Brake] == 1', undefined, 'first');
    assert.deepEqual(result, { row: 0, index: 0, total: 1, complete: true });
    const page = doc.signalTablePage([speed, brake], 0, 10, '[Brake] == 1');
    assert.deepEqual([...page.found!], [0]);
    assert.equal(page.rows[0].timestamp, 2);
  } finally { doc.dispose(); fs.rmSync(root, { recursive: true, force: true }); }
});

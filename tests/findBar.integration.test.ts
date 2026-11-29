import test from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { RawLogDocument } from '../src/extension/editors/rawLogDocument';
import { PluginRegistry } from '../src/core/plugin/pluginHost';
import { emptyProject } from '../src/core/project/schema';
import type { FrameFilter } from '../src/core/frame/frameStore';

const signal = (id: string, name: string, byteOffset: number) => ({ id, name, unit: '', byteOffset, bitOffset: 0, lengthBits: 8, signedness: 'unsigned', byteOrder: 'big', conversion: { type: 'scale-offset', lsb: 1, lsbText: '1', offset: 0 } });

/** Engine 0x100 every 10 ms on CH1 (speed = index % 200), Brake 0x200 on CH2 every 100 ms; `extra`: more lines. */
async function openLog(name: string, extra: (lines: string[], index: number) => void = () => {}): Promise<{ doc: RawLogDocument; project: never; done(): void }> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `sigmixa-find-${name}-`));
  (vscode.workspace as any).workspaceFolders = [{ uri: vscode.Uri.file(root) }];
  (vscode.workspace as any).getWorkspaceFolder = () => vscode.workspace.workspaceFolders![0];
  const file = path.join(root, 'run.asc'); const lines = ['base hex timestamps absolute'];
  for (let index = 0; index < 1000; index++) {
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
    const page = doc.query({ offset, limit: 2000, filter }, project, 1, find); total = page.total;
    page.rows.forEach((row, index) => { if (row.found) rows.push(page.offset + index); });
    offset += 2000;
  }
  return rows;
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
    const first = go(0, 'first');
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
    const unfiltered = walk(all);
    assert.equal(unfiltered.length, 45); assert.deepEqual(foundRows(doc, project, undefined, find), unfiltered);
    assert.equal(doc.query({ offset: unfiltered[0], limit: 1 }, project, 1).rows[0].canId, '100');
    // A keyword, as the filter reads it.
    assert.equal(doc.rawFind({ find: { search: '200' }, direction: 'first', from: 0 }, project, 1).total, 100);
    assert.equal(doc.rawFind({ filter, find: { search: '200' }, direction: 'first', from: 0 }, project, 1).row, undefined, 'the filter hides every match');
    assert.equal(doc.rawFind({ find: { condition: '[Nope] > 1' }, direction: 'first' }, project, 1).total, 0, 'an invalid search finds nothing');
    // The filter's own condition still pages while the find's condition is used (each keeps what it matched).
    const both = { condition: '[Speed] > 150' };
    const page = doc.query({ offset: 0, limit: 2000, filter: both }, project, 1, find);
    assert.equal(doc.rawFind({ filter: both, find, from: 0, direction: 'first' }, project, 1).row, page.rows.findIndex((row) => row.found));
  } finally { done(); }
});

test('RAW find: bus events lie between the frames and are found by what they show', async () => {
  const { doc, project, done } = await openLog('bus', (lines, index) => { if (index % 100 === 50) lines.push(`${(index / 100 + 0.0005).toFixed(6)} 1 ErrorFrame`); });
  try {
    const filter: FrameFilter = { channel: 1 };
    const find: FrameFilter = { condition: '[Engine].[Speed] > 190' };
    const go = (from: number | undefined, direction: 'first' | 'next' | 'previous') => doc.rawFind({ filter, find, from, direction }, project, 1);
    const rows = walk(go);
    assert.equal(rows.length, 45); assert.deepEqual(foundRows(doc, project, filter, find), rows, 'frame rows shift past the events before them');
    assert.ok(rows[0] > 191, String(rows[0]));
    const events = walk((from, direction) => doc.rawFind({ filter, find: { search: 'error' }, from, direction }, project, 1));
    assert.equal(events.length, 10); assert.deepEqual(foundRows(doc, project, filter, { search: 'error' }), events);
    assert.ok(events.every((row) => doc.query({ offset: row, limit: 1, filter }, project, 1).rows[0].busEvent), 'the found rows are the events');
    // Listing bus events only, the rows are the events.
    assert.deepEqual(walk((from, direction) => doc.rawFind({ filter: { busEvents: true }, find: { search: 'error' }, from, direction }, project, 1)), Array.from({ length: 10 }, (_, index) => index));
  } finally { done(); }
});

test('Table find: the rows of the Table\'s condition the find\'s condition matches', async () => {
  const { doc, project, done } = await openLog('table');
  try {
    const ids = ['speed', 'pressed'];
    doc.setTableCondition('[Brake].[Pressed] == 1');
    const shown = doc.signalTablePage(ids, 0, 2000) as { total: number; rows: readonly { timestamp: number }[] };
    const go = (from: number | undefined, direction: 'first' | 'next' | 'previous') => doc.signalTableFind(ids, '[Speed] > 190', from, direction);
    const rows = walk(go);
    assert.ok(rows.length > 0 && rows.length < shown.total, `${rows.length} of ${shown.total}`);
    const page = doc.signalTablePage(ids, 0, 2000, '[Speed] > 190') as { found?: ReadonlySet<number>; rows: readonly unknown[] };
    assert.deepEqual([...page.found!], rows, 'the page marks the rows the find goes to');
    assert.equal(go(rows[0], 'previous').row, rows.at(-1));
    assert.deepEqual(doc.signalTableFind(ids, '[Speed] > 190', rows[1], 'count'), { total: rows.length, complete: true, index: 1 });
    doc.setTableCondition('');
    assert.equal(doc.signalTableFind(ids, '[Speed] > 190', 0, 'first').total, 50, 'without the Table\'s condition: 45 Engine rows and 5 Brake rows while Speed is over 190');
    assert.equal(doc.signalTableFind(ids, '[Speed] >', 0, 'first').total, 0, 'an invalid search finds nothing');
  } finally { done(); }
});

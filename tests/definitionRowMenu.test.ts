import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { copiedRows, rowMenuItems, rowsText } from '../src/webview/frame-editor/definitionRowMenu';
import { lookupPointBetween, rawBetween } from '../src/core/manual/tablePaste';
import { insertAt } from '../src/core/dbc/commonMetadata';
import { applyCommonMetadata } from '../src/core/dbc/commonMetadata';

test('every row menu shows the same commands in the same order; what does not apply is greyed, a limit is red', () => {
  const ran: string[] = [];
  const items = rowMenuItems({ insertAbove: { run: () => ran.push('above'), warning: 'full' }, remove: { run: () => ran.push('remove') } },
    () => ran.push('copy'), undefined);
  assert.deepEqual(items.map(item => item && item.label), ['Insert Row Above', 'Insert Row Below', 'Duplicate Row', null, 'Copy Rows', 'Paste Rows', null, 'Delete Row']);
  assert.deepEqual(items.map(item => item && item.enabled), [true, false, false, null, true, false, null, true]);
  assert.equal(items[0]?.warning, 'full');
  assert.equal(items[7]?.warning, undefined);
  items.forEach(item => item?.enabled && item.run());
  assert.deepEqual(ran, ['above', 'copy', 'remove']);
  const extra = rowMenuItems({ extras: [{ label: 'Used by Signals', icon: 'references', run: () => {} }] }, () => {}, () => {});
  assert.deepEqual(extra.slice(-2).map(item => item && item.label), [null, 'Used by Signals']);
});

test('rows are copied as a range copy writes them, the selected range when it holds the row', () => {
  assert.equal(rowsText([['ECU_1', 'Engine "A"'], ['ECU_2', 'two\tcells']]), 'ECU_1\t"Engine ""A"""\nECU_2\t"two\tcells"');
  assert.deepEqual(copiedRows([1, 2, 3, 4], row => row === 2 || row === 3, 3), [2, 3]);
  assert.deepEqual(copiedRows([1, 2, 3, 4], row => row === 2 || row === 3, 4), [4]);
});

test('a value label inserted between rows takes a free RAW between theirs, or none', () => {
  const fits = (raw: bigint) => raw >= 0n && raw <= 7n;
  assert.equal(rawBetween(0n, 3n, new Set([0n, 3n]), fits), 1n);
  assert.equal(rawBetween(0n, 3n, new Set([0n, 1n, 3n]), fits), 2n);
  assert.equal(rawBetween(1n, 2n, new Set([1n, 2n]), fits), undefined);
  assert.equal(rawBetween(5n, undefined, new Set([5n, 6n]), fits), 7n);
  assert.equal(rawBetween(7n, undefined, new Set([7n]), fits), undefined, 'past the Signal\'s range');
  assert.equal(rawBetween(undefined, 2n, new Set([2n]), fits), 1n);
  assert.equal(rawBetween(undefined, 0n, new Set([0n]), fits), undefined);
  assert.equal(rawBetween(4n, 2n, new Set([4n, 2n]), fits), undefined, 'rows out of order have no place between');
});

test('a lookup point inserted between two lies on the line between them', () => {
  assert.deepEqual(lookupPointBetween({ input: 0, output: 10 }, { input: 2, output: 30 }), { input: 1, output: 20 });
  assert.deepEqual(lookupPointBetween({ input: 4, output: 1 }, undefined), { input: 5, output: 1 });
  assert.deepEqual(lookupPointBetween(undefined, { input: 0, output: 3 }), { input: -1, output: 3 });
});

test('a node or value table inserted between others is saved where it was put', () => {
  assert.deepEqual(insertAt(['a', 'c'], 'b', 1), ['a', 'b', 'c']);
  assert.deepEqual(insertAt(['a'], 'b'), ['a', 'b']);
  assert.deepEqual(insertAt(['a'], 'b', 9), ['a', 'b']);
  const result = applyCommonMetadata({ nodes: [{ name: 'A' }, { name: 'C' }] }, { type: 'saveNode', value: { name: 'B' }, at: 1 });
  assert.ok(!('error' in result));
  assert.deepEqual(result.database?.nodes?.map(node => node.name), ['A', 'B', 'C']);
});

test('every definition table opens the shared row menu; none keeps a menu of its own', () => {
  const read = (file: string) => readFileSync(join(process.cwd(), 'src/webview/frame-editor', file), 'utf8');
  for (const file of ['frameDefinition.ts', 'frameTable.ts']) assert.match(read(file), /bindDefinitionRowMenu\(/, file);
  for (const file of ['nodeTable.ts', 'valueTableBrowser.ts', 'valueLabelGrid.ts', 'frameDefinition.ts']) {
    assert.doesNotMatch(read(file), /oncontextmenu|addEventListener\('contextmenu'/, `${file} leaves its rows' menu to definitionRowMenu`);
  }
  for (const file of ['nodeTable.ts', 'valueTableBrowser.ts', 'valueLabelGrid.ts']) assert.match(read(file), /insertAbove/, `${file} inserts rows`);
});

test('deleting a value table in use leaves its Signals the labels they showed, without the link', async () => {
  const { unlinkSignalTable } = await import('../src/core/dbc/valueTableReferences');
  const signal = { id: 's', name: 'Mode', labelSource: { table: 'SW1' }, valueLabels: { 0: 'OFF' } } as never;
  const unlinked = unlinkSignalTable(signal, 'SW1', { 0: 'OFF', 1: 'ON' }) as { labelSource?: unknown; valueLabels?: unknown };
  assert.equal(unlinked.labelSource, undefined);
  assert.deepEqual(unlinked.valueLabels, { 0: 'OFF', 1: 'ON' });
  assert.equal(unlinkSignalTable(signal, 'Other', {}), signal);
});

test('NODES and VALUE TABLES count what refers to a row with the same component', () => {
  const read = (file: string) => readFileSync(join(process.cwd(), 'src/webview/frame-editor', file), 'utf8');
  for (const file of ['nodeTable.ts', 'valueTableBrowser.ts']) assert.match(read(file), /referenceCount\(/, file);
});

test('the row menu lists up to 15 references in its submenu, then Show All', async () => {
  const { referenceItems, SUBMENU_REFERENCES } = await import('../src/webview/frame-editor/referenceCount');
  const opened: string[] = []; let all = 0;
  const references = Array.from({ length: 17 }, (_, index) => ({ label: 'F' + index, open: () => opened.push('F' + index) }));
  const items = referenceItems(references, 'symbol-structure', () => all++);
  assert.equal(items.length, SUBMENU_REFERENCES + 2);
  assert.equal(items[SUBMENU_REFERENCES], null);
  items[1]!.run(); items.at(-1)!.run();
  assert.deepEqual(opened, ['F1']); assert.equal(all, 1);
  assert.match(items.at(-1)!.label, /\(17\)$/);
  assert.equal(referenceItems(references.slice(0, 3), 'x', () => {}).length, 3);
});

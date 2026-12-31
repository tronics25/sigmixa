// Common Definitions: one page with three cards — NETWORKS, NODES and VALUE TABLES — whose tables behave like the
// Frame editor's SIGNALS list. Each test starts its own workspace and imports the DBC it needs, so it passes alone
// and in any order.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { Page } from 'playwright';
import { importDbc } from '../../src/core/dbc/dbc';
import { host, Uri } from './vscodeHost';
import { start, withoutTaggedSamples } from './check';
import { importDbcText, openCommonDefinitions, pasteText, savedProject } from './prepare';

/** The card a heading starts: the nearest section around it. */
const card = (page: Page, title: string) => page.getByRole('heading', { name: title, exact: true }).locator('xpath=ancestor::section[1]');
const focused = (page: Page) => page.evaluate(() => {
  const active = document.activeElement as HTMLInputElement | null;
  return { label: active?.getAttribute('aria-label') ?? '', value: active?.value ?? '' };
});

test('Common Definitions is one page of NETWORKS, NODES and VALUE TABLES cards', async () => {
  const harness = await start('en', withoutTaggedSamples);
  try {
    await importDbcText(harness, 'cards.dbc', ['BU_: Bench', 'VAL_TABLE_ Gear 0 "P" 1 "D";']);
    const { page } = await openCommonDefinitions(harness);
    assert.deepEqual(await page.getByRole('heading', { level: 2 }).allTextContents(), ['NETWORKS', 'NODES', 'VALUE TABLES']);
    assert.equal(await page.getByRole('navigation').count(), 0);
    assert.equal(await page.getByRole('button', { name: /^Rename/ }).count(), 0);
    assert.equal(await card(page, 'NETWORKS').getByRole('table', { name: 'Networks' }).getByRole('columnheader').allTextContents().then(texts => texts.filter(Boolean).join(',')), 'NAME,CH,PROTOCOL,BUS TYPE,ENCODING,COMMENT,FRAMES');
    assert.equal(await card(page, 'NODES').getByRole('table', { name: 'Nodes' }).getByRole('columnheader').allTextContents().then(texts => texts.filter(Boolean).join(',')), 'NAME,COMMENT,FRAMES');
    assert.equal(await card(page, 'VALUE TABLES').getByRole('table', { name: 'Value tables' }).getByRole('columnheader').allTextContents().then(texts => texts.filter(Boolean).join(',')), 'NAME,VALUES,SIGNALS');
    for (const width of [1100, 720, 360]) {
      await page.setViewportSize({ width, height: 720 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `no sideways scroll at ${width}px`);
    }
  } finally { await harness.close(); }
});

test('NETWORKS saves protocol, bus type, encoding and comment and exports them', async () => {
  const harness = await start();
  try {
    await importDbcText(harness, 'network.dbc', ['BU_: Bench']);
    const { page } = await openCommonDefinitions(harness);
    const network = card(page, 'NETWORKS');
    await network.getByLabel('Protocol', { exact: true }).selectOption('J1939');
    await network.getByLabel('Bus type', { exact: true }).selectOption('CAN FD');
    await network.getByLabel('Encoding', { exact: true }).selectOption('shift_jis');
    const comment = network.getByLabel('Comment', { exact: true });
    await comment.fill('Bench CAN');
    await comment.press('Tab');
    const saved = () => savedProject(harness).networks?.[0];
    await harness.waitFor(() => saved()?.comment === 'Bench CAN' && saved()?.attributes?.ProtocolType === 'J1939'
      && saved()?.attributes?.BusType === 'CAN FD' && saved()?.sourceEncoding === 'shift_jis', 'saved network');
    // The title shows the choices as tags; a J1939 network shows each node's source address.
    const titleRow = page.getByRole('heading', { level: 1 }).locator('xpath=..');
    for (const tag of ['J1939', 'CAN FD', 'Shift_JIS']) await titleRow.getByText(tag, { exact: true }).waitFor();
    await card(page, 'NODES').getByRole('columnheader').filter({ hasText: /^SA$/ }).waitFor();

    const output = harness.file('network-exported.dbc');
    host.answer = question => question.kind === 'saveDialog' ? Uri.file(output) : undefined;
    await harness.execute('sigmixa.exportAllDbc');
    const exported = importDbc(readFileSync(output, 'utf8')).database;
    assert.equal(exported.comment, 'Bench CAN');
    assert.equal(exported.attributes?.ProtocolType, 'J1939');
    assert.equal(exported.attributes?.BusType, 'CAN FD');
  } finally { host.answer = undefined; await harness.close(); }
});

test('NODES add, rename with references, comment and delete a node used by a Frame', async () => {
  const harness = await start('en', withoutTaggedSamples);
  try {
    await importDbcText(harness, 'nodes.dbc', ['BU_: Bench', 'BO_ 1863 BenchFrame: 8 Bench', ' SG_ Temp : 0|8@1+ (1,0) [0|255] "" Bench']);
    const { page } = await openCommonDefinitions(harness);
    const table = card(page, 'NODES').getByRole('table', { name: 'Nodes' });
    const names = table.getByRole('textbox', { name: 'Node name', exact: true });
    const frame = () => savedProject(harness).frames.find(item => item.name === 'BenchFrame');
    const nodes = () => savedProject(harness).database?.nodes ?? [];
    await table.getByRole('button', { name: 'Used by Frames (1)', exact: true }).waitFor();

    // A saved node is renamed with its references once its name is left.
    await names.first().fill('BenchECU');
    await names.first().press('Tab');
    await harness.waitFor(() => frame()?.transmitter === 'BenchECU' && frame()?.signals[0].receivers?.[0] === 'BenchECU', 'renamed node references');

    // The comment is saved by itself.
    const comment = table.getByRole('textbox', { name: 'Comment', exact: true }).first();
    await comment.fill('温度計');
    await comment.press('Tab');
    await harness.waitFor(() => nodes().find(node => node.name === 'BenchECU')?.comment === '温度計', 'saved node comment');

    // + Add node starts a free name, selected for typing, and saves it.
    await card(page, 'NODES').getByRole('button', { name: '+ Add node', exact: true }).click();
    assert.deepEqual(await focused(page), { label: 'Node name', value: 'ECU_1' });
    await page.keyboard.type('Gateway');
    await page.keyboard.press('Tab');
    await harness.waitFor(() => nodes().some(node => node.name === 'Gateway'), 'saved new node');

    // Deleting a node a Frame refers to asks first: cancelled, it stays; confirmed, its references go.
    const remove = table.getByRole('row').filter({ has: page.getByRole('button', { name: 'Used by Frames (1)' }) }).getByRole('button', { name: 'Delete node', exact: true });
    host.answer = () => undefined;
    await remove.click();
    await harness.waitFor(() => host.questions.some(question => question.kind === 'warning'), 'the delete question');
    await harness.settle();
    assert.ok(nodes().some(node => node.name === 'BenchECU'));
    assert.equal(await names.first().inputValue(), 'BenchECU');
    host.answer = question => question.kind === 'warning' ? 'Delete' : undefined;
    await remove.click();
    await harness.waitFor(() => !nodes().some(node => node.name === 'BenchECU') && !frame()?.transmitter, 'deleted node and its references');
    assert.equal(await names.count(), 1);
    assert.equal(await names.first().inputValue(), 'Gateway');
  } finally { host.answer = undefined; await harness.close(); }
});

test('NODES on a J1939 network give new nodes a free source address', async () => {
  const harness = await start();
  try {
    await importDbcText(harness, 'j1939-nodes.dbc', ['BU_: Engine']);
    const { page } = await openCommonDefinitions(harness);
    await card(page, 'NETWORKS').getByLabel('Protocol', { exact: true }).selectOption('J1939');
    const nodes = card(page, 'NODES');
    await nodes.getByRole('columnheader').filter({ hasText: /^SA$/ }).waitFor();
    await nodes.getByRole('button', { name: '+ Add node', exact: true }).click();
    await page.keyboard.press('Tab');
    const address = nodes.getByLabel('Source address', { exact: true }).last();
    assert.equal(await address.inputValue(), '0x31');
    await harness.waitFor(() => savedProject(harness).database?.nodes?.find(node => node.name === 'ECU_1')?.attributes?.NmStationAddress === 0x31, 'saved source address');
  } finally { await harness.close(); }
});

test('VALUE TABLES are edited on one line as "0:NA, 1:OFF" and saved', async () => {
  const harness = await start();
  try {
    await importDbcText(harness, 'tables.dbc', ['BU_: Bench']);
    const { page } = await openCommonDefinitions(harness);
    const section = card(page, 'VALUE TABLES');
    const table = section.getByRole('table', { name: 'Value tables' });
    const tables = () => savedProject(harness).database?.valueTables ?? [];
    await section.getByText('No value tables are defined.', { exact: true }).waitFor();

    // A new table starts as SW1 with 0:OFF, 1:ON, its name selected for typing.
    await section.getByRole('button', { name: '+ Add value table', exact: true }).click();
    assert.deepEqual(await focused(page), { label: 'Table name', value: 'SW1' });
    assert.equal(await section.getByText('No value tables are defined.', { exact: true }).isVisible(), false);
    await page.keyboard.type('Driving');
    await page.keyboard.press('Tab');

    // The values are chips until entered; entered, they are one line of text, and a comma at the end starts the next RAW.
    const values = table.getByRole('textbox', { name: 'Values', exact: true });
    assert.equal(await values.evaluate(input => input === document.activeElement), true);
    assert.equal(await values.inputValue(), '0:OFF, 1:ON');
    await values.fill('0:Stopped');
    await values.press('End');
    await values.press(',');
    assert.equal(await values.inputValue(), '0:Stopped, 1:');
    await values.pressSequentially('Moving');
    await values.press('Tab');
    await harness.waitFor(() => tables().some(item => item.name === 'Driving' && item.values['0'] === 'Stopped' && item.values['1'] === 'Moving'), 'saved table');
    const chips = table.getByRole('button', { name: 'Edit values', exact: true });
    assert.equal(await values.isVisible(), false);
    assert.equal(await chips.evaluate(button => (button as HTMLButtonElement).value), '0:Stopped, 1:Moving');

    // A list that does not read stays open with its reason; Esc puts back what was there.
    await chips.click();
    await values.fill('0:Stopped, 0x0:Duplicate');
    assert.equal(await values.getAttribute('aria-invalid'), 'true');
    await table.getByRole('status').filter({ hasText: 'Duplicate RAW value.' }).waitFor();
    await values.press('Enter');
    assert.equal(await values.evaluate(input => input === document.activeElement), true);
    await values.press('Escape');
    assert.equal(await values.inputValue(), '0:Stopped, 1:Moving');
    assert.notEqual(await values.getAttribute('aria-invalid'), 'true');

    // A two-column paste into the line becomes RAW:label pairs.
    await values.fill('');
    await pasteText(values, '0\tOff\n1\tOn\n2\tError');
    assert.equal(await values.inputValue(), '0:Off, 1:On, 2:Error');
    await values.press('Tab');
    await harness.waitFor(() => tables().find(item => item.name === 'Driving')?.values['2'] === 'Error', 'saved pasted values');
    assert.deepEqual(tables().find(item => item.name === 'Driving')?.values, { 0: 'Off', 1: 'On', 2: 'Error' });
  } finally { await harness.close(); }
});

test('VALUE TABLES keys and paste work as in the SIGNALS list', async () => {
  const harness = await start();
  try {
    await importDbcText(harness, 'table-keys.dbc', ['VAL_TABLE_ First 0 "A";', 'VAL_TABLE_ Second 0 "B";']);
    const { page } = await openCommonDefinitions(harness);
    const section = card(page, 'VALUE TABLES');
    const table = section.getByRole('table', { name: 'Value tables' });
    const names = table.getByRole('textbox', { name: 'Table name', exact: true });
    const tables = () => savedProject(harness).database?.valueTables ?? [];
    assert.equal(await names.count(), 2);

    // ↓ and Enter move down the column; Tab moves along the row to the values.
    await names.first().focus();
    await names.first().press('ArrowDown');
    assert.deepEqual(await focused(page), { label: 'Table name', value: 'Second' });
    await names.nth(1).press('Shift+Enter');
    assert.deepEqual(await focused(page), { label: 'Table name', value: 'First' });
    await names.first().press('Tab');
    assert.deepEqual(await focused(page), { label: 'Values', value: '0:A' });

    // Enter past the last row adds a row, whose name is entered.
    await names.nth(1).focus();
    await names.nth(1).press('Enter');
    assert.equal(await names.count(), 3);
    assert.deepEqual(await focused(page), { label: 'Table name', value: 'SW1' });

    // Rows pasted from a spreadsheet fill the rows below and add the rest.
    await pasteText(names.nth(2), 'Gear\t0:P, 1:R, 2:N, 3:D\nMode\t0:Eco, 1:Sport');
    assert.equal(await names.count(), 4);
    assert.equal(await names.nth(2).inputValue(), 'Gear');
    assert.equal(await names.nth(3).inputValue(), 'Mode');
    // Rows are saved once focus leaves them.
    await section.getByRole('heading', { name: 'VALUE TABLES', exact: true }).click();
    await harness.waitFor(() => tables().find(item => item.name === 'Mode')?.values['1'] === 'Sport' && tables().find(item => item.name === 'Gear')?.values['3'] === 'D', 'saved pasted rows');
    assert.ok(!tables().some(item => item.name === 'SW1'));

    // A table no Signal uses is deleted at once.
    await table.getByRole('button', { name: 'Delete value table Mode', exact: true }).click();
    await harness.waitFor(() => !tables().some(item => item.name === 'Mode'), 'deleted unused table');
    assert.equal(await names.count(), 3);
    assert.ok(!host.questions.some(question => question.kind === 'warning'));
  } finally { await harness.close(); }
});

test('a value table used by a Frame Signal shows its use and asks before it is deleted', async () => {
  const harness = await start();
  try {
    await importDbcText(harness, 'table-use.dbc', ['BU_: Bench', 'BO_ 1863 BenchFrame: 8 Bench', ' SG_ Gear : 0|8@1+ (1,0) [0|255] "" Bench', 'VAL_TABLE_ Driving 0 "Stopped" 1 "Moving";']);
    const signal = () => savedProject(harness).frames.find(item => item.name === 'BenchFrame')!.signals[0];
    await harness.execute('sigmixa.openFrame', savedProject(harness).frames.find(item => item.name === 'BenchFrame')!.id);
    const frame = (await harness.waitFor(() => harness.screens.find(item => item.panel?.viewType === 'sigmixa.frameDefinition'), 'Frame editor')).page;
    await frame.getByRole('button', { name: /^Value labels: 0/ }).click();
    // Its name is its caption followed by the choice shown.
    await frame.getByRole('combobox', { name: /^Value table\b/ }).selectOption('Driving');
    await harness.waitFor(() => signal().labelSource?.table === 'Driving', 'Signal linked to the table');

    const { page } = await openCommonDefinitions(harness);
    const table = card(page, 'VALUE TABLES').getByRole('table', { name: 'Value tables' });
    await table.getByRole('button', { name: 'Used by Signals (1)', exact: true }).waitFor();
    const remove = table.getByRole('button', { name: 'Delete value table Driving', exact: true });
    host.answer = () => undefined;
    await remove.click();
    await harness.waitFor(() => host.questions.some(question => question.kind === 'warning'), 'the delete question');
    await harness.settle();
    assert.ok(savedProject(harness).database?.valueTables?.some(item => item.name === 'Driving'));
    assert.equal(await table.getByRole('textbox', { name: 'Table name', exact: true }).count(), 1);
    host.answer = question => question.kind === 'warning' ? 'Delete' : undefined;
    await remove.click();
    await harness.waitFor(() => !savedProject(harness).database?.valueTables?.some(item => item.name === 'Driving'), 'deleted table in use');
    // The Signal keeps the labels as its own.
    await harness.waitFor(() => !signal().labelSource && signal().valueLabels?.['1'] === 'Moving', 'Signal keeps its labels');
    assert.equal(await table.getByRole('textbox', { name: 'Table name', exact: true }).count(), 0);
  } finally { host.answer = undefined; await harness.close(); }
});

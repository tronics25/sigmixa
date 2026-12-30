import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { host, Uri, workspace } from './vscodeHost';
import { repository, start } from './check';
import { firstNetwork, openCommonDefinitions, openView, until } from './prepare';

/** Screenshots of the Frame editor's ID fields, kept out of git (work/ is ignored). */
const shots = path.join(repository, 'work', 'j1939-ui');
/** The colors and fonts VS Code gives a webview (Dark Modern), for the pictures only: the harness has no theme. */
const THEME = `html { --vscode-font-family: -apple-system, BlinkMacSystemFont, sans-serif; --vscode-font-size: 13px; --vscode-editor-font-family: Menlo, monospace;
  --vscode-foreground: #cccccc; --vscode-descriptionForeground: #9d9d9d; --vscode-editor-background: #1f1f1f; --vscode-sideBar-background: #181818;
  --vscode-panel-border: #2b2b2b; --vscode-focusBorder: #0078d4; --vscode-errorForeground: #f85149; --vscode-input-background: #313131;
  --vscode-input-foreground: #cccccc; --vscode-input-border: #3c3c3c; --vscode-inputValidation-errorBorder: #be1100; --vscode-inputValidation-errorBackground: #5a1d1d;
  --vscode-list-hoverBackground: #2a2d2e; --vscode-list-activeSelectionBackground: #04395e; --vscode-textLink-foreground: #4daafc;
  --vscode-button-secondaryBackground: #313131; --vscode-widget-shadow: rgba(0,0,0,.36); --vscode-dropdown-background: #313131; --vscode-dropdown-border: #3c3c3c; --vscode-dropdown-foreground: #cccccc;
  --vscode-charts-blue: #3794ff; --vscode-charts-green: #89d185; }
  body { background: var(--vscode-editor-background); color: var(--vscode-foreground); font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); }
  input, select, textarea { background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border); }
  input[aria-invalid="true"], select[aria-invalid="true"] { border-color: var(--vscode-inputValidation-errorBorder); background: var(--vscode-inputValidation-errorBackground); }`;
const picture = async (page: import('playwright').Page, name: string) => {
  const style = await page.addStyleTag({ content: THEME });
  await page.screenshot({ path: path.join(shots, name), clip: { x: 0, y: 0, width: 1400, height: 260 } });
  await style.evaluate((element) => element.remove());
};

test('＋ registers a Frame at once; its ID kind, PGN and sending node are edited in the Frame editor', async () => {
  const harness = await start();
  try {
    mkdirSync(shots, { recursive: true });
    const dbc = harness.file('j1939.dbc');
    writeFileSync(dbc, ['BU_: Engine Retarder Gateway', `BO_ ${(0x0cf004fe | 0x80000000) >>> 0} EEC1: 8 Engine`, ' SG_ EngineSpeed : 24|16@1+ (0.125,0) [0|8031.875] "rpm" Retarder',
      'BA_DEF_ BU_ "NmStationAddress" HEX 0 255;', 'BA_DEF_ BO_ "VFrameFormat" ENUM "StandardCAN","ExtendedCAN","reserved","J1939PG";',
      `BA_ "VFrameFormat" BO_ ${(0x0cf004fe | 0x80000000) >>> 0} 3;`, 'BA_ "NmStationAddress" BU_ Engine 0;', 'BA_ "NmStationAddress" BU_ Retarder 15;', ''].join('\n'));
    host.answer = (question) => question.kind === 'openDialog' ? [Uri.file(dbc)] : question.kind === 'warning' ? 'Skip Duplicates' : firstNetwork(question);
    await harness.execute('sigmixa.importDbc');
    const project = () => JSON.parse(readFileSync(harness.file('.sigmixa/project.json'), 'utf8')) as { frames: { id: string; name: string; canId: string; j1939?: boolean; transmitter?: string; extraTransmitters?: string[]; sourceAddresses?: { address: number }[] }[]; database: { nodes: { name: string }[] } };
    await harness.waitFor(() => project().frames.some((frame) => frame.name === 'EEC1'), 'imported EEC1');
    const until = async (check: () => Promise<boolean>, what: string) => { const started = Date.now(); while (!(await check().catch(() => false))) { if (Date.now() - started > 30000) throw new Error(`Timed out waiting for ${what}`); await new Promise((resolve) => setTimeout(resolve, 50)); } };
    const editors = () => harness.screens.filter((item) => item.panel?.viewType === 'sigmixa.frameDefinition');

    // ＋: no prompt; "New Frame" on the first free standard CAN ID, its ID selected for typing.
    await harness.execute('sigmixa.addFrameFromTitle');
    const page = (await harness.waitFor(() => editors()[0], 'new Frame editor')).page;
    const added = await harness.waitFor(() => project().frames.find((frame) => frame.name === 'New Frame'), 'New Frame saved');
    assert.equal(added.canId, '100');
    const canId = page.getByRole('textbox', { name: 'CAN ID', exact: true });
    await until(() => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.identityInput !== undefined), 'CAN ID focused');
    assert.deepEqual(await canId.evaluate((input: HTMLInputElement) => [input.value, input.selectionStart, input.selectionEnd]), ['100', 0, 3]);
    await picture(page, 'new-frame.png');

    // A CAN ID already registered is red.
    await canId.fill('2A0'); await canId.press('Enter');
    await until(async () => (await canId.getAttribute('aria-invalid')) === 'true', 'duplicate CAN ID is red');
    await canId.fill('123'); await canId.press('Enter');
    await harness.waitFor(() => project().frames.some((frame) => frame.name === 'New Frame' && frame.canId === '123'), 'CAN ID saved');
    assert.equal(await page.getByText('Match by J1939 PGN').count(), 0, 'the PGN checkbox is gone from the properties');
    await picture(page, 'can-id-kind.png');

    // On a CAN ID Frame the field has the nodes by name, and a new one can be typed.
    const sender = page.getByRole('button', { name: /^Sending node:/ }); const menu = page.getByRole('menu', { name: 'Sending node' });
    const entries = () => menu.locator('button').evaluateAll((items) => items.map((item) => `${item.getAttribute('aria-checked') === 'true' ? '✓ ' : ''}${item.textContent}`));
    assert.equal(await sender.innerText(), 'Not specified'); await sender.click();
    assert.deepEqual((await entries()).slice(-4), ['Engine', 'Retarder', 'Gateway', 'New node…'].slice(-4)); assert.equal((await entries())[0], '✓ Not specified');
    await menu.getByRole('menuitem', { name: 'New node…' }).click(); await menu.getByRole('textbox').fill('Dash'); await page.keyboard.press('Enter');
    await harness.waitFor(() => project().frames.some((frame) => frame.name === 'New Frame' && frame.transmitter === 'Dash') && project().database.nodes.some((node) => node.name === 'Dash'), 'the new node saved');
    assert.equal(await sender.innerText(), 'Dash');
    await menu.getByRole('menuitemcheckbox', { name: 'Not specified' }).click(); await harness.waitFor(() => project().frames.find((frame) => frame.name === 'New Frame' && !frame.transmitter), 'no node'); assert.equal(await menu.count(), 0);

    // ID kind J1939 PGN: the PGN, and the nodes with their source addresses.
    await page.getByRole('group', { name: 'ID kind', exact: true }).getByRole('button', { name: 'J1939 PGN', exact: true }).click();
    const pgn = page.getByRole('textbox', { name: 'PGN', exact: true });
    await pgn.fill('F004'); await pgn.press('Enter');
    // EEC1 is taken from Engine (its node): the same PGN from any source is another definition.
    await harness.waitFor(() => project().frames.find((frame) => frame.name === 'New Frame' && frame.canId === '18F004FE'), 'PGN saved'); assert.equal(await sender.innerText(), 'Not specified');
    await sender.focus(); await page.keyboard.press('ArrowDown'); assert.ok((await entries()).includes('Engine (00)') && (await entries()).includes('Retarder (0F)') && (await entries()).includes('Gateway')); assert.equal((await entries()).at(-1), 'Enter SA…');
    await picture(page, 'sender-menu.png');
    // Engine sends that PGN already: red. With the keyboard alone, the menu staying open.
    await menu.getByRole('menuitemcheckbox', { name: 'Engine (00)' }).focus(); await page.keyboard.press('Enter');
    await until(async () => (await pgn.getAttribute('aria-invalid')) === 'true' && (await sender.getAttribute('aria-invalid')) === 'true', 'the same PGN from the same source is red');
    await page.keyboard.press('Enter'); await until(async () => await sender.innerText() === 'Not specified' && !(await sender.getAttribute('aria-invalid')), 'taken out again');
    for (const name of ['Retarder (0F)', 'Gateway']) await menu.getByRole('menuitemcheckbox', { name }).click();
    const saved = await harness.waitFor(() => project().frames.find((frame) => frame.name === 'New Frame' && frame.extraTransmitters?.length === 1), 'two nodes saved');
    assert.deepEqual([saved.canId, saved.transmitter, saved.extraTransmitters], ['18F0040F', 'Retarder', ['Gateway']]); assert.equal(await sender.innerText(), 'Retarder (0F), Gateway');
    await page.keyboard.press('Escape'); assert.equal(await sender.evaluate((item) => item === document.activeElement), true, 'back on the field');

    // Enter SA…: wrong ones say why; one no node has is added to the only node there, a node's address chooses the node.
    const type = async (text: string) => { await sender.click(); await menu.getByRole('menuitem', { name: 'Enter SA…' }).click(); await menu.getByRole('textbox').fill(text); await page.keyboard.press('Enter'); };
    await type('1G'); assert.equal(await menu.getByRole('alert').innerText(), 'Enter 00 to FF.'); await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
    await type('21'); await harness.waitFor(() => project().frames.find((frame) => frame.name === 'New Frame' && frame.canId === '18F0040F' && frame.sourceAddresses?.length === 2), 'typed source saved'); assert.equal(await sender.innerText(), 'Retarder (0F), SA 21, Gateway');
    await menu.getByRole('menuitemcheckbox', { name: 'Not specified' }).click(); await harness.waitFor(() => project().frames.find((frame) => frame.name === 'New Frame' && frame.canId === '18F004FE'), 'any source');
    await type('21'); await until(async () => await sender.innerText() === 'SA 21', 'an address alone'); assert.ok((await entries()).includes('✓ SA 21')); await page.keyboard.press('Escape');
    await type('0f'); await until(async () => await sender.innerText() === 'Retarder (0F), SA 21', 'the node with the address'); await menu.getByRole('menuitemcheckbox', { name: 'SA 21' }).click(); await until(async () => await sender.innerText() === 'Retarder (0F)', 'the other taken out'); await page.keyboard.press('Escape');

    // Another address of the node in Common Definitions is followed by the open page, once what was chosen there is saved.
    await harness.waitFor(() => project().frames.find((frame) => frame.name === 'New Frame' && frame.canId === '18F0040F' && !frame.sourceAddresses), 'one source saved');
    const { page: common } = await openCommonDefinitions(harness);
    const row = common.locator('table.node-table tbody tr').filter({ has: common.locator('input') }).nth((await common.locator('table.node-table tbody tr td:first-child input').evaluateAll((items) => items.map((item) => (item as HTMLInputElement).value))).indexOf('Retarder'));
    await row.locator('td').nth(1).locator('input').fill('0x10'); await page.waitForTimeout(50);
    await harness.waitFor(() => project().frames.find((frame) => frame.name === 'New Frame' && frame.canId === '18F00410'), 'the CAN ID follows'); await until(async () => await sender.innerText() === 'Retarder (10)', 'the open page follows');

    // Back to CAN ID: the whole CAN ID stays.
    await page.getByRole('group', { name: 'ID kind', exact: true }).getByRole('button', { name: 'CAN ID', exact: true }).click();
    const back = await harness.waitFor(() => project().frames.find((frame) => frame.name === 'New Frame' && !frame.j1939), 'CAN ID kind saved');
    assert.equal(back.canId, '18F00410'); assert.equal(await sender.innerText(), 'Retarder');
  } finally { host.answer = undefined; await harness.close(); }
});

test('1801 typed as a PGN is PGN 1800 to the node 01; the receiving node is chosen in its own menu, and a log is decoded by it', async () => {
  const harness = await start('ja');
  try {
    mkdirSync(shots, { recursive: true }); const file = harness.file('.sigmixa/project.json');
    const value = JSON.parse(readFileSync(file, 'utf8')) as { frames: object[]; database?: object };
    const signal = (id: string) => ({ id: `sig-${id}`, name: `${id}_S`, unit: '', byteOffset: 0, bitOffset: 0, lengthBits: 8, signedness: 'unsigned', byteOrder: 'little', conversion: { type: 'scale-offset', lsb: 1, lsbText: '1', offset: 0 } });
    value.frames.push({ id: 'all', canId: '181800FE', name: 'All', frameLength: 8, j1939: true, signals: [signal('All')], derivedSignals: [] }, { id: 'one', canId: '18F010FE', name: 'One', frameLength: 8, j1939: true, signals: [signal('One')], derivedSignals: [] });
    value.database = { ...value.database, nodes: [{ name: 'Engine1', attributes: { NmStationAddress: 0 } }, { name: 'Engine2', attributes: { NmStationAddress: 1 } }] };
    await workspace.fs.writeFile(Uri.file(file), new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`));
    const saved = () => (JSON.parse(readFileSync(file, 'utf8')) as { frames: { id: string; canId: string; destinationAddress?: number }[] }).frames.find((frame) => frame.id === 'one')!;
    // Until the extension has read the changed file.
    const editor = () => harness.screens.find((item) => item.panel?.viewType === 'sigmixa.frameDefinition');
    await until(async () => { if (!editor()) await harness.execute('sigmixa.openFrame', 'one'); return !!editor(); }, 'the Frame editor');
    const page = editor()!.page; await page.setViewportSize({ width: 1400, height: 700 });
    const pgn = page.getByRole('textbox', { name: 'PGN', exact: true }); const receiver = page.locator('.menu-select[data-control-key="frame:receiver"]'); const menu = page.getByRole('menu', { name: '受信ノード' });
    // From F0 there is no destination.
    await receiver.waitFor(); assert.deepEqual([await receiver.innerText(), await receiver.isDisabled()], ['なし', true]); await picture(page, 'receiver-none.png');
    // The PGN for any destination is there already; to one it is another Frame.
    await pgn.fill('1800'); await pgn.press('Tab'); await page.locator('.diagnostics li').waitFor(); assert.equal(await pgn.getAttribute('aria-invalid'), 'true'); assert.equal(saved().canId, '18F010FE');
    await pgn.fill('1801'); await pgn.press('Tab'); await harness.waitFor(() => saved().canId === '181801FE', '1801 saved');
    await until(async () => await pgn.inputValue() === '1800' && await receiver.innerText() === 'Engine2 (01)' && await page.locator('.diagnostics').count() === 0, 'split into the PGN and the node'); await picture(page, 'receiver-split.png');
    assert.match(await page.locator('body').innerText(), /1800 DA 01/);
    await receiver.click(); assert.deepEqual(await menu.locator('button').allInnerTexts(), ['指定なし', 'Engine1 (00)', 'Engine2 (01)', 'DA を入力…']); assert.equal(await menu.locator('[aria-checked=true]').innerText(), 'Engine2 (01)'); await picture(page, 'receiver-menu.png');
    // 00 alone, unlike 1800 for any.
    await menu.getByRole('menuitemcheckbox', { name: 'Engine1 (00)' }).click(); await harness.waitFor(() => saved().canId === '181800FE' && saved().destinationAddress === 0, 'to 00 alone'); await until(async () => await receiver.innerText() === 'Engine1 (00)' && await page.locator('.diagnostics').count() === 0, 'no error');
    const type = async (text: string) => { if (!await menu.count()) await receiver.click(); await menu.getByRole('menuitem', { name: 'DA を入力…' }).click(); await menu.getByRole('textbox').fill(text); await page.keyboard.press('Enter'); };
    await type('1G'); assert.equal(await menu.getByRole('alert').innerText(), '00〜FF で入力してください。'); await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
    await type('ff'); await harness.waitFor(() => saved().canId === '1818FFFE' && saved().destinationAddress === undefined, 'to FF'); await until(async () => await receiver.innerText() === 'DA FF', 'an address no node has');
    // Any destination is the other Frame's: red until it is one again.
    if (!await menu.count()) await receiver.click(); await menu.getByRole('menuitemcheckbox', { name: '指定なし' }).click(); await page.locator('.diagnostics li').waitFor(); assert.equal(saved().canId, '1818FFFE');
    if (!await menu.count()) await receiver.click(); await menu.getByRole('menuitemcheckbox', { name: 'Engine2 (01)' }).click(); await harness.waitFor(() => saved().canId === '181801FE', 'to 01 again'); await page.keyboard.press('Escape');

    writeFileSync(harness.file('da.asc'), ['date Sun Dec 27 14:00:00 2026', 'base hex  timestamps absolute', 'no internal events logged', ...['18180103', '18180003', '1818FF03'].map((id, index) => `${index}.000000 1  ${id}x       Rx   d 8 11 22 33 44 55 66 77 88`), ''].join('\n'));
    const { page: raw } = await harness.openLog('da.asc'); await openView(harness, raw, 'raw-view');
    await until(async () => JSON.stringify(await raw.locator('.content-line').allInnerTexts()) === JSON.stringify(['One_S = 17', 'All_S = 17', 'All_S = 17']), 'each destination by its own Frame');
    assert.deepEqual(harness.screens.flatMap((item) => item.errors), []);
  } finally { host.answer = undefined; await harness.close(); }
});

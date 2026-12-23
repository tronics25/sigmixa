import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { host, Uri } from './vscodeHost';
import { repository, start } from './check';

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

test('＋ registers a Frame at once; its ID kind, PGN and Source are edited in the Frame editor', async () => {
  const harness = await start();
  try {
    mkdirSync(shots, { recursive: true });
    const dbc = harness.file('j1939.dbc');
    writeFileSync(dbc, ['BU_: Engine Retarder', `BO_ ${(0x0cf004fe | 0x80000000) >>> 0} EEC1: 8 Engine`, ' SG_ EngineSpeed : 24|16@1+ (0.125,0) [0|8031.875] "rpm" Retarder',
      'BA_DEF_ BU_ "NmStationAddress" HEX 0 255;', 'BA_DEF_ BO_ "VFrameFormat" ENUM "StandardCAN","ExtendedCAN","reserved","J1939PG";',
      `BA_ "VFrameFormat" BO_ ${(0x0cf004fe | 0x80000000) >>> 0} 3;`, 'BA_ "NmStationAddress" BU_ Engine 0;', 'BA_ "NmStationAddress" BU_ Retarder 15;', ''].join('\n'));
    host.answer = (question) => question.kind === 'openDialog' ? [Uri.file(dbc)] : question.kind === 'warning' ? 'Skip Duplicates' : undefined;
    await harness.execute('sigmixa.importDbc');
    const project = () => JSON.parse(readFileSync(harness.file('.sigmixa/project.json'), 'utf8')) as { frames: { id: string; name: string; canId: string; j1939?: boolean; j1939Source?: number; transmitter?: string }[] };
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

    // ID kind J1939 PGN: PGN and Source; a node as Source is the sending node too.
    await page.getByRole('group', { name: 'ID kind', exact: true }).getByRole('button', { name: 'J1939 PGN', exact: true }).click();
    const pgn = page.getByRole('textbox', { name: 'PGN', exact: true });
    await pgn.fill('F004'); await pgn.press('Enter');
    const source = page.getByRole('combobox', { name: 'Source', exact: true });
    assert.deepEqual(await source.locator('option').allTextContents(), ['Any', 'Engine1 (00)', 'Engine2 (01)', 'Transmission (03)', 'Brakes (0B)', 'Retarder (0F)', 'Enter SA…']);
    // The sample workspace has nodes too: its Engine1 has address 00 before the imported Engine.
    // Any with EEC1 (any source) registered: the same PGN twice is red.
    await until(async () => (await pgn.getAttribute('aria-invalid')) === 'true', 'duplicate PGN is red');
    await source.selectOption({ label: 'Engine1 (00)' });
    const engine = await harness.waitFor(() => project().frames.find((frame) => frame.name === 'New Frame' && frame.j1939Source === 0), 'source saved');
    assert.equal(engine.canId, '18F00400'); assert.equal(engine.transmitter, 'Engine1'); assert.equal(engine.j1939, true);
    assert.equal(await pgn.getAttribute('aria-invalid'), null);
    assert.equal(await page.getByRole('heading', { level: 1 }).innerText().then((text) => text.includes('F004 New Frame') && !text.includes('PGN F004') && !text.includes('Engine')), true);
    // The menu as it opens (a native menu is not captured: shown as a list for the picture).
    const menu = page.locator('select[data-source-select]');
    await menu.evaluate((select: HTMLSelectElement) => {
      const list = select.cloneNode(true) as HTMLSelectElement; const box = select.getBoundingClientRect();
      list.size = select.options.length; list.value = select.value; list.id = 'source-menu-picture';
      Object.assign(list.style, { position: 'absolute', left: `${box.left + scrollX}px`, top: `${box.bottom + scrollY + 2}px`, height: 'auto', minWidth: '160px', zIndex: '100', boxShadow: '0 2px 8px rgba(0,0,0,.5)' });
      document.body.appendChild(list);
    });
    await picture(page, 'pgn-kind-source-menu.png');
    await page.evaluate(() => document.getElementById('source-menu-picture')?.remove());

    // Enter SA…: typed in place; a wrong address is red, a right one is kept.
    await source.selectOption('enter');
    const typed = page.getByRole('textbox', { name: 'Source', exact: true });
    await typed.fill('1G'); await typed.press('Enter');
    assert.equal(await typed.getAttribute('aria-invalid'), 'true');
    await typed.fill('21'); await typed.press('Enter');
    await harness.waitFor(() => project().frames.find((frame) => frame.name === 'New Frame' && frame.j1939Source === 0x21 && frame.canId === '18F00421'), 'typed source saved');
    assert.equal(await source.locator('option:checked').innerText(), 'SA 21');

    // Back to CAN ID: the whole CAN ID stays.
    await page.getByRole('group', { name: 'ID kind', exact: true }).getByRole('button', { name: 'CAN ID', exact: true }).click();
    const back = await harness.waitFor(() => project().frames.find((frame) => frame.name === 'New Frame' && !frame.j1939), 'CAN ID kind saved');
    assert.equal(back.canId, '18F00421'); assert.equal(back.j1939Source, undefined);
  } finally { host.answer = undefined; await harness.close(); }
});

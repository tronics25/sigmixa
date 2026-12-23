import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import type { Page } from 'playwright';
import { repository, start } from './check';

/** Screenshots, kept out of git (work/ is ignored). */
const shots = path.join(repository, 'work', 'j1939-sample');
/** The colors VS Code gives a webview (Dark Modern), for the pictures only: the harness has no theme. */
const THEME = `html{--vscode-font-family:-apple-system,BlinkMacSystemFont,sans-serif;--vscode-font-size:13px;--vscode-editor-font-family:Menlo,monospace;--vscode-foreground:#cccccc;--vscode-descriptionForeground:#9d9d9d;--vscode-editor-background:#1f1f1f;--vscode-sideBar-background:#181818;--vscode-panel-border:#2b2b2b;--vscode-focusBorder:#0078d4;--vscode-input-background:#313131;--vscode-input-foreground:#cccccc;--vscode-input-border:#3c3c3c;--vscode-dropdown-background:#313131;--vscode-dropdown-foreground:#cccccc;--vscode-dropdown-border:#3c3c3c;--vscode-list-hoverBackground:#2a2d2e;--vscode-list-activeSelectionBackground:#04395e;--vscode-list-activeSelectionForeground:#ffffff;--vscode-button-secondaryBackground:#313131;--vscode-menu-background:#1f1f1f;--vscode-menu-foreground:#cccccc;--vscode-widget-shadow:rgba(0,0,0,.36)}
  body{background:var(--vscode-editor-background);color:var(--vscode-foreground);font-family:var(--vscode-font-family);font-size:13px} input,select,textarea{color:var(--vscode-input-foreground)}`;
async function picture(page: Page, name: string): Promise<void> {
  mkdirSync(shots, { recursive: true });
  const style = await page.addStyleTag({ content: THEME }); await page.evaluate(() => document.body.classList.add('vscode-dark'));
  await page.screenshot({ path: path.join(shots, `${name}.png`) });
  await page.evaluate(() => document.body.classList.remove('vscode-dark')); await style.evaluate((element) => element.remove());
}
async function until(check: () => Promise<boolean>, what: string): Promise<void> {
  const started = Date.now();
  while (!(await check().catch(() => false))) { if (Date.now() - started > 15000) throw new Error(`Timed out waiting for ${what}`); await new Promise((resolve) => setTimeout(resolve, 50)); }
}

test('the J1939 sample: sources apart, three kinds of Frame, and F005 registered on the screen is read at once', async () => {
  const harness = await start('ja');
  try {
    const log = await harness.openLog('j1939/twin-engine.asc'); const page = log.page; await harness.settle(600);
    // It opens on the two graphs, with the Trace below.
    assert.ok(await page.locator('#visualize-view').isVisible());
    await until(async () => (await page.locator('.chart-legend-entry').allTextContents()).length >= 4, 'the legends of both graphs');
    await until(async () => /EEC1 Engine 2/.test(await page.locator('body').innerText()), 'the Trace');
    await picture(page, 'opened');

    await page.getByRole('button', { name: 'RAWログ', exact: true }).click();
    await page.getByRole('button', { name: 'Decoded', exact: true }).click();
    const row = (id: string) => page.locator('#raw-view .row').filter({ hasText: id }).first();
    const shows = (id: string, ...texts: string[]) => until(async () => { const text = await row(id).innerText(); return texts.every((item) => text.includes(item)); }, `${id} ${texts.join(', ')}`);
    // (a) one PGN, a definition per source; (b) one definition for any source, the Signals of each CAN ID apart.
    await shows('CF00400', 'EEC1 Engine 1', 'Engine 1 Speed = 650 rpm'); await shows('CF00401', 'EEC1 Engine 2', 'Engine 2 Speed = 1500.125 rpm');
    await shows('18FEF100', 'CCVS1 (18FEF100)', 'Wheel-Based Vehicle Speed = 0 km/h'); await shows('18FEF10B', 'CCVS1 (18FEF10B)');
    await shows('18FF6121', 'Cab Climate'); await shows('18F00503', '7D 00 00 7D');
    await picture(page, 'raw-log');

    // (c) the group's Frame list: the kinds by their icons.
    await harness.execute('sigmixa.openGroupDefinitions', { kind: 'group', folder: 'j1939' });
    const list = (await harness.waitFor(() => harness.screens.find((item) => item !== log), 'the Frame list')).page;
    const kinds = () => list.locator('tbody tr .frame-kind-icon').evaluateAll((icons) => icons.map((icon) => /is-(\w+)/.exec(icon.className)?.[1]));
    await until(async () => (await kinds()).length === 5, 'five Frames'); await harness.settle(200);
    assert.deepEqual(await kinds(), ['pgn', 'pgn', 'pgn', 'standard', 'extended']);
    await picture(list, 'frame-list');

    // (d) F005 is not registered: on the screen alone, as a user does.
    await row('18F00503').click({ button: 'right' });
    await page.getByText('CANフレームを登録', { exact: true }).click();
    const editor = (await harness.waitFor(() => harness.screens.find((item) => item.panel?.viewType === 'sigmixa.frameDefinition'), 'the Frame editor')).page;
    await editor.getByRole('button', { name: 'J1939 PGN', exact: true }).click();
    assert.equal(await editor.getByRole('textbox', { name: 'PGN', exact: true }).inputValue(), 'F005');
    assert.equal(await editor.getByRole('combobox', { name: '送信元', exact: true }).locator('option:checked').innerText(), 'Transmission (03)');
    const name = editor.getByRole('textbox', { name: 'フレーム名', exact: true }); await name.fill('ETC2'); await name.press('Enter');
    await editor.getByText('＋ シグナルを追加', { exact: true }).click();
    const cell = (column: string) => editor.locator(`[data-control-key*='"${column}"']`).first();
    await until(async () => cell('name').isVisible(), 'the new Signal');
    for (const [column, value] of [['name', 'Current Gear'], ['byte', '3'], ['offset', '-125']]) { await cell(column).fill(value); await cell(column).press('Tab'); }
    const saved = () => (JSON.parse(readFileSync(harness.file('j1939/.sigmixa/project.json'), 'utf8')) as { frames: { name: string; canId: string; j1939Source?: number; signals: { name: string; byteOffset: number; conversion: { offset: number } }[] }[] }).frames.find((frame) => frame.name === 'ETC2');
    await harness.waitFor(() => saved()?.signals[0]?.conversion.offset === -125 && saved()?.signals[0].byteOffset === 3, 'ETC2 saved');
    assert.equal(saved()?.canId, '18F00503'); assert.equal(saved()?.j1939Source, 3);
    await harness.settle(200); await picture(editor, 'registered-f005');
    await shows('18F00503', 'ETC2', 'Current Gear = 0');
    await picture(page, 'raw-log-registered');
    // While it drives: at 25 s it is in 6th gear.
    const box = page.locator('#search'); await box.fill('[Current Gear] == 6'); await box.press('Enter');
    await until(async () => (await row('18F00503').innerText()).includes('Current Gear = 6'), '6th gear found by a condition');
    assert.deepEqual([...log.errors, ...harness.failures], []);
  } finally { await harness.close(); }
});

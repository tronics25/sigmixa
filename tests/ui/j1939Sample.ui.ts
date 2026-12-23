import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import type { Page } from 'playwright';
import { repository, start } from './check';
import { openView, setSignal } from './prepare';
import { host, Uri } from './vscodeHost';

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

const SPEED = 'Wheel-Based Vehicle Speed';
const APART = [`${SPEED} (18FEF100) (km/h)`, `${SPEED} (18FEF10B) (km/h)`];
const legends = (page: Page) => page.locator('.chart-legend-entry').allTextContents();

test('Signals of one name are told apart by the CAN ID in legends, lists, the Table and the report; other names stay', async () => {
  const harness = await start('en');
  try {
    const log = await harness.openLog('j1939/twin-engine.asc'); const page = log.page; await harness.settle(600);
    await until(async () => (await legends(page)).length >= 4, 'the legends of both graphs');
    assert.deepEqual(await legends(page), ['Engine 1 Speed (rpm)', 'Engine 2 Speed (rpm)', ...APART]);
    await picture(page, 'names-visualize');
    // A narrow screen: the entries wrap or are cut, and never reach outside the legend.
    const size = page.viewportSize()!; await page.setViewportSize({ width: 420, height: 900 }); await harness.settle(200);
    const outside = await page.locator('.chart-legend-entry').evaluateAll((entries) => entries.filter((entry) => { const box = entry.getBoundingClientRect(); const card = entry.closest('.visualize-card')!.getBoundingClientRect(); return box.right > card.right + 1 || box.left < card.left - 1; }).length);
    assert.equal(outside, 0); await picture(page, 'names-narrow'); await page.setViewportSize(size);

    await openView(harness, page, 'table-view');
    const table = page.locator('#table-view');
    for (const id of ['18FEF100', '18FEF10B']) await setSignal(table, `${SPEED} (${id})`);
    await setSignal(table, 'Engine 1 Speed'); await harness.settle(300);
    const heads = await table.locator('.signal-column-drag').allTextContents();
    assert.deepEqual(heads.filter((name) => /Engine 1|Wheel-Based/.test(name)).sort(), ['Engine 1 Speed', `${SPEED} (18FEF100)`, `${SPEED} (18FEF10B)`]);
    await table.locator('input[type="search"]').first().fill(SPEED); await harness.settle(200);
    assert.deepEqual(await table.locator('.selector-signal').allTextContents(), APART, 'the CAN ID once, without the group beside it');
    await table.locator('.signal-column-drag').filter({ hasText: '18FEF10B' }).scrollIntoViewIfNeeded(); await picture(page, 'names-table'); await table.locator('input[type="search"]').first().fill('');

    await openView(harness, page, 'visualize-view');
    const target = path.join(harness.workspacePath, '.ui-out', 'names.html'); mkdirSync(path.dirname(target), { recursive: true });
    host.answer = (question) => question.kind === 'quickPick' ? question.items?.find((item) => (item as { label?: string }).label === 'HTML report') : question.kind === 'saveDialog' ? Uri.file(target) : undefined;
    await page.locator('.save-sheet').first().click(); await harness.waitFor(() => existsSync(target), 'the report');
    const report = await harness.openFile(target); await harness.settle(500);
    assert.deepEqual((await legends(report.page)).slice(0, 4), ['Engine 1 Speed (rpm)', 'Engine 2 Speed (rpm)', ...APART]);
    await picture(report.page, 'names-report');
    assert.deepEqual([...log.errors, ...report.errors, ...harness.failures], []);
  } finally { host.answer = undefined; await harness.close(); }
});

test('compared logs, each with one CAN ID of a name: the comparison tells them apart, the log alone keeps the plain name', async () => {
  const file = (id: string) => `date Mon Jan 1 00:00:00 2024\nbase hex timestamps absolute\n${[0, 1, 2, 3].map((time) => `${time}.000000 1 ${id}x Rx d 8 FF 00 ${10 + time * 10} FF FF FF FF FF`).join('\n')}\n`;
  const harness = await start('en', (workspace) => { for (const [name, id] of [['front', '18FEF100'], ['rear', '18FEF10B']]) writeFileSync(path.join(workspace, 'j1939', `${name}.asc`), file(id)); });
  try {
    const log = await harness.openLog('j1939/front.asc'); await harness.settle(400);
    await openView(harness, log.page, 'table-view'); await setSignal(log.page.locator('#table-view'), SPEED); await harness.settle(200);
    assert.ok((await log.page.locator('#table-view .signal-column-drag').allTextContents()).includes(SPEED));
    const before = harness.screens.length;
    await harness.execute('sigmixa.compareClips', undefined, ['front', 'rear'].map((name) => ({ kind: 'file', filePath: harness.file(`j1939/${name}.asc`), listed: true, groupId: 'j1939' })));
    const comparison = (await harness.waitFor(() => harness.screens[before], 'the comparison')); await harness.settle(800);
    const page = comparison.page;
    await page.locator('.visualize-card').first().hover(); await page.locator('button[aria-label="Show graph settings"]').first().click();
    for (const id of ['18FEF100', '18FEF10B']) await setSignal(page.locator('.visualize-options'), `${SPEED} (${id})`);
    await until(async () => (await legends(page)).filter((name) => APART.includes(name)).length === 2, 'both in the legend');
    await picture(page, 'names-comparison');
    assert.deepEqual([...log.errors, ...comparison.errors, ...harness.failures], []);
  } finally { await harness.close(); }
});

test('a Signal name alone stands for every frame that has it: RAW Log, Table and Visualize, from the box to the rows', async () => {
  const NAME = `[${SPEED}]`; const harness = await start();
  try {
    const log = await harness.openLog('j1939/twin-engine.asc'); const page = log.page; await harness.settle(600);
    const closeChoices = async () => { if (await page.locator('.condition-choices').count()) await page.keyboard.press('Escape'); };
    /** What the form's Signal box shows chosen, and the group it stands in. */
    const chosen = (form: string) => page.locator(`${form} .condition-form-signal:not(.condition-form-add)`).first().evaluate((select: HTMLSelectElement) => { const option = select.selectedOptions[0]; return [option.text, (option.parentElement as HTMLOptGroupElement).label]; });

    // RAW Log: all frames are offered first, then each; the one chosen is written.
    await openView(harness, page, 'raw-view');
    const box = page.locator('#search'); await box.click(); await page.keyboard.type('[Wheel-B');
    const choices = page.locator('.condition-choice');
    await until(async () => (await choices.count()) === 3, 'three choices');
    assert.deepEqual(await choices.allInnerTexts().then((items) => items.map((item) => item.replace(/\s*\n\s*/g, ' | '))), [`${SPEED} | 18FEF100, 18FEF10B · km/h`, `${SPEED} | 18FEF100 · km/h`, `${SPEED} | 18FEF10B · km/h`]);
    await picture(page, 'condition-choices');
    await page.keyboard.press('Enter'); assert.equal((await box.inputValue()).trim(), NAME);
    await page.keyboard.type('> 50'); await closeChoices();
    const status = page.locator('#result-status'); const shows = (count: string) => until(async () => (await status.innerText()).includes(count), `${count} rows`);
    const ids = async () => new Set((await page.locator('#grid .row').allInnerTexts()).flatMap((text) => text.match(/18FEF10[0B]/) ?? []));
    await shows('421'); assert.deepEqual(await ids(), new Set(['18FEF100', '18FEF10B']));
    assert.deepEqual(await chosen('#raw-condition-form'), [SPEED, '18FEF100, 18FEF10B']);
    await picture(page, 'condition-raw-50');
    // Only 18FEF100 passes 60: the rows of 18FEF10B are not brought in by the value it holds.
    await box.fill(`${NAME} > 60`); await closeChoices(); await shows('101'); assert.deepEqual(await ids(), new Set(['18FEF100']));
    await box.fill(`[18FEF10B].${NAME} > 50`); await closeChoices(); await shows('198'); assert.deepEqual(await ids(), new Set(['18FEF10B']));
    assert.deepEqual(await chosen('#raw-condition-form'), [SPEED, '18FEF10B']);
    await box.fill(''); await shows('4,860');
    // The find bar marks the Signal in the rows of both.
    await page.locator('#raw-find-open').click(); const bar = page.locator('#raw-find-host .find-bar'); await page.keyboard.type(`${NAME} > 50`);
    await until(async () => (await bar.locator('.find-count').innerText()) === '1 / 421', 'the matches'); await closeChoices();
    // 18FEF100 passes 50 first, 18FEF10B from the 8th match on.
    for (let match = 2; match <= 9; match++) { await bar.locator('.find-next').click(); await until(async () => (await bar.locator('.find-count').innerText()) === `${match} / 421`, `match ${match}`); }
    const marked = page.locator('#grid .row').filter({ has: page.locator('.find-hit') });
    await until(async () => new Set((await marked.allInnerTexts()).flatMap((text) => text.match(/18FEF10[0B]/) ?? [])).size === 2, 'the rows of both marked');
    await picture(page, 'condition-find'); await bar.locator('.find-input').fill('');

    // Table: both columns' rows, then the rows of one.
    await openView(harness, page, 'table-view'); const table = page.locator('#table-view');
    const all = table.locator('.selector-all input').first(); await all.check(); await all.uncheck();
    for (const id of ['18FEF100', '18FEF10B']) await setSignal(table, `${SPEED} (${id})`);
    const condition = table.locator('.table-condition-input'); await condition.click(); await page.keyboard.type(`${NAME} > 50`); await closeChoices();
    const tableText = () => table.locator('.signal-main').innerText();
    await until(async () => /421/.test(await tableText()), '421 Table rows'); await picture(page, 'condition-table-50');
    await condition.fill(`${NAME} > 60`); await closeChoices(); await until(async () => /101/.test(await tableText()), '101 Table rows'); await picture(page, 'condition-table-60');

    // Visualize: each frame's own intervals, and whose they are.
    await openView(harness, page, 'visualize-view'); await page.locator('.condition-search-toggle').click();
    await page.locator('.condition-margin').fill('0'); await page.locator('#condition-start').click(); await page.keyboard.type(`${NAME} > 50`); await closeChoices();
    assert.deepEqual(await chosen('.condition-form:visible'), [SPEED, '18FEF100, 18FEF10B']);
    await page.locator('.condition-run').click(); const results = page.locator('.condition-results tbody tr');
    await until(async () => (await results.count()) === 4, 'four results');
    const cells = async () => (await results.evaluateAll((rows) => rows.map((row) => Array.from((row as HTMLTableRowElement).cells, (cell) => cell.textContent)))).map(([, start, end, , frame]) => [start, end, frame]);
    assert.deepEqual(await cells(), [['09:00:19.520', '09:00:35.020', '18FEF100'], ['09:00:20.131', '09:00:34.531', '18FEF10B'], ['09:00:44.020', '09:00:50.820', '18FEF100'], ['09:00:45.131', '09:00:50.531', '18FEF10B']]);
    assert.equal(await page.locator('th.condition-frame').isVisible(), true); await picture(page, 'condition-visualize');
    await page.locator('#condition-start').fill(`${NAME} > 60`); await closeChoices(); await page.locator('.condition-run').click();
    await until(async () => (await results.count()) === 1, 'one result'); assert.deepEqual(await cells(), [['09:00:22.420', '09:00:32.520', '18FEF100']]);
    // One frame: no column.
    await page.locator('#condition-start').fill(`[18FEF10B].${NAME} > 50`); await closeChoices(); await page.locator('.condition-run').click();
    await until(async () => (await results.count()) === 2, 'two results'); assert.equal(await page.locator('th.condition-frame').isHidden(), true); assert.equal(await results.first().locator('td').count(), 4);
    assert.deepEqual([...log.errors, ...harness.failures], []);
  } finally { await harness.close(); }
});

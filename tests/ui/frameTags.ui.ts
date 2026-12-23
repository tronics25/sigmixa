import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import type { Page } from 'playwright';
import { host, Uri } from './vscodeHost';
import { repository, start } from './check';
import type { Harness, Screen } from './harness';
import { rows } from './sidebar';

/** Screenshots, kept out of git (work/ is ignored). */
const shots = path.join(repository, 'work', 'frame-tags-ui');
/** The colors VS Code gives a webview (Dark Modern and Light Modern), for the pictures only: the harness has no theme. */
const COMMON = '--vscode-font-family:-apple-system,BlinkMacSystemFont,sans-serif;--vscode-font-size:13px;--vscode-editor-font-family:Menlo,monospace;';
const THEMES = {
  dark: `${COMMON}--vscode-foreground:#cccccc;--vscode-descriptionForeground:#9d9d9d;--vscode-editor-background:#1f1f1f;--vscode-sideBar-background:#181818;--vscode-panel-border:#2b2b2b;--vscode-focusBorder:#0078d4;--vscode-errorForeground:#f85149;--vscode-input-background:#313131;--vscode-input-foreground:#cccccc;--vscode-input-border:#3c3c3c;--vscode-list-hoverBackground:#2a2d2e;--vscode-list-activeSelectionBackground:#04395e;--vscode-list-activeSelectionForeground:#ffffff;--vscode-list-inactiveSelectionBackground:#37373d;--vscode-textLink-foreground:#4daafc;--vscode-button-secondaryBackground:#313131;--vscode-widget-shadow:rgba(0,0,0,.36);--vscode-menu-background:#1f1f1f;--vscode-menu-foreground:#cccccc;--vscode-menu-border:#454545;--vscode-menu-selectionBackground:#0078d4;--vscode-menu-selectionForeground:#ffffff;--vscode-dropdown-background:#313131;--vscode-dropdown-border:#3c3c3c;--vscode-dropdown-foreground:#cccccc;--vscode-charts-blue:#3794ff;--vscode-charts-green:#89d185;--vscode-charts-orange:#d18616;`,
  light: `${COMMON}--vscode-foreground:#3b3b3b;--vscode-descriptionForeground:#3b3b3b;--vscode-editor-background:#ffffff;--vscode-sideBar-background:#f8f8f8;--vscode-panel-border:#e5e5e5;--vscode-focusBorder:#005fb8;--vscode-errorForeground:#f85149;--vscode-input-background:#ffffff;--vscode-input-foreground:#3b3b3b;--vscode-input-border:#cecece;--vscode-list-hoverBackground:#f2f2f2;--vscode-list-activeSelectionBackground:#e8e8e8;--vscode-list-activeSelectionForeground:#000000;--vscode-list-inactiveSelectionBackground:#e4e6f1;--vscode-textLink-foreground:#005fb8;--vscode-button-secondaryBackground:#e5e5e5;--vscode-widget-shadow:rgba(0,0,0,.16);--vscode-menu-background:#ffffff;--vscode-menu-foreground:#3b3b3b;--vscode-menu-border:#cecece;--vscode-menu-selectionBackground:#005fb8;--vscode-menu-selectionForeground:#ffffff;--vscode-dropdown-background:#ffffff;--vscode-dropdown-border:#cecece;--vscode-dropdown-foreground:#3b3b3b;--vscode-charts-blue:#1a85ff;--vscode-charts-green:#388a34;--vscode-charts-orange:#d18616;`,
};
/** Twice the pixels, for the pictures. The page takes the change as a resize, which closes a menu: called before one opens. */
async function sharpen(page: Page): Promise<void> {
  if (await page.evaluate(() => devicePixelRatio) === 2) return;
  const session = await page.context().newCDPSession(page); await session.send('Emulation.setDeviceMetricsOverride', { ...page.viewportSize()!, deviceScaleFactor: 2, mobile: false });
}
/** Pictures of the page as it is, in both themes. The class is what VS Code puts on the body of a webview. */
async function picture(page: Page, name: string): Promise<void> {
  mkdirSync(shots, { recursive: true }); await sharpen(page);
  for (const theme of ['dark', 'light'] as const) {
    const style = await page.addStyleTag({ content: `html{${THEMES[theme]}} body{color:var(--vscode-foreground);font-family:var(--vscode-font-family);font-size:13px} input,textarea,select{background:var(--vscode-input-background);color:var(--vscode-input-foreground);border:1px solid var(--vscode-input-border)}` });
    await page.evaluate((value) => document.body.classList.add(value), `vscode-${theme}`);
    await page.screenshot({ path: path.join(shots, `${name}-${theme}.png`) });
    await page.evaluate((value) => document.body.classList.remove(value), `vscode-${theme}`); await style.evaluate((element) => element.remove());
  }
}

interface SavedFrame { id: string; name: string; canId: string; tags?: string[]; transmitter?: string }
const project = (harness: Harness) => JSON.parse(readFileSync(harness.file('.sigmixa/project.json'), 'utf8')) as { frames: SavedFrame[] };
const tagsOf = (harness: Harness, name: string) => project(harness).frames.find((frame) => frame.name === name)?.tags ?? [];
async function until(check: () => Promise<boolean> | boolean, what: string, timeout = 15000): Promise<void> {
  const started = Date.now();
  for (;;) { if (await Promise.resolve(check()).catch(() => false)) return; if (Date.now() - started > timeout) throw new Error(`Timed out waiting for ${what}`); await new Promise((resolve) => setTimeout(resolve, 30)); }
}
const extended = (id: number) => (id | 0x80000000) >>> 0;
/** Three PGN Frames and one with a name full of HTML, with sending nodes and tags, on top of the sample's own Frames. */
async function importTagged(harness: Harness): Promise<void> {
  const file = harness.file('tagged.dbc');
  writeFileSync(file, ['BU_: Engine Brake',
    `BO_ ${extended(0x0cf00400)} EEC1: 8 Engine`, ' SG_ EngineSpeed : 24|16@1+ (0.125,0) [0|8031.875] "rpm" Brake',
    `BO_ ${extended(0x18f0010b)} EBC1: 8 Brake`, ' SG_ BrakePedal : 8|8@1+ (0.4,0) [0|100] "%" Engine',
    `BO_ ${extended(0x18feee00)} ET1: 8 Engine`, ' SG_ CoolantTemp : 0|8@1+ (1,-40) [-40|210] "C" Brake',
    'BA_DEF_ BO_ "VFrameFormat" ENUM "StandardCAN","ExtendedCAN","reserved","J1939PG";', 'BA_DEF_ BO_ "SigMixaTags" STRING ;',
    ...[0x0cf00400, 0x18f0010b, 0x18feee00].map((id) => `BA_ "VFrameFormat" BO_ ${extended(id)} 3;`),
    `BA_ "SigMixaTags" BO_ ${extended(0x0cf00400)} "Drive, <b>bold</b>";`, `BA_ "SigMixaTags" BO_ ${extended(0x18f0010b)} "Drive";`, ''].join('\n'));
  host.answer = (question) => question.kind === 'openDialog' ? [Uri.file(file)] : question.kind === 'warning' ? 'Skip Duplicates' : undefined;
  await harness.execute('sigmixa.importDbc'); await harness.waitFor(() => project(harness).frames.some((frame) => frame.name === 'EEC1'), 'the imported Frames');
  host.answer = undefined;
}
const row = (page: Page, name: string) => page.locator('.frame-row', { has: page.locator('.frame-name', { hasText: new RegExp(`  ${name}$`) }) });
const names = (page: Page) => page.locator('.frame-row .frame-name').allTextContents();
const chosen = (page: Page) => page.locator('.frame-row[aria-selected=true] .frame-name').allTextContents();
/** The chips of a row as they are seen, from the left (from the top where they wrap). */
const chips = (page: Page, name: string) => row(page, name).locator('.frame-tag').evaluateAll((items) => items.map((item) => ({ text: item.textContent, box: item.getBoundingClientRect() })).sort((left, right) => left.box.top - right.box.top || left.box.left - right.box.left).map((item) => item.text));
const ran = (id: string) => host.commandsRun.filter((item) => item.id === id);
async function withList(run: (harness: Harness, screen: Screen, page: Page) => Promise<void>, language: 'en' | 'ja' = 'ja', size = { width: 320, height: 1040 }): Promise<void> {
  const harness = await start(language);
  try { await importTagged(harness); const screen = await harness.openView('sigmixa.frames', size); await run(harness, screen, screen.page); await harness.settle(300); assert.deepEqual(harness.screens.flatMap((item) => item.errors), []); assert.deepEqual(harness.failures, []); }
  finally { host.answer = undefined; await harness.close(); }
}

test('the list shows ID, name and tags: below the name when narrow, right-aligned beside it when wide', async () => {
  await withList(async (_harness, _screen, page) => {
    assert.equal((await names(page))[0], '共通定義');
    assert.ok((await names(page)).includes('F004  EEC1')); assert.ok((await names(page)).includes('2A0  Vehicle Powertrain Status'));
    assert.deepEqual(await chips(page, 'EEC1'), ['PGN', 'Engine', 'Drive', '<b>bold</b>']);
    assert.deepEqual(await chips(page, 'Vehicle Powertrain Status'), ['標準']); assert.deepEqual(await chips(page, 'Environmental Status'), ['拡張']);
    const box = async (selector: string) => (await row(page, 'EEC1').locator(selector).first().boundingBox())!;
    const [name, kind] = [await box('.frame-name'), await box('.frame-tag.is-pgn')];
    assert.equal(name.x, 40); assert.equal(kind.x, 40); assert.ok(kind.y >= name.y + name.height - 3, 'below the name'); assert.equal(kind.width, 42);
    assert.equal((await row(page, 'Vehicle Powertrain Status').boundingBox())!.height, 43);
    await row(page, 'EBC1').hover(); await picture(page, 'list-narrow');

    await page.setViewportSize({ width: 760, height: 760 });
    assert.deepEqual(await chips(page, 'EEC1'), ['Drive', '<b>bold</b>', 'Engine', 'PGN']);
    const kinds = await page.locator('.frame-tag:is(.is-standard,.is-extended,.is-pgn)').evaluateAll((items) => items.map((item) => item.getBoundingClientRect()).map((rect) => `${rect.right} ${rect.width}`));
    assert.deepEqual([...new Set(kinds)], ['752 42'], 'the kinds line up at the right edge');
    assert.equal((await row(page, 'EEC1').boundingBox())!.height, 22);
    await row(page, 'EBC1').hover(); await picture(page, 'list-wide');
    // The whole list changes at one width.
    for (const [width, beside] of [[527, false], [528, true]] as const) { await page.setViewportSize({ width, height: 760 }); const tops = await page.locator('.frame-row').evaluateAll((items) => items.slice(1).map((item) => { const chip = item.querySelector('.frame-tag')!.getBoundingClientRect(); return chip.top - item.getBoundingClientRect().top < 10; })); assert.deepEqual([...new Set(tops)], [beside], `at ${width}px`); }
  });
});

test('search and filters: any of a kind of tag, all kinds together; closed, the chosen chips and the count stay', async () => {
  await withList(async (_harness, _screen, page) => {
    const all = (await names(page)).length - 1; const search = page.getByRole('searchbox'); const toggle = page.getByRole('button', { name: 'タグで絞り込む' });
    await search.fill('f004'); assert.deepEqual(await names(page), ['共通定義', 'F004  EEC1']);
    await search.fill('ＷＨＥＥＬ left'); assert.deepEqual(await names(page), ['共通定義', '1B0  Wheel Front Left', '1B2  Wheel Rear Left']);
    await search.fill('no such frame'); assert.equal(await page.getByText('一致するフレームはありません。').isVisible(), true); assert.deepEqual(await names(page), ['共通定義']);
    await search.press('Escape'); assert.equal((await names(page)).length, all + 1);

    assert.equal(await page.locator('.filters').isVisible(), false); await toggle.click(); assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    assert.deepEqual(await page.locator('.filter-title').allTextContents(), ['種類', '送信ノード', 'タグ']);
    const filter = (text: string) => page.locator('.filters').getByRole('button', { name: text, exact: true });
    await filter('PGN').click(); assert.equal((await names(page)).length, 4); assert.equal(await filter('PGN').evaluate((item) => item === document.activeElement), true);
    await filter('拡張').click(); assert.equal((await names(page)).length, 6, 'either kind');
    await filter('Drive').click(); assert.deepEqual((await names(page)).slice(1).sort(), ['F001  EBC1', 'F004  EEC1'], 'and the tag');
    await filter('Engine').click(); assert.deepEqual((await names(page)).slice(1), ['F004  EEC1'], 'and the node');
    await filter('Brake').click(); assert.equal((await names(page)).length, 3);
    assert.equal(await page.locator('.filter-summary').isVisible(), false); await picture(page, 'filters-open');

    await toggle.click(); assert.equal(await page.locator('.filters').isVisible(), false);
    assert.equal(await page.locator('.filter-count').textContent(), `2 / ${all} 件`);
    assert.deepEqual(await page.locator('.filter-summary .frame-tag-text').allTextContents(), ['拡張', 'PGN', 'Brake', 'Engine', 'Drive']); await picture(page, 'filters-closed');
    await page.getByRole('button', { name: 'Brake の絞り込みを外す' }).click(); assert.equal(await page.locator('.filter-count').textContent(), `1 / ${all} 件`);
    for (;;) { const remove = page.locator('.filter-summary button'); if (!await remove.count()) break; await remove.first().click(); }
    assert.equal(await page.locator('.filter-summary').isVisible(), false); assert.equal((await names(page)).length, all + 1);
  });
});

test('rows open, select, rename and delete as in the tree before; a new Frame clears the search and filters', async () => {
  await withList(async (harness, _screen, page) => {
    const list = page.getByRole('tree'); const opened = () => ran('sigmixa.openFrame').map((item) => item.args); const editors = () => harness.screens.filter((item) => item.panel?.viewType === 'sigmixa.frameDefinition');
    const id = (name: string) => project(harness).frames.find((frame) => frame.name === name)!.id;
    await row(page, 'Wheel Front Left').click(); await harness.waitFor(() => editors()[0], 'the Frame editor');
    assert.deepEqual(opened(), [[id('Wheel Front Left'), { preserveFocus: true }]]); assert.equal(await list.evaluate((item) => item === document.activeElement), true);
    assert.deepEqual(await chosen(page), ['1B0  Wheel Front Left']);
    await page.locator('.frame-row').first().click(); assert.equal(ran('sigmixa.openCommonDefinitions').length, 1);

    // Shift and Cmd/Ctrl select without opening.
    await row(page, 'Wheel Front Left').click(); const before = opened().length;
    await row(page, 'Wheel Rear Right').click({ modifiers: ['Shift'] }); assert.equal((await chosen(page)).length, 4);
    await row(page, 'Wheel Rear Left').click({ modifiers: ['ControlOrMeta'] }); assert.equal((await chosen(page)).length, 3); assert.equal(opened().length, before);

    // Keys: the arrows move without opening, Enter opens.
    await list.press('Home'); await list.press('ArrowDown'); const second = (await names(page))[1];
    assert.equal(await page.locator('.is-focused .frame-name').textContent(), second); assert.equal(opened().length, before);
    await list.press('Enter'); await until(() => opened().length === before + 1, 'Enter opens'); await list.press('End'); assert.equal(await page.locator('.is-focused .frame-name').textContent(), (await names(page)).at(-1));
    await list.press('Shift+ArrowUp'); assert.equal((await chosen(page)).length, 2);

    // F2 and the name shown afterwards.
    await row(page, 'GNSS Antenna').click(); host.answer = (question) => question.kind === 'inputBox' ? 'GNSS Roof' : undefined;
    await list.press('F2'); await until(async () => await row(page, 'GNSS Roof').count() === 1, 'the new name');
    // A Plugin's Frame is neither renamed nor deleted.
    host.questions.length = 0; await row(page, 'Property Request').click(); await list.press('F2'); await list.press(process.platform === 'darwin' ? 'Meta+Backspace' : 'Delete'); await harness.settle();
    assert.deepEqual(host.questions, []); assert.equal(await row(page, 'Property Request').locator('.frame-delete').count(), 0);
    await row(page, 'Property Request').click({ button: 'right' }); assert.deepEqual(await page.getByRole('menuitem').allTextContents(), ['フレーム定義をDBCへエクスポート', 'タグ']); await page.keyboard.press('Escape');

    // Delete: refused keeps them, confirmed deletes the selection, and the next row takes the focus.
    await row(page, 'Wheel Front Left').click(); await row(page, 'Wheel Front Right').click({ modifiers: ['Shift'] });
    host.answer = () => undefined; await list.press(process.platform === 'darwin' ? 'Meta+Backspace' : 'Delete'); await harness.settle(); assert.equal(await row(page, 'Wheel Front Left').count(), 1);
    assert.match(host.questions.at(-1)!.message ?? '', /2件/);
    host.answer = (question) => question.kind === 'warning' ? '削除' : undefined; await list.press(process.platform === 'darwin' ? 'Meta+Backspace' : 'Delete');
    await until(async () => await row(page, 'Wheel Front Right').count() === 0, 'both deleted'); assert.equal(await page.locator('.is-focused .frame-name').textContent(), '1B2  Wheel Rear Left');
    // The row's own button is for that row, not for a selection elsewhere.
    await row(page, 'IMU Dead Reckoning').hover(); await row(page, 'IMU Dead Reckoning').getByRole('button').click(); await until(async () => await row(page, 'IMU Dead Reckoning').count() === 0, 'one deleted'); assert.equal(await row(page, 'Wheel Rear Left').count(), 1);

    await page.getByRole('searchbox').fill('EEC1'); await page.getByRole('button', { name: 'タグで絞り込む' }).click(); await page.locator('.filters').getByRole('button', { name: 'PGN', exact: true }).click();
    await harness.execute('sigmixa.addFrameFromTitle'); await until(async () => (await chosen(page))[0]?.startsWith('100  ') === true, 'the new Frame selected');
    assert.equal(await page.getByRole('searchbox').inputValue(), ''); assert.equal(await page.locator('.filters [aria-pressed=true]').count(), 0);
    const visible = await page.locator('.frame-row[aria-selected=true]').evaluate((item) => { const box = item.getBoundingClientRect(), view = item.parentElement!.getBoundingClientRect(); return box.top >= view.top - 1 && box.bottom <= view.bottom + 1; }); assert.equal(visible, true);
  });
});

test('right-click: tags are ticked for every selected Frame with the menu open, and new ones typed in place', async () => {
  await withList(async (harness, _screen, page) => {
    await sharpen(page); await row(page, 'EEC1').click(); await row(page, 'ET1').click({ modifiers: ['ControlOrMeta'] });
    await row(page, 'ET1').click({ button: 'right' });
    assert.deepEqual(await page.getByRole('menuitem').allTextContents(), ['フレーム定義をDBCへエクスポート', 'タグ', 'CANフレームを削除'], 'no Rename for several');
    await page.getByRole('menuitem', { name: 'タグ', exact: true }).click(); const drive = page.getByRole('menuitemcheckbox', { name: 'Drive', exact: true });
    assert.equal(await drive.getAttribute('aria-checked'), 'mixed'); await picture(page, 'menu-tags');
    await drive.click(); assert.equal(await drive.getAttribute('aria-checked'), 'true'); await harness.waitFor(() => tagsOf(harness, 'ET1').includes('Drive'), 'the tag saved on the other');
    assert.deepEqual(tagsOf(harness, 'EEC1'), ['Drive', '<b>bold</b>']);
    await drive.click(); assert.equal(await drive.getAttribute('aria-checked'), 'false'); await harness.waitFor(() => !tagsOf(harness, 'ET1').length && !tagsOf(harness, 'EEC1').includes('Drive'), 'the tag taken off both'); assert.deepEqual(tagsOf(harness, 'EBC1'), ['Drive']);

    await page.getByRole('menuitem', { name: '新しいタグ…' }).click(); const input = page.getByRole('textbox', { name: '新しいタグ…' });
    await input.fill('a,b'); await input.press('Enter'); assert.equal(await page.getByRole('alert').textContent(), 'タグにカンマは使えません。');
    // Enter that confirms an IME conversion adds nothing.
    await input.fill('かんさ'); await input.evaluate((item) => item.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, isComposing: true }))); assert.equal(await input.inputValue(), 'かんさ');
    await input.fill('  監査  '); await picture(page, 'menu-new-tag'); await input.press('Enter');
    const added = page.getByRole('menuitemcheckbox', { name: '監査' }); assert.equal(await added.getAttribute('aria-checked'), 'true'); assert.equal(await added.evaluate((item) => item === document.activeElement), true);
    await harness.waitFor(() => tagsOf(harness, 'ET1').includes('監査') && tagsOf(harness, 'EEC1').includes('監査'), 'the new tag saved on both');
    // Esc closes the submenu, then the menu, and the list has the keys again.
    await page.keyboard.press('Escape'); assert.equal(await page.getByRole('menu').count(), 1); await page.keyboard.press('Escape'); assert.equal(await page.getByRole('menu').count(), 0); assert.equal(await page.getByRole('tree').evaluate((item) => item === document.activeElement), true);
    assert.deepEqual(await chips(page, 'ET1'), ['PGN', 'Engine', '監査']); assert.equal((await chosen(page)).length, 2);
    // Fast presses all count.
    await row(page, 'ET1').click({ button: 'right' }); await page.getByRole('menuitem', { name: 'タグ', exact: true }).click(); await page.evaluate(() => { for (let count = 0; count < 7; count++) [...document.querySelectorAll<HTMLElement>('[role=menuitemcheckbox]')].find((item) => item.textContent === 'Drive')!.click(); });
    await harness.waitFor(() => tagsOf(harness, 'ET1').includes('Drive') && tagsOf(harness, 'EEC1').includes('Drive'), 'the last press'); await harness.settle(); assert.equal(await page.getByRole('menuitemcheckbox', { name: 'Drive', exact: true }).getAttribute('aria-checked'), 'true');
  });
});

test('properties: tags are added and removed as the sending nodes are, and follow what the list changes meanwhile', async () => {
  await withList(async (harness, _screen, list) => {
    await row(list, 'EEC1').click(); const editor = await harness.waitFor(() => harness.screens.find((item) => item.panel?.viewType === 'sigmixa.frameDefinition'), 'the Frame editor'); const page = editor.page;
    const input = page.getByRole('combobox', { name: 'タグ', exact: true }); await input.waitFor(); const field = page.locator('.field', { has: input });
    const shown = () => field.locator('.frame-tag-text').allTextContents(); const inFocus = () => input.evaluate((item) => item === document.activeElement);
    assert.deepEqual(await shown(), ['Drive', '<b>bold</b>']); assert.equal(await field.locator('> span').textContent(), 'タグ');
    // The caption, the chips, then the box, for the nodes too.
    for (const name of ['送信ノード', 'タグ']) { const tops = await page.locator('.field', { has: page.getByRole('combobox', { name, exact: true }) }).evaluate((item) => ['span', '.frame-tags', '.property-row'].map((selector) => item.querySelector(selector)!.getBoundingClientRect().top)); assert.deepEqual([...tops].sort((left, right) => left - right), tops); }

    // Known tags of every Frame are offered, not those it has. Enter adds, and the next can be typed at once.
    await row(list, 'ET1').click({ button: 'right' }); await list.getByRole('menuitem', { name: 'タグ', exact: true }).click(); await list.getByRole('menuitem', { name: '新しいタグ…' }).click();
    await list.getByRole('textbox', { name: '新しいタグ…' }).fill('Cooling'); await list.keyboard.press('Enter'); await harness.waitFor(() => tagsOf(harness, 'ET1').includes('Cooling'), 'Cooling saved'); await harness.settle();
    await list.keyboard.press('Escape'); await list.keyboard.press('Escape');
    await input.focus(); assert.deepEqual(await field.locator('datalist option').evaluateAll((items) => items.map((item) => (item as HTMLOptionElement).value)), ['Cooling']);
    assert.equal(await page.locator('datalist').evaluateAll((items) => new Set(items.map((item) => item.id)).size === items.length), true);
    await input.fill('検証中'); await input.press('Enter'); await until(async () => (await shown()).includes('検証中') && await inFocus(), 'the chip, with the box in focus');
    await input.pressSequentially('Second'); await input.press('Enter'); await harness.waitFor(() => tagsOf(harness, 'EEC1').length === 4, 'both saved');
    await input.fill('a,b'); await input.press('Enter'); assert.equal(await field.getByRole('status').textContent(), 'タグにカンマは使えません。'); await input.fill('');
    await picture(page, 'properties');
    await field.getByRole('button', { name: '検証中 を外す' }).click(); await harness.waitFor(() => !tagsOf(harness, 'EEC1').includes('検証中'), 'removed');
    await until(async () => JSON.stringify(await chips(list, 'EEC1')) === JSON.stringify(['PGN', 'Engine', 'Drive', '<b>bold</b>', 'Second']), 'the list follows');

    // Both at once: a tag typed in the editor and others changed in the list; what is being typed stays.
    await input.fill('half'); await row(list, 'EEC1').click({ button: 'right' }); await list.getByRole('menuitem', { name: 'タグ', exact: true }).click(); await list.getByRole('menuitemcheckbox', { name: 'Drive', exact: true }).click();
    await until(async () => !(await shown()).includes('Drive'), 'the editor follows'); assert.equal(await input.inputValue(), 'half');
    await Promise.all([input.press('Enter'), list.getByRole('menuitemcheckbox', { name: 'Cooling', exact: true }).click()]);
    await harness.waitFor(() => ['Cooling', 'Second', 'half'].every((tag) => tagsOf(harness, 'EEC1').includes(tag)) && !tagsOf(harness, 'EEC1').includes('Drive'), 'both changes kept');
    await until(async () => { const tags = await shown(); return tags.includes('Cooling') && tags.includes('half'); }, 'both shown');
    // Undo takes back what was done here, not what the list did.
    await page.locator('h2').first().click(); await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur()); await page.keyboard.press('ControlOrMeta+z');
    await harness.waitFor(() => !tagsOf(harness, 'EEC1').includes('half') && tagsOf(harness, 'EEC1').includes('Cooling'), 'undone here only');
    // Editing something else at the same time keeps the tags.
    await page.getByRole('textbox', { name: 'コメント' }).first().fill('Engine speed and torque'); await list.getByRole('menuitemcheckbox', { name: 'Drive', exact: true }).click();
    await harness.waitFor(() => (project(harness).frames.find((frame) => frame.name === 'EEC1') as { comment?: string }).comment === 'Engine speed and torque' && tagsOf(harness, 'EEC1').includes('Drive'), 'comment and tag');
  });
});

test('the Frame definitions page has the tags in a column when wide and below the name when narrow', async () => {
  await withList(async (harness) => {
    await harness.execute('sigmixa.openDefinitionsPage', ''); const page = (await harness.waitFor(() => harness.screens.find((item) => item.panel?.viewType === 'sigmixa.groupDefinitions'), 'the definitions page')).page; await page.locator('table').waitFor();
    const heads = async () => (await page.locator('th[data-col]:visible').allInnerTexts()).map((text) => text.trim()); const line = page.locator('tbody tr', { hasText: 'EEC1' });
    const visible = () => line.locator('.frame-tag:visible').evaluateAll((items) => items.map((item) => ({ text: item.textContent, box: item.getBoundingClientRect() })).sort((left, right) => left.box.top - right.box.top || left.box.left - right.box.left).map((item) => item.text));
    await page.setViewportSize({ width: 1200, height: 800 });
    assert.deepEqual(await heads(), ['ID', 'NAME', 'タグ', '長さ', 'Signal']); assert.equal((await line.locator('td').first().innerText()).trim(), 'F004'); assert.deepEqual(await visible(), ['Drive', '<b>bold</b>', 'Engine', 'PGN']);
    assert.equal(new Set(await page.locator('td.table-tags .frame-tag:is(.is-standard,.is-extended,.is-pgn)').evaluateAll((items) => items.map((item) => item.getBoundingClientRect().right))).size, 1); await picture(page, 'definitions-wide');
    await page.setViewportSize({ width: 560, height: 800 }); await until(async () => (await heads()).length === 4, 'the column gone'); assert.deepEqual(await visible(), ['PGN', 'Engine', 'Drive', '<b>bold</b>']); await picture(page, 'definitions-narrow');
    assert.equal(await page.evaluate(() => { const box = document.querySelector('.table-scroll')!; return box.scrollWidth <= box.clientWidth; }), true, 'nothing cut off');

    // An Analysis Group's own page, with the checkbox and the relation to the level above.
    const group = (await rows('sigmixa.analysisGroups')).find((item) => item.contextValue === 'sigmixa.analysisGroup' && item.label === 'city-drive')!;
    const before = harness.screens.length; await harness.execute('sigmixa.openGroupDefinitions', group.node); const own = (await harness.waitFor(() => harness.screens[before], 'the group page')).page; await own.locator('#add').waitFor();
    await own.setViewportSize({ width: 1200, height: 500 }); await own.locator('#add').click(); await own.locator('tbody tr', { hasText: 'New Frame' }).waitFor();
    const ownHeads = async () => (await own.locator('th[data-col]:visible').evaluateAll((items) => items.map((item) => (item as HTMLElement).dataset.col)));
    assert.deepEqual(await ownHeads(), ['canId', 'name', 'tags', 'length', 'signals', 'relation']); await picture(own, 'group-wide');
    await own.setViewportSize({ width: 700, height: 500 }); await until(async () => !(await ownHeads()).includes('tags'), 'the column gone in the group'); await picture(own, 'group-narrow');
  });
});

test('thousands of Frames: searching, tagging and moving stay quick', async () => {
  const harness = await start('ja');
  try {
    const file = harness.file('many.dbc'); const count = 5000;
    writeFileSync(file, ['BU_: ECU1 ECU2 ECU3', ...Array.from({ length: count }, (_, index) => `BO_ ${extended(0x10000000 + index)} Message_${index}: 8 ECU${index % 3 + 1}`), 'BA_DEF_ BO_ "SigMixaTags" STRING ;', ...Array.from({ length: count }, (_, index) => `BA_ "SigMixaTags" BO_ ${extended(0x10000000 + index)} "Group ${index % 20}";`), ''].join('\n'));
    host.answer = (question) => question.kind === 'openDialog' ? [Uri.file(file)] : question.kind === 'warning' ? 'Skip Duplicates' : undefined;
    await harness.execute('sigmixa.importDbc'); await harness.waitFor(() => project(harness).frames.length > count, 'the imported Frames'); host.answer = undefined;
    const { page } = await harness.openView('sigmixa.frames'); await until(async () => await page.locator('.frame-row').count() > count, 'every row');
    // From the action until the browser has laid out and painted the result.
    const measure = (action: string) => page.evaluate(async (kind) => {
      const search = document.querySelector<HTMLInputElement>('.frame-search')!; const list = document.querySelector<HTMLElement>('.frame-list')!; const started = performance.now();
      if (kind === 'key') { list.focus(); list.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })); } else { search.value = kind === 'clear' ? '' : 'message_49'; search.dispatchEvent(new Event('input')); }
      await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0))); return performance.now() - started;
    }, action);
    const times = { search: await measure('search'), clear: await measure('clear'), key: await measure('key') }; console.log(JSON.stringify(times));
    for (const [name, time] of Object.entries(times)) assert.ok(time < 1000, `${name}: ${Math.round(time)} ms`);
    await row(page, 'Message_4999').click({ button: 'right' }); await page.getByRole('menuitem', { name: 'タグ', exact: true }).click(); await page.getByRole('menuitemcheckbox', { name: 'Group 3', exact: true }).click();
    await harness.waitFor(() => tagsOf(harness, 'Message_4999').includes('Group 3'), 'the tag saved'); assert.deepEqual(harness.screens.flatMap((item) => item.errors), []);
  } finally { host.answer = undefined; await harness.close(); }
});

test('importing a DBC again: Replace keeps the tags of the list and adds those of the DBC, Skip changes nothing', async () => {
  await withList(async (harness, _screen, page) => {
    // Tagged in the list as a user does it, then imported again.
    await row(page, 'ET1').click({ button: 'right' }); await page.getByRole('menuitem', { name: 'タグ', exact: true }).click(); await page.getByRole('menuitemcheckbox', { name: 'Drive', exact: true }).click(); await harness.waitFor(() => tagsOf(harness, 'ET1').includes('Drive'), 'tagged');
    await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
    const id = extended(0x18feee00); const many = Array.from({ length: 21 }, (_, index) => `t${index}`);
    const importAs = async (tags: string | undefined, choice: string) => {
      const file = harness.file('again.dbc'); writeFileSync(file, ['BU_: Engine', `BO_ ${id} ET1: 8 Engine`, 'BA_DEF_ BO_ "VFrameFormat" ENUM "StandardCAN","ExtendedCAN","reserved","J1939PG";', 'BA_DEF_ BO_ "SigMixaTags" STRING ;', `BA_ "VFrameFormat" BO_ ${id} 3;`, `CM_ BO_ ${id} "from ${choice} ${tags ?? 'none'}";`, ...(tags ? [`BA_ "SigMixaTags" BO_ ${id} "${tags}";`] : []), ''].join('\n'));
      host.output.length = 0; host.answer = (question) => question.kind === 'openDialog' ? [Uri.file(file)] : question.kind === 'warning' ? choice : undefined; await harness.execute('sigmixa.importDbc'); host.answer = undefined;
      return project(harness).frames.find((frame) => frame.name === 'ET1') as SavedFrame & { comment?: string };
    };
    const before = JSON.stringify(project(harness).frames.find((frame) => frame.name === 'ET1')); assert.equal(JSON.stringify(await importAs('Other', '重複をスキップ')), before);
    const kept = await importAs(undefined, '手動定義を置換'); assert.deepEqual(kept.tags, ['Drive']); assert.equal(kept.comment, 'from 手動定義を置換 none', 'the rest is replaced');
    assert.deepEqual((await importAs('Cooling,Drive', '手動定義を置換')).tags, ['Drive', 'Cooling']); await until(async () => JSON.stringify(await chips(page, 'ET1')) === JSON.stringify(['PGN', 'Engine', 'Drive', 'Cooling']), 'the list shows both');
    assert.deepEqual((await importAs(many.slice(0, 19).join(','), '手動定義を置換')).tags, ['Drive', 'Cooling', ...many.slice(0, 18)]); assert.ok(host.output.some((line) => /DBC_FRAME_TAGS_LIMIT.*: t18\.$/.test(line)), host.output.join('\n'));
  });
});

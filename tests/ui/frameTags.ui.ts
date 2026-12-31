import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import type { Page } from 'playwright';
import { host, Uri } from './vscodeHost';
import { repository, start, withoutTaggedSamples } from './check';
import { firstNetwork } from './prepare';
import type { Harness, Screen } from './harness';
import { rows } from './sidebar';

/** Screenshots, kept out of git (work/ is ignored). */
const shots = path.join(repository, 'work', 'frame-tags-ui');
/** The colors VS Code gives a webview (Dark Modern and Light Modern), for the pictures only: the harness has no theme. */
const COMMON = '--vscode-font-family:-apple-system,BlinkMacSystemFont,sans-serif;--vscode-font-size:13px;--vscode-editor-font-family:Menlo,monospace;';
const THEMES = {
  dark: `${COMMON}--vscode-foreground:#cccccc;--vscode-descriptionForeground:#9d9d9d;--vscode-editor-background:#1f1f1f;--vscode-sideBar-background:#181818;--vscode-panel-border:#2b2b2b;--vscode-focusBorder:#0078d4;--vscode-errorForeground:#f85149;--vscode-inputValidation-errorBorder:#be1100;--vscode-inputValidation-errorBackground:#5a1d1d;--vscode-toolbar-hoverBackground:#5a5d5e50;--vscode-input-background:#313131;--vscode-input-foreground:#cccccc;--vscode-input-border:#3c3c3c;--vscode-list-hoverBackground:#2a2d2e;--vscode-list-activeSelectionBackground:#04395e;--vscode-list-activeSelectionForeground:#ffffff;--vscode-list-inactiveSelectionBackground:#37373d;--vscode-textLink-foreground:#4daafc;--vscode-button-secondaryBackground:#313131;--vscode-widget-shadow:rgba(0,0,0,.36);--vscode-menu-background:#1f1f1f;--vscode-menu-foreground:#cccccc;--vscode-menu-border:#454545;--vscode-menu-selectionBackground:#0078d4;--vscode-menu-selectionForeground:#ffffff;--vscode-dropdown-background:#313131;--vscode-dropdown-border:#3c3c3c;--vscode-dropdown-foreground:#cccccc;--vscode-charts-blue:#3794ff;--vscode-charts-green:#89d185;--vscode-charts-orange:#d18616;`,
  light: `${COMMON}--vscode-foreground:#3b3b3b;--vscode-descriptionForeground:#3b3b3b;--vscode-editor-background:#ffffff;--vscode-sideBar-background:#f8f8f8;--vscode-panel-border:#e5e5e5;--vscode-focusBorder:#005fb8;--vscode-errorForeground:#f85149;--vscode-inputValidation-errorBorder:#be1100;--vscode-inputValidation-errorBackground:#f2dede;--vscode-toolbar-hoverBackground:#b8b8b850;--vscode-input-background:#ffffff;--vscode-input-foreground:#3b3b3b;--vscode-input-border:#cecece;--vscode-list-hoverBackground:#f2f2f2;--vscode-list-activeSelectionBackground:#e8e8e8;--vscode-list-activeSelectionForeground:#000000;--vscode-list-inactiveSelectionBackground:#e4e6f1;--vscode-textLink-foreground:#005fb8;--vscode-button-secondaryBackground:#e5e5e5;--vscode-widget-shadow:rgba(0,0,0,.16);--vscode-menu-background:#ffffff;--vscode-menu-foreground:#3b3b3b;--vscode-menu-border:#cecece;--vscode-menu-selectionBackground:#005fb8;--vscode-menu-selectionForeground:#ffffff;--vscode-dropdown-background:#ffffff;--vscode-dropdown-border:#cecece;--vscode-dropdown-foreground:#3b3b3b;--vscode-charts-blue:#1a85ff;--vscode-charts-green:#388a34;--vscode-charts-orange:#d18616;`,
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
  host.answer = (question) => question.kind === 'openDialog' ? [Uri.file(file)] : question.kind === 'warning' ? 'Skip Duplicates' : firstNetwork(question);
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
  const harness = await start(language, withoutTaggedSamples);
  try { await importTagged(harness); const screen = await harness.openView('sigmixa.frames', size); await run(harness, screen, screen.page); await harness.settle(300); assert.deepEqual(harness.screens.flatMap((item) => item.errors), []); assert.deepEqual(harness.failures, []); }
  finally { host.answer = undefined; await harness.close(); }
}

/** The kind of a row, by the name of its icon. */
const kindOf = (page: Page, name: string) => row(page, name).locator('.frame-kind-icon').getAttribute('aria-label');

test('the list shows the kind as an icon; each row has its chips beside the name where they fit, else below, to the right', async () => {
  await withList(async (_harness, _screen, page) => {
    assert.equal((await names(page))[0], '共通定義');
    assert.ok((await names(page)).includes('F004  EEC1')); assert.ok((await names(page)).includes('2A0  Vehicle Powertrain Status'));
    assert.deepEqual([await kindOf(page, 'Vehicle Powertrain Status'), await kindOf(page, 'Environmental Status'), await kindOf(page, 'EEC1')], ['標準', '拡張', 'PGN']);
    assert.equal(new Set(await page.locator('.frame-row .frame-kind-icon').evaluateAll((items) => items.map((item) => item.innerHTML))).size, 3, 'three shapes');
    assert.match((await row(page, 'EEC1').getAttribute('aria-label'))!, /^F004  EEC1, PGN, Drive, /);
    assert.deepEqual(await chips(page, 'EEC1'), ['Drive', '<b>bold</b>', 'Engine']); assert.deepEqual(await chips(page, 'Vehicle Powertrain Status'), []);
    assert.equal((await row(page, 'Vehicle Powertrain Status').boundingBox())!.height, 22, 'no chips, one line');

    // Every width: beside exactly where the name and the chips fit whole, never with the name cut short for them.
    const layout = () => page.locator('.frame-row:has(.frame-tags)').evaluateAll((items) => items.map((item) => {
      const box = (selector: string) => item.querySelector(selector)!.getBoundingClientRect(); const own = item.getBoundingClientRect(); const name = item.querySelector<HTMLElement>('.frame-name')!;
      const tags = [...item.querySelectorAll('.frame-tag')].map((chip) => chip.getBoundingClientRect()); const last = Math.max(...tags.map((tag) => tag.right));
      // What the row needs on one line: itself, as wide as it wants to be.
      const probe = item.cloneNode(true) as HTMLElement; probe.style.cssText = 'position:absolute;visibility:hidden;width:max-content;flex-wrap:nowrap;content-visibility:visible'; item.parentElement!.append(probe); const needed = probe.getBoundingClientRect().width; probe.remove();
      return { beside: box('.frame-tags').top - own.top < 10, needed, width: own.width, cut: name.scrollWidth > name.clientWidth, right: own.right - last, oneLine: own.height === 22 };
    }));
    const seen = new Set<string>();
    for (const width of [200, 260, 300, 320, 360, 420, 760]) {
      await page.setViewportSize({ width, height: 1040 }); const all = await layout();
      for (const item of all) { assert.equal(item.beside, item.needed <= item.width, `at ${width}px ${JSON.stringify(item)}`); if (item.beside) assert.equal(item.cut, false); assert.equal(item.oneLine, item.beside); assert.ok(Math.abs(item.right - 8) < 1, `right-aligned at ${width}px: ${item.right}`); }
      seen.add([...new Set(all.map((item) => item.beside))].sort().join());
    }
    assert.ok(seen.has('false,true'), 'some rows beside and some below at one width'); assert.ok(seen.has('true'), 'all beside when wide');
    for (const [width, name] of [[300, 'list-narrow'], [760, 'list-wide']] as const) { await page.setViewportSize({ width, height: 760 }); await row(page, 'EBC1').hover(); await picture(page, name); }
  });
});

test('Frame editor: the ID kind stands apart, and the card below it is in the colour of the kind', async () => {
  await withList(async (harness, _screen, list) => {
    await row(list, 'Vehicle Powertrain Status').click();
    const { page } = await harness.waitFor(() => harness.screens.find((item) => item.panel?.viewType === 'sigmixa.frameDefinition'), 'the Frame editor'); await page.locator('.frame-card').waitFor(); const kinds = page.getByRole('group', { name: 'ID の種類' }); const card = page.locator('.frame-card');
    const state = () => page.evaluate(() => {
      const icon = (host: string) => document.querySelector(`${host} .frame-kind-icon`)!; const kind = (item: Element) => /is-(standard|extended|pgn)/.exec(item.className)![1];
      const can = icon('[data-choice-value=can]');
      return { title: icon('h1').getAttribute('aria-label'), card: kind(document.querySelector('.frame-card')!), can: kind(can), grey: can.classList.contains('is-unused'), pgn: kind(icon('[data-choice-value=pgn]')), word: document.querySelector('.frame-kind-name')?.textContent ?? '' };
    });
    const captionTops = () => card.locator('> .field:not(.frame-comment-field) > span:first-child').evaluateAll((items) => new Set(items.map((item) => Math.round(item.getBoundingClientRect().top * 2))).size);
    const captions = () => card.locator('> .field').evaluateAll((items) => items.map((item) => item.firstElementChild!.firstChild!.textContent));
    const fill = () => card.evaluate((item) => getComputedStyle(item).backgroundColor);
    const size = { width: 1280, height: 620 }; await page.setViewportSize(size); await page.addStyleTag({ content: `html{${THEMES.dark}}` });
    assert.deepEqual(await state(), { title: '標準', card: 'standard', can: 'standard', grey: false, pgn: 'pgn', word: '標準' }); assert.equal(await page.getByText('ID の種類', { exact: true }).filter({ visible: true }).count(), 0);
    assert.deepEqual(await captions(), ['CAN ID', '送信ノード', 'フレーム名', 'フレーム長', '期待周期 (ms)', '送信モード', 'Multiplexing', 'コメント']); const fills = [await fill()];
    await picture(page, 'header-standard');

    // The colour, the icons and the word follow the ID while it is typed; the Frame is saved when it is entered.
    const saved = () => project(harness).frames.find((frame) => frame.name === 'Vehicle Powertrain Status')!.canId; const id = page.getByRole('textbox', { name: 'CAN ID', exact: true });
    await id.fill('18FF1234'); assert.deepEqual(await state(), { title: '拡張', card: 'extended', can: 'extended', grey: false, pgn: 'pgn', word: '拡張' }); assert.equal(saved(), '2A0');
    await id.fill('2A0'); assert.equal((await state()).card, 'standard'); await id.fill('18FF1234'); await id.press('Enter'); await harness.waitFor(() => saved() === '18FF1234', 'the ID saved'); assert.equal((await state()).card, 'extended');
    fills.push(await fill()); await picture(page, 'header-extended');

    // An ID that cannot be is red on the card of either colour, and is not saved.
    const red = () => id.evaluate((item) => [item.getAttribute('aria-invalid'), getComputedStyle(item).boxShadow !== 'none']);
    const right = async () => { await id.fill('18FF1234'); await id.press('Enter'); await until(async () => (await red())[0] === null && await id.getAttribute('data-shown') === '18FF1234', 'a right ID is not red, and the page is drawn with it'); };
    await id.fill('1B0'); await id.press('Enter'); await until(async () => (await red())[0] === 'true', 'a used ID is red'); assert.deepEqual(await red(), ['true', true]); await picture(page, 'header-error-standard');
    await right(); await id.fill('18FF50E5'); await id.press('Enter'); await until(async () => (await state()).card === 'extended' && (await red())[0] === 'true', 'a used extended ID is red'); assert.deepEqual(await red(), ['true', true]); await picture(page, 'header-error-extended');
    await right(); await id.fill('FFFFFFFFF'); await id.press('Enter'); await until(async () => (await red())[0] === 'true', 'an impossible ID is red'); assert.equal(saved(), '18FF1234');
    await right();

    // The arrow keys switch the kind, and the keyboard focus stays on it.
    await kinds.getByRole('button', { name: 'CAN ID' }).focus(); await page.keyboard.press('ArrowRight'); await until(async () => (await state()).card === 'pgn', 'PGN');
    assert.deepEqual(await state(), { title: 'PGN', card: 'pgn', can: 'standard', grey: true, pgn: 'pgn', word: '' }); assert.deepEqual((await captions()).slice(0, 4), ['PGN', '受信ノード', '送信ノード', 'フレーム名']);
    assert.equal(await kinds.getByRole('button', { name: 'J1939 PGN' }).evaluate((item) => item === document.activeElement && item.getAttribute('aria-pressed') === 'true'), true);
    fills.push(await fill()); assert.equal(new Set(fills).size, 3, `three colours: ${fills}`); await picture(page, 'header-pgn');
    const pgn = page.getByRole('textbox', { name: 'PGN', exact: true }); await page.getByRole('button', { name: /^送信ノード:/ }).click(); await page.getByRole('menuitem', { name: 'SA を入力…' }).click(); await page.getByRole('menu').getByRole('textbox').fill('00'); await page.keyboard.press('Enter'); await page.keyboard.press('Escape'); await pgn.fill('F004'); await pgn.press('Enter'); await until(async () => await pgn.getAttribute('aria-invalid') === 'true', 'a used PGN is red'); await picture(page, 'header-error-pgn');
    await pgn.fill('zz'); await pgn.press('Enter'); await until(async () => await pgn.inputValue() === '', 'not a PGN'); assert.equal((await state()).card, 'pgn', 'still a PGN while the number is wrong');
    await pgn.fill('FF12'); await pgn.press('Enter'); await until(async () => await pgn.getAttribute('aria-invalid') === null && await pgn.getAttribute('data-shown') === 'FF12', 'a free PGN, and the page is drawn with it');

    // Wide, Multiplexing ends the row; narrow, the fields wrap inside the card.
    const edges = () => card.evaluate((item) => { const own = item.getBoundingClientRect(); const fields = [...item.querySelectorAll(':scope>:not(.frame-comment-field)')].map((field) => field.getBoundingClientRect()); return { right: own.right - fields.at(-1)!.right, inside: fields.every((field) => field.left >= own.left && field.right <= own.right && field.bottom <= own.bottom), lines: new Set(fields.map((field) => Math.round(field.bottom))).size, heights: [...item.querySelectorAll('input:not([type=checkbox]),select')].map((control) => control.getBoundingClientRect().height) }; });
    await page.setViewportSize({ width: 1700, height: 620 }); const wide = await edges(); assert.equal(wide.lines, 1); assert.equal(await captionTops(), 1, 'the captions in line'); assert.ok(Math.abs(wide.right - 13) < 1, `${wide.right}`); assert.deepEqual([...new Set(wide.heights)], [28]);
    await page.setViewportSize({ width: 520, height: 760 }); const narrow = await edges(); assert.ok(narrow.lines > 1 && narrow.inside, JSON.stringify(narrow)); await picture(page, 'header-narrow');

    // High contrast: no tint, the outline and the shapes remain.
    await page.setViewportSize(size); await page.evaluate(() => { document.body.classList.add('vscode-high-contrast'); document.documentElement.style.cssText = '--vscode-foreground:#ffffff;--vscode-editor-background:#000000;--vscode-contrastBorder:#6fc3df;--vscode-contrastActiveBorder:#f38518'; });
    // The card is looked up and read in one step: the new width draws the page again, which replaces it.
    assert.deepEqual(await page.evaluate(() => { const item = document.querySelector('.frame-card')!; const style = getComputedStyle(item); const probe = document.createElement('i'); probe.style.color = 'color-mix(in srgb,#000 100%,#000)'; item.append(probe); const black = getComputedStyle(probe).color; probe.remove(); return [style.backgroundColor === black, style.borderTopColor === black]; }), [true, false]);
    await page.screenshot({ path: path.join(shots, 'header-high-contrast.png') }); await page.evaluate(() => { document.body.classList.remove('vscode-high-contrast'); document.documentElement.style.cssText = ''; });

    // A Plugin's Frame: the same look, its ID and kind as they are.
    const before = harness.screens.length; await row(list, 'Property Request').click(); const own = (await harness.waitFor(() => harness.screens[before], 'its editor')).page; await own.locator('.frame-card').waitFor();
    assert.deepEqual(await own.getByRole('group', { name: 'ID の種類' }).getByRole('button').evaluateAll((items) => items.map((item) => (item as HTMLButtonElement).disabled)), [true, true]); assert.equal(await own.getByRole('textbox', { name: 'CAN ID', exact: true }).isDisabled(), true); assert.equal(await own.locator('.frame-card').getByText('が提供').isVisible(), true);
  });
});

test('Frame editor: every field of the card is a little larger alike, and no value or choice is cut off', async () => {
  for (const language of ['ja', 'en'] as const) await withList(async (harness, _screen, list) => {
    await row(list, 'Environmental Status').click(); const { page } = await harness.waitFor(() => harness.screens.find((item) => item.panel?.viewType === 'sigmixa.frameDefinition'), 'the Frame editor'); await page.locator('.frame-card').waitFor();
    await page.setViewportSize({ width: 1700, height: 620 }); await page.addStyleTag({ content: `html{${THEMES.dark}} body{font-family:var(--vscode-font-family)}` });
    const sizes = () => page.evaluate(() => {
      const card = document.querySelector('.frame-card')!; const pen = document.createElement('canvas').getContext('2d')!;
      const controls = [...card.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input:not([type=checkbox]),select')]; const size = (item: Element) => `${getComputedStyle(item).fontSize} ${item.getBoundingClientRect().height}`;
      const cut = controls.filter((item) => {
        const width = item.getBoundingClientRect().width;
        // A select wants the width of its longest choice; an ID its most and widest digits.
        if (item instanceof HTMLSelectElement) { const copy = item.cloneNode(true) as HTMLElement; copy.style.cssText = 'position:absolute;width:auto'; item.after(copy); const needed = copy.getBoundingClientRect().width; copy.remove(); return needed > width + .5; }
        const style = getComputedStyle(item); pen.font = style.font; const text = 'identityInput' in item.dataset ? (document.querySelector('.frame-card.is-pgn') ? '3DDDD' : '1DDDDDDD') : item.value;
        return pen.measureText(text).width + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) + 2 > width;
      }).map((item) => item.closest('.field')!.textContent);
      const captions = [...card.querySelectorAll('.field > span:first-child')];
      return { controls: [...new Set([...controls, card.querySelector('.menu-select')!, card.querySelector('.frame-comment-field>textarea')!, card.querySelector('.check-field')!].map(size))], captions: [...new Set(captions.map((item) => getComputedStyle(item).fontSize))], twoLines: captions.some((item) => item.getBoundingClientRect().height > 17), cut, others: [size(document.querySelector('.frame-kind-switch button')!)] };
    });
    // The narrowest card that holds the fields in one line: enough in an editor of 1000 px, but for a PGN, which has the receiving node too.
    const least = () => page.evaluate(() => { const card = document.querySelector<HTMLElement>('.frame-card')!; for (let width = 1200; width > 300; width--) { card.style.width = `${width}px`; if (new Set([...card.querySelectorAll(':scope>:not(.frame-comment-field)')].map((item) => Math.round(item.getBoundingClientRect().bottom))).size > 1) { card.style.width = ''; return width + 1; } } return 0; });
    const expected = { controls: ['14px 28'], captions: ['12px'], twoLines: false, cut: [], others: ['13px 26'] };
    const widths: number[] = [];
    assert.deepEqual(await sizes(), expected); widths.push(await least()); await page.locator('[data-choice-value=pgn]').click(); await page.locator('.frame-card.is-pgn').waitFor(); await page.locator('.frame-sender-field .menu-select').click(); await page.getByRole('menuitemcheckbox').first().click(); await harness.settle(200); assert.deepEqual(await sizes(), expected); widths.push(await least());
    console.log(`${language}: one line from ${widths.join(' / ')} px`); const limits = language === 'ja' ? [966, 1066] : [1084, 1176]; widths.forEach((width, index) => assert.ok(width <= limits[index], `${language}: ${width} > ${limits[index]}`));
  }, language);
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
    assert.deepEqual(await page.locator('.filter-summary .frame-tag-text').allTextContents(), ['Brake', 'Engine', 'Drive']); assert.deepEqual(await page.locator('.filter-summary .kind-name').allTextContents(), ['拡張', 'PGN']); await picture(page, 'filters-closed');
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
    await row(page, 'Property Request').click({ button: 'right' }); assert.deepEqual(await page.getByRole('menuitem').allTextContents(), ['フレーム定義をDBCへエクスポート', '新しいタグ…']); await page.keyboard.press('Escape');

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
    assert.deepEqual(await page.getByRole('menuitem').allTextContents(), ['フレーム定義をDBCへエクスポート', 'CANフレームを削除', '新しいタグ…'], 'no Rename for several');
    const drive = page.getByRole('menuitemcheckbox', { name: 'Drive', exact: true });
    assert.equal(await drive.getAttribute('aria-checked'), 'mixed'); await picture(page, 'menu-few');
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
    // Esc closes the menu, and the list has the keys again.
    await page.keyboard.press('Escape'); assert.equal(await page.getByRole('menu').count(), 0); assert.equal(await page.getByRole('tree').evaluate((item) => item === document.activeElement), true);
    assert.deepEqual(await chips(page, 'ET1'), ['監査', 'Engine']); assert.equal((await chosen(page)).length, 2);
    // Fast presses all count.
    await row(page, 'ET1').click({ button: 'right' }); await page.evaluate(() => { for (let count = 0; count < 7; count++) [...document.querySelectorAll<HTMLElement>('[role=menuitemcheckbox]')].find((item) => item.textContent === 'Drive')!.click(); });
    await harness.waitFor(() => tagsOf(harness, 'ET1').includes('Drive') && tagsOf(harness, 'EEC1').includes('Drive'), 'the last press'); await harness.settle(); assert.equal(await page.getByRole('menuitemcheckbox', { name: 'Drive', exact: true }).getAttribute('aria-checked'), 'true');
  });
});

test('right-click: one menu holds the tags, which scroll by themselves and always fit the sidebar', async () => {
  await withList(async (harness, _screen, page) => {
    const entries = page.locator('.context-menu-entries'); const more = page.getByRole('menuitem', { name: '新しいタグ…' }); const ticks = page.getByRole('menuitemcheckbox'); const tick = (name: string) => page.getByRole('menuitemcheckbox', { name, exact: true });
    const inFocus = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.label); const open = async (name: string) => { await row(page, name).click({ button: 'right' }); await page.getByRole('menu').waitFor(); };
    /** Where everything is: the menu in the window, the button for a new tag and the item in focus in view. */
    const geometry = () => page.evaluate(() => {
      const menu = document.querySelector('.context-menu')!; const list = menu.querySelector('.context-menu-entries')!; const [outer, own] = [menu.getBoundingClientRect(), list.getBoundingClientRect()];
      const focus = document.activeElement!.getBoundingClientRect(); const last = [...menu.querySelectorAll('button')].at(-1)!.getBoundingClientRect(); const box = list.contains(document.activeElement) ? own : outer;
      return { inside: outer.left >= 0 && outer.top >= 0 && outer.right <= innerWidth && outer.bottom <= innerHeight, wide: menu.scrollWidth > menu.clientWidth || list.scrollWidth > list.clientWidth, menuScrolls: menu.scrollHeight > menu.clientHeight, last: last.bottom <= outer.bottom && last.top >= outer.top,
        focus: focus.top >= box.top - 1 && focus.bottom <= box.bottom + 1, rows: own.height / 28, scroll: list.scrollTop };
    });
    assert.equal(await page.locator('.context-menu').count(), 0);
    // No tag anywhere: the heading and the way to add one.
    for (const name of ['EEC1', 'EBC1']) { await open(name); for (;;) { const on = page.locator('[role=menuitemcheckbox][aria-checked=true]'); if (!await on.count()) break; await on.first().click(); } await page.keyboard.press('Escape'); await harness.waitFor(() => !tagsOf(harness, name).length, 'no tags'); await harness.settle(); }
    await open('ET1'); assert.equal(await ticks.count(), 0); assert.equal(await page.locator('.context-menu-heading').textContent(), 'タグ'); assert.equal(await more.isVisible(), true); assert.equal((await geometry()).rows, 0);
    assert.deepEqual(await page.locator('.context-menu').evaluate((menu) => [...menu.querySelectorAll('button,[role=separator],.context-menu-heading')].map((item) => item.getAttribute('role') === 'separator' ? '-' : item.textContent)), ['フレーム定義をDBCへエクスポート', '-', '名前を変更…', 'CANフレームを削除', '-', 'タグ', '新しいタグ…']);
    assert.equal(await page.locator('.context-menu [aria-haspopup]').count(), 0, 'nothing opens beside it'); await page.keyboard.press('Escape');

    // Thirty tags, one of them as long as a tag can be.
    const long = `長いタグ名 ${'とても'.repeat(11)}`; const known = [...Array.from({ length: 29 }, (_, index) => `Tag ${String(index + 1).padStart(2, '0')}`), long];
    writeFileSync(harness.file('thirty.dbc'), ['BU_: Engine', 'BA_DEF_ BO_ "SigMixaTags" STRING ;', ...[0, 1].flatMap((part) => [`BO_ ${1500 + part} Tagged${part}: 8 Engine`]), ...[0, 1].map((part) => `BA_ "SigMixaTags" BO_ ${1500 + part} "${known.slice(part * 15, part * 15 + 15).join(',')}";`), ''].join('\n'));
    host.answer = (question) => question.kind === 'openDialog' ? [Uri.file(harness.file('thirty.dbc'))] : question.kind === 'warning' ? 'Skip Duplicates' : firstNetwork(question); await harness.execute('sigmixa.importDbc'); host.answer = undefined; await until(async () => await row(page, 'Tagged1').count() === 1, 'thirty tags');
    await open('ET1'); assert.equal(await ticks.count(), 30); let now = await geometry(); assert.deepEqual([now.inside, now.wide, now.menuScrolls, now.last, now.rows], [true, false, false, true, 6.5]); await picture(page, 'menu-many');

    // ↑↓ go on from the actions into the tags and out at the end, each in view.
    assert.equal(await inFocus(), 'フレーム定義をDBCへエクスポート'); const order: (string | undefined)[] = [];
    for (let count = 0; count < 33; count++) { await page.keyboard.press('ArrowDown'); order.push(await inFocus()); assert.equal((await geometry()).focus, true, `${order.at(-1)} in view`); }
    const listed = await ticks.allTextContents(); assert.deepEqual(order, ['名前を変更…', 'CANフレームを削除', ...listed, '新しいタグ…']);
    const marked = () => page.locator('.context-menu button').evaluateAll((items) => items.filter((item) => getComputedStyle(item).backgroundColor !== 'rgba(0, 0, 0, 0)').map((item) => (item as HTMLElement).dataset.label));
    await page.addStyleTag({ content: 'html{--vscode-menu-selectionBackground:#0078d4}' }); await tick('Tag 29').hover(); assert.deepEqual(await marked(), ['Tag 29']); await page.keyboard.press('End'); assert.deepEqual(await marked(), ['新しいタグ…'], 'only the item in focus, not the one below the pointer');
    // Space and Enter tick with the list where it is.
    for (let count = 0; count < 12; count++) await page.keyboard.press('ArrowUp'); const at = (await inFocus())!; const before = (await geometry()).scroll; assert.ok(before > 0);
    await page.keyboard.press('Space'); assert.equal(await tick(at).getAttribute('aria-checked'), 'true'); assert.deepEqual([(await geometry()).scroll, await inFocus()], [before, at]);
    await page.keyboard.press('Enter'); assert.equal(await tick(at).getAttribute('aria-checked'), 'false'); assert.deepEqual([(await geometry()).scroll, await inFocus()], [before, at]);
    // With the mouse too: scrolled by the wheel, then pressed.
    await entries.hover(); await page.mouse.wheel(0, 90); await until(async () => (await geometry()).scroll > before, 'scrolled'); await harness.settle(200); const scrolled = (await geometry()).scroll; await page.mouse.down(); await page.mouse.up();
    assert.equal(await page.locator('[role=menuitemcheckbox][aria-checked=true]').count(), 1); assert.equal((await geometry()).scroll, scrolled); await page.keyboard.press('Enter');
    // A new tag appears ticked and in view, wherever it is in the order.
    await entries.evaluate((item) => { item.scrollTop = item.scrollHeight; }); await more.click(); await page.getByRole('textbox', { name: '新しいタグ…' }).fill('Tag  00'); await page.keyboard.press('Enter');
    assert.equal(await tick('Tag 00').getAttribute('aria-checked'), 'true'); assert.equal(await inFocus(), 'Tag 00'); assert.equal((await geometry()).focus, true); assert.equal((await geometry()).last, true); await harness.waitFor(() => tagsOf(harness, 'ET1').includes('Tag 00'), 'saved');
    await page.keyboard.press('Escape'); assert.equal(await page.getByRole('menu').count(), 0); assert.equal(await page.getByRole('tree').evaluate((item) => item === document.activeElement), true); assert.equal(await page.locator('.is-focused .frame-name').textContent(), 'FEEE  ET1');

    // Narrow: inside the sidebar, a long tag cut with its whole name as the tooltip.
    for (const width of [180, 200, 240]) { await page.setViewportSize({ width, height: 1040 }); await open('ET1'); now = await geometry(); assert.deepEqual([now.inside, now.wide, now.last], [true, false, true], `at ${width}px`);
      assert.deepEqual(await tick(long).evaluate((item) => { const text = item.children[1]; return [text.scrollWidth > text.clientWidth, (item as HTMLElement).title === item.textContent, getComputedStyle(text).textOverflow]; }), [true, true, 'ellipsis']);
      if (width === 200) { await tick(long).scrollIntoViewIfNeeded(); await picture(page, 'menu-sidebar-narrow'); } await page.keyboard.press('Escape'); }
    // Low: fewer tags first, the rest of the menu whole; lower still, the menu scrolls.
    const rowsAt: Record<number, number> = {};
    for (const height of [420, 330, 280, 200]) { await page.setViewportSize({ width: 320, height }); await open('EEC1'); now = await geometry(); rowsAt[height] = now.rows; assert.deepEqual([now.inside, now.wide], [true, false], `at ${height}px`); assert.equal(now.menuScrolls, now.rows === 1.5 && height <= 200, `at ${height}px ${JSON.stringify(now)}`); if (!now.menuScrolls) assert.equal(now.last, true); assert.equal(now.rows % 1, .5);
      for (const key of ['End', 'ArrowUp', 'Home']) { await page.keyboard.press(key); assert.equal((await geometry()).focus, true, `${key} at ${height}px`); }
      if (height === 280) await picture(page, 'menu-low'); await page.keyboard.press('Escape'); }
    console.log(JSON.stringify(rowsAt)); assert.ok(rowsAt[420] > rowsAt[280]);
    // The message about a refused tag is in view when there is no room to spare.
    await page.setViewportSize({ width: 200, height: 280 }); await open('EEC1'); await more.click(); await page.getByRole('textbox', { name: '新しいタグ…' }).fill('a,b'); await page.keyboard.press('Enter');
    const alert = await page.getByRole('alert').evaluate((item) => { const box = item.getBoundingClientRect(); return box.height > 0 && box.bottom <= innerHeight; }); assert.equal(alert, true); assert.equal((await geometry()).inside, true);
  });
});

/** The Frame editor of a row, and the tags above its card. */
async function openEditor(harness: Harness, list: Page, name: string): Promise<{ page: Page; field: ReturnType<Page['locator']>; input: ReturnType<Page['locator']>; plus: ReturnType<Page['locator']>; shown: () => Promise<string[]> }> {
  await row(list, name).click(); const page = (await harness.waitFor(() => harness.screens.find((item) => item.panel?.viewType === 'sigmixa.frameDefinition'), 'the Frame editor')).page;
  const field = page.getByRole('group', { name: 'タグ', exact: true }); await field.waitFor();
  return { page, field, input: field.getByRole('combobox', { name: 'タグを追加', exact: true }), plus: field.getByRole('button', { name: 'タグを追加', exact: true }), shown: () => field.locator('.frame-tag-text').allTextContents() };
}

test('Frame editor: tags are added and removed above the card, and follow what the list changes meanwhile', async () => {
  await withList(async (harness, _screen, list) => {
    const { page, field, input, plus, shown } = await openEditor(harness, list, 'EEC1'); const inFocus = () => input.evaluate((item) => item === document.activeElement);
    assert.deepEqual(await shown(), ['Drive', '<b>bold</b>']);
    // Only here: the card has the sending nodes and the comment, and no tags.
    assert.equal(await page.getByRole('button', { name: /^送信ノード:/ }).count(), 1); assert.equal(await page.getByRole('combobox', { name: 'タグ', exact: true }).count(), 0); assert.equal(await page.locator('.frame-card .is-tag').count(), 0);

    // Known tags of every Frame are offered, not those it has. Enter adds, and the next can be typed at once.
    await row(list, 'ET1').click({ button: 'right' }); await list.getByRole('menuitem', { name: '新しいタグ…' }).click();
    await list.getByRole('textbox', { name: '新しいタグ…' }).fill('Cooling'); await list.keyboard.press('Enter'); await harness.waitFor(() => tagsOf(harness, 'ET1').includes('Cooling'), 'Cooling saved'); await harness.settle();
    await list.keyboard.press('Escape');
    await plus.click(); assert.equal(await inFocus(), true); assert.equal(await plus.count(), 0);
    assert.deepEqual(await field.locator('datalist option').evaluateAll((items) => items.map((item) => (item as HTMLOptionElement).value)), ['Cooling']);
    assert.equal(await page.locator('datalist').evaluateAll((items) => new Set(items.map((item) => item.id)).size === items.length), true);
    await input.fill('検証中'); await input.press('Enter'); await until(async () => (await shown()).includes('検証中') && await inFocus(), 'the chip, with the box in focus');
    await input.pressSequentially('Second'); await input.press('Enter'); await harness.waitFor(() => tagsOf(harness, 'EEC1').length === 4, 'both saved');
    // A tag it has is not added twice; the Enter that ends an IME conversion adds nothing.
    await input.fill('Second'); await input.press('Enter'); assert.equal((await shown()).length, 4); assert.equal(await input.inputValue(), '');
    await input.fill('変換'); await input.evaluate((item) => item.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }))); assert.equal((await shown()).length, 4); assert.equal(await input.inputValue(), '変換');

    // A comma: the reason is shown and nothing moves, also when the box is left. Escape drops what is typed.
    const place = () => page.locator('.frame-card').evaluate((item) => item.getBoundingClientRect().top); const before = await place();
    await input.fill('a,b'); await input.press('Enter'); assert.equal(await field.getByRole('status').textContent(), 'タグにカンマは使えません。'); assert.equal(await place(), before);
    await page.locator('h2').first().click(); await harness.settle(100); assert.equal(await field.getByRole('status').isVisible(), true); assert.equal(await input.inputValue(), 'a,b');
    await input.focus(); await input.press('Escape'); assert.equal(await input.count(), 0); assert.equal(await plus.evaluate((item) => item === document.activeElement), true); assert.equal((await shown()).length, 4);
    // Opened again it is empty; Enter without text closes it, and so does leaving it.
    await plus.click(); assert.equal(await input.inputValue(), ''); assert.equal(await field.getByRole('status').count(), 0); await input.press('Enter'); assert.equal(await input.count(), 0);
    await plus.click(); await page.locator('h2').first().click(); await until(async () => await input.count() === 0, 'closed when left empty');
    // Left with text, the text is added, and a click elsewhere does what it was for.
    const multiplexing = page.locator('.frame-multiplexing-field input');
    await plus.click(); await input.fill('Left'); await multiplexing.click(); await until(async () => (await shown()).includes('Left') && await input.count() === 0, 'added when left');
    await until(() => multiplexing.isChecked(), 'the click counted'); await multiplexing.click();
    await harness.waitFor(() => tagsOf(harness, 'EEC1').includes('Left'), 'saved');
    await field.getByRole('button', { name: 'Left を外す' }).click(); await field.getByRole('button', { name: '検証中 を外す' }).click(); await harness.waitFor(() => !tagsOf(harness, 'EEC1').includes('検証中') && !tagsOf(harness, 'EEC1').includes('Left'), 'removed');
    await until(async () => JSON.stringify(await chips(list, 'EEC1')) === JSON.stringify(['Drive', '<b>bold</b>', 'Second', 'Engine']), 'the list follows');
    // By keyboard, the focus goes on to the next ✕.
    await field.getByRole('button', { name: '<b>bold</b> を外す' }).press('Enter'); assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Second を外す');

    // Both at once: a tag typed in the editor and others changed in the list; what is being typed stays.
    await plus.click(); await input.fill('half'); await input.evaluate((item: HTMLInputElement) => { (window as unknown as { typed: unknown }).typed = item; item.setSelectionRange(1, 2); });
    await row(list, 'EEC1').click({ button: 'right' }); await list.getByRole('menuitemcheckbox', { name: 'Drive', exact: true }).click();
    await until(async () => !(await shown()).includes('Drive'), 'the editor follows'); assert.equal(await input.inputValue(), 'half');
    // The page drawn again, as after any edit: the same text box, with its text, its selection and the focus.
    await page.evaluate(() => { const period = Array.from(document.querySelectorAll<HTMLElement>('.frame-card .field')).find((item) => item.textContent!.includes('期待周期'))!.querySelector('input')!; period.dataset.before = ''; period.value = '20'; period.dispatchEvent(new Event('change', { bubbles: true })); });
    await until(async () => await page.locator('.frame-card [data-before]').count() === 0, 'drawn again');
    assert.deepEqual(await input.evaluate((item: HTMLInputElement) => [item === (window as unknown as { typed: unknown }).typed, item === document.activeElement, item.value, item.selectionStart, item.selectionEnd]), [true, true, 'half', 1, 2]);
    await Promise.all([input.press('Enter'), list.getByRole('menuitemcheckbox', { name: 'Cooling', exact: true }).click()]);
    await harness.waitFor(() => ['Cooling', 'Second', 'half'].every((tag) => tagsOf(harness, 'EEC1').includes(tag)) && !tagsOf(harness, 'EEC1').includes('Drive'), 'both changes kept');
    await until(async () => { const tags = await shown(); return tags.includes('Cooling') && tags.includes('half'); }, 'both shown');
    // Undo takes back what was done here, not what the list did.
    await page.locator('h2').first().click(); await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur()); await page.keyboard.press('ControlOrMeta+z');
    await harness.waitFor(() => !tagsOf(harness, 'EEC1').includes('half') && tagsOf(harness, 'EEC1').includes('Cooling'), 'undone here only'); await until(async () => !(await shown()).includes('half'), 'the chip gone');
    // Editing something else at the same time keeps the tags.
    await page.getByRole('textbox', { name: 'コメント' }).first().fill('Engine speed and torque'); await list.getByRole('menuitemcheckbox', { name: 'Drive', exact: true }).click();
    await harness.waitFor(() => (project(harness).frames.find((frame) => frame.name === 'EEC1') as { comment?: string }).comment === 'Engine speed and torque' && tagsOf(harness, 'EEC1').includes('Drive'), 'comment and tag');
  });
});

test('Frame editor: the tags grow upwards beside the title, and the ID kind stays right above the card', async () => {
  await withList(async (harness, _screen, list) => {
    const { page, field, input, plus, shown } = await openEditor(harness, list, 'ET1');
    const boxes = () => page.evaluate(() => {
      const box = (selector: string) => { const { left, top, right, bottom } = document.querySelector(selector)!.getBoundingClientRect(); return { left, top, right, bottom }; };
      const range = document.createRange(); range.selectNodeContents(document.querySelector('.definition-page-title')!); const title = range.getBoundingClientRect();
      const lines = new Set(Array.from(document.querySelectorAll('.frame-top-tags>*'), (item) => Math.round(item.getBoundingClientRect().top)));
      return { title: { left: title.left, top: title.top, right: title.right, bottom: title.bottom }, kind: box('.frame-kind-switch .choice-group'), tags: box('.frame-top-tags'), card: box('.frame-card'), lines: lines.size, layout: document.querySelector<HTMLElement>('.frame-top')!.dataset.layout, over: document.documentElement.scrollWidth - document.documentElement.clientWidth };
    });
    type Boxes = Awaited<ReturnType<typeof boxes>>;
    const apart = (one: Boxes['tags'], other: Boxes['tags']) => one.right <= other.left + 0.5 || other.right <= one.left + 0.5 || one.bottom <= other.top + 0.5 || other.bottom <= one.top + 0.5;
    /** What holds for any number of tags and any width. */
    const sound = (at: Boxes, what: string) => {
      assert.ok(Math.abs(at.card.top - at.kind.bottom - 8) < 1, `${what}: the ID kind is ${at.card.top - at.kind.bottom}px above the card`);
      assert.ok(apart(at.tags, at.title) && apart(at.tags, at.kind) && at.tags.bottom <= at.card.top, `${what}: nothing overlaps ${JSON.stringify(at)}`); assert.ok(at.over <= 0, `${what}: ${at.over}px too wide`);
    };
    const type = async (count: number) => { if (await plus.count()) await plus.click(); for (let index = (await shown()).length; index < count; index += 1) { await input.fill(`Tag number ${index + 1}`); await input.press('Enter'); } if (await input.count()) await input.press('Escape'); };
    const pictures = async (name: string) => { await sharpen(page); await picture(page, name); };

    await page.setViewportSize({ width: 1100, height: 520 }); await until(async () => (await boxes()).over <= 0, 'laid out');
    const none = await boxes(); sound(none, 'none'); assert.equal((await plus.innerText()).trim(), 'タグを追加'); assert.equal(none.layout, 'line'); await pictures('top-tags-0');
    await type(2); const one = await boxes(); sound(one, 'one line'); assert.equal(one.lines, 1); assert.equal(one.card.top, none.card.top); assert.equal((await plus.innerText()).trim(), ''); assert.ok(one.tags.top >= one.title.bottom, 'on the line of the ID kind'); await pictures('top-tags-1');
    // As large as the text of the ID kind, on its middle.
    const size = (selector: string) => page.locator(selector).first().evaluate((item) => { const box = item.getBoundingClientRect(); return { font: getComputedStyle(item).fontSize, height: box.height, middle: box.top + box.height / 2 }; });
    const kind = await size('.frame-kind-switch .choice-group>button'); assert.equal(kind.font, '13px');
    const level = async (selector: string) => { const at = await size(selector); assert.deepEqual([at.font, at.height], ['13px', 24], selector); assert.ok(Math.abs(at.middle - kind.middle) <= 0.5, `${selector}: ${at.middle}, not ${kind.middle}`); };
    await level('.frame-top-tags>.frame-tag'); await level('.frame-tag-add'); await plus.click(); await level('.frame-tag-entry>input'); await input.press('Escape');
    let count = 2; const grow = async (lines: number) => { while ((await boxes()).lines < lines) { count += 1; assert.ok(count <= 20); await type(count); } return boxes(); };
    const two = await grow(2); sound(two, 'two lines'); assert.equal(two.layout, 'side'); assert.equal(two.card.top, none.card.top, 'two lines take no more height'); assert.ok(two.tags.left > two.title.right); await pictures('top-tags-2');
    await plus.click(); await input.fill('Typing'); await pictures('top-tags-entry'); await input.fill('Typing, now'); await input.press('Enter'); sound(await boxes(), 'an error'); await pictures('top-tags-error'); await input.press('Escape');
    const three = await grow(3); sound(three, 'three lines'); assert.ok(three.card.top > none.card.top); assert.ok(Math.abs(three.title.top - none.title.top) < 1, 'the title stays at the top'); await pictures('top-tags-3');
    // Every width.
    const layouts = new Set<string | undefined>();
    for (const width of [1100, 900, 760, 640, 520, 420]) { await page.setViewportSize({ width, height: 520 }); await harness.settle(80); const at = await boxes(); sound(at, `${width}px`); layouts.add(at.layout); if (at.layout === 'stacked') assert.ok(at.tags.top >= at.title.bottom && at.tags.bottom <= at.kind.top); }
    assert.deepEqual([...layouts].sort(), ['side', 'stacked']); await pictures('top-tags-narrow');
    // All 20: no more can be added, and the reason is in the tooltip.
    await type(20); assert.equal(await plus.isDisabled(), true); assert.match((await plus.getAttribute('title'))!, /20個まで/); assert.equal(await input.count(), 0); sound(await boxes(), '20 tags');
    // A long name wraps beside or above the tags.
    await page.setViewportSize({ width: 1100, height: 520 }); const name = page.locator('.frame-name-field input'); await name.fill(`Engine_${'Temperature_'.repeat(12)}`); await name.press('Enter'); await until(async () => (await page.locator('.definition-page-title').innerText()).includes('Temperature'), 'the long name');
    for (const width of [1100, 700, 420]) { await page.setViewportSize({ width, height: 520 }); await harness.settle(80); sound(await boxes(), `long name, ${width}px`); }
    // Few tags stay on the line of the ID kind however narrow.
    await page.setViewportSize({ width: 760, height: 520 }); while ((await shown()).length > 1) await field.locator('.frame-tag-remove').first().click();
    await until(async () => (await boxes()).layout === 'line', 'one line again'); sound(await boxes(), 'one tag, narrow');
  });
});

test('Frame editor: the tags above the card in English', async () => {
  await withList(async (harness, _screen, list) => {
    await row(list, 'ET1').click(); const page = (await harness.waitFor(() => harness.screens.find((item) => item.panel?.viewType === 'sigmixa.frameDefinition'), 'the Frame editor')).page;
    const field = page.getByRole('group', { name: 'Tags', exact: true }); const plus = field.getByRole('button', { name: 'Add Tag', exact: true }); await plus.waitFor(); await page.setViewportSize({ width: 1100, height: 520 });
    assert.equal((await plus.innerText()).trim(), 'Add Tag'); assert.equal(await plus.evaluate((item) => item.scrollWidth <= item.clientWidth), true); await picture(page, 'top-tags-0-en');
    await plus.click(); const input = field.getByRole('combobox', { name: 'Add Tag', exact: true }); for (const tag of ['Powertrain', 'Cooling']) { await input.fill(tag); await input.press('Enter'); }
    await input.fill('a,b'); await input.press('Enter'); assert.equal(await field.getByRole('status').textContent(), 'A tag cannot contain a comma.'); await picture(page, 'top-tags-error-en');
  }, 'en');
});

test('the Frame definitions page has the tags in a column when wide and below the name when narrow', async () => {
  await withList(async (harness) => {
    await harness.execute('sigmixa.openDefinitionsPage', ''); const page = (await harness.waitFor(() => harness.screens.find((item) => item.panel?.viewType === 'sigmixa.groupDefinitions'), 'the definitions page')).page; await page.locator('table').waitFor();
    const heads = async () => (await page.locator('th[data-col]:visible').allInnerTexts()).map((text) => text.trim()); const line = page.locator('tbody tr', { hasText: 'EEC1' });
    const visible = () => line.locator('.frame-tag:visible').evaluateAll((items) => items.map((item) => ({ text: item.textContent, box: item.getBoundingClientRect() })).sort((left, right) => left.box.top - right.box.top || left.box.left - right.box.left).map((item) => item.text));
    await page.setViewportSize({ width: 1200, height: 800 });
    assert.deepEqual(await heads(), ['ID', 'NAME', 'タグ', '長さ', 'Signal']); assert.equal((await line.locator('td').first().innerText()).trim(), 'F004'); assert.deepEqual(await visible(), ['Drive', '<b>bold</b>', 'Engine']); assert.equal(await line.locator('td').first().locator('.frame-kind-icon').getAttribute('aria-label'), 'PGN'); assert.equal(await page.locator('tbody .frame-kind-icon').count(), await page.locator('tbody tr').count());
    await picture(page, 'definitions-wide');
    await page.setViewportSize({ width: 560, height: 800 }); await until(async () => (await heads()).length === 4, 'the column gone'); assert.deepEqual(await visible(), ['Drive', '<b>bold</b>', 'Engine']); await picture(page, 'definitions-narrow');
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
    host.answer = (question) => question.kind === 'openDialog' ? [Uri.file(file)] : question.kind === 'warning' ? 'Skip Duplicates' : firstNetwork(question);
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
    await row(page, 'Message_4999').click({ button: 'right' }); await page.getByRole('menuitemcheckbox', { name: 'Group 3', exact: true }).click();
    await harness.waitFor(() => tagsOf(harness, 'Message_4999').includes('Group 3'), 'the tag saved'); assert.deepEqual(harness.screens.flatMap((item) => item.errors), []);
  } finally { host.answer = undefined; await harness.close(); }
});

test('importing a DBC again: Replace keeps the tags of the list and adds those of the DBC, Skip changes nothing', async () => {
  await withList(async (harness, _screen, page) => {
    // Tagged in the list as a user does it, then imported again.
    await row(page, 'ET1').click({ button: 'right' }); await page.getByRole('menuitemcheckbox', { name: 'Drive', exact: true }).click(); await harness.waitFor(() => tagsOf(harness, 'ET1').includes('Drive'), 'tagged');
    await page.keyboard.press('Escape');
    const id = extended(0x18feee00); const many = Array.from({ length: 21 }, (_, index) => `t${index}`);
    const importAs = async (tags: string | undefined, choice: string) => {
      const file = harness.file('again.dbc'); writeFileSync(file, ['BU_: Engine', `BO_ ${id} ET1: 8 Engine`, 'BA_DEF_ BO_ "VFrameFormat" ENUM "StandardCAN","ExtendedCAN","reserved","J1939PG";', 'BA_DEF_ BO_ "SigMixaTags" STRING ;', `BA_ "VFrameFormat" BO_ ${id} 3;`, `CM_ BO_ ${id} "from ${choice} ${tags ?? 'none'}";`, ...(tags ? [`BA_ "SigMixaTags" BO_ ${id} "${tags}";`] : []), ''].join('\n'));
      host.output.length = 0; host.answer = (question) => question.kind === 'openDialog' ? [Uri.file(file)] : question.kind === 'warning' ? choice : firstNetwork(question); await harness.execute('sigmixa.importDbc'); host.answer = undefined;
      return project(harness).frames.find((frame) => frame.name === 'ET1') as SavedFrame & { comment?: string };
    };
    const before = JSON.stringify(project(harness).frames.find((frame) => frame.name === 'ET1')); assert.equal(JSON.stringify(await importAs('Other', '重複をスキップ')), before);
    const kept = await importAs(undefined, '手動定義を置換'); assert.deepEqual(kept.tags, ['Drive']); assert.equal(kept.comment, 'from 手動定義を置換 none', 'the rest is replaced');
    assert.deepEqual((await importAs('Cooling,Drive', '手動定義を置換')).tags, ['Drive', 'Cooling']); await until(async () => JSON.stringify(await chips(page, 'ET1')) === JSON.stringify(['Drive', 'Cooling', 'Engine']), 'the list shows both');
    assert.deepEqual((await importAs(many.slice(0, 19).join(','), '手動定義を置換')).tags, ['Drive', 'Cooling', ...many.slice(0, 18)]); assert.ok(host.output.some((line) => /DBC_FRAME_TAGS_LIMIT.*: t18\.$/.test(line)), host.output.join('\n'));
  });
});

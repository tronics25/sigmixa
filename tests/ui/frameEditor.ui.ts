// The Frame definition page: comments in the card and in the SIGNALS table, value labels below their Signal and the E2E
// section. DBC objects without a field of their own go through an edit and an export unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import type { Locator, Page } from 'playwright';
import { host, Uri } from './vscodeHost';
import { start } from './check';
import type { Harness } from './harness';
import { importDbcText, openCommonDefinitions, openView, savedProject, until } from './prepare';

const repository = process.env.SIGMIXA_REPOSITORY!;
const full = readFileSync(path.join(repository, 'tests/fixtures/dbc/full.dbc'), 'utf8').split('\n');
const frameOf = (harness: Harness, name: string) => savedProject(harness).frames.find((frame) => frame.name === name)!;
const signalOf = (harness: Harness, frame: string, name: string) => frameOf(harness, frame).signals.find((signal) => signal.name === name)!;
async function openFrame(harness: Harness, name: string): Promise<Page> {
  const before = harness.screens.length; await harness.execute('sigmixa.openFrame', frameOf(harness, name).id);
  const { page } = await harness.waitFor(() => harness.screens.slice(before).find((item) => item.panel?.viewType === 'sigmixa.frameDefinition'), `${name}'s editor`); await page.locator('.frame-card').waitFor(); return page;
}
const row = (page: Page, name: string) => page.locator('.signal-row').filter({ has: page.getByRole('textbox', { name: `Comment for ${name}`, exact: true }) });
const comment = (page: Page, name: string) => page.getByRole('textbox', { name: `Comment for ${name}`, exact: true });
const labels = (page: Page, name: string) => row(page, name).getByRole('button', { name: /^Value labels:/ });
const height = (page: Page, selector: string) => page.locator(selector).evaluate((item) => item.getBoundingClientRect().height);

/** Imports into a network of its own, on a channel the sample does not use: every definition of the DBC is taken over. */
async function importNew(harness: Harness, lines: readonly string[]): Promise<void> {
  host.answer = (question) => question.kind === 'quickPick' ? question.items?.[0] : question.kind === 'inputBox' ? '7' : undefined;
  try { await importDbcText(harness, 'full.dbc', lines); } finally { host.answer = undefined; }
}
async function withFull(run: (harness: Harness) => Promise<void>): Promise<void> {
  const harness = await start();
  try { await importNew(harness, full); await run(harness); } finally { host.answer = undefined; await harness.close(); }
}

test('comments: the Frame\'s in its card, a Signal\'s in the last column; nothing typed is lost and only they differ in the DBC', async () => {
  await withFull(async (harness) => {
    const exported = async (name: string) => {
      const folder = harness.file(name); mkdirSync(folder); host.answer = (question) => question.kind === 'openDialog' ? [Uri.file(folder)] : undefined;
      await harness.execute('sigmixa.exportDbc'); return readdirSync(folder).sort().flatMap((file) => readFileSync(path.join(folder, file), 'utf8').split('\n'));
    };
    const before = await exported('before'); assert.ok(['BA_ ', 'BA_REL_ ', 'SIG_GROUP_ ', 'CM_ SG_ 3221225472 Orphan', 'BO_ 3221225472'].every((start) => before.some((line) => line.startsWith(start))));
    const page = await openFrame(harness, 'EngineStatus'); await page.setViewportSize({ width: 1400, height: 900 });
    assert.equal(await page.locator('aside').count(), 0); assert.equal(await page.getByText(/^(Attributes|Receiving nodes|Signal groups|Properties)$/).count(), 0);
    assert.deepEqual((await page.locator('.signal-header .head').allTextContents()).slice(-3), ['MAX', 'COMMENT', '']);

    // The Frame's comment is as high as its text, up to ten lines, and gets lower again.
    const field = page.getByRole('textbox', { name: 'Comment', exact: true }); const box = '.frame-comment-field>textarea'; assert.equal(await field.inputValue(), 'Engine status; sent every 10 ms'); assert.equal(await height(page, box), 28);
    assert.equal(await field.evaluate((item) => getComputedStyle(item).resize), 'none');
    await field.fill('1\n2\n3'); assert.equal(await height(page, box), 64); await field.fill(Array.from({ length: 30 }, (_, index) => `line ${index}`).join('\n')); assert.equal(await height(page, box), 190); assert.equal(await field.evaluate((item) => item.scrollHeight > item.clientHeight), true);
    await field.fill('x'.repeat(260)); const wide = await height(page, box); await page.setViewportSize({ width: 600, height: 900 }); await until(async () => await height(page, box) > wide, 'refitted to the width'); await page.setViewportSize({ width: 1400, height: 900 });
    await field.fill('Status of the engine'); await until(async () => await height(page, box) === 28, 'one line again');

    // A Signal's comment is one line until it is edited.
    const speed = comment(page, 'EngineSpeed'); const tall = 'Crankshaft speed, measured by the sensor at the flywheel. '.repeat(8).trim(); const own = await row(page, 'EngineSpeed').boundingBox();
    await speed.fill(tall); assert.ok((await speed.boundingBox())!.height > 40); assert.equal((await row(page, 'EngineSpeed').locator('input').first().boundingBox())!.y - (await row(page, 'EngineSpeed').boundingBox())!.y, (await row(page, 'CoolantTemp').locator('input').first().boundingBox())!.y - (await row(page, 'CoolantTemp').boundingBox())!.y, 'the other cells stay');
    // The other cells of the row stay in place, and a click on a row below hits it although the row gets lower.
    const places = () => row(page, 'EngineSpeed').locator('.cell :is(input,select,button)').evaluateAll((items) => items.map((item) => { const box = item.getBoundingClientRect(); return [box.left, box.top, box.width, box.height].map(Math.round).join(' '); }));
    const opened = await places(); await labels(page, 'Gear').click(); await until(async () => await labels(page, 'Gear').getAttribute('aria-expanded') === 'true', 'the click below the open comment'); assert.equal((await row(page, 'EngineSpeed').boundingBox())!.height, own!.height); assert.deepEqual(await places(), opened);
    await labels(page, 'Gear').click(); await speed.focus();
    // Enter goes to the next row and replaces nothing; Esc puts back.
    await page.keyboard.press('Enter'); await until(() => comment(page, 'CoolantTemp').evaluate((item) => item === document.activeElement), 'the next comment'); assert.equal(await speed.inputValue(), tall); assert.equal((await row(page, 'EngineSpeed').boundingBox())!.height, own!.height);
    await hovers(page, row(page, 'EngineSpeed').locator('.growing-cell'), tall); assert.equal(await popup(page).count(), 0); assert.equal(await row(page, 'EngineSpeed').locator('.growing-line').evaluate((item) => item.scrollWidth > item.clientWidth && getComputedStyle(item).textOverflow === 'ellipsis'), true);
    await page.keyboard.type('gone'); await page.keyboard.press('Escape'); assert.equal(await comment(page, 'CoolantTemp').inputValue(), '');
    await page.keyboard.press('Shift+Enter'); await until(() => speed.evaluate((item) => item === document.activeElement), 'back'); await speed.fill('Speed');
    await harness.waitFor(() => signalOf(harness, 'EngineStatus', 'EngineSpeed').comment === 'Speed' && frameOf(harness, 'EngineStatus').comment === 'Status of the engine' && signalOf(harness, 'EngineStatus', 'CoolantTemp').comment === undefined, 'saved');
    const after = await exported('after'); const changed = before.flatMap((line, index) => line === after[index] ? [] : [[line, after[index]]]);
    assert.equal(after.length, before.length); assert.deepEqual(changed, [['CM_ BO_ 256 "Engine status; sent every 10 ms";', 'CM_ BO_ 256 "Status of the engine";'], ['CM_ SG_ 256 EngineSpeed "Crankshaft speed";', 'CM_ SG_ 256 EngineSpeed "Speed";']]);

    // What is not shown follows a rename and a delete.
    const name = row(page, 'EngineSpeed').locator('input').first(); await name.fill('Rpm'); await name.press('Tab'); await harness.waitFor(() => signalOf(harness, 'EngineStatus', 'Rpm'), 'renamed');
    assert.ok((await exported('renamed')).includes('SIG_GROUP_ 256 EngineGroup 1 : Rpm CoolantTemp;'));
    await row(page, 'EngineSpeed').locator('button').last().click(); await harness.waitFor(() => !signalOf(harness, 'EngineStatus', 'Rpm'), 'deleted');
    assert.ok((await exported('deleted')).includes('SIG_GROUP_ 256 EngineGroup 1 : CoolantTemp;'));
  });
});

test('value labels open below their Signal, one at a time; what is typed stays through a redraw; E2E is a section', async () => {
  await withFull(async (harness) => {
    const page = await openFrame(harness, 'EngineStatus'); await page.setViewportSize({ width: 1400, height: 900 }); const open = page.locator('.value-label-editor');
    assert.equal(await labels(page, 'Gear').getAttribute('aria-expanded'), 'false'); assert.deepEqual(await Promise.all(['Gear', 'EngineSpeed'].map((name) => labels(page, name).evaluate((item) => getComputedStyle(item).opacity))), ['1', '0.55']);
    await labels(page, 'Gear').click(); await open.waitFor(); assert.equal(await open.locator('strong').innerText(), 'Gear · Value labels'); assert.equal(await labels(page, 'Gear').getAttribute('aria-expanded'), 'true');
    assert.equal(await labels(page, 'Gear').evaluate((item) => item === document.activeElement), true, 'the keyboard stays on the button');
    assert.equal(await open.evaluate((item) => item.previousElementSibling!.classList.contains('signal-row') && item.previousElementSibling!.querySelector('input')!.value), 'Gear'); assert.ok((await open.locator('table').boundingBox())!.width <= 420);
    assert.deepEqual(await open.locator('select option').allTextContents(), ['Do not use (own labels)', 'GearTable', 'OnOff']);
    await labels(page, 'EngineSpeed').click(); await until(async () => await open.locator('strong').innerText() === 'EngineSpeed · Value labels', 'the other Signal\'s'); assert.equal(await open.count(), 1);

    // A label typed right after another cell was changed: the page is drawn again, the text and the keyboard stay.
    const unit = row(page, 'EngineSpeed').locator('input').nth(1); await unit.fill('1/min'); await open.getByRole('button', { name: '＋' }).or(open.locator('.add-row-button')).first().click(); await page.keyboard.press('Tab'); await page.keyboard.type('Stop'); await harness.settle();
    await page.keyboard.type('ped'); await harness.waitFor(() => signalOf(harness, 'EngineStatus', 'EngineSpeed').valueLabels?.['0'] === 'Stopped' && signalOf(harness, 'EngineStatus', 'EngineSpeed').unit === '1/min', 'the label saved');
    assert.match((await labels(page, 'EngineSpeed').getAttribute('aria-label'))!, /^Value labels: 1$/); assert.equal(await labels(page, 'EngineSpeed').evaluate((item) => getComputedStyle(item).opacity), '1');
    await open.locator('select').selectOption('OnOff'); await harness.waitFor(() => signalOf(harness, 'EngineStatus', 'EngineSpeed').labelSource?.table === 'OnOff', 'the table used'); assert.equal(await open.locator('textarea').count(), 0, 'its labels are read only');
    await open.locator('select').selectOption(''); await harness.waitFor(() => !signalOf(harness, 'EngineStatus', 'EngineSpeed').labelSource && signalOf(harness, 'EngineStatus', 'EngineSpeed').valueLabels?.['0'] === 'Stopped', 'its own labels again');
    await labels(page, 'EngineSpeed').click(); await until(async () => await open.count() === 0, 'closed');

    // 8031.875 and longer are not cut; the comment takes what is left.
    const maximum = row(page, 'EngineSpeed').locator('input[type=number]').last(); await maximum.fill('16383.756789'); await maximum.press('Tab'); await until(() => maximum.evaluate((item) => item.scrollWidth <= item.clientWidth), 'MAX as wide as its value');
    const e2e = page.locator('details.e2e-details'); assert.equal(await e2e.evaluate((item) => (item as HTMLDetailsElement).open), false); assert.equal(await e2e.evaluate((item) => item.previousElementSibling!.classList.contains('bit-details')), true);
    await e2e.locator('summary').click(); await e2e.getByRole('combobox', { name: 'Profile' }).selectOption('counter'); await e2e.getByRole('combobox', { name: 'Counter signal' }).selectOption({ label: 'Gear' }); await harness.waitFor(() => frameOf(harness, 'EngineStatus').e2e?.profile === 'counter', 'E2E saved'); assert.equal(await e2e.evaluate((item) => (item as HTMLDetailsElement).open), true);
  });
});

test('an independent Signal is only named among the Signals that use a value table', async () => {
  const harness = await start();
  try {
    await importDbcText(harness, 'lone.dbc', ['BU_: Bench', 'BO_ 1863 BenchFrame: 8 Bench', ' SG_ Gear : 0|8@1+ (1,0) [0|255] "" Bench', 'BO_ 3221225472 VECTOR__INDEPENDENT_SIG_MSG: 0 Vector__XXX', ' SG_ Lone : 0|8@1+ (1,0) [0|255] "" Bench', 'VAL_TABLE_ Driving 0 "Stopped" 1 "Moving";']);
    const project = savedProject(harness); assert.deepEqual(project.database?.independentSignals?.map((signal) => signal.name), ['Lone']);
    const { page } = await openCommonDefinitions(harness); assert.equal(await page.getByText(/Independent/i).count(), 0);
    const node = page.getByRole('textbox', { name: 'Comment', exact: true }).nth(1); assert.equal(await node.evaluate((item) => getComputedStyle(item).resize), 'none');
    await node.fill('a\nb\nc'); assert.ok((await node.boundingBox())!.height > 50); await harness.waitFor(() => savedProject(harness).database?.nodes?.some((item) => item.comment === 'a\nb\nc'), 'the comment saved');
  } finally { host.answer = undefined; await harness.close(); }
});

const popup = (page: Page) => page.locator('#hover-popup');
/** Moves the real mouse there and reads what the page shows: a `title` alone would not do, a webview may never draw it. */
async function hovers(page: Page, target: Locator, expected: string): Promise<void> {
  await page.mouse.move(2, 2); await until(async () => await popup(page).count() === 0, 'no popup before'); const box = (await target.boundingBox())!; await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 3 });
  await popup(page).waitFor({ state: 'visible', timeout: 3000 }); assert.equal(await popup(page).innerText(), expected);
  const shown = (await popup(page).boundingBox())!; const view = page.viewportSize()!; assert.ok(shown.width > 20 && shown.height > 10 && shown.x >= 0 && shown.y >= 0 && shown.x + shown.width <= view.width && shown.y + shown.height <= view.height, 'inside the page');
  await page.mouse.move(2, 2); await until(async () => await popup(page).count() === 0, 'gone');
}

/** ETC2 with 03 in its CAN ID, sent by Engine, which has 05. */
const MISMATCH = (() => { const id = (0x18f00503 | 0x80000000) >>> 0; return ['BU_: Engine Trans', `BO_ ${id} ETC2: 8 Engine`, ' SG_ Gear : 0|8@1+ (1,0) [0|255] "" Trans', 'BA_DEF_ BU_  "NmStationAddress" HEX 0 255;', 'BA_DEF_ BO_  "VFrameFormat" ENUM  "StandardCAN","ExtendedCAN","reserved","J1939PG";', 'BA_ "NmStationAddress" BU_ Engine 5;', 'BA_ "NmStationAddress" BU_ Trans 6;', `BA_ "VFrameFormat" BO_ ${id} 3;`]; })();

test('a DBC Frame with another address than its node has both ticked; each is ticked on its own, saved, and decides what a log decodes', async () => {
  const harness = await start('ja');
  try {
    await importNew(harness, MISMATCH); const page = await openFrame(harness, 'ETC2'); await page.setViewportSize({ width: 1400, height: 700 }); const field = page.locator('.frame-sender-field .menu-select');
    const saved = () => frameOf(harness, 'ETC2') as unknown as { canId: number; sourceAddresses?: { address: number }[] }; const id = () => saved().canId.toString(16).toUpperCase(); const text = () => field.locator('span').first().innerText();
    const entry = (name: string) => page.getByRole('menuitemcheckbox', { name, exact: true }); const ticked = () => page.getByRole('menuitemcheckbox', { checked: true }).allInnerTexts().then((items) => items.map((item) => item.trim()));
    const shoot = async (name: string) => { const style = await page.addStyleTag({ content: `html{${THEMES.dark}}` }); mkdirSync(path.join(repository, 'work', 'frame-editor-ui'), { recursive: true }); await page.screenshot({ path: path.join(repository, 'work', 'frame-editor-ui', name), clip: { x: 0, y: 0, width: 900, height: 330 } }); await style.evaluate((element) => element.remove()); };
    const log = harness.file('mismatch.asc'); writeFileSync(log, ['date Sun Dec 27 14:00:00 2026', 'base hex  timestamps absolute', 'no internal events logged', ...['18F00503', '18F00505', '18F00507'].map((item, index) => `${index}.000000 7  ${item}x       Rx   d 8 0${index + 1} 00 00 00 00 00 00 00`)].join('\n') + '\n');
    const decoded = async () => { const { page: raw } = await harness.openLog('mismatch.asc'); await openView(harness, raw, 'raw-view'); const rows = raw.locator('.content-line'); await until(async () => await rows.count() >= 3, 'the rows'); return (await rows.allInnerTexts()).map((item) => item.replace(/\s/g, '')).slice(0, 3).map((item) => /^Gear=/.test(item)); };

    assert.equal(id(), '18F00503'); assert.equal(await text(), 'Engine (05), Engine (03)'); assert.equal(await page.locator('.signal-warning').count(), 0); await shoot('9-both.png');
    await field.click(); assert.deepEqual(await ticked(), ['Engine (05)', 'Engine (03)']); await shoot('9-both-menu.png');
    await until(async () => JSON.stringify(await decoded()) === '[true,true,false]', '03 and 05 decoded, 07 not');
    await field.click().catch(() => undefined); if (!await entry('Engine (05)').count()) await field.click();
    await entry('Engine (05)').click(); await harness.waitFor(() => saved().sourceAddresses?.length === 1, 'only 03 saved'); assert.deepEqual(await ticked(), ['Engine (03)']); assert.equal(id(), '18F00503');
    await until(async () => JSON.stringify(await decoded()) === '[true,false,false]', 'only 03 decoded');
    if (!await entry('Engine (05)').count()) await field.click();
    await entry('Engine (05)').click(); await harness.waitFor(() => !saved().sourceAddresses, 'both again'); await entry('Engine (03)').click(); await harness.waitFor(() => id() === '18F00505', 'only 05'); assert.deepEqual(await ticked(), ['Engine (05)']);
    // Taken out, it can be ticked again while the menu is open; after that it can be typed.
    await entry('Engine (03)').click(); await harness.waitFor(() => saved().sourceAddresses?.length === 2, 'ticked again'); await entry('Engine (03)').click(); await harness.waitFor(() => !saved().sourceAddresses, 'out'); await page.keyboard.press('Escape');
    await field.click(); assert.equal(await entry('Engine (03)').count(), 0); await page.getByRole('menuitem', { name: 'SA を入力…' }).click(); await page.getByRole('menu').getByRole('textbox').fill('03'); await page.keyboard.press('Enter');
    await harness.waitFor(() => saved().sourceAddresses?.length === 2, 'typed'); assert.deepEqual(await ticked(), ['Engine (05)', 'Engine (03)']); await page.keyboard.press('Escape'); assert.equal(await text(), 'Engine (05), Engine (03)');
    await hovers(page, page.locator('.value-label-toggle').first(), '値ラベル: 0件');
  } finally { host.answer = undefined; await harness.close(); }
});

test('CAN ID to J1939 PGN: both addresses, but not the one another Frame of the PGN has', async () => {
  const harness = await start('ja');
  try {
    const plain = MISMATCH.filter((line) => !line.startsWith('BA_ "VFrameFormat"')); const other = (0x18f00505 | 0x80000000) >>> 0;
    await importNew(harness, [plain[0], ...plain.slice(1, 3), `BO_ ${other} OTHER: 8 Engine`, ' SG_ Gear2 : 0|8@1+ (1,0) [0|255] "" Trans', ...plain.slice(3)]);
    const page = await openFrame(harness, 'ETC2'); const field = page.locator('.frame-sender-field .menu-select'); const kind = (target: Page) => target.getByRole('button', { name: 'J1939 PGN', exact: true });
    await kind(page).click(); await harness.waitFor(() => frameOf(harness, 'ETC2').j1939, 'a PGN'); assert.equal(await field.locator('span').first().innerText(), 'Engine (05), Engine (03)');
    await page.getByRole('button', { name: 'CAN ID', exact: true }).click(); await harness.waitFor(() => !frameOf(harness, 'ETC2').j1939, 'a CAN ID');
    const second = await openFrame(harness, 'OTHER'); await kind(second).click(); await harness.waitFor(() => frameOf(harness, 'OTHER').j1939, 'OTHER a PGN'); await harness.settle(300);
    await kind(page).click(); await harness.waitFor(() => frameOf(harness, 'ETC2').j1939, 'ETC2 a PGN, not refused'); assert.equal(await field.locator('span').first().innerText(), 'Engine (03)'); assert.equal(await field.getAttribute('aria-invalid'), null);
  } finally { host.answer = undefined; await harness.close(); }
});

const COMMON = '--vscode-font-family:-apple-system,BlinkMacSystemFont,sans-serif;--vscode-editor-font-family:Menlo,monospace;--vscode-font-size:13px;';
const THEMES = {
  dark: `${COMMON}--vscode-foreground:#cccccc;--vscode-descriptionForeground:#9d9d9d;--vscode-editor-background:#1f1f1f;--vscode-sideBar-background:#181818;--vscode-panel-border:#2b2b2b;--vscode-focusBorder:#0078d4;--vscode-input-background:#313131;--vscode-input-foreground:#cccccc;--vscode-input-border:#3c3c3c;--vscode-list-hoverBackground:#2a2d2e;--vscode-list-activeSelectionBackground:#04395e;--vscode-textLink-foreground:#4daafc;--vscode-button-secondaryBackground:#313131;--vscode-menu-background:#1f1f1f;--vscode-menu-foreground:#cccccc;--vscode-charts-blue:#3794ff;--vscode-charts-green:#89d185;--vscode-errorForeground:#f85149;--vscode-editorWarning-foreground:#cca700`,
  light: `${COMMON}--vscode-foreground:#3b3b3b;--vscode-descriptionForeground:#3b3b3b;--vscode-editor-background:#ffffff;--vscode-sideBar-background:#f8f8f8;--vscode-panel-border:#e5e5e5;--vscode-focusBorder:#005fb8;--vscode-input-background:#ffffff;--vscode-input-foreground:#3b3b3b;--vscode-input-border:#cecece;--vscode-list-hoverBackground:#f2f2f2;--vscode-list-activeSelectionBackground:#e8e8e8;--vscode-textLink-foreground:#005fb8;--vscode-button-secondaryBackground:#e5e5e5;--vscode-menu-background:#ffffff;--vscode-menu-foreground:#3b3b3b;--vscode-charts-blue:#1a85ff;--vscode-charts-green:#388a34;--vscode-errorForeground:#f85149;--vscode-editorWarning-foreground:#bf8803`,
};

test('pictures of the page in both themes, wide and narrow', async () => {
  const shots = path.join(repository, 'work', 'frame-editor-ui'); mkdirSync(shots, { recursive: true }); const harness = await start('ja');
  try {
    const pgn = (0x0cf00400 | 0x80000000) >>> 0;
    await importNew(harness, [...full, ''].map((line) => line.startsWith('BU_:') ? 'BU_: Engine Gateway Dashboard Trans VeryLongNodeNameThatExceedsTheLi' : line.startsWith('BO_ 256 ')
      ? `BO_ ${pgn} EEC1: 8 Engine\n SG_ EngineSpeed : 24|16@1+ (0.125,0) [0|8031.875] "rpm" Gateway\n SG_ ActualTorque : 16|8@1+ (1,-125) [-125|125] "%" Gateway\n SG_ StarterMode : 48|4@1+ (1,0) [0|15] "" Gateway\n\n${line}` : line.startsWith('CM_ BO_ 256') ? `CM_ BO_ ${pgn} "Electronic Engine Controller 1";\nCM_ SG_ ${pgn} EngineSpeed "Crankshaft speed, measured by the sensor at the flywheel and averaged over the last 720 degrees of rotation. Not valid while the engine is starting.";\n${line}`
      : line.startsWith('BA_DEF_ BU_  "ILUsed"') ? `${line}\nBA_DEF_ BU_  "NmStationAddress" HEX 0 255;` : line.startsWith('BA_ "ILUsed"') ? `${line}\nBA_ "NmStationAddress" BU_ Engine 0;\nBA_ "NmStationAddress" BU_ Trans 3;\nBA_ "VFrameFormat" BO_ ${pgn} 3;`
      : line.startsWith('VAL_ 256 Gear') ? `VAL_ ${pgn} StarterMode 0 "Not requested" 1 "Active" 2 "Finished" ;\n${line}` : line));
    const shoot = async (page: Page, name: string, prepare: () => Promise<void> = async () => {}) => {
      for (const width of [1400, 900]) {
        await page.setViewportSize({ width, height: 800 }); const session = await page.context().newCDPSession(page); await session.send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 2, mobile: false });
        for (const theme of ['dark', 'light'] as const) {
          const style = await page.addStyleTag({ content: `html{${THEMES[theme]}}` }); await page.evaluate((value) => document.body.classList.add(value), `vscode-${theme}`);
          await harness.settle(100); await prepare(); await page.mouse.move(2, 2); await harness.settle(50);
          await page.screenshot({ path: path.join(shots, `${name}-${width}-${theme}.png`) });
          await page.evaluate((value) => document.body.classList.remove(value), `vscode-${theme}`); await style.evaluate((element) => element.remove());
        }
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), `${name} at ${width}: the page itself does not scroll sideways`);
      }
    };
    const jaRow = (page: Page, name: string) => page.getByRole('textbox', { name: `${name}のコメント`, exact: true });
    const eec1 = await openFrame(harness, 'EEC1'); await shoot(eec1, '1-pgn');
    await shoot(eec1, '2-menu', async () => { await eec1.keyboard.press('Escape'); await eec1.locator('.frame-sender-field .menu-select').click(); }); await eec1.keyboard.press('Escape');
    await shoot(eec1, '3-comment', async () => { await eec1.locator('.frame-name-field input').focus(); await jaRow(eec1, 'EngineSpeed').focus(); });
    await eec1.locator('.value-label-toggle').nth(2).click(); await shoot(eec1, '4-labels'); await eec1.locator('.value-label-toggle').nth(2).click();
    await eec1.locator('details.e2e-details summary').click(); await eec1.getByRole('combobox', { name: 'Profile' }).selectOption('P01'); await shoot(eec1, '5-e2e');
    await shoot(await openFrame(harness, 'Muxed'), '6-mux'); await shoot(await openFrame(harness, 'FdLong'), '7-can-fd');
    await shoot((await openCommonDefinitions(harness)).page, '8-common');
  } finally { host.answer = undefined; await harness.close(); }
});

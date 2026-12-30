// A group's Frame that overrides one above: asked when its ID is entered, fixed while it does, and free again afterwards.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import type { Page } from 'playwright';
import { repository, start } from './check';
import type { Harness, Screen } from './harness';
import { openView, savedProject, until } from './prepare';
import { host, Uri, workspace, type Question } from './vscodeHost';

interface Saved { id: string; name: string; canId: string; j1939?: boolean; signals: { id: string; name: string }[]; sourceAddresses?: { address: number }[] }
const GROUP = 'city-drive';
const groupFrames = (harness: Harness): Saved[] => (JSON.parse(readFileSync(harness.file(`${GROUP}/.sigmixa/project.json`), 'utf8')) as { frames: Saved[] }).frames;
const signal = (id: string, name: string, byteOffset: number) => ({ id, name, unit: '', byteOffset, bitOffset: 0, lengthBits: 8, signedness: 'unsigned', byteOrder: 'little', conversion: { type: 'scale-offset', lsb: 1, lsbText: '1', offset: 0 } });
/** The workspace with EEC1 (F004 from 00), Pair (F005 from 00 and 01) and Every (F007 from any source), and the group with Frames of its own. */
async function withGroup(own: object[], run: (harness: Harness, group: Page) => Promise<void>): Promise<void> {
  const harness = await start('ja');
  try {
    // Written as VS Code sees it, so the extension reads the files again.
    const add = async (file: string, frames: object[]) => { const value = JSON.parse(readFileSync(file, 'utf8')) as { frames: object[] }; value.frames.push(...frames); await workspace.fs.writeFile(Uri.file(file), new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`)); };
    await add(harness.file('.sigmixa/project.json'), [{ id: 'eec1', canId: '18F00400', name: 'EEC1', frameLength: 8, j1939: true, signals: [signal('sig-speed', 'EngineSpeed', 0)], derivedSignals: [] },
      { id: 'pair', canId: '18F00500', name: 'Pair', frameLength: 8, j1939: true, sourceAddresses: [{ address: 0 }, { address: 1 }], signals: [signal('sig-gear', 'Gear', 0)], derivedSignals: [] },
      { id: 'every', canId: '18F007FE', name: 'Every', frameLength: 8, j1939: true, signals: [signal('sig-every', 'Every_S', 0)], derivedSignals: [] }]);
    await add(harness.file(`${GROUP}/.sigmixa/project.json`), own);
    await harness.execute('sigmixa.openGroupDefinitions', { kind: 'group', folder: GROUP });
    const screen = await harness.waitFor(() => harness.screens.find((item) => item.panel?.viewType === 'sigmixa.groupDefinitions'), 'the group page'); await screen.page.locator('#add').waitFor(); if (own.length) await screen.page.getByRole('button', { name: (own[0] as { name: string }).name, exact: true }).waitFor();
    await run(harness, screen.page); await harness.settle(200); assert.deepEqual(harness.screens.flatMap((item) => item.errors), []);
  } finally { host.answer = undefined; await harness.close(); }
}
const editorAfter = async (harness: Harness, act: () => Promise<unknown>): Promise<Page> => {
  const before = harness.screens.length; await act();
  const screen: Screen = await harness.waitFor(() => harness.screens.slice(before).find((item) => item.panel?.viewType === 'sigmixa.frameDefinition'), 'the Frame editor'); await screen.page.locator('.frame-card').waitFor(); return screen.page;
};
const asked = () => host.questions.filter((question) => question.kind === 'warning' && question.message?.includes('を上書きしますか'));
const id = (page: Page) => page.locator('[data-identity-input]'); const nameField = (page: Page) => page.locator('.frame-name-field input');
const rowOf = (group: Page, name: string) => group.locator('tbody tr', { has: group.getByRole('button', { name, exact: true }) });
const relation = async (group: Page, name: string) => (await rowOf(group, name).locator('.rel').innerText()).trim();
const COLORS = 'html{--vscode-font-family:-apple-system,sans-serif;--vscode-editor-font-family:Menlo,monospace;--vscode-font-size:13px;--vscode-foreground:#ccc;--vscode-descriptionForeground:#9d9d9d;--vscode-editor-background:#1f1f1f;--vscode-panel-border:#2b2b2b;--vscode-focusBorder:#0078d4;--vscode-input-background:#313131;--vscode-input-foreground:#ccc;--vscode-button-secondaryBackground:#313131;--vscode-button-secondaryForeground:#ccc;--vscode-charts-orange:#d18616;--vscode-charts-blue:#3794ff;--vscode-editorHoverWidget-background:#202020}body{background:#1f1f1f;color:#ccc}';
const picture = async (page: Page, name: string) => { const folder = path.join(repository, 'work', 'group-override-ui'); mkdirSync(folder, { recursive: true }); const style = await page.addStyleTag({ content: COLORS }); await page.screenshot({ path: path.join(folder, `${name}.png`) }); await style.evaluate((element) => element.remove()); };

test('the ID of a Frame above is asked about before anything is saved: No puts the old one back, Yes copies the Frame and fixes its ID and name', async () => {
  await withGroup([], async (harness, group) => {
    const page = await editorAfter(harness, () => group.locator('#add').click()); await page.setViewportSize({ width: 1200, height: 700 });
    const mine = await harness.waitFor(() => groupFrames(harness).find((frame) => frame.name === 'New Frame'), 'the new Frame'); const above = savedProject(harness).frames.find((frame) => frame.canId === 0x300 && !frame.extended)!;
    const now = () => groupFrames(harness).find((frame) => frame.id === mine.id)!; const first = mine.canId; assert.equal(asked().length, 0);

    // The dialog stays open: nothing is saved while it does, however long it takes and wherever the focus goes.
    let answer!: (value: unknown) => void; host.answer = (question: Question) => question.kind === 'warning' ? new Promise((resolve) => { answer = resolve; }) : undefined;
    await id(page).fill('300'); await id(page).press('Tab'); await harness.waitFor(() => asked().length === 1, 'the question'); await harness.settle(700);
    assert.equal(asked()[0].message, `上位フレーム ${above.name} を上書きしますか？`); assert.equal(now().canId, first); assert.equal(now().signals.length, 0);
    answer(undefined); await until(async () => await id(page).inputValue() === first, 'the old ID back'); await harness.settle(500); assert.equal(now().canId, first); assert.equal(await id(page).isDisabled(), false); assert.equal(asked().length, 1);

    host.answer = (question) => question.kind === 'warning' ? '上書き' : undefined;
    await id(page).fill('300'); await id(page).press('Enter'); await harness.waitFor(() => now().canId === '300', 'saved as an override'); await until(() => id(page).isDisabled(), 'the ID fixed'); assert.equal(asked().length, 2);
    assert.deepEqual([now().name, now().signals.map((item) => item.id)], [above.name, above.signals.map((item) => item.id)]);
    assert.equal(await nameField(page).isDisabled(), true); assert.equal(await page.getByRole('button', { name: 'J1939 PGN', exact: true }).isDisabled(), true); assert.equal(await page.locator('.frame-sender-field .menu-select').isDisabled(), false, 'the sending node of a CAN ID stays free');
    // The page says why, with the real mouse on the field itself.
    const box = (await id(page).boundingBox())!; await page.mouse.move(2, 2); await page.mouse.move(box.x + 8, box.y + 8, { steps: 4 }); await page.locator('#hover-popup').waitFor(); assert.equal(await page.locator('#hover-popup').innerText(), `上位フレーム ${above.name} を上書き中`); await picture(page, 'override-can-id'); await page.mouse.move(2, 2);
    // Signals are edited freely, and ⌘Z does not bring an ID back.
    const field = page.locator('.signal-row').nth(1).getByRole('textbox').first(); await field.fill('Pedal_Local'); await field.press('Tab'); await harness.waitFor(() => now().signals.some((item) => item.name === 'Pedal_Local'), 'the Signal renamed');
    assert.equal(await relation(group, above.name), `${above.name} を上書き`); assert.equal(savedProject(harness).frames.find((frame) => frame.id === above.id)!.signals[1].name, above.signals[1].name);

    // The one above gets another ID and name: the override goes with it, in the open page too, and keeps its Signals.
    const parent = await editorAfter(harness, () => harness.execute('sigmixa.openFrame', above.id)); const saved = () => savedProject(harness).frames.find((frame) => frame.id === above.id); const kept = now().signals; const count = asked().length;
    await id(parent).fill('3F1'); await id(parent).press('Tab'); await until(async () => await id(page).inputValue() === '3F1', 'the ID followed'); assert.equal(saved()?.canId, 0x3f1); assert.equal(now().canId, '3F1'); assert.equal(await id(page).isDisabled(), true); assert.deepEqual(now().signals, kept);
    await nameField(parent).fill('Brake 2'); await nameField(parent).press('Tab'); await until(async () => await nameField(page).inputValue() === 'Brake 2', 'the name followed'); assert.equal(await relation(group, 'Brake 2'), 'Brake 2 を上書き'); assert.equal(now().signals.some((item) => item.name === 'Pedal_Local'), true); await picture(page, 'followed');
    // Undone above, step by step: the override goes back too.
    await parent.locator('.definition-page-title').click(); await parent.keyboard.press('ControlOrMeta+z'); await until(async () => await nameField(page).inputValue() === above.name, 'the name back'); await parent.keyboard.press('ControlOrMeta+z'); await until(async () => await id(page).inputValue() === '300', 'the ID back'); await harness.waitFor(() => now().canId === '300' && now().name === above.name, 'both saved'); assert.deepEqual(now().signals, kept);
    // An ID the group has already: the change above is not saved, and the reason names the group.
    await id(parent).fill('2B0'); await id(parent).press('Tab'); await parent.locator('.diagnostics').waitFor(); assert.match(await parent.locator('.diagnostics').innerText(), /city-drive.*2B0.*Drive Status/); assert.equal(await id(parent).getAttribute('aria-invalid'), 'true'); await harness.settle(500); assert.deepEqual([saved()?.canId, now().canId], [0x300, '300']); await picture(parent, 'followed-conflict');
    await id(parent).fill('300'); await id(parent).press('Tab'); await until(async () => await parent.locator('.diagnostics').count() === 0, 'saved again');
    // Deleted above: nothing to follow any more, so the Frame is free.
    host.answer = (question) => question.kind === 'warning' ? '削除' : undefined; await harness.execute('sigmixa.deleteFrame', above.id); await until(async () => !(await id(page).isDisabled()), 'free'); await nameField(page).fill('Own name'); await nameField(page).press('Tab'); await harness.waitFor(() => now().name === 'Own name', 'its name edited'); assert.deepEqual([saved(), now().canId, now().signals], [undefined, '300', kept]); assert.equal(asked().length, count);
  });
});

test('a PGN is asked about once its source addresses are the same too; a Frame with Signals keeps them; a part of the addresses is not asked about', async () => {
  const own = (frameId: string, name: string, canId: string, signalId: string) => ({ id: frameId, canId, name, frameLength: 8, j1939: true, signals: [signal(signalId, `${name}_S`, 1)], derivedSignals: [] });
  await withGroup([own('mine', 'Mine', '0CF00403', 'sig-mine'), own('part', 'Part', '0CF00500', 'sig-gear')], async (harness, group) => {
    await group.getByRole('button', { name: 'Mine', exact: true }).waitFor(); assert.equal(await relation(group, 'Part'), 'Pair (SA 00) を上書き'); assert.equal(await relation(group, 'Mine'), 'このグループのみ');
    const page = await editorAfter(harness, () => group.getByRole('button', { name: 'Mine', exact: true }).click()); await page.setViewportSize({ width: 1200, height: 700 }); const now = () => groupFrames(harness).find((frame) => frame.id === 'mine')!;
    host.answer = (question) => question.kind === 'warning' ? '上書き' : undefined; const sender = page.locator('.frame-sender-field .menu-select');
    await sender.click(); await page.getByRole('menuitem', { name: 'SA を入力…' }).click(); await page.getByRole('menu').getByRole('textbox').fill('00'); await page.keyboard.press('Enter'); await harness.waitFor(() => now().sourceAddresses?.length === 2, '03 and 00'); assert.equal(asked().length, 0);
    await page.getByRole('menuitemcheckbox', { name: /03/ }).click(); await harness.waitFor(() => now().canId === 'CF00400' && !now().sourceAddresses, 'only 00'); assert.deepEqual(asked().map((question) => question.message), ['上位フレーム EEC1 を上書きしますか？']);
    await until(() => sender.isDisabled(), 'the source addresses fixed'); await until(() => id(page).isDisabled(), 'the PGN fixed'); await until(async () => await nameField(page).inputValue() === 'EEC1', 'the name of the one above'); assert.equal(now().name, 'EEC1'); assert.deepEqual(now().signals.map((item) => item.id), ['sig-mine']); assert.equal(harness.screens.find((item) => item.page === page)!.panel!.title, 'EEC1');
    await page.keyboard.press('Escape'); await picture(page, 'override-pgn'); assert.equal(await relation(group, 'EEC1'), 'EEC1 を上書き'); await group.setViewportSize({ width: 1200, height: 600 }); await picture(group, 'group-page');

    // A log of the group: 00 by the group's Frames whatever the priority, 01 by the one above, others by none.
    const ids = ['18F00400', '0CF00400', '18F00401', '18F00500', '18F00501', '18F00502'];
    writeFileSync(harness.file(`${GROUP}/sa.asc`), ['date Sun Dec 27 14:00:00 2026', 'base hex  timestamps absolute', 'no internal events logged', ...ids.map((item, index) => `${index}.000000 1  ${item}x       Rx   d 8 11 22 33 44 55 66 77 88`), ''].join('\n'));
    const { page: raw } = await harness.openLog(`${GROUP}/sa.asc`); await openView(harness, raw, 'raw-view'); const text = () => raw.locator('.content-line').allInnerTexts();
    const plain = '11 22 33 44 55 66 77 88';
    await until(async () => JSON.stringify(await text()) === JSON.stringify(['Mine_S = 34', 'Mine_S = 34', plain, 'Part_S = 34', 'Gear = 17', plain]), 'each source address by its own Frame'); await picture(raw, 'raw-log');
  });
});

test('the same PGN from another source address is a Frame of its own, whichever is entered first', async () => {
  const from = (frameId: string, canId: string) => ({ id: frameId, canId, name: frameId, frameLength: 8, j1939: true, signals: [], derivedSignals: [] });
  await withGroup([from('Any', '18F006FE'), from('Mine', '18F010FE')], async (harness, group) => {
    const page = await editorAfter(harness, () => group.getByRole('button', { name: 'Mine', exact: true }).click()); const now = () => groupFrames(harness).find((frame) => frame.id === 'Mine')!; const sender = page.locator('.frame-sender-field .menu-select'); const errors = page.locator('.diagnostics li');
    const source = async (address: string) => { await sender.click(); await page.getByRole('menuitem', { name: 'SA を入力…' }).click(); await page.getByRole('menu').getByRole('textbox').fill(address); await page.keyboard.press('Enter'); await harness.settle(100); await page.keyboard.press('Escape'); };
    const drop = async (address: string) => { await sender.click(); await page.getByRole('menuitemcheckbox', { name: new RegExp(address) }).click(); await harness.settle(100); await page.keyboard.press('Escape'); };
    // In one level: red until the source address is another one, and it says so.
    await id(page).fill('F006'); await id(page).press('Tab'); await errors.waitFor(); assert.match(await errors.innerText(), /PGN F006 は「Any」と SA が重なっています。/); assert.equal(await sender.getAttribute('aria-invalid'), 'true'); assert.equal(now().canId, '18F010FE');
    await source('03'); await harness.waitFor(() => now().canId === '18F00603', 'saved from 03'); await until(async () => await errors.count() === 0, 'no error');
    // Below a Frame above: the PGN stays on the page and is saved with the other source address; asked once.
    await drop('03'); await id(page).fill('F010'); await id(page).press('Tab'); await harness.waitFor(() => now().canId === '18F010FE', 'any source again');
    await source('00'); await harness.waitFor(() => now().canId === '18F01000', 'from 00'); assert.equal(asked().length, 0); host.answer = (question) => question.kind === 'warning' ? 'SA を変更' : undefined;
    await id(page).fill('F004'); await id(page).press('Tab'); await errors.waitFor(); assert.match(await errors.innerText(), /PGN F004 は上位の「EEC1」と SA が同じです。/); assert.deepEqual([await id(page).inputValue(), now().canId, await sender.getAttribute('aria-invalid'), await sender.isDisabled()], ['F004', '18F01000', 'true', false]); await picture(page, 'other-sa');
    await nameField(page).fill('Mine 2'); await nameField(page).press('Tab'); await harness.settle(700); assert.equal(asked().length, 1); assert.equal(now().name, 'Mine');
    await source('03'); await harness.settle(700); assert.equal(asked().length, 1, 'a part of the addresses is not asked about'); await drop('00'); await harness.waitFor(() => now().canId === '18F00403' && !now().sourceAddresses, 'saved from 03'); await until(async () => await errors.count() === 0, 'no error'); assert.equal(now().name, 'Mine 2'); assert.equal(await id(page).isDisabled(), false); assert.equal(await relation(group, 'Mine 2'), 'このグループのみ');
    // Back to the address of the one above: asked again, and Cancel puts it back.
    host.answer = undefined; await source('00'); await drop('03'); await harness.waitFor(() => asked().length === 2, 'asked again'); await harness.settle(600); assert.equal(now().canId === '18F00400' && !now().sourceAddresses, false); assert.equal(await id(page).isDisabled(), false);
  });
});

test('a new Frame gets its PGN first, then its SA, where the one above has any source; a copy of an override gets its PGN back with another SA', async () => {
  await withGroup([{ id: 'over', canId: '18F00400', name: 'EEC1', frameLength: 8, j1939: true, signals: [signal('sig-speed', 'EngineSpeed', 0)], derivedSignals: [] }], async (harness, group) => {
    const source = async (page: Page, address: string) => { await page.locator('.frame-sender-field .menu-select').click(); await page.getByRole('menuitem', { name: 'SA を入力…' }).click(); await page.getByRole('menu').getByRole('textbox').fill(address); await page.keyboard.press('Enter'); await harness.settle(100); await page.keyboard.press('Escape'); };
    host.answer = (question) => question.kind === 'warning' ? 'SA を変更' : undefined; const page = await editorAfter(harness, () => group.locator('#add').click()); const mine = await harness.waitFor(() => groupFrames(harness).find((frame) => frame.name === 'New Frame'), 'the new Frame'); const now = () => groupFrames(harness).find((frame) => frame.id === mine.id)!;
    await page.getByRole('button', { name: 'J1939 PGN', exact: true }).click(); await harness.waitFor(() => now().j1939, 'a PGN'); await id(page).fill('F007'); await id(page).press('Tab'); await page.locator('.diagnostics li').waitFor(); assert.equal(asked().length, 1); assert.match(await page.locator('.diagnostics li').innerText(), /上位の「Every」と SA が同じです。/);
    await source(page, '03'); await harness.waitFor(() => now().canId === '18F00703', 'saved'); await until(async () => await page.locator('.diagnostics').count() === 0, 'no error'); assert.deepEqual([now().name, now().signals.length, asked().length], ['New Frame', 0, 1]);

    // The copy, back on F004: the override of the group has that SA already, so it is red, not asked about.
    await rowOf(group, 'EEC1').locator('.frame-check').check(); const copy = await editorAfter(harness, () => group.locator('#duplicate').click()); const copied = await harness.waitFor(() => groupFrames(harness).find((frame) => frame.name === 'EEC1_2'), 'the copy'); const saved = () => groupFrames(harness).find((frame) => frame.id === copied.id)!;
    await id(copy).fill('F004'); await id(copy).press('Tab'); await copy.locator('.diagnostics li').waitFor(); assert.match(await copy.locator('.diagnostics li').innerText(), /PGN F004 は「EEC1」と SA が重なっています。/); assert.equal(await copy.locator('.frame-sender-field .menu-select').getAttribute('aria-invalid'), 'true'); assert.equal(saved().canId, copied.canId); await picture(copy, 'copy-same-sa');
    await source(copy, '05'); await copy.locator('.frame-sender-field .menu-select').click(); await copy.getByRole('menuitemcheckbox', { name: /00/ }).click(); await harness.waitFor(() => saved().canId === '18F00405' && !saved().sourceAddresses, 'the copy saved from 05'); await until(async () => await copy.locator('.diagnostics').count() === 0, 'no error');
    assert.equal(asked().length, 1); assert.equal(await relation(group, 'EEC1_2'), 'このグループのみ'); assert.equal(await relation(group, 'EEC1'), 'EEC1 を上書き');
  });
});

test('the one above gets the ID of a Frame of the group: no question, its name is taken at once in the open page, and undoing it above brings all back', async () => {
  await withGroup([{ id: 'mine', canId: '3F2', name: 'Mine', frameLength: 8, signals: [signal('sig-mine', 'Mine_S', 1)], derivedSignals: [] }], async (harness, group) => {
    const now = () => groupFrames(harness).find((frame) => frame.id === 'mine')!; const page = await editorAfter(harness, () => group.getByRole('button', { name: 'Mine', exact: true }).click()); const above = savedProject(harness).frames.find((frame) => frame.canId === 0x300 && !frame.extended)!;
    const parent = await editorAfter(harness, () => harness.execute('sigmixa.openFrame', above.id)); await id(parent).fill('3F2'); await id(parent).press('Tab');
    await until(async () => await nameField(page).inputValue() === above.name && await nameField(page).isDisabled(), 'an override with the name above'); assert.deepEqual([now().name, now().canId, now().signals.map((item) => item.name)], [above.name, '3F2', ['Mine_S']]); assert.equal(asked().length, 0);
    await parent.locator('.definition-page-title').click(); await parent.keyboard.press('ControlOrMeta+z'); await until(async () => await nameField(page).inputValue() === 'Mine' && !(await nameField(page).isDisabled()), 'its own name back'); assert.deepEqual([now().name, now().canId, now().signals.map((item) => item.name)], ['Mine', '3F2', ['Mine_S']]); assert.equal(await id(parent).inputValue(), '300');
  });
});

test('an override is duplicated for another ID and deleted to stop overriding, on the group\'s page', async () => {
  await withGroup([{ id: 'over', canId: '18F00400', name: 'EEC1', frameLength: 8, j1939: true, signals: [signal('sig-speed', 'EngineSpeed', 0)], derivedSignals: [] }], async (harness, group) => {
    await group.getByRole('button', { name: 'EEC1', exact: true }).waitFor(); const duplicate = group.locator('#duplicate'); const remove = group.locator('#delete'); assert.deepEqual([await duplicate.isDisabled(), await remove.isDisabled()], [true, true]);
    await rowOf(group, 'EEC1').locator('.frame-check').check(); const page = await editorAfter(harness, () => duplicate.click());
    const copy = await harness.waitFor(() => groupFrames(harness).find((frame) => frame.name === 'EEC1_2'), 'the copy'); assert.equal(copy.canId, '18F00600', 'the next PGN not in use'); assert.notEqual(copy.signals[0].id, 'sig-speed');
    assert.equal(await id(page).isDisabled(), false); await until(() => id(page).evaluate((item) => item === document.activeElement), 'its ID selected'); await id(page).fill('FF10'); await id(page).press('Tab'); await harness.waitFor(() => groupFrames(harness).find((frame) => frame.id === copy.id)?.canId === '18FF1000', 'another PGN'); assert.equal(asked().length, 0);
    const open = await editorAfter(harness, () => group.getByRole('button', { name: 'EEC1', exact: true }).click()); assert.equal(await id(open).isDisabled(), true); const panel = harness.screens.find((item) => item.page === open)!.panel!;
    await rowOf(group, 'EEC1').locator('.frame-check').check(); await remove.click(); await harness.settle(300); assert.ok(groupFrames(harness).some((frame) => frame.id === 'over'), 'cancelled: kept');
    host.answer = (question) => question.kind === 'warning' ? '削除' : undefined; await remove.click(); await harness.waitFor(() => !groupFrames(harness).some((frame) => frame.id === 'over'), 'deleted'); await harness.waitFor(() => panel.disposed, 'its page closed');
    assert.ok(savedProject(harness).frames.some((frame) => frame.id === 'eec1'), 'the one above stays');
  });
});

for (const kind of ['PGN', 'CAN ID'] as const) test(`a ${kind} in use is red only while it is: not while another one is typed, nor once the other Frame or the SA has changed`, async () => {
  const pgn = kind === 'PGN'; const [taken, own, free, later] = pgn ? ['F006', 'F010', 'F011', 'F012'] : ['7A0', '7A1', '7A2', '7A3']; const saved = (text: string, source = '03') => pgn ? `18${text}${source}` : text;
  const frame = (frameId: string, text: string) => ({ id: frameId, canId: saved(text), name: frameId, frameLength: 8, ...(pgn ? { j1939: true } : {}), signals: [], derivedSignals: [] });
  await withGroup([frame('Other', taken), frame('Mine', own)], async (harness, group) => {
    const page = await editorAfter(harness, () => group.getByRole('button', { name: 'Mine', exact: true }).click()); const canId = (frameId = 'Mine') => groupFrames(harness).find((item) => item.id === frameId)!.canId;
    const red = async () => [await id(page).getAttribute('aria-invalid'), pgn ? await page.locator('.frame-sender-field .menu-select').getAttribute('aria-invalid') : null, await page.locator('.diagnostics li').count()]; const wrong = ['true', pgn ? 'true' : null, 1]; const right = [null, null, 0];
    const shows = async (state: unknown[], what: string) => { let now: unknown[] = []; await until(async () => { now = await red(); return JSON.stringify(now) === JSON.stringify(state); }, `${what}: ${JSON.stringify(state)}`); };
    const enter = async (on: Page, text: string) => { await id(on).fill(text); await id(on).press('Tab'); };
    await enter(page, taken); await shows(wrong, 'in use'); await picture(page, `in-use-${pgn ? 'pgn' : 'can-id'}`);
    // Typed over: right at once; the same value typed again is red again, though nothing was entered.
    await id(page).fill(free); await shows(right, 'typing'); await id(page).fill(taken); await shows(wrong, 'typed back'); await id(page).fill(free); await id(page).press('Tab'); await harness.waitFor(() => canId() === saved(free), 'saved'); await shows(right, 'entered');
    // The other Frame leaves the ID: what was waiting is saved.
    await enter(page, taken); await shows(wrong, 'in use again'); assert.equal(canId(), saved(free)); const other = await editorAfter(harness, () => group.getByRole('button', { name: 'Other', exact: true }).click());
    await nameField(other).fill('Other 2'); await nameField(other).press('Tab'); await harness.settle(700); await shows(wrong, 'still in use'); assert.match(await page.locator('.diagnostics li').innerText(), /Other 2/);
    await enter(other, later); await harness.waitFor(() => canId('Other') === saved(later) && canId() === saved(taken), 'both saved'); await shows(right, 'the other one left');
    if (!pgn) return;
    // Another SA is as good as another PGN.
    await enter(page, later); await shows(wrong, 'in use by its SA'); const sender = page.locator('.frame-sender-field .menu-select'); await sender.click(); await page.getByRole('menuitem', { name: 'SA を入力…' }).click(); await page.getByRole('menu').getByRole('textbox').fill('05'); await page.keyboard.press('Enter'); await harness.settle(100); await page.keyboard.press('Escape');
    await sender.click(); await page.getByRole('menuitemcheckbox', { name: /03/ }).click(); await page.keyboard.press('Escape'); await harness.waitFor(() => canId() === saved(later, '05'), 'saved from 05'); await shows(right, 'another SA');
  });
});

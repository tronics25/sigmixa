// Several networks: the steps sample/README.md gives, on the sample's two DBCs and two logs, from the import to the log.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import type { Page } from 'playwright';
import { importDbc } from '../../src/core/dbc/dbc';
import { host, Uri, type Question } from './vscodeHost';
import { repository, start } from './check';
import type { Harness } from './harness';
import { openCommonDefinitions, openView, savedProject, until } from './prepare';

/** Screenshots, kept out of git (work/ is ignored). */
const shots = path.join(repository, 'work', 'multi-network-shots');
/** The colors VS Code gives a webview (Dark Modern), for the pictures only: the harness has no theme. */
const THEME = `html{--vscode-font-family:-apple-system,BlinkMacSystemFont,sans-serif;--vscode-font-size:13px;--vscode-editor-font-family:Menlo,monospace;--vscode-foreground:#cccccc;--vscode-descriptionForeground:#9d9d9d;--vscode-disabledForeground:#6b6b6b;--vscode-editor-background:#1f1f1f;--vscode-sideBar-background:#181818;--vscode-panel-border:#2b2b2b;--vscode-focusBorder:#0078d4;--vscode-input-background:#313131;--vscode-input-foreground:#cccccc;--vscode-input-border:#3c3c3c;--vscode-dropdown-background:#313131;--vscode-dropdown-foreground:#cccccc;--vscode-dropdown-border:#3c3c3c;--vscode-button-background:#0078d4;--vscode-button-foreground:#fff;--vscode-button-secondaryBackground:#313131;--vscode-button-secondaryForeground:#ccc;--vscode-errorForeground:#f85149;--vscode-menu-background:#1f1f1f;--vscode-menu-foreground:#ccc;--vscode-menu-border:#454545;--vscode-badge-background:#616161;--vscode-badge-foreground:#f8f8f8;--vscode-list-activeSelectionBackground:#04395e;--vscode-list-hoverBackground:#2a2d2e;background:#1f1f1f}body{color:#ccc;font-family:var(--vscode-font-family);font-size:13px}`;
async function picture(page: Page, name: string): Promise<void> {
  mkdirSync(shots, { recursive: true });
  const style = await page.addStyleTag({ content: THEME }); await page.evaluate(() => document.body.classList.add('vscode-dark'));
  await page.screenshot({ path: path.join(shots, `${name}.png`) });
  await page.evaluate(() => document.body.classList.remove('vscode-dark')); await style.evaluate((element) => element.remove());
}
const card = (page: Page, title: string) => page.getByRole('heading', { name: title, exact: true }).locator('xpath=ancestor::section[1]');

/** Imports the sample's two DBCs as new networks, the second on CH 2, and gives what was asked. */
async function importBoth(harness: Harness): Promise<Question[]> {
  const asked: Question[] = [];
  for (const name of ['powertrain', 'body']) {
    host.answer = (question) => { asked.push(question);
      return question.kind === 'openDialog' ? [Uri.file(harness.file(`networks/${name}.dbc`))] : question.kind === 'quickPick' ? question.items![0] : question.kind === 'inputBox' ? '2' : undefined; };
    await harness.execute('sigmixa.importDbc');
  }
  host.answer = undefined; return asked;
}
const networkNamed = (harness: Harness, name: string) => savedProject(harness).networks?.find((item) => item.name === name);
async function openFrame(harness: Harness, name: string) {
  const before = harness.screens.length; await harness.execute('sigmixa.openFrame', savedProject(harness).frames.find((item) => item.name === name)!.id);
  const screen = await harness.waitFor(() => harness.screens[before], `the Frame definition of ${name}`); await screen.page.locator('.frame-kind-row').waitFor(); return screen;
}

for (const language of ['en', 'ja'] as const) test(`two DBCs become two networks, and one CAN ID has its own meaning on each channel (${language})`, async () => {
  const t = (en: string, ja: string) => language === 'ja' ? ja : en;
  const harness = await start(language);
  try {
    // One network: nothing about networks in the Frame definition.
    const plain = await openFrame(harness, 'Vehicle Powertrain Status'); assert.equal(await plain.page.locator('.frame-network').count(), 0); await picture(plain.page, `frame-one-network-${language}`);
    const common = await openCommonDefinitions(harness); await picture(common.page, `common-one-${language}`);
    assert.equal(await card(common.page, 'NETWORKS').getByRole('textbox', { name: t('Network name', 'ネットワーク名') }).inputValue(), 'Network 1');

    const asked = await importBoth(harness);
    assert.deepEqual(asked.map((item) => item.kind), ['openDialog', 'quickPick', 'openDialog', 'quickPick', 'inputBox', 'information'].filter((kind) => asked.some((item) => item.kind === kind)));
    assert.deepEqual(savedProject(harness).networks?.map((item) => [item.name, item.channels]), [['Network 1', undefined], ['Powertrain', undefined], ['Body', [2]]]);
    // Common Definitions took them over; Powertrain gets CH 1.
    const names = card(common.page, 'NETWORKS').getByRole('textbox', { name: t('Network name', 'ネットワーク名') }); await until(async () => await names.count() === 3, 'three networks');
    const channels = card(common.page, 'NETWORKS').getByRole('textbox', { name: t('Channels', 'CH'), exact: true });
    // Taken by Body with the same CAN ID: refused, in red, and not saved.
    await channels.nth(1).fill('2'); await channels.nth(1).press('Tab'); await harness.settle(400);
    assert.equal(networkNamed(harness, 'Powertrain')?.channels, undefined); await picture(common.page, `common-conflict-${language}`);
    // The other row changes too: both are saved, then swapped back.
    await channels.nth(2).fill('1'); await channels.nth(2).press('Tab');
    await harness.waitFor(() => networkNamed(harness, 'Powertrain')?.channels?.[0] === 2 && networkNamed(harness, 'Body')?.channels?.[0] === 1, 'the channels swapped');
    await channels.nth(1).fill('1'); await channels.nth(1).press('Tab'); await channels.nth(2).fill('2'); await channels.nth(2).press('Tab');
    await harness.waitFor(() => networkNamed(harness, 'Powertrain')?.channels?.[0] === 1 && networkNamed(harness, 'Body')?.channels?.[0] === 2, 'the channels swapped back');
    await picture(common.page, `common-three-${language}`);
    const options = await card(common.page, 'NETWORKS').getByLabel(t('Protocol', 'プロトコル'), { exact: true }).nth(1).locator('option').evaluateAll((items) => (items as HTMLOptionElement[]).map((item) => [item.text, item.disabled]));
    assert.deepEqual(options, [[t('Not specified', '指定なし'), false], [t('CAN (1 PGN Frame)', 'CAN（PGN のフレームが 1 件）'), true], ['J1939', false], [t('CANopen (1 PGN Frame)', 'CANopen（PGN のフレームが 1 件）'), true]]);
    assert.equal(await card(common.page, 'NETWORKS').getByRole('button', { name: t('Delete network', 'ネットワークを削除') }).nth(1).isDisabled(), true);
    for (const width of [720, 360]) { await common.page.setViewportSize({ width, height: 800 }); assert.equal(await common.page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${width}px`); await picture(common.page, `common-${width}-${language}`); }

    // The log: each channel's own Frame, and a line of timing for each.
    const log = await harness.openLog('networks/two-networks.asc'); await openView(harness, log.page, 'raw-view');
    await picture(log.page, `raw-${language}`); const text = await log.page.locator('#raw-view').innerText(); assert.ok(text.includes('VehicleSpeed') && text.includes('DoorState'), text.slice(0, 2000));
    // Conditions read CAN ID 100 as the Frame of each row's channel.
    for (const [condition, count] of [['[DoorState]', '100'], ['[VehicleSpeed]', '500'], ['[DriverDoor] == "Open"', '20'], ['[Speed] > 45', '234'], ['[VehicleSpeed] while [DriverDoor] == "Open"', '100']] as const) {
      const box = log.page.locator('#search'); await box.fill(condition); if (await log.page.locator('.condition-choices').count()) await log.page.keyboard.press('Escape');
      await until(async () => new RegExp(`(^|\\D)${count}(\\D|$)`).test((await log.page.locator('#result-status').innerText()).split('/')[0]), `${condition}: ${count} rows`);
    }
    await log.page.locator('#search').fill('');
    await openView(harness, log.page, 'visualize-view'); await picture(log.page, `timing-${language}`);

    // The group with the channels the other way round.
    const before = harness.screens.length; await harness.execute('sigmixa.openGroupDefinitions', { kind: 'group', folder: 'networks/swapped' });
    const group = await harness.waitFor(() => harness.screens[before], 'the group page'); await group.page.locator('.network-channels').waitFor();
    {
      const inputs = group.page.locator('.network-channels input'); assert.equal(await inputs.count(), 3);
      assert.deepEqual(await inputs.evaluateAll((items) => (items as HTMLInputElement[]).map((item) => item.placeholder)), [t('All', 'すべて'), '1', '2']);
      await inputs.nth(1).fill('2'); await inputs.nth(1).press('Tab'); await harness.settle(300);
      assert.ok(await group.page.locator('#network-problem').innerText()); await picture(group.page, `group-conflict-${language}`);
      await inputs.nth(2).fill('1'); await inputs.nth(2).press('Tab'); await harness.settle(500); assert.equal((await group.page.locator('#network-problem').innerText()).trim(), ''); await picture(group.page, `group-${language}`);
      const swapped = JSON.parse(readFileSync(harness.file('networks/swapped/.sigmixa/project.json'), 'utf8')) as { networkChannels?: Record<string, number[]> };
      assert.deepEqual(Object.values(swapped.networkChannels ?? {}), [[2], [1]]);
      const other = await harness.openLog('networks/swapped/swapped.asc'); await openView(harness, other.page, 'raw-view'); await picture(other.page, `raw-swapped-${language}`);
    }

    // The Frame definitions: where each fits.
    const speed = await openFrame(harness, 'VehicleSpeed'); await picture(speed.page, `frame-can-${language}`);
    const eec3 = await openFrame(harness, 'EEC3'); const body = eec3.page.locator('.frame-network option').nth(2); assert.equal(await body.isDisabled(), false, 'Body gives no protocol'); await picture(eec3.page, `frame-pgn-${language}`);
    await eec3.page.setViewportSize({ width: 620, height: 800 }); await harness.settle(200); const box = (await eec3.page.locator('.frame-network select').boundingBox())!, line = (await eec3.page.locator('.frame-kind-row').boundingBox())!; assert.ok(box.x + box.width <= line.x + line.width + 1, 'the network box stays in its row'); await picture(eec3.page, `frame-narrow-${language}`);

    // The Frame list: a chip, a filter and the menu; CAN ID 100 cannot go to Body, where it is taken.
    const list = await harness.openView('sigmixa.frames', { width: 320, height: 900 });
    const row = list.page.locator('.frame-row', { has: list.page.locator('.frame-name', { hasText: 'VehicleSpeed' }) }); assert.ok((await row.locator('.frame-tag').allTextContents()).includes('Powertrain'));
    await row.scrollIntoViewIfNeeded(); await row.click({ button: 'right' }); const item = list.page.getByRole('menu').getByText(/^Body/); await item.waitFor(); assert.match(await item.innerText(), /1/); await picture(list.page, `list-menu-${language}`);
    await list.page.getByRole('menu').getByText('Network 1', { exact: true }).click(); await harness.waitFor(() => savedProject(harness).frames.find((frame) => frame.name === 'VehicleSpeed')?.networkId === undefined, 'the Frame moved');

    // Export: a folder, a DBC per network.
    const folder = harness.file('exported'); mkdirSync(folder); host.answer = (question) => question.kind === 'openDialog' ? [Uri.file(folder)] : undefined; await harness.execute('sigmixa.exportAllDbc'); host.answer = undefined;
    assert.deepEqual(['Network 1', 'Powertrain', 'Body'].map((name) => importDbc(readFileSync(path.join(folder, `${name}.dbc`), 'utf8')).frames.length > 0), [true, true, true]);
    assert.deepEqual(harness.screens.flatMap((screen) => screen.errors), []); assert.deepEqual(harness.failures, []);
  } finally { host.answer = undefined; await harness.close(); }
});

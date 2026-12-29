// The Y axis of a time-series graph set by hand, as a user does it: in Visualize, in its exports, and in a comparison.
// Each test opens its own copy of the sample workspace, so it passes alone and in any order.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Locator, Page } from 'playwright';
import { repository, start } from './check';
import { openView, until } from './prepare';
import { rows } from './sidebar';
import { commands, host, Uri } from './vscodeHost';

const LOG = 'basic/sigmixa-basic.asc';
/** Screenshots, kept out of git (work/ is ignored). */
const shot = async (page: Page, name: string) => { const folder = path.join(repository, 'work', 'y-axis-ui'); fs.mkdirSync(folder, { recursive: true }); await page.screenshot({ path: path.join(folder, `${name}.png`) }); };
/** The settings of the graph being edited, opened. */
async function settings(page: Page, card: Locator): Promise<Locator> {
  page.setDefaultTimeout(5000);
  // The card's buttons show while the pointer is on it.
  await card.hover(); await card.locator('.visualize-card-actions button:has(.codicon-settings-gear)').click();
  const options = page.locator('.view-specific-options:visible'); const details = options.locator('.display-settings').first();
  if (!await details.evaluate((element) => (element as HTMLDetailsElement).open)) await details.locator('summary').click();
  return options;
}
const choose = (options: Locator, name: string) => options.locator('.axis-range-mode + .choice-group').getByRole('button', { name, exact: true }).click();
const number = (options: Locator, label: string) => options.getByRole('spinbutton', { name: label, exact: true });
const type = async (options: Locator, label: string, text: string) => { await number(options, label).fill(text); await number(options, label).press('Enter'); };
const picture = (card: Locator) => card.locator('.chart-canvas-wrap canvas').evaluate((canvas) => (canvas as HTMLCanvasElement).toDataURL());

test('Visualize: manual takes over the picture, checks the fields, and is what a file, SVG and HTML report hold', async () => {
  const harness = await start();
  try {
    const screen = await harness.openLog(LOG); const { page } = screen;
    await openView(harness, page, 'visualize-view');
    const card = page.locator('.visualize-card[data-kind=graph]').first(); const options = await settings(page, card);
    assert.deepEqual(await options.locator('.axis-range-mode + .choice-group button').allTextContents(), ['Visible values', 'Whole log', 'Manual']);
    await choose(options, 'Visible values'); await options.locator('.axis-include-zero').setChecked(false); await harness.settle(300);
    const before = await picture(card); assert.equal(await options.locator('.axis-manual-ranges').isVisible(), false);

    await choose(options, 'Manual');
    assert.deepEqual(await options.locator('.axis-manual-unit').allTextContents(), ['km/h', 'rpm'], 'one row per unit');
    const [low, high] = [Number(await number(options, 'Min (rpm)').inputValue()), Number(await number(options, 'Max (rpm)').inputValue())];
    // The speeds go from 0 to 90 km/h, and the automatic range leaves 5% above and below them.
    assert.deepEqual([await number(options, 'Min (km/h)').inputValue(), await number(options, 'Max (km/h)').inputValue()], ['-4.5', '94.5']);
    assert.ok(high > low, 'filled with the range shown'); assert.ok(await options.locator('.axis-include-zero').isDisabled());
    await shot(page, 'manual-filled');

    await type(options, 'Max (rpm)', '12345'); await type(options, 'Min (rpm)', '-54321');
    const manual = await picture(card); assert.notEqual(manual, before);
    // An end above the other is marked and changes nothing; put right, both apply.
    await type(options, 'Min (rpm)', '20000');
    assert.equal(await number(options, 'Min (rpm)').getAttribute('aria-invalid'), 'true'); assert.equal(await picture(card), manual);
    await shot(page, 'manual-invalid');
    await type(options, 'Min (rpm)', '-54321');
    assert.equal(await number(options, 'Min (rpm)').getAttribute('aria-invalid'), null); assert.equal(await picture(card), manual);
    await type(options, 'Max (rpm)', ''); assert.notEqual(await picture(card), manual, 'an empty end is automatic');
    await type(options, 'Max (rpm)', '12345'); assert.equal(await picture(card), manual);
    await options.locator('.mode-normalized').click(); assert.equal(await options.locator('.axis-manual-ranges').isVisible(), false);
    await options.locator('.mode-raw').click(); assert.ok(await options.locator('.axis-manual-ranges').isVisible());
    await choose(options, 'Visible values'); await harness.settle(200); assert.equal(await picture(card), before);
    await choose(options, 'Manual'); assert.equal(await number(options, 'Max (rpm)').inputValue(), '12345', 'the typed range is kept');

    // Ticks of both exports: those of -54321…12345 rpm (a multiple of 20000 no other axis reaches).
    const output = (name: string) => path.join(harness.workspacePath, '.ui-out', name); fs.mkdirSync(output(''), { recursive: true });
    for (const [format, file] of [['SVG', 'manual.svg'], ['HTML report', 'manual.html']]) {
      host.answer = (question) => question.kind === 'quickPick' ? question.items?.find((item) => (item as { label?: string }).label === format) : question.kind === 'saveDialog' ? Uri.file(output(file)) : undefined;
      await page.locator('.save-sheet').first().click();
      await harness.waitFor(() => fs.existsSync(output(file)) && fs.statSync(output(file)).size > 0, `${format} written`, 15000);
    }
    assert.match(fs.readFileSync(output('manual.svg'), 'utf8'), />-40000</);
    const report = await harness.openFile(output('manual.html')); await harness.settle(500);
    const reportCard = report.page.locator('.visualize-card[data-kind=graph]').first(); const reportOptions = await settings(report.page, reportCard);
    assert.equal(await number(reportOptions, 'Min (rpm)').inputValue(), '-54321'); assert.equal(await number(reportOptions, 'Max (rpm)').inputValue(), '12345');
    await shot(report.page, 'report');
    assert.deepEqual([...screen.errors, ...report.errors], []);

    // Opened again, the graph has it still.
    await harness.settle(600); await screen.page.close();
    const again = (await harness.openLog(LOG)).page; await openView(harness, again, 'visualize-view');
    const reopened = await settings(again, again.locator('.visualize-card[data-kind=graph]').first());
    assert.equal(await number(reopened, 'Min (rpm)').inputValue(), '-54321');
  } finally { host.answer = undefined; await harness.close(); }
});

test('a vertical zoom works on top of a manual range, and its reset returns to it', async () => {
  const harness = await start();
  try {
    const { page } = await harness.openLog(LOG); await openView(harness, page, 'visualize-view');
    const card = page.locator('.visualize-card[data-kind=graph]').first(); const options = await settings(page, card);
    await choose(options, 'Manual'); await type(options, 'Max (rpm)', '9000'); await page.mouse.move(2, 2); await harness.settle(300);
    const manual = await picture(card);
    const canvas = card.locator('.chart-canvas-wrap canvas'); await canvas.scrollIntoViewIfNeeded(); const box = (await canvas.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + 130); await page.mouse.down(); await page.mouse.move(box.x + box.width / 2 + 2, box.y + 170, { steps: 4 }); await page.mouse.move(box.x + box.width / 2 + 2, box.y + 210, { steps: 4 }); await page.mouse.up();
    const button = card.locator('.chart-canvas-wrap button:has(.codicon-zoom-in):visible'); await button.click(); await page.mouse.move(2, 2); await harness.settle(300);
    assert.notEqual(await picture(card), manual, 'zoomed'); assert.equal(await number(options, 'Max (rpm)').inputValue(), '9000');
    await card.locator('.chart-canvas-wrap button:has(.codicon-discard):visible').click(); await page.mouse.move(2, 2); await harness.settle(300);
    assert.equal(await picture(card), manual);
  } finally { await harness.close(); }
});

test('比較のグラフでも同じ設定で手入力できる', async () => {
  const harness = await start('ja');
  try {
    const clips = (await rows('sigmixa.analysisGroups')).filter((row) => row.contextValue === 'sigmixa.clip').slice(0, 2); const before = harness.screens.length;
    await commands.executeCommand('sigmixa.compareClips', clips[0].node, clips.map((row) => row.node));
    const { page, errors } = await harness.waitFor(() => harness.screens[before], 'the comparison'); await harness.settle(600);
    const card = page.locator('.visualize-card[data-kind=graph]').first(); const options = await settings(page, card);
    if (!await options.locator('.selector-signal input:checked').count()) { const filter = options.locator('.signal-selector input[type=search]').first(); await filter.fill('Speed'); await options.locator('.selector-signal input').first().check(); await filter.fill(''); await harness.settle(600); }
    assert.deepEqual(await options.locator('.axis-range-mode + .choice-group button').allTextContents(), ['表示中の値', 'ログ全体', '手入力']);
    await choose(options, '手入力'); const inputs = options.locator('.axis-manual-range input');
    await until(async () => await inputs.count() >= 2, 'the fields', 5000); assert.notEqual(await inputs.nth(1).inputValue(), '');
    const filled = await picture(card); await inputs.nth(1).fill('9999'); await inputs.nth(1).press('Tab');
    assert.notEqual(await picture(card), filled); await inputs.nth(0).fill('10000'); await inputs.nth(0).press('Tab');
    assert.equal(await inputs.nth(0).getAttribute('aria-invalid'), 'true');
    await shot(page, 'comparison-ja'); assert.deepEqual(errors, []);
  } finally { await harness.close(); }
});

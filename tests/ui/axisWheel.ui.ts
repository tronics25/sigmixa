// The wheel over an axis of a graph, as a user turns it: that axis zooms, the others and the page stay.
// Each test opens its own copy of the sample workspace, so it passes alone and in any order.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Locator, Page } from 'playwright';
import { repository, start } from './check';
import { openView, until } from './prepare';
import { rows } from './sidebar';
import { commands } from './vscodeHost';
import type { Harness } from './harness';

/** Screenshots, kept out of git (work/ is ignored). */
const shot = async (page: Page, name: string) => { const folder = path.join(repository, 'work', 'axis-wheel-ui'); fs.mkdirSync(folder, { recursive: true }); await page.screenshot({ path: path.join(folder, `${name}.png`) }); };
/** A part of the graph's canvas, given in CSS pixels, as a picture. */
const part = (card: Locator, x: number, y: number, width: number, height: number) => card.locator('.chart-canvas-wrap canvas').evaluate((element, [left, top, w, h]) => {
  const canvas = element as HTMLCanvasElement; const ratio = canvas.width / canvas.clientWidth; const copy = document.createElement('canvas'); copy.width = w * ratio; copy.height = h * ratio;
  copy.getContext('2d')!.drawImage(canvas, -left * ratio, -top * ratio); return copy.toDataURL();
}, [x, y, width, height]);
/** Turns the wheel with the pointer at (x, y) of the canvas, then takes the pointer away. */
async function turn(harness: Harness, page: Page, card: Locator, x: number, y: number, delta: number): Promise<void> {
  const box = (await card.locator('.chart-canvas-wrap canvas').boundingBox())!; await page.mouse.move(box.x + x, box.y + y); await harness.settle(700);
  await page.mouse.wheel(0, delta); await harness.settle(700); await page.mouse.move(2, 2); await harness.settle(400);
}

test('Visualize: the wheel zooms the axis under the pointer only, and out again to its range', async () => {
  const harness = await start();
  try {
    const { page, errors } = await harness.openLog('basic/sigmixa-basic.asc'); await openView(harness, page, 'visualize-view'); await harness.settle(600);
    const card = page.locator('.visualize-card[data-kind=graph]').first(); await card.scrollIntoViewIfNeeded(); await page.mouse.move(2, 2); await harness.settle(300);
    const box = (await card.locator('.chart-canvas-wrap canvas').boundingBox())!; const width = box.width; const scrolled = () => page.evaluate(() => [...document.querySelectorAll('*')].reduce((sum, element) => sum + element.scrollTop, 0));
    // The two gutters and the time labels: 92 px of km/h on the left, rpm on the right.
    // The time labels are in the 28 px under the plot; below them is the room for the markers' times.
    const look = async () => ({ left: await part(card, 0, 40, 88, 200), right: await part(card, width - 88, 40, 88, 200), time: await part(card, 100, box.height - 46, width - 200, 24) });
    const before = await look(); const top = await scrolled(); const reset = card.locator('.chart-canvas-wrap button:has(.codicon-discard):visible');

    await turn(harness, page, card, width - 40, 120, -200); const zoomed = await look(); await shot(page, 'rpm-zoomed');
    assert.notEqual(zoomed.right, before.right, 'rpm zoomed'); assert.equal(zoomed.left, before.left, 'km/h stays'); assert.equal(zoomed.time, before.time, 'time stays');
    assert.equal(await scrolled(), top, 'the page stays'); assert.equal(await reset.count(), 1);
    await turn(harness, page, card, width - 40, 120, 240); await turn(harness, page, card, width - 40, 120, 240);
    assert.deepEqual(await look(), before, 'zoomed out again it is as before'); assert.equal(await reset.count(), 0);

    await turn(harness, page, card, 40, 120, -200); const speed = await look(); assert.notEqual(speed.left, before.left); assert.equal(speed.right, before.right, 'rpm stays');
    await reset.click(); await page.mouse.move(2, 2); await harness.settle(300); assert.deepEqual(await look(), before, 'Reset');

    await turn(harness, page, card, width / 2, box.height - 35, -200); const time = await look(); await shot(page, 'time-zoomed');
    assert.notEqual(time.time, before.time, 'time zoomed'); assert.equal(await reset.count(), 0, 'no vertical zoom');
    await turn(harness, page, card, width / 2, box.height - 35, 240); await turn(harness, page, card, width / 2, box.height - 35, 240); assert.equal((await look()).time, before.time);

    // Over the plot the wheel still scrolls the page.
    await turn(harness, page, card, width / 2, 120, 150); assert.ok(await scrolled() > top, 'the page scrolls'); assert.deepEqual(await look(), before);
    assert.deepEqual(errors, []);
  } finally { await harness.close(); }
});

test('比較のグラフでも、軸の上のホイールでその軸を拡大できる', async () => {
  const harness = await start('ja');
  try {
    const clips = (await rows('sigmixa.analysisGroups')).filter((row) => row.contextValue === 'sigmixa.clip').slice(0, 2); const before = harness.screens.length;
    await commands.executeCommand('sigmixa.compareClips', clips[0].node, clips.map((row) => row.node));
    const { page, errors } = await harness.waitFor(() => harness.screens[before], 'the comparison'); await harness.settle(800);
    const card = page.locator('.visualize-card[data-kind=graph]').first(); const canvas = card.locator('.chart-canvas-wrap canvas'); await until(async () => (await canvas.boundingBox())!.height > 100, 'the graph', 5000); await page.mouse.move(2, 2); await harness.settle(300);
    const { width, height } = (await canvas.boundingBox())!; const look = async () => ({ value: await part(card, 0, 30, 68, 230), time: await part(card, 80, height - 28, width - 160, 26) }); const first = await look();
    await turn(harness, page, card, 40, 120, -200); const zoomed = await look(); await shot(page, 'comparison'); assert.notEqual(zoomed.value, first.value); assert.equal(zoomed.time, first.time);
    await turn(harness, page, card, 40, 120, 240); await turn(harness, page, card, 40, 120, 240); assert.deepEqual(await look(), first);
    await turn(harness, page, card, width / 2, height - 15, -200); assert.notEqual((await look()).time, first.time);
    assert.deepEqual(errors, []);
  } finally { await harness.close(); }
});

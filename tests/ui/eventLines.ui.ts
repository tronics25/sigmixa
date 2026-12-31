// The line of a Signal sent on events, as a user sees it: the graph, its lanes and the HTML report of sample/event-sending,
// zoomed into three events. With gaps not connected, the frames one event sends in succession are joined and the waits
// between events are not; with gaps connected, everything is one line. A trajectory follows the same rule.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Locator, Page } from 'playwright';
import { start } from './check';
import { host, Uri } from './vscodeHost';

/** Records the pieces of line (at least 15 px across, so no legend mark counts) drawn in the Signal's color on each canvas. */
const RECORD = () => {
  type Recorded = HTMLCanvasElement & { drawnPieces?: number[] }; const prototype = CanvasRenderingContext2D.prototype; const paths = new WeakMap<CanvasRenderingContext2D, { x: number; pieces: number[] }>();
  const { beginPath, moveTo, lineTo, stroke } = prototype;
  prototype.beginPath = function () { paths.set(this, { x: 0, pieces: [] }); beginPath.call(this); };
  prototype.moveTo = function (x, y) { const path = paths.get(this); if (path) path.x = x; moveTo.call(this, x, y); };
  prototype.lineTo = function (x, y) { const path = paths.get(this); if (path) { path.pieces.push(Math.abs(x - path.x)); path.x = x; } lineTo.call(this, x, y); };
  prototype.stroke = function (...rest: []) { const path = paths.get(this); const canvas = this.canvas as Recorded; if (path && String(this.strokeStyle).toLowerCase() === '#2563eb') (canvas.drawnPieces ??= []).push(...path.pieces.filter((piece) => piece >= 15)); stroke.apply(this, rest); };
};
/** The lengths drawn on `canvas` by one redraw (a move of the pointer), rounded to pixels, without repeats. */
async function drawn(page: Page, canvas: Locator): Promise<number[]> {
  await canvas.scrollIntoViewIfNeeded(); const box = (await canvas.boundingBox())!;
  await canvas.evaluate((element) => { (element as HTMLCanvasElement & { drawnPieces?: number[] }).drawnPieces = []; });
  await page.mouse.move(box.x + 300, box.y + 90); await page.mouse.move(box.x + 304, box.y + 90); await page.waitForTimeout(200);
  return canvas.evaluate((element) => [...new Set(((element as HTMLCanvasElement & { drawnPieces?: number[] }).drawnPieces ?? []).map(Math.round))].sort((left, right) => left - right));
}
/** Zooms into the events at 68, 68.5 and 69.5 s with the wheel; `left` and `right` are the margins of the plot. */
async function zoomIn(page: Page, canvas: Locator, left: number, right: number): Promise<void> {
  await canvas.scrollIntoViewIfNeeded(); const box = (await canvas.boundingBox())!; const plot = box.width - left - right;
  await page.mouse.move(box.x + left + plot * 68.8 / 100.1, box.y + 90); await page.keyboard.down('Control');
  for (let step = 0; step < 11; step++) { await page.mouse.wheel(0, -100); await page.waitForTimeout(60); }
  await page.keyboard.up('Control'); await page.waitForTimeout(500);
}
const picture = async (page: Page, name: string) => { if (process.env.SIGMIXA_PICTURES) await page.screenshot({ path: path.join(process.env.SIGMIXA_PICTURES, `${name}.png`) }); };

test('gaps not connected: a line joins the frames of one event and stops before the next, in the graph, its lanes and the HTML report', async () => {
  const harness = await start('ja');
  try {
    const { page, errors } = await harness.openLog('event-sending/event-sending.asc'); await harness.settle(800);
    await page.evaluate(RECORD);
    const check = async (where: string, on: Page, canvases: Locator) => {
      assert.equal(await canvases.count(), 2, `${where}: two graphs`);
      const [connected, separate] = [await drawn(on, canvases.nth(0)), await drawn(on, canvases.nth(1))];
      // 50 ms between the frames of an event; 0.4 s, 0.9 s and more between events.
      assert.ok(separate.length > 0, `${where}: the frames of one event are joined`);
      assert.ok(Math.max(...separate) < 3 * Math.min(...separate), `${where}: no line between events (${separate.join(', ')} px)`);
      assert.ok(Math.max(...connected) > 7 * Math.min(...separate), `${where}: Connect gaps draws the waits too (${connected.join(', ')} px)`);
    };
    const graphs = page.locator('.visualize-card canvas:visible'); await picture(page, 'whole');
    await zoomIn(page, graphs.first(), 92, 92); await picture(page, 'graph'); await check('graph', page, graphs);
    for (const toggle of await page.locator('.chart-lanes-toggle:visible').all()) await toggle.click();
    await page.waitForTimeout(300); await check('lanes', page, graphs); await picture(page, 'lanes');
    const target = path.join(harness.workspacePath, '.ui-out', 'event-sending.html');
    host.answer = (question) => question.kind === 'quickPick' ? question.items?.find((item) => (item as { label?: string }).label === 'HTML report' || (item as { label?: string }).label?.startsWith('HTML')) : question.kind === 'saveDialog' ? Uri.file(target) : undefined;
    await page.locator('.save-sheet').first().click();
    await harness.waitFor(() => fs.existsSync(target) && fs.statSync(target).size > 0, 'the report to be written', 20000);
    const report = await harness.openFile(target); await harness.settle(500); await report.page.evaluate(RECORD);
    const reportGraphs = report.page.locator('canvas:visible'); await zoomIn(report.page, reportGraphs.first(), 72, 24); await picture(report.page, 'report'); await check('report', report.page, reportGraphs);
    assert.deepEqual([...errors, ...report.errors], []);
  } finally { host.answer = undefined; await harness.close(); }
});

test('a trajectory with gaps not connected draws no line over the wait between events, and still shows where the values were', async () => {
  const harness = await start('ja');
  try {
    const { page, errors } = await harness.openLog('event-sending/event-sending.asc'); await harness.settle(500);
    await page.locator('.add-view').click(); await page.getByRole('menuitem', { name: '軌跡（XYZ）' }).click();
    const card = page.locator('.visualize-card[data-kind="trajectory"]'); await card.locator('.visualize-card-title').click({ button: 'right' }); await page.getByRole('menuitem', { name: 'グラフ設定を表示' }).click();
    const settings = page.locator('#visualize-options .view-specific-options:visible');
    await page.evaluate(() => {
      const prototype = CanvasRenderingContext2D.prototype; const { stroke, arc, beginPath, moveTo, lineTo } = prototype;
      const drawn = { long: 0, dots: 0 }; Object.assign(window, { drawnTrajectory: drawn }); let from = [0, 0]; let longest = 0;
      prototype.beginPath = function () { longest = 0; beginPath.call(this); };
      prototype.moveTo = function (x, y) { from = [x, y]; moveTo.call(this, x, y); };
      prototype.lineTo = function (x, y) { longest = Math.max(longest, Math.hypot(x - from[0], y - from[1])); from = [x, y]; lineTo.call(this, x, y); };
      prototype.stroke = function (...rest: []) { if (Math.abs(this.lineWidth - 1.8) < 1e-3 && longest > 20) drawn.long++; stroke.apply(this, rest); };
      prototype.arc = function (...args) { if (args[2] === 2) drawn.dots++; arc.apply(this, args); };
    });
    /** Presses a setting, then gives what the redraw drew. */
    const after = async (press: () => Promise<unknown>) => {
      await page.evaluate(() => { Object.assign((window as unknown as { drawnTrajectory: object }).drawnTrajectory, { long: 0, dots: 0 }); });
      await press(); await page.waitForTimeout(400);
      return page.evaluate(() => ({ ...(window as unknown as { drawnTrajectory: { long: number; dots: number } }).drawnTrajectory }));
    };
    await settings.locator('.axis-x').selectOption('sig-request-level'); await settings.locator('.axis-y').selectOption('sig-request-level');
    await page.waitForTimeout(500); await settings.locator('.display-settings summary').click();
    const connect = settings.locator('.trajectory-connect-gaps'); await connect.uncheck();
    const on = await after(() => connect.check()); assert.ok(on.long > 0, 'connected: lines between the values'); await picture(page, 'trajectory-on');
    const off = await after(() => connect.uncheck()); assert.equal(off.long, 0, 'no line over a wait'); assert.ok(off.dots > 0, 'the points are shown'); await picture(page, 'trajectory-off');
    const hidden = await after(() => settings.locator('.show-points').uncheck()); assert.equal(hidden.long, 0); assert.ok(hidden.dots > 0, 'points hidden: a dot where no line can be seen');
    assert.deepEqual(errors, []);
  } finally { await harness.close(); }
});

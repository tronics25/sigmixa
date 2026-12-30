import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import test from 'node:test';
import type { Page } from 'playwright';
import { repository, start } from './check';
import type { Harness, Screen } from './harness';
import { openView, until } from './prepare';

const LOG = 'basic/sigmixa-basic.blf';
const LIVE = ['stateTimelineRequest', 'distributionRequest', 'trajectoryRequest', 'frameTimingRequest', 'frameIntervalRequest'];

/** Every card on screen at once: only views on screen are updated while a log loads. */
async function showAllCards(page: Page): Promise<void> { await page.setViewportSize({ width: 1400, height: 4600 }); }
/** What each view shows: its canvas and its text. */
async function pictures(page: Page): Promise<string[]> {
  const cards = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.visualize-card')].map((card) => [card.dataset.kind, (card.querySelector('.visualize-card-title') as HTMLInputElement).value, [...card.querySelectorAll('canvas')].map((canvas) => canvas.toDataURL()).join() + card.textContent]));
  return cards.map(([kind, name, drawn]) => `${kind} ${name} ${createHash('md5').update(drawn!).digest('hex')}`);
}
/** Waits until every view has drawn the whole log: nothing changes any more. */
async function finalPictures(harness: Harness, page: Page): Promise<string[]> {
  let last: string[] = []; await harness.settle(500);
  await until(async () => { const before = last; last = await pictures(page); await harness.settle(400); return last.length > 0 && JSON.stringify(before) === JSON.stringify(last); }, 'the views to stop changing');
  return last;
}
const sent = (screen: Screen, type: string) => (screen.panel!.sent as { type?: string }[]).filter((message) => message.type === type);

test('views drawn while a log loads end as those opened after it has loaded', async () => {
  const harness = await start();
  try {
    const file = harness.file(LOG); fs.rmSync(file);
    assert.equal(spawnSync(process.execPath, [path.join(repository, 'scripts/generate-large-log.mjs'), file, '1500000']).status, 0);
    const open = async () => { const screen = await harness.openLog(LOG); await showAllCards(screen.page); return screen; };
    const loading = await open(); await openView(harness, loading.page, 'visualize-view');
    await harness.waitFor(() => sent(loading, 'parseComplete').length > 0, 'the log to load'); const live = await finalPictures(harness, loading.page);
    assert.deepEqual(loading.errors, []); loading.panel!.dispose(); await harness.settle(300);

    // The same log and views, first shown once the log has loaded.
    const project = harness.file('basic/.sigmixa/project.json'); const json = JSON.parse(fs.readFileSync(project, 'utf8'));
    json.viewStates[`log:${path.basename(LOG)}`].activeTab = 'raw-view'; fs.writeFileSync(project, JSON.stringify(json)); await harness.settle(800);
    const after = await open(); await harness.waitFor(() => sent(after, 'parseComplete').length > 0, 'the log to load again');
    // The screen opens the tab of its settings when it has taken the log.
    await harness.settle(500);
    await openView(harness, after.page, 'visualize-view');
    assert.deepEqual(live, await finalPictures(harness, after.page));
  } finally { await harness.close(); }
});

test('while a log loads, views on screen update, are not exported, and keep the zoom the user sets', async () => {
  const harness = await start();
  try {
    const screen = await harness.openLog(LOG); const { page } = screen; const panel = screen.panel!;
    await showAllCards(page); await openView(harness, page, 'visualize-view'); await finalPictures(harness, page);
    // The log is small, so its loading is played back: the page hears of progress, and gets the first part of the path until it ends.
    let loading = true; const post = panel.webview.postMessage.bind(panel.webview); let parts = 0;
    panel.webview.postMessage = (message: unknown) => {
      const data = message as { type?: string; tracks?: { points: unknown[] }[] };
      if (!loading || data.type !== 'trajectoryData') return post(message);
      parts++; const share = Math.min(.9, .3 + parts * .1);
      return post({ ...data, tracks: data.tracks!.map((track) => ({ ...track, points: track.points.slice(0, Math.floor(track.points.length * share)) })) });
    };
    const progress = () => post({ type: 'progress', frames: 1000, bytesRead: 1, totalBytes: 2, channels: [1] });
    const count = (type: string) => screen.received.filter((message) => message.type === type && message.live === true).length;
    const updated = async (times: number) => { const from = LIVE.map(count); await until(async () => { progress(); return LIVE.every((type, index) => count(type) >= from[index] + times); }, 'every view to update'); await harness.settle(200); };
    await updated(2);

    const card = page.locator('.visualize-card[data-kind="trajectory"]').first(); const canvas = card.locator('canvas');
    assert.equal(await card.locator('.save-trajectory-image').isDisabled(), true, 'a part of the path is not saved as an image');
    const wheel = (selector: string) => page.locator(selector).first().evaluate((element) => { const box = element.getBoundingClientRect(); element.dispatchEvent(new WheelEvent('wheel', { deltaY: -40, ctrlKey: true, bubbles: true, cancelable: true, clientX: box.left + box.width * .6, clientY: box.top + box.height * .4 })); });
    await canvas.evaluate((element) => {
      const context = (element as HTMLCanvasElement).getContext('2d')!; const lineTo = context.lineTo.bind(context); const clear = context.clearRect.bind(context);
      const drawn = window as unknown as { drawn: string[] }; drawn.drawn = [];
      context.clearRect = (...box) => { drawn.drawn = []; clear(...box); };
      context.lineTo = (x, y) => { drawn.drawn.push(`${x.toFixed(1)} ${y.toFixed(1)}`); lineTo(x, y); };
    });
    const path = () => page.evaluate(() => (window as unknown as { drawn: string[] }).drawn);
    await wheel('.visualize-card[data-kind="trajectory"] canvas'); await harness.settle(200); const zoomed = await path(); assert.ok(zoomed.length > 20);
    const stays = async (when: string) => { const now = new Set(await path()); const same = zoomed.filter((point) => now.has(point)).length; assert.ok(same > zoomed.length * .7, `${when}: ${same} of ${zoomed.length} points of the path are where they were`); };
    await updated(2); await stays('while loading');
    await wheel('.visualize-card[data-kind="frameTiming"] canvas'); await harness.settle(300);
    const range = () => (screen.received.filter((message) => message.type === 'frameTimingRequest').at(-1) as { range?: { start: number; end: number } }).range;
    const zoom = range(); assert.ok(zoom); await updated(1); assert.deepEqual(range(), zoom);

    loading = false; const asked = screen.received.length;
    post({ type: 'parseComplete', cancelled: false, frames: 1000, diagnostics: [], channels: [1] }); post({ type: 'definitionsChanged' });
    await finalPictures(harness, page);
    const last = screen.received.slice(asked); for (const type of LIVE) assert.ok(last.some((message) => message.type === type && !message.live), `${type} asked again for the whole log`);
    assert.deepEqual(range(), zoom); await stays('after loading');
    assert.equal(await card.locator('.save-trajectory-image').isDisabled(), false);
    progress(); await harness.settle(300);
    assert.deepEqual(screen.errors, []);
  } finally { await harness.close(); }
});

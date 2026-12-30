import assert from 'node:assert/strict';
import test from 'node:test';
import { start } from './check';
import { openView, until, type LogView } from './prepare';

test('while a log loads, every view shows how far it is read, and the line goes when loading ends', async () => {
  const harness = await start();
  try {
    const { page, panel, errors } = await harness.openLog('city-drive/drive.asc'); await harness.settle(600);
    const bar = page.locator('.loading-bar'); const post = (message: unknown) => panel!.webview.postMessage(message);
    const progress = async (bytesRead: number) => { await post({ type: 'progress', frames: 1000, bytesRead, totalBytes: 100, channels: [1] }); await harness.settle(400); };
    const end = (state: object) => post({ type: 'parseComplete', cancelled: false, frames: 1000, diagnostics: 0, channels: [1], ...state });
    await until(async () => !await bar.isVisible(), 'no line on a log already read');
    // Its length on screen, as a share of the screen's width.
    const length = () => bar.evaluate((element) => element.firstElementChild!.getBoundingClientRect().width / element.getBoundingClientRect().width);
    for (const [view, read] of [['raw-view', 20], ['table-view', 45], ['visualize-view', 70]] as [LogView, number][]) {
      await openView(harness, page, view); await progress(read);
      assert.equal(await bar.isVisible(), true, view); assert.ok(Math.abs(await length() - read / 100) < .01, `${view}: ${await length()}`);
      // Clear of the tabs, whose selected one has a line of its own.
      const [line, tabs] = await Promise.all([bar.boundingBox(), page.locator('.tab.active').boundingBox()]); assert.ok(line!.y + line!.height < tabs!.y, view);
    }
    await end({}); await until(async () => await length() > .99, 'the line to reach the end'); await until(async () => !await bar.isVisible(), 'the line to go');
    await progress(30); await end({ cancelled: true }); await harness.settle(50); assert.equal(await bar.isVisible(), false, 'cancelled');
    await progress(30); await end({ failed: true }); await harness.settle(50); assert.equal(await bar.isVisible(), false, 'not readable');
    assert.deepEqual(errors, []);
  } finally { await harness.close(); }
});

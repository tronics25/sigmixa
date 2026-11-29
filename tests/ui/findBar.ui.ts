// The find bar as a user does it: the Find button (and ⌘F / Ctrl+F) opens it over the grid, a condition goes to its
// matches without hiding rows, Enter / Shift+Enter move and wrap, Esc closes it; in the RAW Log and in the Table.
import test from 'node:test';
import assert from 'node:assert/strict';
import { start } from './check';

const SPEED = '[Vehicle Speed]';
async function until(check: () => Promise<boolean>, what: string): Promise<void> {
  for (const started = Date.now(); Date.now() - started < 20_000; await new Promise((resolve) => setTimeout(resolve, 100))) if (await check()) return;
  throw new Error(`Timed out waiting for ${what}`);
}

test('the find bar searches the RAW Log and the Table inside their filters, moving between matches', async () => {
  const harness = await start();
  try {
    const screen = await harness.openLog('basic/sigmixa-basic.asc'); const page = screen.page;
    await page.locator('[data-view="raw-view"]').first().click(); await harness.settle(400);
    const rows = await page.locator('#result-status').innerText();
    await page.locator('#raw-find-open').click();
    const bar = page.locator('#raw-view .find-bar');
    assert.equal(await bar.isVisible(), true);
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('find-input')), true, 'the box has the focus');
    assert.equal(await page.locator('#raw-find-form').isVisible(), true, 'the form opens under the box');
    // Where VS Code puts its find widget: 4 px below the grid's top edge, 2 × 14 px (the scroll bar) from its right edge.
    await harness.settle(300);
    const [barBox, gridBox] = await Promise.all([bar.boundingBox(), page.locator('#grid').boundingBox()]);
    assert.ok(barBox && gridBox && Math.abs(barBox.y - gridBox.y - 4) < 1 && Math.abs(gridBox.x + gridBox.width - 28 - (barBox.x + barBox.width)) < 1 && barBox.height === 34, JSON.stringify([barBox, gridBox]));
    const formBox = await page.locator('#raw-find-form').boundingBox(); const boxBox = await bar.locator('.search-box').boundingBox();
    assert.ok(formBox && boxBox && Math.abs(formBox.y - (boxBox.y + boxBox.height)) < 1, 'the form opens right under the box');
    await page.keyboard.type(`${SPEED} > 50`);
    const count = bar.locator('.find-count');
    await until(async () => /^1 \/ \d/.test(await count.innerText()), 'the first match');
    const total = (await count.innerText()).split(' / ')[1];
    // Suggestions take Enter and Esc first; closed, Enter moves.
    const closeChoices = async () => { if (await page.locator('.condition-choices').count()) await page.keyboard.press('Escape'); };
    await closeChoices();
    assert.equal(await page.locator('#result-status').innerText(), rows, 'no row is hidden');
    assert.equal(await page.locator('#grid .row.selected').count(), 1);
    assert.equal(await page.locator('#grid .row.find-current.selected').count(), 1, 'the current match is the row selected');
    assert.ok(await page.locator('#grid .row.find-current .find-hit').count() > 0, 'its Signal is marked');
    await page.keyboard.press('Enter');
    await until(async () => (await count.innerText()) === `2 / ${total}`, 'the next match');
    await page.keyboard.press('Shift+Enter'); await page.keyboard.press('Shift+Enter');
    await until(async () => (await count.innerText()) === `${total} / ${total}`, 'wrapped to the last match');
    await bar.locator('.find-next').click();
    await until(async () => (await count.innerText()) === `1 / ${total}`, 'wrapped to the first match');
    // An invalid condition turns the box red, as the filter's does.
    await page.locator('.find-input').fill(`${SPEED} >`);
    await until(async () => (await bar.locator('.search-box').getAttribute('class'))!.includes('invalid'), 'the red box');
    assert.equal(await page.locator('#grid .find-match').count(), 0);
    await page.locator('.find-input').fill(`${SPEED} > 50`); await until(async () => /\d+ \/ \d/.test(await count.innerText()), 'matches again');
    await closeChoices(); await page.keyboard.press('Escape');
    assert.equal(await bar.isVisible(), false);
    assert.equal(await page.locator('#grid .find-match').count(), 0, 'closing clears the marks');
    await page.locator('#grid').click(); await page.keyboard.press('ControlOrMeta+f');
    assert.equal(await bar.isVisible(), true, '⌘F / Ctrl+F opens it again');
    await page.keyboard.press('Escape');

    await page.locator('[data-view="table-view"]').first().click();
    await page.locator('.table-selector .selector-signal', { hasText: 'Vehicle Speed' }).locator('input').check(); await harness.settle(600);
    await page.locator('.table-find-open').click();
    const tableBar = page.locator('#table-view .find-bar');
    await page.keyboard.type(`${SPEED} > 50`);
    await until(async () => /^1 \/ \d/.test(await tableBar.locator('.find-count').innerText()), 'the first Table match');
    assert.equal(await page.locator('.signal-grid-row.find-current.selected').count(), 1);
    assert.ok(await page.locator('.signal-grid-row.find-current .find-hit').count() > 0, 'its cell is marked');
    assert.equal(await tableBar.locator('.find-regex').isDisabled(), true, 'the Table has no keyword');
    await closeChoices(); await page.keyboard.press('Escape');
    assert.equal(await tableBar.isVisible(), false);
  } finally { await harness.close(); }
});

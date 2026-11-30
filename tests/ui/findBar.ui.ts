// The find bar as a user does it: the Find button (and ⌘F / Ctrl+F) opens it at the editor top, a condition goes to its
// matches without hiding rows, Enter / Shift+Enter move and wrap, Esc closes it; in the RAW Log and in the Table.
import test from 'node:test';
import assert from 'node:assert/strict';
import { start } from './check';
import { chooseSignals, openView, setSignal, until } from './prepare';

const SPEED = '[Vehicle Speed]';

test('the find bar searches the RAW Log and the Table inside their filters, moving between matches', async () => {
  const harness = await start();
  try {
    const screen = await harness.openLog('basic/sigmixa-basic.asc'); const page = screen.page;
    await openView(harness, page, 'raw-view');
    const tabs = page.locator('#app > .tabs');
    const rawLayout = () => Promise.all([tabs.boundingBox(), page.locator('#raw-view > .toolbar').boundingBox(), page.locator('#grid').boundingBox()]);
    const closedRawLayout = await rawLayout();
    assert.ok(closedRawLayout.every(Boolean));
    const rows = await page.locator('#result-status').innerText();
    await page.locator('#raw-find-open').click();
    const bar = page.locator('#raw-find-host .find-bar');
    assert.equal(await bar.isVisible(), true);
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('find-input')), true, 'the box has the focus');
    const rawForm = page.locator('#raw-find-form');
    await until(() => rawForm.isVisible(), 'the form opens after the bar settles');
    const [barBox, editorBox] = await Promise.all([bar.boundingBox(), page.locator('#app').boundingBox()]);
    assert.ok(barBox && editorBox);
    assert.ok(Math.abs(barBox.y - editorBox.y - 4) < 1, 'the bar starts at the editor top');
    assert.ok(Math.abs(editorBox.x + editorBox.width - (barBox.x + barBox.width) - 8) < 1, 'the bar is aligned to the editor right');
    assert.deepEqual(await rawLayout(), closedRawLayout, 'opening Find leaves the RAW tabs, toolbar and grid in place');
    const formBox = await rawForm.boundingBox(); const boxBox = await bar.locator('.search-box').boundingBox();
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
    await bar.locator('.find-input').fill(`${SPEED} >`);
    await until(async () => (await bar.locator('.search-box').getAttribute('class'))!.includes('invalid'), 'the red box');
    assert.equal(await page.locator('#grid .find-match').count(), 0);
    await bar.locator('.find-input').fill(`${SPEED} > 50`); await until(async () => /\d+ \/ \d/.test(await count.innerText()), 'matches again');
    await closeChoices(); await page.keyboard.press('Escape');
    await until(() => bar.isHidden(), 'Esc closes the RAW bar');
    assert.deepEqual(await rawLayout(), closedRawLayout, 'closing Find leaves the RAW layout in place');
    assert.equal(await page.locator('#grid .find-match').count(), 0, 'closing clears the marks');
    await page.locator('#grid').click(); await page.keyboard.press('ControlOrMeta+f');
    assert.equal(await bar.isVisible(), true, '⌘F / Ctrl+F opens it again');
    await bar.locator('.find-input').fill('""');
    await until(async () => (await count.innerText()) === '' && await page.locator('#grid .find-match').count() === 0, 'an empty keyword clears matches');
    await bar.locator('.find-input').fill('dir == Tx &&');
    await until(async () => (await bar.locator('.find-input').getAttribute('aria-invalid')) === 'true', 'an incomplete conjunction shows an error');
    // The box turns red as it is typed; the reason (on hover) comes when the search is applied, a moment later.
    await until(async () => Boolean(await bar.locator('.find-input').getAttribute('title')), 'the reason on hover');

    await openView(harness, page, 'table-view');
    assert.equal(await bar.isHidden(), true, 'the RAW bar is hidden when Table is active');
    const selector = page.locator('.table-selector');
    await chooseSignals(selector, ['Vehicle Speed']); await harness.settle(600);
    const tableLayout = () => Promise.all([tabs.boundingBox(), page.locator('.table-condition').boundingBox(), page.locator('.signal-grid').boundingBox()]);
    const closedTableLayout = await tableLayout();
    assert.ok(closedTableLayout.every(Boolean));
    await page.locator('.table-find-open').click();
    const tableBar = page.locator('#table-find-host .find-bar');
    await until(() => page.locator('#table-find-form').isVisible(), 'the Table bar settles');
    const tableBarBox = await tableBar.boundingBox();
    assert.ok(tableBarBox);
    assert.deepEqual(await tableLayout(), closedTableLayout, 'opening Find leaves the Table tabs, filter and grid in place');
    assert.ok(Math.abs(tableBarBox.y - barBox.y) < 1, 'both bars have the same top edge');
    assert.ok(Math.abs(tableBarBox.x + tableBarBox.width - (barBox.x + barBox.width)) < 1, 'both bars have the same right edge');
    await page.keyboard.type(`${SPEED} > 50`);
    await until(async () => /^1 \/ \d/.test(await tableBar.locator('.find-count').innerText()), 'the first Table match');
    await until(async () => (await page.locator('.signal-grid-row.find-current.selected').count()) === 1, 'the Table match is marked and selected');
    assert.ok(await page.locator('.signal-grid-row.find-current .find-hit').count() > 0, 'its cell is marked');
    assert.equal(await tableBar.locator('.find-regex').isDisabled(), true, 'the Table has no keyword');
    await setSignal(selector, 'Vehicle Speed', false);
    await until(async () => (await tableBar.locator('.find-count').innerText()) === '0 / 0', 'unchecking the last Signal clears the results');
    await setSignal(selector, 'Vehicle Speed');
    await until(async () => (await page.locator('.signal-grid-row.find-current.selected').count()) === 1, 'checking the Signal restores the selected match');
    // Checking the Signal moved the focus to the Signal list; Esc closes the bar from its box, as in VS Code's find widget.
    await tableBar.locator('.find-input').click();
    await closeChoices(); await page.keyboard.press('Escape');
    await until(() => tableBar.isHidden(), 'Esc closes the Table bar');
    assert.deepEqual(await tableLayout(), closedTableLayout, 'closing Find leaves the Table layout in place');
  } finally { await harness.close(); }
});

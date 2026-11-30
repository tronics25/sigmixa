// Condition search as a user does it: the RAW Log's condition box and the form under it, the Table's condition box, and Visualize's condition
// search from the conditions to Clips.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { start } from './check';
import { host, Uri } from './vscodeHost';

const SPEED = '[Vehicle Speed]';
/** Waits until `check` is true (it may look at the page). */
async function until(check: () => Promise<boolean>, what: string): Promise<void> {
  for (const started = Date.now(); Date.now() - started < 20_000; await new Promise((resolve) => setTimeout(resolve, 100))) if (await check()) return;
  throw new Error(`Timed out waiting for ${what}`);
}

/** Checks or unchecks a Signal in a Signal list. Its groups start collapsed, so the list's own search shows the Signal first. */
async function setSignal(selector: import('playwright').Locator, name: string, checked = true): Promise<void> {
  const filter = selector.locator('input[type="search"]').first();
  await filter.fill(name);
  // The Signal itself, not one whose name only contains it ("Speed" in "Vehicle Speed"); a unit may follow in brackets.
  const exact = new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( \\(.*\\))?$`);
  await selector.locator('.selector-signal').filter({ hasText: exact }).first().locator('input').setChecked(checked);
  await filter.fill('');
}

/**
 * Types a condition into the Table's box once the Table has taken its Signals. Rarely, text typed in the same moment the
 * first rows arrive is gone afterwards (seen only in these tests, under load); it is typed again until it stays.
 */
async function fillTableCondition(page: import('playwright').Page, text: string): Promise<void> {
  const input = page.locator('.table-condition-input');
  await until(async () => {
    if (await input.inputValue() === text) return true;
    await input.fill(text); await new Promise((resolve) => setTimeout(resolve, 400));
    return await input.inputValue() === text;
  }, `the Table's condition ${text}`);
}

/** How far the coloured text is off the input's own text, where the caret goes: [start, width] in px. */
async function misalignment(page: import('playwright').Page, selector: string): Promise<[number, number]> {
  return page.evaluate((selector) => {
    const input = document.querySelector(selector) as HTMLInputElement; const mirror = input.parentElement!.querySelector('.condition-mirror') as HTMLElement;
    const style = getComputedStyle(input); const context = document.createElement('canvas').getContext('2d')!; context.font = style.font;
    const pieces = mirror.querySelector('.condition-mirror-text')!;
    const first = pieces.firstElementChild!.getBoundingClientRect(); const last = pieces.lastElementChild!.getBoundingClientRect();
    const textStart = input.getBoundingClientRect().left + parseFloat(style.paddingLeft) + parseFloat(style.borderLeftWidth) - input.scrollLeft;
    return [Math.abs(first.left - textStart), Math.abs(last.right - first.left - context.measureText(input.value).width)];
  }, selector);
}

test('the RAW Log filters rows by a condition, offers names while typing and says why a condition cannot be used', async () => {
  const harness = await start();
  try {
    const screen = await harness.openLog('basic/sigmixa-basic.asc'); const page = screen.page;
    await page.locator('[data-view="raw-view"]').first().click(); await harness.settle(400);
    const all = await page.locator('#result-status').innerText();
    // A name typed with its spaces and no brackets: Tab puts the whole name in, alone as no other frame has it, and
    // the comparisons are offered next; the condition filters as soon as it is whole.
    await page.locator('#search').click(); await page.keyboard.type('Vehicle Sp');
    await until(async () => await page.locator('.condition-choice').count() > 0, 'Signal choices');
    assert.match(await page.locator('.condition-choice').first().innerText(), /^Vehicle Speed/);
    await page.keyboard.press('Tab');
    assert.equal(await page.locator('#search').inputValue(), `${SPEED} `);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'search', 'Tab stays in the box');
    await until(async () => (await page.locator('.condition-choice').allInnerTexts()).some((text) => text.startsWith('>')), 'comparisons offered after a Signal');
    await page.keyboard.press('Tab'); await page.keyboard.type('50'); await harness.settle(800);
    assert.equal(await page.locator('#search').inputValue(), `${SPEED} > 50`);
    assert.match(await page.locator('#active-filters').innerText(), /Condition: \[Vehicle Speed\] > 50/);
    await page.locator('#search').fill(''); await harness.settle(300);
    // Typing a frame offers its Signals; picking one puts the whole name in.
    await page.locator('#search').click(); await page.keyboard.type('[Vehicle Pow');
    await until(async () => await page.locator('.condition-choice').count() > 0, 'Signal choices');
    assert.ok((await page.locator('.condition-choice').allInnerTexts()).some((text) => text.includes('Vehicle Speed')));
    await page.locator('.condition-choice', { hasText: 'Vehicle Speed' }).first().dispatchEvent('pointerdown');
    assert.equal((await page.locator('#search').inputValue()).trim(), SPEED);
    assert.ok((await page.locator('.condition-choice').allInnerTexts()).some((text) => text.startsWith('>')), 'comparisons offered after a Signal');
    await page.keyboard.press('Escape'); await page.keyboard.type('> 50');
    await harness.settle(800);
    const filtered = await page.locator('#result-status').innerText();
    assert.notEqual(filtered, all, 'fewer rows'); assert.match(await page.locator('#active-filters').innerText(), /Condition: \[Vehicle Speed\] > 50/);
    assert.ok(await page.locator('#grid .row').count() > 0, 'matching rows are shown');
    assert.ok((await page.locator('#grid .row .cell').allInnerTexts()).some((text) => /Vehicle Powertrain Status/.test(text)));
    // A name the log does not have: red, and why.
    // The coloured text lies on the input's own text, so the caret falls between the letters seen.
    for (const gap of await misalignment(page, '#search')) assert.ok(gap < 1, `coloured text off by ${gap}px`);
    // Also when a long condition scrolls inside the box, to its end.
    const long = `${SPEED} > 50 and ${SPEED} < 120 and ${SPEED} != 77 and ${SPEED} != 78 and ${SPEED} != 79 and ${SPEED} != 80 and ${SPEED} != 81 and ${SPEED} != 82`;
    await page.locator('#search').fill(long); await page.keyboard.press('End'); await harness.settle(300);
    assert.ok(await page.locator('#search').evaluate((input) => input.scrollLeft > 0), 'the long condition scrolls');
    for (const gap of await misalignment(page, '#search')) assert.ok(gap < 1, `scrolled coloured text off by ${gap}px`);
    await page.locator('#search').fill(`${SPEED} > 50`); await harness.settle(300);
    await page.locator('#search').fill('[Body].[Door] == 1'); await harness.settle(600);
    assert.equal(await page.locator('#filter-error').innerText(), '[Body].[Door]: not in this log');
    assert.equal(await page.locator('#search').getAttribute('aria-invalid'), 'true');
    // Words with no comparison are a keyword, in the same box.
    await page.locator('#search').fill('Powertrain'); await harness.settle(800);
    assert.match(await page.locator('#active-filters').innerText(), /Keyword: Powertrain/); assert.equal(await page.locator('#filter-error').isHidden(), true);
    assert.deepEqual(screen.errors, []);
  } finally { await harness.close(); }
});

test('RAW and Table filter by a bracketed Signal name and direction', async () => {
  const harness = await start();
  try {
    const { page, errors } = await harness.openLog('basic/sigmixa-basic.asc');
    await page.locator('[data-view="raw-view"]').first().click();
    const search = page.locator('#search');
    const rawStatus = page.locator('#result-status');
    const tableStatus = page.locator('.table-status');
    const count = async (status: typeof rawStatus, expected: number) => {
      await until(async () => {
        const match = /^([\d,]+) \/ [\d,]+ (?:event rows|frames)$/.exec(await status.innerText());
        return Boolean(match && Number(match[1].replace(/,/g, '')) === expected);
      }, `${expected} matching rows`);
    };
    const pressure = '[Brake Pressure]';
    await search.click();
    const rawForm = page.locator('#raw-condition-form');
    await rawForm.locator('.condition-form-add').selectOption({ label: 'Brake Pressure' });
    assert.equal(await search.inputValue(), pressure);
    assert.equal(await rawForm.locator('.condition-form-value').isHidden(), true);
    await count(rawStatus, 241);
    await search.fill(`dir == Tx and ${pressure}`);
    await count(rawStatus, 0);
    assert.equal(await page.locator('#filter-error').isHidden(), true);

    await page.locator('[data-view="table-view"]').first().click();
    await setSignal(page.locator('.table-selector'), 'Brake Pressure');
    const tableSearch = page.locator('.table-condition-input');
    await tableSearch.click();
    const tableForm = page.locator('.condition-form:visible');
    await tableForm.locator('.condition-form-add').selectOption({ label: 'Brake Pressure' });
    assert.equal(await tableSearch.inputValue(), pressure);
    assert.equal(await tableForm.locator('.condition-form-value').isHidden(), true);
    await count(tableStatus, 241);
    await tableForm.locator('.condition-form-operator').selectOption('>');
    await tableForm.locator('.condition-form-value').fill('0');
    assert.equal(await tableSearch.inputValue(), `${pressure} > 0`);
    await tableForm.locator('.condition-form-operator').selectOption({ label: 'Present' });
    assert.equal(await tableSearch.inputValue(), pressure);
    await tableSearch.fill(`dir == Rx and ${pressure}`);
    await count(tableStatus, 241);
    await tableSearch.fill(`dir == Tx and ${pressure}`);
    await count(tableStatus, 0);
    assert.equal(await page.locator('.table-condition .condition-error').isHidden(), true);
    assert.deepEqual(errors, []);
  } finally { await harness.close(); }
});

test('the form under the RAW Log\'s box writes the condition, and the condition fills the form', async () => {
  const harness = await start();
  try {
    const screen = await harness.openLog('basic/sigmixa-basic.asc'); const page = screen.page;
    await page.locator('[data-view="raw-view"]').first().click(); await harness.settle(400);
    const search = page.locator('#search'); const form = page.locator('#raw-condition-form');
    assert.equal(await page.locator('#direction').count() + await page.locator('#channel').count(), 2);
    assert.equal(await page.locator('#raw-view > .toolbar #channel, #raw-view > .toolbar #time-start').count(), 0, 'the toolbar has one box; the form holds the rest');
    // Focus opens the form under the box.
    await search.click(); assert.equal(await form.isVisible(), true);
    await page.locator('#direction-chips [data-direction="Rx"]').click();
    await page.locator('#channel').selectOption({ index: 1 });
    await page.locator('#time-start').fill('10'); await page.locator('#time-end').fill('40');
    await form.locator('.condition-form-add').selectOption({ label: 'Vehicle Speed' });
    await form.locator('.condition-form-operator').selectOption('>');
    assert.equal(await form.locator('.condition-form-value').evaluate((input) => input === document.activeElement), true, 'the new row\'s value is typed next');
    await page.keyboard.type('50'); await page.locator('#keyword').fill('Powertrain'); await harness.settle(900);
    assert.equal(await search.inputValue(), 'dir == Rx and ch == 1 and time >= 10 and time <= 40 and [Vehicle Speed] > 50 and "Powertrain"');
    assert.equal(await form.isVisible(), true, 'the form stays open while it is used');
    const chips = await page.locator('#active-filters').innerText();
    for (const chip of ['Condition: [Vehicle Speed] > 50', 'Keyword: Powertrain', 'Rx only', 'CH 1']) assert.ok(chips.includes(chip), chips);
    assert.ok(await page.locator('#grid .row').count() > 0, 'rows match');
    // The time fields are inclusive. `time > N` and `time < N` are edited in the box: the form says so, and the rows at
    // exactly N are left out (the sample has a frame at exactly 10 s and at 12 s).
    const frames = async (text: string) => {
      await search.fill(text); await harness.settle(400); await until(async () => /^[\d,]+ \//.test(await page.locator('#result-status').innerText()), `the count for ${text}`);
      return Number((await page.locator('#result-status').innerText()).split(' ')[0].replace(/,/g, ''));
    };
    const editingInBox = async () => [await form.locator('.condition-form-notice').isVisible(), await page.locator('#time-start').isDisabled()];
    const inclusive = await frames('time >= 10 and time <= 12');
    assert.deepEqual(await editingInBox(), [false, false]);
    // The fields show the times as the table does (the sample starts at 12:00:00, shown as date and time); the box keeps them as written.
    assert.deepEqual([await page.locator('#time-start').inputValue(), await page.locator('#time-end').inputValue()], ['12:00:10.000000', '12:00:12.000000']);
    assert.equal(await search.inputValue(), 'time >= 10 and time <= 12');
    assert.equal(await page.locator('#time-start-op, #time-end-op').count(), 0, 'no comparison to choose beside the time fields');
    const afterTen = await frames('time > 10 and time <= 12');
    assert.deepEqual(await editingInBox(), [true, true], 'time > 10 is edited in the box');
    assert.ok(afterTen < inclusive, `the frame at exactly 10 s is left out: ${afterTen} / ${inclusive}`);
    const beforeTwelve = await frames('time >= 10 and time < 12');
    assert.deepEqual(await editingInBox(), [true, true], 'time < 12 is edited in the box');
    assert.ok(beforeTwelve < inclusive, `the frame at exactly 12 s is left out: ${beforeTwelve} / ${inclusive}`);
    // Whichever comes first, a strict bound beside an inclusive one at the same time leaves the row out.
    assert.equal(await frames('time > 10 and time >= 10 and time <= 12'), afterTen);
    assert.equal(await frames('time >= 10 and time > 10 and time <= 12'), afterTen);
    assert.equal(await frames('time >= 10 and time <= 12 and time < 12'), beforeTwelve);
    assert.equal(await frames('time >= 10 and time < 12 and time <= 12'), beforeTwelve);
    // Typing fills the form again.
    await search.fill('dir == Tx and [Vehicle Speed] changes'); await harness.settle(600);
    assert.equal(await page.locator('#direction-chips [data-direction="Tx"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('#channel').inputValue(), ''); assert.equal(await page.locator('#keyword').inputValue(), '');
    assert.equal(await form.locator('.condition-form-operator').inputValue(), 'changes');
    // A row removed from the form leaves the condition.
    await form.locator('.condition-form-remove').click(); await harness.settle(400);
    assert.equal(await search.inputValue(), 'dir == Tx');
    // A Signal OR applies within the RAW direction, and reads back as two editable rows.
    await search.fill('dir == Tx and [Vehicle Speed] > 50 and [Vehicle Speed] < 20');
    await form.locator('select.condition-form-joiner').first().selectOption('or');
    const grouped = 'dir == Tx and ([Vehicle Speed] > 50 or [Vehicle Speed] < 20)';
    assert.equal(await search.inputValue(), grouped);
    await search.fill(grouped);
    assert.equal(await form.locator('select.condition-form-joiner').first().inputValue(), 'or');
    assert.equal(await page.locator('#direction-chips [data-direction="Tx"]').getAttribute('aria-pressed'), 'true');
    await until(async () => /Tx only/.test(await page.locator('#active-filters').innerText()), 'the RAW direction stays active');
    const duration = form.locator('.condition-form-seconds');
    assert.equal((await duration.locator('..').innerText()).trim(), 's');
    await duration.fill('0.5');
    const timed = 'dir == Tx and ([Vehicle Speed] > 50 or [Vehicle Speed] < 20 for 0.5s)';
    assert.equal(await search.inputValue(), timed);
    await search.fill(timed);
    assert.equal(await duration.inputValue(), '0.5', 'the grouped duration reads back into the form');
    await until(async () => /Tx only/.test(await page.locator('#active-filters').innerText()) && await page.locator('#filter-error').isHidden(), 'the RAW direction and held Signal condition both apply');
    await duration.fill('');
    assert.equal(await search.inputValue(), grouped);

    // An OR that directly joins a frame field is edited in the box.
    await search.fill('[Vehicle Speed] > 50 or dir == Rx'); await harness.settle(600);
    assert.equal(await form.locator('.condition-form-notice').isVisible(), true); assert.equal(await page.locator('#channel').isDisabled(), true);
    assert.match(await page.locator('#active-filters').innerText(), /Condition: \[Vehicle Speed\] > 50 or dir == Rx/);
    // A field's values are offered after its comparison.
    await search.fill(''); await page.keyboard.type('dir == '); await until(async () => await page.locator('.condition-choice').count() > 0, 'direction choices');
    assert.deepEqual((await page.locator('.condition-choice span').allInnerTexts()).slice(0, 2), ['Tx', 'Rx']);
    // Esc closes the form; a regular expression is written between slashes.
    await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); assert.equal(await form.isHidden(), true);
    await search.fill('/Power.*Status/'); await harness.settle(600);
    assert.match(await page.locator('#active-filters').innerText(), /\/Power\.\*Status\//);
    await search.fill('/Power(/'); await harness.settle(600);
    assert.equal(await page.locator('#filter-error').innerText(), 'Invalid Regular Expression');
    assert.deepEqual(screen.errors, []);
  } finally { await harness.close(); }
});

test('clicking the RAW condition form dismisses suggestions and keeps the form open', async () => {
  const harness = await start();
  try {
    const { page, errors } = await harness.openLog('basic/sigmixa-basic.asc');
    // The sample opens on Visualize; the RAW Log's box is on its own tab (given a moment to take the log's names, as the other tests do).
    await page.locator('[data-view="raw-view"]').first().click(); await harness.settle(400);
    const search = page.locator('#search');
    const form = page.locator('#raw-condition-form');
    const suggestions = page.locator('.condition-choices');
    await search.click();
    await page.keyboard.press('ArrowDown');
    await until(() => suggestions.isVisible(), 'condition suggestions');
    const formRect = await form.boundingBox(); const listRect = await suggestions.boundingBox();
    assert.ok(formRect && listRect && listRect.x + listRect.width < formRect.x + formRect.width);
    // Click the exposed background even though focus stays in the search box.
    await page.mouse.click((listRect.x + listRect.width + formRect.x + formRect.width) / 2, formRect.y + 12);
    assert.equal(await suggestions.count(), 0);
    assert.equal(await form.isVisible(), true);
    assert.equal(await search.evaluate((input) => document.activeElement === input), true);

    await search.fill('dir == ');
    await until(() => suggestions.isVisible(), 'direction suggestions');
    const keyword = form.locator('#keyword');
    await keyword.click();
    assert.equal(await suggestions.count(), 0);
    assert.equal(await keyword.evaluate((input) => document.activeElement === input), true);
    assert.equal(await form.isVisible(), true);
    await page.keyboard.type('Powertrain');
    assert.equal(await keyword.inputValue(), 'Powertrain');

    await search.fill('dir == ');
    await until(() => suggestions.isVisible(), 'direction suggestions are available again');
    await suggestions.getByRole('option', { name: /Rx/ }).click();
    assert.equal((await search.inputValue()).trim(), 'dir == Rx');
    assert.deepEqual(errors, []);
  } finally { await harness.close(); }
});

test('clicking the duration field keeps the RAW form open during Signal updates', async () => {
  const harness = await start();
  try {
    const { page, errors } = await harness.openLog('basic/sigmixa-basic.asc');
    // The sample opens on Visualize; the RAW Log's box is on its own tab (given a moment to take the log's names, as the other tests do).
    await page.locator('[data-view="raw-view"]').first().click(); await harness.settle(400);
    const search = page.locator('#search');
    await search.click();
    const form = page.locator('#raw-condition-form');
    const duration = form.locator('.condition-form-seconds');
    await duration.click();
    await page.keyboard.type('2');
    assert.equal(await duration.inputValue(), '2');
    assert.equal(await search.inputValue(), '', 'a duration alone does not make an expression');

    await page.evaluate(() => new Promise<void>((resolve) => {
      const rows = document.querySelector('#raw-condition-form .condition-form-rows')!;
      const observer = new MutationObserver(() => { observer.disconnect(); resolve(); });
      observer.observe(rows, { childList: true });
      window.postMessage({ type: 'conditionNames', names: [{ id: 'speed', name: 'Vehicle Speed' }] }, '*');
    }));
    assert.equal(await duration.evaluate((input) => document.activeElement === input), true);
    assert.equal(await form.isVisible(), true);
    await page.keyboard.type('.5');
    await form.locator('.condition-form-add').selectOption({ label: 'Vehicle Speed' });
    await form.locator('.condition-form-operator').selectOption('>');
    await page.keyboard.type('50');
    assert.equal(await search.inputValue(), '[Vehicle Speed] > 50 for 2.5s');
    assert.equal(await duration.inputValue(), '2.5');
    await until(async () => /for 2.5s/.test(await page.locator('#active-filters').innerText()), 'the held condition is applied');
    assert.deepEqual(errors, []);
  } finally { await harness.close(); }
});

test('Table Signal presence filters show rows only when the Signal is checked', async () => {
  const harness = await start();
  try {
    const { page, errors } = await harness.openLog('basic/sigmixa-basic.asc');
    await page.locator('[data-view="table-view"]').first().click();
    const selector = page.locator('.table-selector');
    await setSignal(selector, 'Heartbeat Counter', false);
    await setSignal(selector, 'Door Module State');
    const condition = page.locator('.table-condition-input');
    const status = page.locator('.table-status');
    const header = page.locator('.signal-grid-header [data-column-id="sig-heartbeat-counter"]');
    const matching = page.locator('.signal-grid-row[data-loaded]');
    const zero = async () => /^0 \/ [\d,]+ event rows$/.test(await status.innerText());

    await fillTableCondition(page, '[Heartbeat Counter]');
    await until(zero, 'no rows when Heartbeat Counter is unchecked');
    assert.equal(await header.count(), 0);
    assert.equal(await matching.count(), 0);
    await setSignal(selector, 'Heartbeat Counter');
    await until(async () => await matching.count() > 0, 'matching rows after checking Heartbeat Counter');
    assert.equal(await condition.inputValue(), '[Heartbeat Counter]');
    assert.equal(await header.isVisible(), true);
    const values = await matching.locator('[data-column-id="sig-heartbeat-counter"]').allInnerTexts();
    assert.ok(values.length > 0 && values.every((value) => /^\d+$/.test(value)));

    await setSignal(selector, 'Heartbeat Counter', false);
    await until(zero, 'matching rows disappear immediately after unchecking');
    assert.equal(await header.count(), 0);
    assert.equal(await matching.count(), 0);
    assert.deepEqual(errors, []);
  } finally { await harness.close(); }
});

test('the Table shows only the rows a condition matches, with the count of all rows beside', async () => {
  const harness = await start();
  try {
    const screen = await harness.openLog('basic/sigmixa-basic.asc'); const page = screen.page;
    await page.locator('[data-view="table-view"]').first().click(); await harness.settle(600);
    await until(async () => /event rows$/.test(await page.locator('.table-status').innerText()), 'the Table rows of the chosen Signals');
    const before = await page.locator('.table-status').innerText();
    await page.locator('.table-condition-input').fill(`${SPEED} > 50`); await harness.settle(800);
    const after = await page.locator('.table-status').innerText();
    assert.match(after, /^[\d,]+ \/ [\d,]+ event rows$/, after); assert.notEqual(after, before);
    for (const gap of await misalignment(page, '.table-condition-input')) assert.ok(gap < 1, `coloured text off by ${gap}px`);
    await page.locator('.table-condition-input').fill('id == 1'); await harness.settle(600);
    assert.match(await page.locator('.table-condition .condition-error').innerText(), /frame fields are for RAW Log rows/);
    assert.deepEqual(screen.errors, []);
  } finally { await harness.close(); }
});

test('C200: the Table Export CSV button saves only the filtered rows', async () => {
  const harness = await start();
  try {
    const file = 'filtered.csv';
    const target = harness.file('table-export.csv');
    fs.writeFileSync(harness.file(file), 'Time,Speed,Brake\n0,12,0\n1,13,1\n2,14,0\n3,15,1\n');
    const { page, errors } = await harness.openLog(file);
    await page.locator('[data-view="table-view"]').first().click();
    // The log opens with the workspace's shared Table selection: start from none, then Speed alone.
    const all = page.locator('.table-selector .selector-all input');
    await all.check(); await all.uncheck();
    await setSignal(page.locator('.table-selector'), 'Speed');
    await fillTableCondition(page, '[Brake] == 1');
    await until(async () => /^2 \/ 4 event rows$/.test(await page.locator('.table-status').innerText()), 'the filtered rows');
    host.answer = (question) => question.kind === 'saveDialog' ? Uri.file(target) : undefined;
    await page.locator('.table-export').click();
    await until(async () => fs.existsSync(target), 'the exported CSV');
    assert.equal(fs.readFileSync(target, 'utf8'), 'TIME(S),Speed\n1,13\n3,15\n');
    assert.deepEqual(errors, []);
  } finally { host.answer = undefined; await harness.close(); }
});

test('Visualize finds intervals by a start and an end condition, marks them, and makes them Clips', async () => {
  const harness = await start();
  try {
    const screen = await harness.openLog('basic/sigmixa-basic.asc'); const page = screen.page;
    await page.locator('[data-view="visualize-view"]').first().click(); await harness.settle(600);
    await page.locator('.condition-search-toggle').click();
    assert.equal(await page.locator('#visualize-condition').isVisible(), true); assert.equal(await page.locator('#visualize-options').isVisible(), false, 'one side panel at a time');
    assert.equal(await page.locator('.condition-run').isDisabled(), true, 'nothing to search yet');
    await page.locator('#condition-start').fill(`${SPEED} > 10`); await page.locator('#condition-end').fill(`${SPEED} > 40`); await page.locator('.condition-within').fill('60');
    await harness.settle(300); for (const gap of await misalignment(page, '#condition-start')) assert.ok(gap < 1, `coloured text off by ${gap}px`);
    // The start box's form: its Signal row, and how long it lasts written as "for".
    await page.locator('#condition-start').focus(); const startForm = page.locator('.condition-form:visible');
    assert.equal(await startForm.locator('.condition-form-value').inputValue(), '10');
    assert.equal(await startForm.locator('.condition-form-label').filter({ hasText: /Minimum duration/ }).count(), 1);
    assert.equal((await startForm.locator('.condition-form-seconds').locator('..').innerText()).trim(), 's');
    const duration = startForm.locator('.condition-form-seconds');
    await duration.click();
    await page.keyboard.type('2');
    assert.equal(await duration.evaluate((input) => document.activeElement === input), true);
    assert.equal(await page.locator('#condition-start').inputValue(), `${SPEED} > 10 for 2s`);
    await startForm.locator('.condition-form-seconds').fill(''); assert.equal(await page.locator('#condition-start').inputValue(), `${SPEED} > 10`);
    await page.locator('.condition-run').click();
    await until(async () => await page.locator('.condition-results tbody tr').count() > 0, 'results');
    assert.match(await page.locator('.condition-status:not(.condition-marker-note)').innerText(), /^\d+ results \(/);
    await page.locator('.condition-results tbody tr').first().click(); await harness.settle(300);
    assert.equal(await page.locator('.condition-clip-one').isDisabled(), false);
    assert.equal(await page.locator('.visualize-range').isVisible(), true, 'the result is the selected range');
    const count = await page.locator('.condition-results tbody tr').count();
    host.answer = (question) => question.kind === 'inputBox' ? 'Fast then slow' : undefined;
    await page.locator('.condition-clip-all').click(); await harness.settle(800);
    const project = JSON.parse(fs.readFileSync(path.join(harness.workspacePath, 'basic', '.sigmixa', 'project.json'), 'utf8')) as { clips: { name: string }[] };
    const made = project.clips.filter((clip) => clip.name.startsWith('Fast then slow #'));
    assert.equal(made.length, count, 'one Clip per result, numbered');
    // An end condition that never comes: no results, said so.
    await page.locator('#condition-end').fill(`${SPEED} < -1000`);
    assert.equal(await page.locator('.condition-result-list').isHidden(), true);
    assert.equal(await page.locator('.condition-clip-one').isDisabled(), true);
    assert.equal(await page.locator('.condition-clip-all').isDisabled(), true);
    assert.match(await page.locator('.condition-status:not(.condition-marker-note)').innerText(), /Conditions changed/);
    await page.locator('.condition-run').click();
    await until(async () => /^0 results/.test(await page.locator('.condition-status:not(.condition-marker-note)').innerText()), 'no results');
    await page.locator('#condition-start').fill('[Nope] > 1'); await harness.settle(400);
    assert.equal(await page.locator('.condition-start-error').innerText(), '[Nope]: not in this log'); assert.equal(await page.locator('.condition-run').isDisabled(), true);
    await page.locator('.condition-close').click(); assert.equal(await page.locator('#visualize-condition').isVisible(), false);
    assert.deepEqual(screen.errors, []);
  } finally { host.answer = undefined; await harness.close(); }
});

test('Table and Visualize preserve the order of neighbouring rows on an absolute clock', async () => {
  const harness = await start();
  try {
    const file = 'condition-clock.csv';
    fs.writeFileSync(harness.file(file), 'Time,Speed,Brake\n1788084000,1,0\n1788084000.0000003,1,1\n1788084000.0000005,1,1\n');
    const { page, errors } = await harness.openLog(file);
    await page.locator('[data-view="table-view"]').first().click();
    await setSignal(page.locator('.table-selector'), 'Speed');
    await until(async () => /^3 event rows$/.test(await page.locator('.table-status').innerText()), 'all three Table rows');
    await fillTableCondition(page, '[Speed] > 0 for 0.0000004s');
    await until(async () => /^1 \/ 3 event rows$/.test(await page.locator('.table-status').innerText()), 'the row after the hold deadline');

    await page.locator('[data-view="visualize-view"]').first().click();
    await page.locator('.condition-search-toggle').click();
    await page.locator('#condition-start').fill('[Speed] > 0');
    await page.locator('#condition-end').fill('[Brake] > 0');
    await page.locator('.condition-within').fill('0.000000238');
    await page.locator('.condition-margin').fill('0');
    await page.locator('.condition-run').click();
    await until(async () => await page.locator('.condition-results tbody tr').count() === 1, 'the result on the time limit');
    const [, startLabel, endLabel, duration] = await page.locator('.condition-results tbody tr td').allInnerTexts();
    assert.notEqual(startLabel, endLabel);
    assert.equal(duration, '0.000000238 s');
    await page.locator('.condition-within').fill('0.000000237');
    await page.locator('.condition-run').click();
    await until(async () => /^0 results/.test(await page.locator('.condition-status:not(.condition-marker-note)').innerText()), 'no result before the time limit');
    assert.deepEqual(errors, []);
  } finally { await harness.close(); }
});

test('a clock boundary between samples takes effect in the Table and Visualize', async () => {
  const harness = await start();
  try {
    const file = 'condition-clock-boundaries.csv';
    fs.writeFileSync(harness.file(file), 'Time,Speed\n0,1\n15,1\n20,1\n');
    const { page, errors } = await harness.openLog(file);
    await page.locator('[data-view="table-view"]').first().click();
    await setSignal(page.locator('.table-selector'), 'Speed');
    await until(async () => /^3 event rows$/.test(await page.locator('.table-status').innerText()), 'all three Table rows');
    await fillTableCondition(page, '[Speed] > 0 and time >= 10 for 1s');
    await until(async () => /^2 \/ 3 event rows$/.test(await page.locator('.table-status').innerText()), 'the two Table rows after the clock boundary');

    await page.locator('[data-view="visualize-view"]').first().click();
    await page.locator('.condition-search-toggle').click();
    await page.locator('#condition-start').fill('time >= 10');
    await page.locator('.condition-margin').fill('0');
    await page.locator('.condition-run').click();
    const result = page.locator('.condition-results tbody tr');
    await until(async () => await result.count() === 1, 'the time-only interval');
    assert.deepEqual(await result.locator('td.number').allInnerTexts(), ['10.000 s', '20.000 s', '10.000 s']);
    assert.deepEqual(errors, []);
  } finally { await harness.close(); }
});

test('a RAW duration condition starts at the clock boundary between received frames', async () => {
  const harness = await start();
  try {
    const file = 'condition-raw-clock-hold.asc';
    fs.writeFileSync(harness.file(file), 'base hex timestamps absolute\n0 1 100 Rx d 1 00\n15 1 100 Rx d 1 00\n20 1 100 Rx d 1 00\n');
    const { page, errors } = await harness.openLog(file);
    await page.locator('[data-view="raw-view"]').first().click();
    const status = page.locator('#result-status');
    await until(async () => /^3 frames$/.test(await status.innerText()), 'all three RAW frames');
    await page.locator('#search').fill('time >= 10 for 1s');
    await until(async () => /^2 \/ 3 frames$/.test(await status.innerText()), 'the two RAW frames after the duration deadline');
    assert.deepEqual(errors, []);
  } finally { await harness.close(); }
});

test('C202: selecting result #2001 labels it on the graph', async () => {
  const harness = await start();
  try {
    const file = 'many-condition-results.csv';
    const rows = Array.from({ length: 4003 }, (_, index) => `${index},${index % 2}`);
    fs.writeFileSync(harness.file(file), ['Time,Speed', ...rows, ''].join('\n'));
    const { page, errors } = await harness.openLog(file);
    await page.locator('[data-view="visualize-view"]').first().click();
    const graph = page.locator('.visualize-card[data-kind="graph"]').first();
    await graph.locator('.visualize-card-title').click();
    await setSignal(page.locator('#visualize-options .signal-selector:visible').first(), 'Speed');
    await page.locator('.condition-search-toggle').click();

    await page.evaluate(() => {
      const fillText = CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText = function (text, ...coordinates) {
        if (text === '#2001' && this.canvas.closest('.chart-canvas-wrap')) this.canvas.dataset.drawnConditionMarker = text;
        fillText.call(this, text, ...coordinates);
      };
    });
    await page.locator('#condition-start').fill('[Speed] == 1');
    await page.locator('.condition-margin').fill('0');
    await page.locator('.condition-run').click();
    const panel = page.locator('#visualize-condition');
    await until(async () => /Showing 2,000 of 2,001/.test(await panel.locator('.condition-marker-note').innerText()), 'the marker limit');
    const results = panel.locator('.condition-results tbody tr');
    for (const count of [1000, 1500, 2000, 2001]) {
      await panel.evaluate((element) => { element.scrollTop = element.scrollHeight; });
      await until(async () => await results.count() >= count, `at least ${count} rows`);
    }
    await results.nth(2000).click();
    await until(async () => await graph.locator('canvas').getAttribute('data-drawn-condition-marker') === '#2001', 'the selected graph marker');
    assert.deepEqual(errors, []);
  } finally { await harness.close(); }
});

test('Signal forms combine conditions with OR in Table and Visualize', async () => {
  const harness = await start();
  try {
    const file = 'signal-or.csv';
    fs.writeFileSync(harness.file(file), 'Time,Speed,Brake\n0,0,0\n1,20,0\n2,0,1\n3,0,0\n');
    const { page, errors } = await harness.openLog(file);
    await page.locator('[data-view="table-view"]').first().click();
    await setSignal(page.locator('.table-selector'), 'Speed');
    const tableCondition = page.locator('.table-condition-input');
    // Clicked as a user does: the form under the box opens while it has focus.
    await tableCondition.click();
    await tableCondition.fill('[Speed] > 10');
    const tableForm = page.locator('.condition-form:visible');
    const duration = tableForm.locator('.condition-form-seconds');
    assert.equal((await duration.locator('..').innerText()).trim(), 's');
    await duration.click();
    await page.keyboard.type('0.5');
    assert.equal(await tableCondition.inputValue(), '[Speed] > 10 for 0.5s');
    await duration.fill('');
    await tableForm.locator('.condition-form-add-joiner').selectOption('or');
    await tableForm.locator('.condition-form-add').selectOption('[Brake]');
    assert.equal(await tableCondition.inputValue(), '[Speed] > 10 or [Brake]');
    assert.equal(await tableForm.locator('.condition-form-value').last().isHidden(), true);
    await tableForm.locator('.condition-form-operator').last().selectOption('==');
    await tableForm.locator('.condition-form-value').last().fill('1');
    assert.equal(await tableCondition.inputValue(), '[Speed] > 10 or [Brake] == 1');
    await until(async () => /^2 \/ 4 event rows$/.test(await page.locator('.table-status').innerText()), 'either branch is sufficient');

    await page.locator('[data-view="visualize-view"]').first().click();
    await page.locator('.condition-search-toggle').click();
    const startCondition = page.locator('#condition-start');
    await startCondition.fill('[Speed] > 10 and [Brake] == 1');
    const startForm = page.locator('#visualize-condition .condition-form:visible');
    await startForm.locator('select.condition-form-joiner').first().selectOption('or');
    assert.equal(await startCondition.inputValue(), '[Speed] > 10 or [Brake] == 1');
    await page.locator('.condition-margin').fill('0');
    await page.locator('.condition-run').click();
    const result = page.locator('.condition-results tbody tr');
    await until(async () => await result.count() === 1, 'an interval covering both OR branches');
    assert.deepEqual(await result.locator('td.number').allInnerTexts(), ['1.000 s', '3.000 s', '2.000 s']);
    assert.deepEqual(errors, []);
  } finally { await harness.close(); }
});

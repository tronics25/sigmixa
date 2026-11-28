// Condition search as a user does it: the RAW Log's ƒx filter, the Table's condition box, and Visualize's condition
// search from the conditions to Clips.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { start } from './check';
import { host } from './vscodeHost';

const SPEED = '[Vehicle Speed]';
/** Waits until `check` is true (it may look at the page). */
async function until(check: () => Promise<boolean>, what: string): Promise<void> {
  for (const started = Date.now(); Date.now() - started < 20_000; await new Promise((resolve) => setTimeout(resolve, 100))) if (await check()) return;
  throw new Error(`Timed out waiting for ${what}`);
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
    await page.locator('#search-condition').click();
    assert.equal(await page.locator('#search-condition').getAttribute('aria-pressed'), 'true');
    // A name typed with its spaces and no brackets: Tab puts the whole name in, alone as no other frame has it, and
    // the comparisons are offered next; the condition filters as soon as it is whole.
    await page.locator('#search').click(); await page.keyboard.type('Vehicle Sp');
    await until(async () => await page.locator('.condition-choice').count() > 0, 'Signal choices');
    assert.match(await page.locator('.condition-choice').first().innerText(), /^Vehicle Speed/);
    await page.keyboard.press('Tab');
    assert.equal(await page.locator('#search').inputValue(), `${SPEED} `);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'search', 'Tab stays in the box');
    assert.ok((await page.locator('.condition-choice').allInnerTexts()).some((text) => text.startsWith('>')), 'comparisons offered after a Signal');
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
    const long = `${SPEED} > 50 and ${SPEED} < 120 and ${SPEED} != 77 and ${SPEED} != 78 and ${SPEED} != 79`;
    await page.locator('#search').fill(long); await page.keyboard.press('End'); await harness.settle(300);
    assert.ok(await page.locator('#search').evaluate((input) => input.scrollLeft > 0), 'the long condition scrolls');
    for (const gap of await misalignment(page, '#search')) assert.ok(gap < 1, `scrolled coloured text off by ${gap}px`);
    await page.locator('#search').fill(`${SPEED} > 50`); await harness.settle(300);
    await page.locator('#search').fill('[Body].[Door] == 1'); await harness.settle(600);
    assert.equal(await page.locator('#filter-error').innerText(), '[Body].[Door]: not in this log');
    assert.equal(await page.locator('#search').getAttribute('aria-invalid'), 'true');
    // Back to keywords: the same box searches text again.
    await page.locator('#search').fill(''); await page.locator('#search-condition').click(); await harness.settle(400);
    assert.equal(await page.locator('#search-regex').isDisabled(), false);
    assert.deepEqual(screen.errors, []);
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
    await page.locator('.condition-run').click();
    await until(async () => await page.locator('.condition-results tbody tr').count() > 0, 'results');
    assert.match(await page.locator('.condition-status').innerText(), /^\d+ results \(/);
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
    await page.locator('#condition-end').fill(`${SPEED} < -1000`); await harness.settle(300); await page.locator('.condition-run').click();
    await until(async () => /^0 results/.test(await page.locator('.condition-status').innerText()), 'no results');
    await page.locator('#condition-start').fill('[Nope] > 1'); await harness.settle(400);
    assert.equal(await page.locator('.condition-start-error').innerText(), '[Nope]: not in this log'); assert.equal(await page.locator('.condition-run').isDisabled(), true);
    await page.locator('.condition-close').click(); assert.equal(await page.locator('#visualize-condition').isVisible(), false);
    assert.deepEqual(screen.errors, []);
  } finally { host.answer = undefined; await harness.close(); }
});

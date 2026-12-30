// The bytes that changed since the frame before of the same CAN ID, channel and direction: marked in the RAW Log and the
// Trace where raw bytes are shown, the same whatever the filter hides, under the find bar's marks and with the text as it was.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { Page } from 'playwright';
import { start } from './check';
import { openView, until } from './prepare';

const LOG = 'basic/sigmixa-basic.asc';
const FIRST = '00 00 00 00 AA 55 00 00'; const SECOND = '01 00 01 00 AA 55 01 00';
/** Content text and its marked parts, of the rows of one CAN ID shown. */
const rowsOf = (page: Page, canId: string) => page.locator('#grid .row[data-loaded]').evaluateAll((rows, id) => rows
  .filter((row) => row.querySelector('[data-column-index="2"]')?.textContent === id)
  .map((row) => { const line = row.querySelector('.content-line')!; return { text: line.textContent, marked: [...line.querySelectorAll('.changed-bytes')].map((item) => item.textContent) }; }), canId);
const showRaw = async (page: Page) => { await page.locator('#content-mode [data-content-mode="raw"]').click(); await until(async () => (await rowsOf(page, '123')).length > 1, 'rows of 123'); };

test('the RAW Log marks changed bytes, the same with a filter, and only where raw bytes are shown', async () => {
  const harness = await start();
  try {
    const screen = await harness.openLog(LOG); const page = screen.page; page.setDefaultTimeout(5000);
    await openView(harness, page, 'raw-view'); await showRaw(page);
    const all = await rowsOf(page, '123');
    assert.deepEqual(all[0], { text: FIRST, marked: [] }, 'the first frame has no marks');
    assert.deepEqual(all[1], { text: SECOND, marked: ['01', '01', '01'] });
    assert.deepEqual(all[2], { text: '02 00 01 00 AA 55 02 00', marked: ['02', '02'] });
    const mark = page.locator('#grid .changed-bytes').first();
    assert.notEqual(await mark.evaluate((item) => getComputedStyle(item).backgroundColor), 'rgba(0, 0, 0, 0)');
    fs.mkdirSync('work/changed-bytes-ui', { recursive: true }); await page.screenshot({ path: 'work/changed-bytes-ui/raw.png' });
    // Rows from the second frame on: the frame compared with is hidden, the marks stay.
    await page.locator('#search').fill('id == 0x123 and time >= 0.04');
    await until(async () => (await rowsOf(page, '123'))[0]?.text === SECOND, 'the filtered rows');
    assert.deepEqual((await rowsOf(page, '123'))[0].marked, ['01', '01', '01']);
    await page.locator('#search').fill('');
    await until(async () => (await rowsOf(page, '3C0')).some((row) => row.marked.length > 0), 'marks of a defined frame');
    await page.locator('#content-mode [data-content-mode="decoded"]').click();
    await until(async () => (await rowsOf(page, '3C0')).every((row) => row.marked.length === 0), 'decoded values without marks');
    assert.ok((await rowsOf(page, '3C0')).length > 1);
    assert.deepEqual((await rowsOf(page, '123'))[1].marked, ['01', '01', '01'], 'a frame without a definition still shows its bytes');
    assert.deepEqual(screen.errors, []);
  } finally { await harness.close(); }
});

test('the find mark is one piece above the changed bytes, and copying a row gives its text', async () => {
  const harness = await start();
  try {
    const screen = await harness.openLog(LOG); const page = screen.page; page.setDefaultTimeout(5000);
    await openView(harness, page, 'raw-view'); await showRaw(page);
    await page.locator('#raw-find-open').click(); await page.locator('#raw-find-host .find-input').fill('01 00 01');
    const hit = page.locator('#grid .row.find-match mark.find-hit').first(); await hit.waitFor();
    assert.equal(await hit.textContent(), '01 00 01');
    assert.deepEqual(await hit.evaluate((item) => [getComputedStyle(item).backgroundColor !== 'rgba(0, 0, 0, 0)', getComputedStyle(item.querySelector('.changed-bytes')!).backgroundColor]), [true, 'rgba(0, 0, 0, 0)']);
    assert.equal((await rowsOf(page, '123'))[1].text, SECOND, 'the text is as it was');
    await page.screenshot({ path: 'work/changed-bytes-ui/find.png' });
    await page.locator('#raw-find-host .find-input').press('Escape');
    const row = page.locator('#grid .row[data-loaded]').filter({ hasText: SECOND }).first(); await row.click();
    const copied = await page.evaluate(() => { const data = new DataTransfer(); document.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true })); return data.getData('text/plain'); });
    assert.ok(copied.split('\n').some((line) => line.trimEnd().endsWith(SECOND)), copied);
    assert.deepEqual(screen.errors, []);
  } finally { await harness.close(); }
});

test('the Trace marks the bytes that differ from the frame before the one shown', async () => {
  const harness = await start();
  try {
    const screen = await harness.openLog(LOG); const page = screen.page; page.setDefaultTimeout(5000);
    await openView(harness, page, 'visualize-view');
    const trace = page.locator('.last-values'); if (!await trace.locator('.trace-seek').isVisible()) await trace.locator('.trace-toggle').click();
    await trace.locator('.trace-seek').evaluate((input) => { (input as HTMLInputElement).value = '300000'; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); });
    await trace.locator('tbody tr').first().waitFor();
    await trace.locator('th[data-column-id="content"]').click({ button: 'right' }); await page.getByText(/Show all rows as RAW|全行をRAWで表示/).click();
    const content = trace.locator('tbody tr[data-trace-key*="s:291:"] td.trace-values');
    await until(async () => /^[0-9A-F]{2}( [0-9A-F]{2}){7}$/.test(await content.textContent() ?? ''), 'the raw bytes');
    // What the RAW Log's file says of the frame shown and the one before it.
    const shown = (await content.textContent())!; const payloads = fs.readFileSync(harness.file(LOG), 'utf8').split('\n').map((line) => /^\s*[\d.]+ 1\s+123\s+Rx\s+d 8 (.*)$/.exec(line)?.[1].trim()).filter((text): text is string => Boolean(text));
    const candidates = payloads.flatMap((text, at) => text === shown ? [at ? text.split(' ').filter((byte, index) => byte !== payloads[at - 1].split(' ')[index]).join(' ') : ''] : []);
    const marked = (await content.locator('.changed-bytes').allTextContents()).join(' ');
    assert.ok(candidates.includes(marked), `${shown}: marked "${marked}", expected one of ${JSON.stringify(candidates)}`);
    await page.screenshot({ path: 'work/changed-bytes-ui/trace.png' });
    assert.deepEqual(screen.errors, []);
  } finally { await harness.close(); }
});

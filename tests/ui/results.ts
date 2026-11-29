/**
 * What a view keeps must agree with its filters, whatever was pressed before. Run on every screen before the explorer
 * presses through it, for each view (tab) that says how many rows it keeps:
 * - every filter field: a value nothing can match keeps no rows (or is refused with an error), a time beyond either end
 *   of the log keeps every row or none, and clearing the fields gives every row back;
 * - a value keeps the same rows whether it is typed into an empty field or over the value before (nothing of an earlier
 *   value stays behind);
 * - every choice of a column heading's menu (time format, columns, sort) changes how rows are shown, never how many: also
 *   while a filter is on, and after that filter is applied again in the new format.
 * The checks know no view by name: a filter field is a text or number field labelled as a filter, keyword or condition;
 * the count is where a view says how many rows it keeps.
 */
import type { Page } from 'playwright';
import type { Harness, Screen } from './harness';

/** Where a view says how many rows it keeps (RAW Log, Table); the first number in it is the count. */
const COUNT = '#result-status, .table-status, [data-result-count]';
/** A field that filters rows, told by its label. */
const FILTER = /filter|condition|keyword|show rows|絞り込み|条件|キーワード/i;
/** Where a view says why it does not use what was typed. */
const ERROR = '#filter-error, .condition-error, [role=alert]';
/** A count still growing or not there yet. */
const BUSY = /…|loading|analyzing|importing|読み込み中|解析中|読込中/i;

interface Value { readonly text: string; readonly nothing?: boolean }
/** Typed into a text field. Read as a keyword they match nothing; read as a condition the `nothing` ones are contradictions. */
const TEXT_VALUES: readonly Value[] = [
  { text: 'zqxj-no-such-row', nothing: true },
  { text: 'time < 0', nothing: true },
  { text: 'time > 1' },
  // Typed over "time > 1": nothing of the condition before may stay.
  { text: 'ch == 1 or ch == 2' },
  { text: 'ch == 1 and ch == 2', nothing: true },
  { text: 'dir == Rx and dir == Tx', nothing: true },
];
/** Typed into a number (time) field: beyond either end of the log, then one second in. */
const BEYOND = ['1e12', '-1e12'];
const NUMBER_VALUES: readonly Value[] = [...BEYOND.map((text) => ({ text })), { text: '1' }];

/** What a view keeps: a count, the value refused with an error, or nothing said. */
type Kept = number | 'refused' | undefined;
interface Field { readonly selector: string; readonly label: string; readonly numeric: boolean }

export async function checkResults(harness: Harness, screen: Screen): Promise<string[]> {
  const page = screen.page; const failures: string[] = [];
  const tabs = await page.locator('nav.tabs [data-view]').evaluateAll((elements) => elements.map((element) => ({ view: (element as HTMLElement).dataset.view!, label: (element.textContent ?? '').trim() }))).catch(() => []);
  for (const tab of tabs.length ? tabs : [{ view: '', label: 'the screen' }]) {
    if (page.isClosed()) break;
    if (tab.view) { await page.locator(`nav.tabs [data-view="${tab.view}"]`).first().click({ timeout: 2000 }).catch(() => undefined); await harness.settle(400); }
    const scope = tab.view ? `#${tab.view}` : 'body';
    const all = await kept(harness, page, scope, []);
    if (typeof all !== 'number') continue; // This view does not say how many rows it keeps.
    const fields = await page.evaluate(findFields, { scope, filter: FILTER.source }) as Field[];
    const fail = (text: string) => failures.push(`${tab.label}: ${text}`);
    const clearAll = async (after: string) => {
      for (const field of fields) await enter(page, field, '');
      const now = await kept(harness, page, scope, fields);
      if (now !== all) fail(`clearing the filters after ${after} keeps ${String(now)} rows, not all ${all}`);
    };
    let partial: { field: Field; text: string; count: number } | undefined;
    for (const field of fields) {
      const values = field.numeric ? NUMBER_VALUES : TEXT_VALUES;
      // Each value typed into the cleared field.
      const fresh = new Map<string, Kept>();
      for (const value of values) {
        await enter(page, field, value.text);
        const now = await kept(harness, page, scope, fields); fresh.set(value.text, now);
        const name = `${field.label} "${value.text}"`;
        if (now === undefined) fail(`${name} leaves no count and no error`);
        else if (typeof now === 'number' && now > all) fail(`${name} keeps ${now} rows, more than all ${all}`);
        else if (value.nothing && typeof now === 'number' && now > 0) fail(`${name} matches nothing, yet keeps ${now} rows`);
        if (typeof now === 'number' && now > 0 && now < all && !partial) partial = { field, text: value.text, count: now };
        await clearAll(name);
      }
      if (field.numeric) {
        const ends = BEYOND.map((text) => fresh.get(text));
        if (!ends.some((now) => now === 0 || now === 'refused') || !ends.some((now) => now === all)) fail(`${field.label}: a time beyond either end of the log keeps ${ends.map(String).join(' and ')} rows, not none and all ${all}`);
      }
      // The same values typed one over the other: each keeps what it keeps when typed alone.
      for (const [index, value] of values.entries()) {
        await enter(page, field, value.text);
        const now = await kept(harness, page, scope, fields);
        if (index && now !== fresh.get(value.text)) fail(`${field.label} "${value.text}" typed over "${values[index - 1].text}" keeps ${String(now)} rows, but ${String(fresh.get(value.text))} when typed alone`);
      }
      await clearAll(`${field.label}`);
    }
    // Every choice of every column heading's menu, with a filter on that keeps some rows but not all.
    if (partial) await enter(page, partial.field, partial.text);
    const expected = partial ? partial.count : all;
    const filterText = partial ? ` with ${partial.field.label} "${partial.text}"` : '';
    const headings = await page.evaluate(findHeadings, scope) as string[];
    const menus = new Set<string>();
    for (const heading of headings) {
      const items = await openMenu(harness, page, heading);
      await page.keyboard.press('Escape').catch(() => undefined);
      if (!items.length || menus.has(items.join('\n'))) continue; menus.add(items.join('\n'));
      for (const item of items) {
        // Chosen, then chosen again (a column shown or hidden goes back as it was).
        for (const round of ['chosen', 'chosen again']) {
          if (!(await openMenu(harness, page, heading)).includes(item)) { await page.keyboard.press('Escape').catch(() => undefined); break; }
          await page.locator('[role=menu] [role=menuitemcheckbox]').filter({ hasText: item }).first().click({ timeout: 2000 }).catch(() => undefined);
          let now = await kept(harness, page, scope, fields);
          if (now !== expected) fail(`"${item}" ${round}${filterText} keeps ${String(now)} rows, not ${expected}`);
          // The filter applied again as the field shows it now, as when the user edits it after switching.
          if (partial) {
            await page.locator(partial.field.selector).first().evaluate((element) => { element.dispatchEvent(new Event('input', { bubbles: true })); element.dispatchEvent(new Event('change', { bubbles: true })); }).catch(() => undefined);
            now = await kept(harness, page, scope, fields);
            if (now !== expected) fail(`"${item}" ${round}, then ${partial.field.label} applied again, keeps ${String(now)} rows, not ${expected}`);
          }
        }
      }
    }
    if (partial) await clearAll(`the heading menus`);
  }
  if (tabs.length) { await page.locator(`nav.tabs [data-view="${tabs[0].view}"]`).first().click({ timeout: 2000 }).catch(() => undefined); await harness.settle(200); }
  return failures;
}

/** Types a value as the user does, then leaves the field. */
async function enter(page: Page, field: Field, text: string): Promise<void> {
  const locator = page.locator(field.selector).first();
  await locator.fill(text, { timeout: 2000 }).catch(() => undefined);
  await locator.evaluate((element) => { element.dispatchEvent(new Event('change', { bubbles: true })); (element as HTMLElement).blur(); }).catch(() => undefined);
}

/** The count once it has settled; 'refused' when the view shows why it does not use what was typed. */
async function kept(harness: Harness, page: Page, scope: string, fields: readonly Field[]): Promise<Kept> {
  await harness.settle(250);
  let last: string | undefined; const started = Date.now();
  for (;;) {
    const text = await page.evaluate(({ scope, count }) => {
      const visible = (element: Element) => { const rect = element.getBoundingClientRect(); return rect.width > 0 && rect.height > 0 && !element.closest('[hidden]'); };
      const element = [...document.querySelectorAll(`${scope} :is(${count})`)].find(visible);
      return element ? (element.textContent ?? '').trim() : undefined;
    }, { scope, count: COUNT }).catch(() => undefined);
    const settled = text !== undefined && !BUSY.test(text) && text === last;
    if (settled || Date.now() - started > 15000) {
      const refused = await page.evaluate(({ scope, error, selectors }) => {
        const visible = (element: Element) => { const rect = element.getBoundingClientRect(); return rect.width > 0 && rect.height > 0 && !element.closest('[hidden]'); };
        return [...document.querySelectorAll(`${scope} :is(${error})`)].some((element) => visible(element) && (element.textContent ?? '').trim() !== '')
          || selectors.some((selector) => document.querySelector(selector)?.getAttribute('aria-invalid') === 'true');
      }, { scope, error: ERROR, selectors: fields.map((field) => field.selector) }).catch(() => false);
      if (refused) return 'refused';
      const number = /\d[\d,.\s]*/.exec(text ?? '')?.[0];
      return number === undefined ? undefined : Number(number.replace(/[,\s]/g, ''));
    }
    last = text;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/** Opens a heading's right-click menu and lists its choices (items with a check mark). */
async function openMenu(harness: Harness, page: Page, heading: string): Promise<string[]> {
  await page.locator(heading).first().click({ button: 'right', timeout: 2000 }).catch(() => undefined);
  await harness.settle(60);
  return page.evaluate(() => {
    const menu = [...document.querySelectorAll('[role=menu]')].find((element) => element.getBoundingClientRect().width > 0);
    return menu ? [...menu.querySelectorAll('[role=menuitemcheckbox]')].filter((item) => !(item as HTMLButtonElement).disabled && item.getAttribute('aria-disabled') !== 'true').map((item) => (item.textContent ?? '').replace(/\s+/g, ' ').trim()) : [];
  }).catch(() => []);
}

/** The filter fields shown in a view. */
function findFields({ scope, filter }: { scope: string; filter: string }): Field[] {
  const selectorOf = (element: Element): string => { const parts: string[] = []; let node: Element | null = element; while (node && node !== document.documentElement) { const parent: Element | null = node.parentElement; if (!parent) break; parts.unshift(`${node.tagName.toLowerCase()}:nth-child(${[...parent.children].indexOf(node) + 1})`); node = parent; } return `html > ${parts.join(' > ')}`; };
  const visible = (element: Element) => { const rect = element.getBoundingClientRect(); return rect.width > 1 && rect.height > 1 && !element.closest('[hidden], [role=menu], [role=dialog], dialog'); };
  return [...document.querySelectorAll<HTMLInputElement>(`${scope} input`)].filter((input) => ['search', 'text', 'number', ''].includes(input.getAttribute('type') ?? '') && !input.readOnly && !input.disabled && visible(input)
    && new RegExp(filter, 'i').test(`${input.getAttribute('aria-label') ?? ''} ${input.placeholder}`)).map((input) => ({ selector: selectorOf(input), label: input.getAttribute('aria-label') || input.placeholder, numeric: input.type === 'number' || input.inputMode === 'decimal' }));
}

/** The column headings of the tables shown in a view. */
function findHeadings(scope: string): string[] {
  const selectorOf = (element: Element): string => { const parts: string[] = []; let node: Element | null = element; while (node && node !== document.documentElement) { const parent: Element | null = node.parentElement; if (!parent) break; parts.unshift(`${node.tagName.toLowerCase()}:nth-child(${[...parent.children].indexOf(node) + 1})`); node = parent; } return `html > ${parts.join(' > ')}`; };
  const visible = (element: Element) => { const rect = element.getBoundingClientRect(); return rect.width > 1 && rect.height > 1 && !element.closest('[hidden]'); };
  return [...document.querySelectorAll(`${scope} :is([role=columnheader], [role=table] > [role=row]:first-child > *)`)].filter((element) => visible(element) && (element.textContent ?? '').trim()).map(selectorOf);
}

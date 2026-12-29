// Preconditions a screen test sets up itself before it acts, so it passes alone and in any order: which view is open,
// which Signals a list has checked (a log opens with its group's shared choices), and a condition typed into a box.
// A test calls these instead of assuming how the screen happens to start.
import * as fs from 'node:fs';
import type { Locator, Page } from 'playwright';
import type { Harness, Screen } from './harness';
import { host, Uri, type Question } from './vscodeHost';
import { parseProjectJson } from '../../src/core/project/schema';
import type { SigMixaProject } from '../../src/core/project/schema';

/** Waits until `check` is true (it may look at the page). */
export async function until(check: () => Promise<boolean>, what: string, milliseconds = 20_000): Promise<void> {
  for (const started = Date.now(); Date.now() - started < milliseconds; await new Promise((resolve) => setTimeout(resolve, 100))) if (await check()) return;
  throw new Error(`Timed out waiting for ${what}`);
}

export type LogView = 'raw-view' | 'table-view' | 'visualize-view';

/** Opens a view of the log (RAW Log, Table or Visualize) and waits until it is shown and has taken the log. */
export async function openView(harness: Harness, page: Page, view: LogView): Promise<void> {
  await page.locator(`[data-view="${view}"]`).first().click();
  await until(() => page.locator(`#${view}`).isVisible(), `the ${view} shown`);
  await harness.settle(400);
}

/** The Signal itself in a list, not one whose name only contains it ("Speed" in "Vehicle Speed"); a unit may follow in brackets. */
function signalRow(selector: Locator, name: string): Locator {
  const exact = new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( \\(.*\\))?$`);
  return selector.locator('.selector-signal').filter({ hasText: exact }).first();
}

/** Checks or unchecks one Signal in a Signal list. Its groups start collapsed, so the list's own search shows the Signal first. */
export async function setSignal(selector: Locator, name: string, checked = true): Promise<void> {
  const filter = selector.locator('input[type="search"]').first();
  await filter.fill(name);
  await signalRow(selector, name).locator('input').setChecked(checked);
  await filter.fill('');
}

/** Leaves exactly these Signals checked in a Signal list, whatever the log's group had checked before. */
export async function chooseSignals(selector: Locator, names: readonly string[]): Promise<void> {
  const all = selector.locator('.selector-all input').first();
  await all.check(); await all.uncheck();
  for (const name of names) await setSignal(selector, name);
}

/** Types a condition into a box as a user does (clicked, then typed) and waits until the box holds it. */
export async function typeCondition(box: Locator, text: string): Promise<void> {
  await box.click();
  await box.fill(text);
  await until(async () => await box.inputValue() === text, `the box holding ${text}`);
}

/** The workspace's project as saved (.sigmixa/project.json). */
export function savedProject(harness: Harness): SigMixaProject {
  return parseProjectJson(fs.readFileSync(harness.file('.sigmixa/project.json'), 'utf8'));
}

/** Answers the network question of Import DBC with the first network, where the sample's own Frames are. */
export function firstNetwork(question: Question): unknown {
  return question.kind === 'quickPick' ? question.items?.find((item) => (item as { network?: { id?: string } }).network?.id === 'network-1') : undefined;
}

/** Imports a DBC written into the workspace, as Import DBC does with the file chosen in its dialog. */
export async function importDbcText(harness: Harness, name: string, lines: readonly string[]): Promise<void> {
  const file = harness.file(name);
  fs.writeFileSync(file, lines.join('\n') + '\n');
  const before = host.answer;
  host.answer = (question) => question.kind === 'openDialog' ? [Uri.file(file)] : before?.(question) ?? firstNetwork(question);
  try { await harness.execute('sigmixa.importDbc'); } finally { host.answer = before; }
}

/** Opens Common Definitions (a panel of its own, or the one open) and waits until its page shows its cards. */
export async function openCommonDefinitions(harness: Harness): Promise<Screen> {
  await harness.execute('sigmixa.openCommonDefinitions');
  const screen = await harness.waitFor(() => harness.screens.find((item) => item.panel?.viewType === 'sigmixa.commonDefinitions' && !item.panel.disposed && !item.page.isClosed()), 'Common Definitions');
  await screen.page.getByRole('heading', { name: 'VALUE TABLES', exact: true }).waitFor();
  return screen;
}

/** Pastes text into a control as a copy from a spreadsheet arrives (tabs between cells, a line per row). */
export async function pasteText(control: Locator, text: string): Promise<void> {
  await control.evaluate((element, value) => {
    const data = new DataTransfer(); data.setData('text/plain', value);
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
}

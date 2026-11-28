// Drives the real RAW log webview against the real RawLogDocument for the E2E sample: the E2E filter and marks of the
// RAW log, the red lines and E2E button of Frame Timing, and the Trace's E2E column. Run by scripts/check-e2e-views.mjs.
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { RawLogDocument } from '../../src/extension/editors/rawLogDocument';
import { PluginRegistry } from '../../src/core/plugin/pluginHost';
import { emptyProject, migrateProject } from '../../src/core/project/schema';
import type { ToExtensionMessage } from '../../src/extension/editors/rawLogProtocol';

export async function run(playwrightPath: string, webviewScript: string, codiconCss: string): Promise<void> {
  const assert = (value: unknown, message: string) => { if (!value) throw new Error(message); };
  const { chromium } = await import(playwrightPath);
  const folder = path.resolve('sample/e2e-check'); const file = path.join(folder, 'e2e.asc');
  (vscode.workspace as any).workspaceFolders = [{ uri: vscode.Uri.file(path.resolve('sample')) }];
  const stored = migrateProject(JSON.parse(fs.readFileSync(path.join(folder, '.sigmixa/project.json'), 'utf8')));
  const project = { ...emptyProject(), frames: stored.frames };
  const doc = new RawLogDocument(vscode.Uri.file(file), file, project, 1, new PluginRegistry());
  await doc.whenReady(); await doc.e2eReady();
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 2 });
    const errors: string[] = []; page.on('pageerror', (error: Error) => errors.push(error.message));
    const send = (message: unknown) => page.evaluate((data: unknown) => window.dispatchEvent(new MessageEvent('message', { data })), message);
    await page.exposeFunction('hostReceive', async (message: ToExtensionMessage) => {
      if (message.type === 'ready') { await send({ type: 'init', fileName: 'e2e.asc', parsing: false, frames: doc.store.size, diagnostics: 0, channels: doc.channelValues, viewState: stored.viewStates?.['group-view'], timeReference: doc.timeReference }); await send({ type: 'parseComplete', cancelled: false, frames: doc.store.size, diagnostics: 0, channels: doc.channelValues }); }
      else if (message.type === 'pageRequest') await send({ type: 'page', requestId: message.requestId, ...doc.query({ offset: message.offset, limit: message.limit, filter: message.filter }, project, 1) });
      else if (message.type === 'lastFramesRequest') await send({ type: 'lastFrames', requestId: message.requestId, timestamp: message.timestamp, values: await doc.lastFrames(message.timestamp) });
      else if (message.type === 'timelineRangeRequest') await send({ type: 'timelineRange', requestId: message.requestId, range: doc.timelineRange });
      else if (message.type === 'frameTimingRequest') { const result = doc.frameTiming(message.range, message.bins, message.maxTimes); await send({ type: 'frameTiming', requestId: message.requestId, fullRange: result.range, rows: result.rows }); }
      else if (message.type === 'signalCatalogRequest') await send({ type: 'signalCatalog', requestId: message.requestId, definitions: doc.signalCatalog(), groups: [], measuredIds: [] });
      else if (message.type === 'signalSeriesRequest') { const result = doc.signalSeries(message.selectedIds, message.range, message.maxPoints, message.joined === true); await send({ type: 'signalSeries', requestId: message.requestId, fullRange: result.range, series: result.series.map((series) => ({ ...series, events: series.events ?? [] })) }); }
    });
    await page.setContent(`<!doctype html><html lang="ja"><head><style>${codiconCss}:root{--vscode-foreground:#cccccc;--vscode-editor-background:#1e1e1e;--vscode-font-family:-apple-system,"Hiragino Sans",Arial,sans-serif;--vscode-editor-font-family:Menlo,monospace;--vscode-input-background:#313131;--vscode-panel-border:#3c3c3c;--vscode-descriptionForeground:#9d9d9d;--vscode-errorForeground:#f85149;--vscode-focusBorder:#0078d4;--vscode-charts-blue:#3794ff;--vscode-charts-green:#89d185;--vscode-charts-orange:#d18616;--vscode-charts-purple:#b180d7;--vscode-charts-yellow:#cca700;--vscode-list-hoverBackground:#2a2d2e;--vscode-badge-background:#616161;--vscode-button-secondaryBackground:#313131}body{margin:0;background:#1e1e1e}</style></head><body><main id="app"></main></body></html>`);
    // A page set from text is not a secure context, where webviews are: crypto.randomUUID is given here.
    await page.evaluate(() => { if (!crypto.randomUUID) (crypto as any).randomUUID = () => `${Date.now()}-${Math.random().toString(16).slice(2)}`; });
    await page.evaluate(() => { (window as any).acquireVsCodeApi = () => ({ getState: () => ({}), setState: () => {}, postMessage: (message: unknown) => (window as any).hostReceive(message) }); });
    await page.addScriptTag({ content: webviewScript });
    const shot = (name: string) => page.screenshot({ path: `work/ui-check/${name}.png` });
    // Raw Log: choose "E2E errors"; six rows, each with a red E2E mark whose hover tells why.
    await page.click('button.tab[data-view="raw-view"]');
    await page.selectOption('#decoded', 'e2e');
    await page.waitForFunction(() => document.querySelectorAll('#grid .row[data-loaded] .e2e-mark').length === 6, undefined, { timeout: 10_000 });
    const titles: string[] = await page.$$eval('#grid .row[data-loaded] .e2e-mark', (marks: Element[]) => marks.map((mark) => (mark as HTMLElement).title));
    assert(titles[0].startsWith('CRC不一致: 0x'), `CRC hover: ${titles[0]}`);
    assert(titles.filter((title) => /^カウンタ重複: \d+$/.test(title)).length === 2, `repeat hover: ${titles.join(' | ')}`);
    assert(titles.some((title) => /^カウンタ飛び: \d+ → \d+（2件欠落）$/.test(title)), `jump hover: ${titles.join(' | ')}`);
    await shot('e2e-raw-log');
    // Visualize: Frame Timing shows "E2Eエラー 6件"; pressing it selects the first error.
    await page.click('button.tab[data-view="visualize-view"]');
    const button = page.locator('button.frame-timing-e2e'); await button.waitFor({ timeout: 10_000 }).catch(async (error: Error) => { await shot('e2e-visualize-failed'); console.log(errors); throw error; });
    assert((await button.textContent()) === 'E2Eエラー 6件', `button: ${await button.textContent()}`);
    await button.click();
    await page.waitForTimeout(300);
    await shot('e2e-visualize');
    // Trace: the E2E column counts the failed frames up to the time position.
    const head = await page.$$eval('.trace-data th', (cells: Element[]) => cells.map((cell) => cell.textContent?.trim()));
    assert(head.some((text) => text?.startsWith('E2E')), `Trace headers: ${head.join(', ')}`);
    assert(!errors.length, errors.join('\n'));
    console.log('E2E views check passed.');
  } finally { await browser.close(); doc.dispose(); }
}

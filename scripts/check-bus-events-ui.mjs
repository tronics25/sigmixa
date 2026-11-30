// Bus events from the file to the screen: the sample log's error frames and error states are listed under the RAW log,
// a click on one shows its RAW log row among the frames, the RAW filter lists bus events only, and the Visualize graph
// marks them on its time axis. The log is read by the extension's own RawLogDocument; the webview's requests are answered
// by it as the RAW log editor answers them (rawLogEditor.ts).
// Run: node scripts/check-bus-events-ui.mjs [playwright module path] [browser channel]
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const opener = `
import * as vscode from 'vscode';
import { RawLogDocument } from '../../src/extension/editors/rawLogDocument';
import { PluginRegistry } from '../../src/core/plugin/pluginHost';
import { parseProjectJson } from '../../src/core/project/schema';
import { signalCatalogGroups } from '../../src/extension/editors/signalCatalogGroups';
import * as fs from 'fs';
export async function open(file, projectFile, viewState) {
  const project = parseProjectJson(fs.readFileSync(projectFile, 'utf8'));
  const document = new RawLogDocument(vscode.Uri.file(file), file, project, 1, new PluginRegistry());
  await document.whenReady();
  const answer = (message) => {
    if (message.type === 'ready') return [
      { type: 'init', fileName: document.fileName, parsing: false, frames: document.store.size, diagnostics: document.diagnosticCount, channels: document.channelValues, viewState: viewState?.(document) },
      { type: 'sourceDiagnostics', groups: document.sourceDiagnosticGroups, total: document.diagnosticCount },
      { type: 'busEvents', ...document.busEventList() },
    ];
    if (message.type === 'pageRequest') return [{ type: 'page', requestId: message.requestId, ...document.query({ offset: message.offset, limit: message.limit, filter: message.filter }, project, 1) }];
    if (message.type === 'busEventsRequest') return [{ type: 'busEvents', ...document.busEventList() }];
    if (message.type === 'busEventRowRequest') { const row = document.busEventRow(message.index, message.filter, project, 1); return [{ type: 'busEventRow', requestId: message.requestId, ...(row === undefined ? {} : { row }) }]; }
    if (message.type === 'signalCatalogRequest') { const definitions = document.signalCatalog(); return [{ type: 'signalCatalog', requestId: message.requestId, definitions, groups: signalCatalogGroups(definitions, project, true), measuredIds: document.measuredSignalIds() }]; }
    if (message.type === 'signalSeriesRequest') { const result = document.signalSeries(message.selectedIds, message.range, message.maxPoints, message.joined === true); return [{ type: 'signalSeries', requestId: message.requestId, fullRange: result.range, series: result.series.map((series) => ({ ...series, events: series.events ?? [] })) }]; }
    if (message.type === 'measuredSignalsRequest') return [{ type: 'measuredSignals', requestId: message.requestId, samples: document.measuredSignals(message.selectedIds, message.timestamp) }];
    if (message.type === 'timelineRangeRequest') return [{ type: 'timelineRange', requestId: message.requestId, range: document.timelineRange }];
    return [];
  };
  return { answer, close: () => document.dispose() };
}`;
const work = path.resolve('work/bus-events-ui'); fs.mkdirSync(work, { recursive: true });
fs.writeFileSync(path.join(work, 'opener.ts'), opener);
await build({ entryPoints: [path.join(work, 'opener.ts')], outfile: path.join(work, 'opener.cjs'), bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent', alias: { vscode: path.resolve('tests/support/vscode.js') } });
const { open } = await import(pathToFileURL(path.join(work, 'opener.cjs')).href);

const playwright = await import(process.argv[2] ? pathToFileURL(process.argv[2]).href : 'playwright'); const chromium = playwright.chromium ?? playwright.default.chromium;
const browser = await chromium.launch({ headless: true, channel: process.argv[3] || undefined });
const bundle = await build({ entryPoints: ['src/webview/raw/rawLog.ts'], bundle: true, write: false, platform: 'browser', format: 'iife' });

const sampleProject = path.resolve('sample/.sigmixa/project.json');
async function show(file, viewState) {
  const log = await open(file, sampleProject, viewState);
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } }); const errors = []; page.on('pageerror', (error) => errors.push(error.message));
  await page.setContent('<html lang="ja"><body><div id="app"></div></body></html>');
  await page.evaluate(() => { if (!crypto.randomUUID) crypto.randomUUID = () => String(Math.random()); window.messages = []; window.acquireVsCodeApi = () => ({ getState: () => ({}), setState: () => {}, postMessage: (message) => window.messages.push(message) }); });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  // The extension's side: answer what the webview asks, until it stops asking.
  let running = true; const sent = [];
  const pump = (async () => {
    for (const data of log.answer({ type: 'ready' })) await page.evaluate((data) => window.dispatchEvent(new MessageEvent('message', { data })), data);
    while (running) {
      const messages = await page.evaluate(() => window.messages.splice(0)).catch(() => []);
      sent.push(...messages);
      for (const message of messages) for (const data of log.answer(message)) await page.evaluate((data) => window.dispatchEvent(new MessageEvent('message', { data })), data).catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
  })();
  const close = async () => { running = false; await pump; await page.close(); log.close(); assert.deepEqual(errors, []); };
  return { page, close, sent };
}

const shots = path.resolve('work/bus-events-ui');
try {
  const { page, close } = await show(path.resolve('sample/bus-errors/bus-errors.asc'));
  // The list under the RAW log, and the count next to the diagnostics.
  await page.waitForFunction(() => document.querySelectorAll('#bus-event-list tr').length > 0);
  assert.equal(await page.locator('#bus-events summary').textContent(), 'バスイベント (23)');
  assert.match(await page.locator('#status').textContent(), /23 件のバスイベント · 0 件の診断/);
  assert.equal(await page.locator('#result-status').textContent(), '597 フレーム');
  const busOff = page.locator('#bus-event-list tr', { hasText: 'Bus Off' });
  assert.match(await busOff.textContent(), /Bus Off/);
  assert.equal(await busOff.locator('td').nth(2).getAttribute('class'), 'bus-error');
  // Click: the RAW log scrolls to the event's row and selects it; the frame before it is a frame.
  await busOff.click();
  await page.waitForFunction(() => document.querySelector('.row.selected')?.textContent?.includes('Bus Off'));
  const selected = page.locator('.row.selected');
  assert.match(await selected.getAttribute('class'), /bus-error/);
  const index = Number(await selected.getAttribute('data-row-index'));
  assert.match(await page.locator(`.row[data-row-index="${index - 1}"]`).textContent(), /Error Frame|7E0|300|3C0/);
  await page.screenshot({ path: path.join(shots, 'raw-bus-off.png') });
  // The RAW filter: bus events only.
  await page.selectOption('#decoded', 'bus');
  await page.waitForFunction(() => document.querySelector('#result-status')?.textContent === '23 / 23 件のバスイベント');
  const names = await page.locator('.row[data-loaded] .cell[data-column-index="3"]').allTextContents();
  assert.ok(names.length >= 10 && names.every((name) => /Error Frame|Error Warning|Error Passive|Bus Off|Error Active/.test(name)), names.join(','));
  assert.match(await page.locator('#active-filters').textContent(), /バスイベント/);
  // A filter that hides the event: clicking it in the list clears the filters and shows it.
  await page.selectOption('#decoded', 'true');
  await page.waitForTimeout(400);
  await page.locator('#bus-event-list tr', { hasText: 'Error Active' }).click();
  await page.waitForFunction(() => document.querySelector('.row.selected')?.textContent?.includes('Error Active'), undefined, { timeout: 5000 });
  assert.equal(await page.locator('#decoded').inputValue(), '');
  await close();

  // Visualize: a graph of the wheel speed marks each bus event with a line; pointing at one tells what it is, and a click
  // there moves the Trace to its time.
  const visualize = await show(path.resolve('sample/bus-errors/bus-errors.asc'), (document) => {
    const speed = document.signalCatalog().find((definition) => /Front Left Wheel Speed/.test(definition.name));
    return { activeTab: 'visualize-view', visualizeViews: [{ id: 'graph', kind: 'graph', name: 'Graph', settings: { chartSelectedIds: [speed.id] } }], visualizeSelectedViewId: 'graph' };
  });
  await visualize.page.waitForTimeout(800);
  // The graph's canvas: the largest one shown.
  const canvases = visualize.page.locator('#visualize-view canvas'); let canvas; let box;
  for (let index = 0; index < await canvases.count(); index++) { const candidate = canvases.nth(index); const bounds = await candidate.boundingBox(); if (bounds && (!box || bounds.width * bounds.height > box.width * box.height)) { canvas = candidate; box = bounds; } }
  let hit;
  // Every x where the line is pointed at; the click goes to the middle of them.
  const hits = [];
  for (let x = Math.floor(box.x); x < box.x + box.width && !(hit && hits.at(-1) < x - 1); x++) {
    await visualize.page.mouse.move(x, box.y + box.height / 2);
    const title = await visualize.page.evaluate(([px, py]) => document.elementFromPoint(px, py)?.getAttribute('title'), [x, box.y + box.height / 2]);
    if (title && /Bus Off/.test(title)) { hit ??= { x, title }; hits.push(x); }
  }
  if (!hit) await visualize.page.screenshot({ path: path.join(shots, 'visualize-miss.png') });
  assert.ok(hit, 'no Bus Off line on the graph');
  // Bus Off came 0.2 ms after an error frame: both are told on the one line.
  assert.match(hit.title, /CH1 · Error Frame\n.*CH1 · Bus Off/);
  await visualize.page.screenshot({ path: path.join(shots, 'visualize-bus-events.png') });
  visualize.sent.length = 0;
  await visualize.page.mouse.click(hits[Math.floor(hits.length / 2)], box.y + box.height / 2);
  await visualize.page.waitForTimeout(500);
  const trace = visualize.sent.filter((message) => message.type === 'lastFramesRequest').at(-1);
  assert.ok(trace && Math.abs(trace.timestamp - 5.12) < 0.001, JSON.stringify(trace));
  await visualize.close();
  console.log('Bus events UI check passed');
} finally { await browser.close(); }

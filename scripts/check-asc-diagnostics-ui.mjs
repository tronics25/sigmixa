// Opening a Vector ASC log shows no diagnostics for its standard header and footer lines, from the file to the RAW log's
// Diagnostics panel. The log is read by the extension's own RawLogDocument, and the webview gets the same messages the
// RAW log editor sends when it opens (rawLogEditor.ts: init, then sourceDiagnostics).
// Run: node scripts/check-asc-diagnostics-ui.mjs [playwright module path] [browser channel]
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const opener = `
import * as vscode from 'vscode';
import { RawLogDocument } from '../../src/extension/editors/rawLogDocument';
import { PluginRegistry } from '../../src/core/plugin/pluginHost';
import { emptyProject } from '../../src/core/project/schema';
export async function open(file) {
  const project = emptyProject();
  const document = new RawLogDocument(vscode.Uri.file(file), file, project, 1, new PluginRegistry());
  try {
    await document.whenReady();
    return [
      { type: 'init', fileName: document.fileName, parsing: document.isParsing, frames: document.store.size, diagnostics: document.diagnosticCount, channels: document.channelValues },
      { type: 'sourceDiagnostics', groups: document.sourceDiagnosticGroups, total: document.diagnosticCount },
    ];
  } finally { document.dispose(); }
}`;
const work = path.resolve('work/asc-diagnostics-ui'); fs.mkdirSync(work, { recursive: true });
fs.writeFileSync(path.join(work, 'opener.ts'), opener);
await build({ entryPoints: [path.join(work, 'opener.ts')], outfile: path.join(work, 'opener.cjs'), bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent', alias: { vscode: path.resolve('tests/support/vscode.js') } });
const { open } = await import(pathToFileURL(path.join(work, 'opener.cjs')).href);

const fixture = path.resolve('tests/fixtures/vector/standard-header.asc');
const damaged = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sigmixa-asc-ui-')), 'damaged.asc');
fs.writeFileSync(damaged, fs.readFileSync(fixture, 'latin1').replace('End TriggerBlock', 'this is not a frame\nEnd TriggerBlock'), 'latin1');
const undated = path.join(path.dirname(damaged), 'undated.asc');
fs.writeFileSync(undated, fs.readFileSync(fixture, 'latin1').replace(/^date .*$/m, 'date 2026-11-28 04:59:46'), 'latin1');

const { chromium } = await import(process.argv[2] ? pathToFileURL(process.argv[2]).href : 'playwright');
const browser = await chromium.launch({ headless: true, channel: process.argv[3] || undefined });
const bundle = await build({ entryPoints: ['src/webview/raw/rawLog.ts'], bundle: true, write: false, platform: 'browser', format: 'iife' });
async function show(file) {
  const page = await browser.newPage({ viewport: { width: 1100, height: 700 } }); const errors = []; page.on('pageerror', (error) => errors.push(error.message));
  await page.setContent('<html lang="ja"><body><div id="app"></div></body></html>');
  await page.evaluate(() => { if (!crypto.randomUUID) crypto.randomUUID = () => String(Math.random()); window.messages = []; window.acquireVsCodeApi = () => ({ getState: () => ({}), setState: () => {}, postMessage: (message) => window.messages.push(message) }); });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  for (const data of await open(file)) await page.evaluate((data) => window.dispatchEvent(new MessageEvent('message', { data })), data);
  const summary = await page.locator('#diagnostics summary').textContent();
  await page.locator('#diagnostics summary').click();
  const list = await page.locator('#diag-list').textContent();
  assert.deepEqual(errors, []);
  await page.close();
  return { summary, list };
}
try {
  const clean = await show(fixture);
  assert.equal(clean.summary, '診断 (0)');
  assert.doesNotMatch(clean.list, /ASC_UNSUPPORTED_ROW/);
  // A row that really is unsupported is still reported, with its line.
  const broken = await show(damaged);
  assert.equal(broken.summary, '診断 (1)');
  assert.match(broken.list, /ASC_UNSUPPORTED_ROW/);
  // A date line whose date cannot be read is reported too, not skipped.
  const unreadableDate = await show(undated);
  assert.equal(unreadableDate.summary, '診断 (1)');
  assert.match(unreadableDate.list, /ASC_UNSUPPORTED_ROW/);
  console.log('ASC diagnostics UI check passed');
} finally { await browser.close(); fs.rmSync(path.dirname(damaged), { recursive: true, force: true }); }

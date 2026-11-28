import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdir, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

// The E2E settings of the Frame editor, from choosing a profile to the saved Frame. Run with Playwright installed
// (pass its module path when it is not in node_modules); screenshots go to work/ui-check.
const { chromium } = await import(process.argv[2] ? pathToFileURL(process.argv[2]).href : 'playwright');
const bundle = await build({ entryPoints: ['src/webview/frame-editor/frameDefinition.ts'], bundle: true, write: false, platform: 'browser', format: 'iife' });
const iconFont = await readFile('media/codicons/codicon.ttf');
const iconCss = (await readFile('media/codicons/codicon.css', 'utf8')).replace(/url\("\.\/codicon\.ttf[^\"]*"\)/, `url("data:font/ttf;base64,${iconFont.toString('base64')}")`);
const signal = (id, name, byteOffset, lengthBits) => ({ id, name, unit: '', byteOffset, bitOffset: 0, lengthBits, byteOrder: 'little', signedness: 'unsigned', conversion: { type: 'scale-offset', lsb: 1, lsbText: '1', offset: 0 } });
const frame = { id: 'ui-frame', name: 'Vehicle Powertrain Status', canId: 0x2a0, extended: false, frameLength: 8, signals: [signal('crc', 'CRC_2A0', 0, 8), signal('ctr', 'AliveCounter_2A0', 1, 4), signal('speed', 'Vehicle Speed', 2, 16), signal('word', 'Status Word', 4, 16)], derivedSignals: [] };
const browser = await chromium.launch({ headless: true, channel: process.argv[3] });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
  const errors = []; page.on('pageerror', (error) => errors.push(error.message));
  await page.setContent(`<html lang="ja"><head><style>:root{--vscode-foreground:#ddd;--vscode-editor-background:#1e1e1e;--vscode-font-family:Arial;--vscode-editor-font-family:monospace;--vscode-input-background:#313131;--vscode-panel-border:#454545;--vscode-descriptionForeground:#aaa;--vscode-button-secondaryBackground:#333;--vscode-focusBorder:#69b8f0;--vscode-charts-blue:#69b8f0;--vscode-list-hoverBackground:#292e36;--vscode-errorForeground:#f48771;--vscode-inputValidation-errorBorder:#f66;--vscode-inputValidation-errorBackground:#512a2a}body{background:var(--vscode-editor-background)}</style></head><body><div id="app"></div></body></html>`);
  await page.evaluate(() => { window.messages = []; window.acquireVsCodeApi = () => ({ getState: () => ({}), setState: () => {}, postMessage: (message) => window.messages.push(message) }); });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.addStyleTag({ content: iconCss });
  await page.evaluate((value) => window.dispatchEvent(new MessageEvent('message', { data: { type: 'init', frame: value } })), frame);
  const section = page.locator('details.e2e-details');
  await section.waitFor();
  assert.equal(await section.evaluate((element) => element.open), false, 'closed for a Frame without E2E settings');
  await section.locator('summary').click();
  // Choosing P01 fills in the CRC and counter Signals by name.
  await section.getByLabel('Profile').selectOption('P01');
  await page.waitForFunction(() => document.querySelector('details.e2e-details select[aria-label="CRC signal"]'));
  assert.equal(await section.getByLabel('CRC signal').inputValue(), 'crc');
  assert.equal(await section.getByLabel('Counter signal').inputValue(), 'ctr');
  // Without a Data ID the Frame is not saved, and the problem is listed.
  await page.waitForFunction(() => document.querySelector('.diagnostics')?.textContent.includes('Data ID'));
  const dataId = section.locator('.field').filter({ hasText: /^Data ID$/ }).locator('input');
  await dataId.fill('123'); await dataId.press('Enter'); await dataId.blur();
  await page.waitForFunction(() => window.messages.some((message) => message.type === 'save' && message.frame.e2e?.dataId === 0x123 && message.frame.e2e.crcSignalId === 'crc' && message.frame.e2e.counterSignalId === 'ctr' && message.frame.e2e.profile === 'P01'));
  assert.equal(await section.getByLabel('Data ID mode').inputValue(), 'both');
  await mkdir('work/ui-check', { recursive: true });
  await page.locator('#app').screenshot({ path: 'work/ui-check/e2e-frame-editor.png' });
  // P05 needs a 16-bit CRC and an 8-bit counter: the 8-bit CRC is not offered, the 16-bit Status Word is not a CRC by name.
  await section.getByLabel('Profile').selectOption('P05');
  await page.waitForFunction(() => document.querySelector('.diagnostics')?.textContent.includes('CRC'));
  // P02 asks for a Data ID List of 16 values.
  await section.getByLabel('Profile').selectOption('P02');
  const list = section.locator('.e2e-data-id-list input'); await list.waitFor();
  await list.fill('00 01 02 03 04 05 06 07 08 09 0A 0B 0C 0D 0E 0F'); await list.press('Enter'); await list.blur();
  await page.waitForFunction(() => window.messages.some((message) => message.type === 'save' && message.frame.e2e?.profile === 'P02' && message.frame.e2e.dataIdList?.length === 16 && message.frame.e2e.dataIdList[15] === 15));
  // Counter only hides the CRC; Off removes the settings.
  await section.getByLabel('Profile').selectOption('counter');
  await page.waitForFunction(() => !document.querySelector('details.e2e-details select[aria-label="CRC signal"]'));
  await page.waitForFunction(() => window.messages.some((message) => message.type === 'save' && message.frame.e2e?.profile === 'counter'));
  await section.getByLabel('Profile').selectOption('');
  await page.waitForFunction(() => window.messages.findLast((message) => message.type === 'save')?.frame.e2e === undefined);
  assert.deepEqual(errors, []);
  console.log('E2E frame editor check passed.');
} finally { await browser.close(); }

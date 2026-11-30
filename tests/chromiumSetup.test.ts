import test from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error a plain script without types
import { ensureChromium, isMissingBrowser } from '../scripts/chromium-setup.mjs';

const missing = () => new Error("browserType.launch: Executable doesn't exist at /cache/ms-playwright/chromium_headless_shell-1200/chrome-mac/headless_shell\n╔═══╗\n║ Looks like Playwright was just installed or updated. ║\n║ Please run the following command to download new browsers: ║\n║     npx playwright install ║");

test('UI tests: Chromium that is not downloaded yet is installed, then launched', async () => {
  const calls: string[] = []; let installed = false;
  const result = await ensureChromium({ launch: async () => { calls.push('launch'); if (!installed) throw missing(); }, install: async () => { calls.push('install'); installed = true; }, log: () => undefined });
  assert.equal(result, 'installed'); assert.deepEqual(calls, ['launch', 'install', 'launch']);
});

test('UI tests: Chromium that is already there is not installed again', async () => {
  const calls: string[] = [];
  const result = await ensureChromium({ launch: async () => { calls.push('launch'); }, install: async () => { calls.push('install'); }, log: () => undefined });
  assert.equal(result, 'present'); assert.deepEqual(calls, ['launch']);
});

test('UI tests: a launch failure a download cannot fix is reported, not answered with a download', async () => {
  const calls: string[] = [];
  await assert.rejects(ensureChromium({ launch: async () => { throw new Error('Target page, context or browser has been closed'); }, install: async () => { calls.push('install'); }, log: () => undefined }), /has been closed/);
  assert.deepEqual(calls, []);
  assert.equal(isMissingBrowser(missing()), true);
});

test('UI tests: an install that still leaves no browser fails the run', async () => {
  await assert.rejects(ensureChromium({ launch: async () => { throw missing(); }, install: async () => undefined, log: () => undefined }), /Executable doesn't exist/);
});

// `npm run test:ui` (and so `npm run verify` and `npm run package:vsix`) makes sure Playwright's Chromium is there first.
// Also runnable on its own: node scripts/ensure-chromium.mjs
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { ensureChromium } from './chromium-setup.mjs';

export async function ensurePlaywrightChromium() {
  // A browser given by path (as the UI tests' harness accepts) is used as it is.
  if (process.env.SIGMIXA_CHROMIUM) return 'given';
  const { chromium } = await import('playwright');
  const require = createRequire(import.meta.url);
  return ensureChromium({
    // Launched as the UI tests launch it.
    launch: async () => { const browser = await chromium.launch(); await browser.close(); },
    // The Playwright CLI of the installed package, so the browser matches its version.
    install: async () => {
      const result = spawnSync(process.execPath, [path.join(path.dirname(require.resolve('playwright/package.json')), 'cli.js'), 'install', 'chromium'], { stdio: 'inherit' });
      if (result.status !== 0) throw new Error(`playwright install chromium failed (exit ${result.status ?? result.signal})`);
    },
  });
}

if (import.meta.url === `file://${process.argv[1]}`) console.log(`Playwright Chromium: ${await ensurePlaywrightChromium()}`);

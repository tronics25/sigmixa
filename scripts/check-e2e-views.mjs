import { build } from 'esbuild';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// The E2E marks of the RAW log, Frame Timing and the Trace, on the E2E sample (npm run compile first, for the codicons).
// Pass Playwright's ESM entry (for example .../playwright/index.mjs) when it is not in node_modules; screenshots go to work/ui-check.
const playwright = process.argv[2] ? pathToFileURL(process.argv[2]).href : 'playwright';
const webview = await build({ entryPoints: ['src/webview/raw/rawLog.ts'], bundle: true, write: false, platform: 'browser', format: 'iife' });
const host = path.resolve('work/ui-check/e2eViews.cjs');
await mkdir('work/ui-check', { recursive: true });
await build({ entryPoints: ['tests/ui-host/e2eViews.ts'], outfile: host, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent', external: ['playwright'], alias: { vscode: path.resolve('tests/support/vscode.js') } });
await build({ entryPoints: ['src/parsers/parallel/logWorker.ts'], outfile: path.resolve('work/ui-check/logWorker.js'), bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
const font = await readFile('media/codicons/codicon.ttf');
const css = (await readFile('media/codicons/codicon.css', 'utf8')).replace(/url\("\.\/codicon\.ttf[^\"]*"\)/, `url("data:font/ttf;base64,${font.toString('base64')}")`);
const { run } = await import(pathToFileURL(host).href);
await run(playwright, webview.outputFiles[0].text, css);

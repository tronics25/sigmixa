// Before the UI tests run, Playwright's Chromium is made ready: right after `npm ci` on a machine that never ran them,
// it is not downloaded yet. The browser is fetched only here, for the tests; the published extension never fetches it.

/** Whether a Playwright launch failed because its browser is not downloaded (and `playwright install` would fix it). */
export function isMissingBrowser(error) {
  return /Executable doesn't exist|playwright install/i.test(String(error?.message ?? error));
}

/**
 * Launches the browser once (`launch`). If it is not downloaded, downloads it (`install`) and launches it again; any other
 * failure is passed on, since a download cannot fix it. Returns 'present' or 'installed'.
 */
export async function ensureChromium({ launch, install, log = console.log }) {
  try { await launch(); return 'present'; }
  catch (error) { if (!isMissingBrowser(error)) throw error; }
  log('Playwright Chromium is not installed yet; installing it for the UI tests (npx playwright install chromium)...');
  await install();
  await launch();
  return 'installed';
}

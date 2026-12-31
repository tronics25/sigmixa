// The Frame editor: the Derived Signals of a Frame follow the name of a Signal while it is typed. Each test opens its own
// copy of the sample workspace, so it passes alone and in any order.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Harness } from './harness';
import { start } from './check';
import { savedProject } from './prepare';

const FRAME = 'Vehicle Powertrain Status';
async function open(harness: Harness) {
  const saved = () => savedProject(harness).frames.find((item) => item.name === FRAME)!;
  await harness.execute('sigmixa.openFrame', saved().id);
  const { page } = await harness.waitFor(() => harness.screens.find((item) => item.panel?.viewType === 'sigmixa.frameDefinition'), 'the Frame editor');
  await page.locator('.derived-row').first().waitFor();
  const row = (id: string) => page.locator(`[data-signal-id="${id}"]`);
  const operation = (id: string) => saved().derivedSignals!.find((item) => item.id === id)!.operation;
  const reference = (id: string) => { const found = operation(id); return found.type === 'expression' ? found.expression : found.input; };
  return { page, saved, row, reference };
}

test('renaming a Signal updates expression, lookup and filter on the screen and in the file, and one undo restores all', async () => {
  const harness = await start();
  try {
    const { page, saved, row, reference } = await open(harness);
    const signal = saved().signals.find((item) => item.name === 'Vehicle Speed')!;
    const name = row(signal.id).locator('input').first(); const expression = row('sig-corrected-speed').locator('.expression-wrap>input');
    await name.fill('Car Speed');
    assert.equal(await expression.inputValue(), '[Car Speed] * [Battery Voltage] / 12');
    assert.match((await row('sig-smoothed-speed').locator('.definition-summary').textContent())!, /^Car Speed · /);
    assert.equal(await row('sig-smoothed-speed').locator('select[data-signal-names]').inputValue(), 'Car Speed');
    assert.ok(await name.evaluate((element) => element === document.activeElement), 'the name keeps the focus');
    await harness.waitFor(() => reference('sig-corrected-speed') === '[Car Speed] * [Battery Voltage] / 12' && reference('sig-smoothed-speed') === 'Car Speed', 'saved references');
    assert.equal(await page.locator('.derived-row.invalid-row').count(), 0);
    // One undo from another field restores the name and every reference; one redo brings them back.
    const before = () => saved().signals.some((item) => item.name === 'Vehicle Speed') && reference('sig-corrected-speed') === '[Vehicle Speed] * [Battery Voltage] / 12' && reference('sig-smoothed-speed') === 'Vehicle Speed';
    await expression.focus(); await page.keyboard.press('ControlOrMeta+z');
    await harness.waitFor(before, 'everything undone', 5000);
    assert.equal(await expression.inputValue(), '[Vehicle Speed] * [Battery Voltage] / 12');
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await harness.waitFor(() => saved().signals.some((item) => item.name === 'Car Speed') && reference('sig-corrected-speed') === '[Car Speed] * [Battery Voltage] / 12' && reference('sig-smoothed-speed') === 'Car Speed', 'everything redone', 5000);
    // Typing on in the expression goes on from the new name.
    await expression.press('End'); await page.keyboard.type(' + 0');
    await harness.waitFor(() => reference('sig-corrected-speed') === '[Car Speed] * [Battery Voltage] / 12 + 0', 'the edited expression', 5000);
  } finally { await harness.close(); }
});

test('renaming a Derived Signal updates the Derived Signals that use it', async () => {
  const harness = await start('ja');
  try {
    const { page, row, reference } = await open(harness);
    await row('sig-corrected-speed').locator('input').first().fill('補正車速');
    await harness.waitFor(() => reference('sig-corrected-speed-rate') === 'clamp([補正車速] / 1.2, 0, 100)' && reference('sig-speed-grade') === '補正車速', 'saved references');
    assert.equal(await row('sig-corrected-speed-rate').locator('.expression-wrap>input').inputValue(), 'clamp([補正車速] / 1.2, 0, 100)');
    assert.match((await row('sig-speed-grade').locator('.definition-summary').textContent())!, /^補正車速 · /);
    assert.equal(await page.locator('.derived-row.invalid-row').count(), 0);
    // A name taken by another Signal is not followed, as before.
    await row('sig-corrected-speed').locator('input').first().fill('Engine Speed'); await harness.settle(400);
    assert.equal(await row('sig-corrected-speed-rate').locator('.expression-wrap>input').inputValue(), 'clamp([補正車速] / 1.2, 0, 100)');
  } finally { await harness.close(); }
});

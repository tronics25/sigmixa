import assert from 'node:assert/strict';
import test from 'node:test';
import { start } from './check';
import { openView, until } from './prepare';

test('Visualize applies a color signal and switches an existing 3D trajectory between lines and points', async () => {
  const harness = await start();
  try {
    const screen = await harness.openLog('basic/sigmixa-basic.asc');
    const panel = screen.panel; assert.ok(panel);
    const page = screen.page;
    await openView(harness, page, 'visualize-view');
    const card = page.locator('.visualize-card[data-kind="trajectory"]').first();
    // The card is below the fold. Scrolling the list closes an open menu (as it should), and the scroll event of
    // Playwright's own scroll-into-view arrives after the right-click: bring the title into view first, as a user would.
    const title = card.locator('.visualize-card-title');
    await title.evaluate((element) => new Promise<void>((resolve) => {
      const list = element.closest('.visualize-list') as HTMLElement; const box = element.getBoundingClientRect(); const frame = list.getBoundingClientRect();
      if (box.top >= frame.top && box.bottom <= frame.bottom) { resolve(); return; }
      list.addEventListener('scroll', () => requestAnimationFrame(() => resolve()), { once: true });
      element.scrollIntoView({ block: 'center' });
    }));
    await title.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Show graph settings' }).click();
    const settings = page.locator('#visualize-options .view-specific-options:visible');
    const drawing = settings.locator('.display-settings');
    if (await drawing.getAttribute('open') === null) await drawing.locator('summary').click();
    const mode = drawing.getByLabel('Colorize Type');
    assert.equal(await mode.inputValue(), 'fixed');
    await mode.selectOption('value');
    await drawing.getByLabel('Colorize Signal').selectOption('sig-speed');
    await harness.waitFor(() => panel.sent.some(message => {
      const reply = message as { type?: string; tracks?: { colorRange?: readonly number[] }[] };
      return reply.type === 'trajectoryData' && reply.tracks?.some(track => track.colorRange?.length === 2);
    }), 'the trajectory response with the selected speed values');

    await card.locator('canvas').evaluate((element) => {
      const canvas = element as HTMLCanvasElement;
      const context = canvas.getContext('2d')!;
      const strokes = context.stroke.bind(context); const arcs = context.arc.bind(context);
      context.stroke = (path?: Path2D) => {
        // lineWidth reads back in single precision (1.7999999523…).
        if (Math.abs(context.lineWidth - 1.8) < 1e-3) canvas.dataset.pathStrokes = String(Number(canvas.dataset.pathStrokes ?? 0) + 1);
        if (path) strokes(path); else strokes();
      };
      context.arc = (x, y, radius, start, end, direction) => {
        if (radius === 2) canvas.dataset.dataDots = String(Number(canvas.dataset.dataDots ?? 0) + 1);
        arcs(x, y, radius, start, end, direction);
      };
    });
    await drawing.getByRole('checkbox', { name: 'Show line' }).uncheck();
    await drawing.locator('.show-points').check();
    const canvas = card.locator('canvas');
    await until(async () => Number(await canvas.getAttribute('data-data-dots')) > 0, 'colored data points to be painted');
    assert.equal(await canvas.getAttribute('data-path-strokes'), null);
    await drawing.getByRole('checkbox', { name: 'Show line' }).check();
    await until(async () => Number(await canvas.getAttribute('data-path-strokes')) > 0, 'colored lines to be painted');
    await mode.selectOption('density');
    assert.equal(await drawing.getByLabel('Colorize Signal').isVisible(), false);
    assert.deepEqual(screen.errors, []);
  } finally { await harness.close(); }
});

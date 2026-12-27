import test from 'node:test';
import assert from 'node:assert/strict';
import { SeriesPath } from '../src/webview/shared/chartSeries';

function fakeContext(): { context: CanvasRenderingContext2D; calls: string[] } {
  const calls: string[] = [];
  const context = { strokeStyle: '#f00', fillStyle: '', lineWidth: 1.5,
    beginPath: () => calls.push('begin'), moveTo: (x: number, y: number) => calls.push(`move ${x},${y}`), lineTo: (x: number, y: number) => calls.push(`line ${x},${y}`),
    arc: (x: number, y: number, radius: number) => calls.push(`dot ${x},${y}`, `radius ${radius}`), stroke: () => calls.push('stroke'), fill: () => calls.push('fill'),
    save: () => undefined, restore: () => undefined, setLineDash: () => undefined } as unknown as CanvasRenderingContext2D;
  return { context, calls };
}

test('a lone sample between gaps is drawn as a dot; samples on a line are not', () => {
  const { context, calls } = fakeContext(); const path = new SeriesPath(context);
  path.point(0, 0); path.point(1, 1);
  path.point(5, 5, true);
  path.point(9, 9, true); path.point(10, 10);
  path.stroke();
  assert.deepEqual(calls.filter((call) => call.startsWith('dot')), ['dot 5,5']); assert.ok(calls.includes('radius 1.5'), 'zoomed out: a mark as wide as the line, like the line itself');
  assert.deepEqual(calls.filter((call) => call.startsWith('line')), ['line 1,1', 'line 10,10']);
});

test('a line with no lone samples draws no dots', () => {
  const { context, calls } = fakeContext(); const path = new SeriesPath(context);
  path.point(0, 0); path.point(1, 1); path.end(); path.point(3, 3); path.point(4, 4); path.stroke();
  assert.equal(calls.some((call) => call.startsWith('dot') || call === 'fill'), false);
});

test('a Signal received once, or once between its frame\'s dropouts, is drawn as a dot (also a multiplexed one)', async () => {
  const { InMemorySignalStore } = await import('../src/core/signal/signalStore');
  const { crossesSeriesGap } = await import('../src/webview/shared/chartSeries');
  const { dropouts } = await import('../src/core/timing/sendingPattern');
  const definition = { id: 'x', name: 'x', source: { type: 'manual-can', frameDefinitionId: 'f' } } as const;
  const frame = [0, 0.1, 0.2, 5, 9, 9.1];
  for (const [times, dots] of [[[5], 1], [frame, 1], [[0, 5, 9], 3]] as const) {
    const store = new InMemorySignalStore({ frameBreaks: () => ({ limit: Infinity, ...dropouts({ length: frame.length, at: (index) => frame[index] }, 0.16) }) }); store.registerDefinitions([definition]);
    store.appendSeries(definition, times.map((timestamp) => ({ timestamp, value: 1, quality: 'valid' as const })));
    const [series] = store.seriesSlice(['x'], undefined, 4000); const { context, calls } = fakeContext(); const path = new SeriesPath(context); let previous: number | undefined;
    for (const sample of series.samples) { path.point(sample.timestamp * 100, 1, previous !== undefined && crossesSeriesGap(series.gaps, previous, sample.timestamp)); previous = sample.timestamp; }
    path.stroke(); assert.equal(calls.filter((call) => call.startsWith('dot')).length, dots, times.join());
  }
});

test('receive points are drawn only when every receive time is known (not thinned for drawing)', async () => {
  const { hasEveryReceiveTime } = await import('../src/webview/shared/chartSeries');
  const series = (count: number, total = count) => ({ samples: Array.from({ length: count }, (_, index) => ({ timestamp: index, value: 0 })), totalSamplesInRange: total });
  assert.equal(hasEveryReceiveTime(series(10)), true);
  assert.equal(hasEveryReceiveTime(series(50, 5000)), false, 'thinned for drawing: receive times not all known');
  const { context, calls } = fakeContext(); const path = new SeriesPath(context, false); path.point(0, 0); path.point(50, 0); path.stroke();
  assert.equal(calls.some((call) => call.startsWith('dot')), false);
});

test('receive points are bigger than the line; a lone sample takes the same dot where it stands apart, and only then', () => {
  const shown = fakeContext(); const path = new SeriesPath(shown.context, true); path.point(0, 0); path.point(20, 1); path.point(40, 5, true); path.stroke();
  assert.deepEqual(shown.calls.filter((call) => call.startsWith('dot')), ['dot 0,0', 'dot 20,1', 'dot 40,5']);
  assert.deepEqual([...new Set(shown.calls.filter((call) => call.startsWith('radius')))], ['radius 3']);
  const dense = fakeContext(); const crowded = new SeriesPath(dense.context, true); crowded.point(0, 0); crowded.point(1, 1); crowded.point(5, 5, true); crowded.stroke();
  assert.deepEqual(dense.calls.filter((call) => call.startsWith('dot')), ['dot 5,5'], 'too close together: only the lone sample, so its value stays visible');
  assert.deepEqual(dense.calls.filter((call) => call.startsWith('radius')), ['radius 1.5'], 'as wide as the line, not a receive point');
});

test('receive points are drawn only inside the plot; samples just outside still count as neighbours', () => {
  const { context, calls } = fakeContext(); const path = new SeriesPath(context, true, 10, 60);
  for (const x of [0, 5, 12, 30, 45, 63, 80]) path.point(x, 0); path.stroke();
  assert.deepEqual(calls.filter((call) => call.startsWith('dot')), ['dot 12,0', 'dot 30,0', 'dot 45,0'], '12 is 7 px from 5 but 18 px from 30; 63 is outside');
});

test('receive points: a sample exactly 10 px from a neighbour gets its dot; 9.9 px from its only one does not', () => {
  const { context, calls } = fakeContext(); const path = new SeriesPath(context, true);
  for (const x of [0, 10, 20, 29.9]) path.point(x, 0); path.stroke();
  assert.deepEqual(calls.filter((call) => call.startsWith('dot')), ['dot 0,0', 'dot 10,0', 'dot 20,0']);
});

test('samples that fall on the same spot, or less than a pixel apart, are drawn as one dot; a visible stretch is not', () => {
  const { context, calls } = fakeContext(); const path = new SeriesPath(context);
  path.point(1, 2); path.point(1, 2);
  path.point(3, 4, true); path.point(3.4, 4.6);
  path.point(8, 8, true); path.point(8.5, 8); path.point(9, 8);
  path.stroke();
  assert.deepEqual(calls.filter((call) => call.startsWith('dot')), ['dot 1,2', 'dot 3,4']);
});

test('a single sample on its own is drawn as a dot', () => {
  const { context, calls } = fakeContext(); const path = new SeriesPath(context); path.point(4, 6); path.stroke();
  assert.deepEqual(calls.filter((call) => call.startsWith('dot')), ['dot 4,6']);
});

test('receive points: a sparse series with a dense cluster gets dots up to both ends of the cluster, not inside it (spacing to a neighbour >= 10 px)', async () => {
  const { hasEveryReceiveTime } = await import('../src/webview/shared/chartSeries');
  const xs = [0, 50, 100, 150, 200, 203, 206, 209, 260, 320];
  const series = { samples: xs.map((x) => ({ timestamp: x, value: 0 })), totalSamplesInRange: xs.length };
  const { context, calls } = fakeContext(); const path = new SeriesPath(context, hasEveryReceiveTime(series), 0, 400);
  for (const sample of series.samples) path.point(sample.timestamp, 0); path.stroke();
  assert.deepEqual(calls.filter((call) => call.startsWith('dot')), ['dot 0,0', 'dot 50,0', 'dot 100,0', 'dot 150,0', 'dot 200,0', 'dot 209,0', 'dot 260,0', 'dot 320,0']);
});

test('receive points: values sent a few times in a row get a dot at both ends of the silence between them; an evenly dense line gets none', () => {
  const dots = (xs: readonly number[]) => { const { context, calls } = fakeContext(); const path = new SeriesPath(context, true); for (const x of xs) path.point(x, 0); path.stroke(); return calls.filter((call) => call.startsWith('dot')); };
  assert.deepEqual(dots([0, 0.5, 1, 221, 221.5, 222]), ['dot 1,0', 'dot 221,0'], 'the first and the last sample have one neighbour, which is close');
  assert.deepEqual(dots([0, 3, 6, 9, 12, 15]), []);
});

test('Visualize lanes use the same rule: receive points up to both ends of a dense cluster, not inside it', async () => {
  const globals = globalThis as unknown as Record<string, unknown>;
  const probe = { fillStyle: '#000' }; const saved = { document: globals.document, getComputedStyle: globals.getComputedStyle };
  globals.document = { documentElement: { lang: 'en' }, createElement: () => ({ getContext: () => probe }) }; globals.getComputedStyle = () => ({ getPropertyValue: () => '' });
  try {
    const { paintChartLanes } = await import('../src/webview/shared/chartLanes');
    const receiveDots: number[] = []; let lineWidth = 1.5;
    const context = new Proxy({} as Record<string | symbol, unknown>, {
      get: (target, key) => key === 'lineWidth' ? lineWidth : key === 'arc' ? (x: number, _y: number, radius: number) => { if (radius === 3) receiveDots.push(Math.round(x)); }
        : key === 'measureText' ? () => ({ width: 10, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }) : key === 'createLinearGradient' ? () => ({ addColorStop: () => undefined }) : key in target ? target[key] : () => undefined,
      set: (target, key, value) => { if (key === 'lineWidth') lineWidth = value; else target[key] = value; return true; },
    }) as unknown as CanvasRenderingContext2D;
    const times = [0, 50, 100, 150, 200, 203, 206, 209, 260, 320];
    paintChartLanes(context, [{ name: 'A', color: '#ff0000', lines: [{ runs: [times.map((time, index) => ({ time, value: index % 2 }))], complete: true }] }], { left: 0, width: 400, top: 0 }, { start: 0, end: 400 });
    assert.deepEqual(receiveDots, [0, 50, 100, 150, 200, 209, 260, 320]);
  } finally { globals.document = saved.document; globals.getComputedStyle = saved.getComputedStyle; }
});

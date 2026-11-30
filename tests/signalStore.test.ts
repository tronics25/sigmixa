import test from 'node:test';
import assert from 'node:assert/strict';
import { InMemorySignalStore } from '../src/core/signal/signalStore';
import type { ManualDecodedSignal } from '../src/core/manual/manualDecoder';
import type { SignalDefinition } from '../src/core/signal/signal';
import { crossesSeriesGap } from '../src/webview/shared/chartSeries';
import { downsampleEven, nearestSample, normalizeValue, samplesInRange, samplesInRangeWithContext } from '../src/core/timeline/timeline';

const speed: SignalDefinition = { id: 'frame-a:speed', name: 'Value', unit: 'km/h', source: { type: 'manual-can', frameDefinitionId: 'frame-a' } };
const temperature: SignalDefinition = { id: 'frame-b:temperature', name: 'Value', unit: '°C', source: { type: 'manual-can', frameDefinitionId: 'frame-b' } };

function decoded(definition: SignalDefinition, timestamp: number, value: number): ManualDecodedSignal {
  return {
    definition,
    sample: { timestamp, value, quality: 'valid' },
    raw: BigInt(value),
    signal: { id: definition.id, name: definition.name, unit: definition.unit ?? '', byteOffset: 0, bitOffset: 0, lengthBits: 8, signedness: 'unsigned', byteOrder: 'little', conversion: { type: 'scale-offset', lsb: 1, lsbText: '1', offset: 0 } },
  };
}

test('Signal Store keeps same-name Signals distinct by stable ID and preserves independent timestamps', () => {
  const store = new InMemorySignalStore(); store.registerDefinitions([speed, temperature]);
  store.appendFrame('a:0', 0, [decoded(speed, 0, 10)]);
  store.appendFrame('b:0', 0.25, [decoded(temperature, 0.25, 20)]);
  store.appendFrame('a:1', 1, [decoded(speed, 1, 30)]);
  store.finalize();

  const series = store.seriesSlice([speed.id, temperature.id], undefined, 4000);
  assert.deepEqual(series[0].samples.map((sample) => sample.timestamp), [0, 1]);
  assert.deepEqual(series[1].samples.map((sample) => sample.timestamp), [0.25]);
  assert.equal(series[0].definition.name, series[1].definition.name);
  assert.notEqual(series[0].definition.id, series[1].definition.id);
});

test('Signal Table creates event rows only and never forward-fills unrelated Signals', () => {
  const store = new InMemorySignalStore(); store.registerDefinitions([speed, temperature]);
  store.appendFrame('a:0', 0, [decoded(speed, 0, 10)]);
  store.appendFrame('b:0', 0.5, [decoded(temperature, 0.5, 22)]);
  store.appendFrame('ab:0', 1, [decoded(speed, 1, 12), decoded(temperature, 1, 23)]);
  const page = store.tablePage([speed.id, temperature.id], 0, 100);

  assert.equal(page.total, 3);
  assert.equal(page.rows[0].values.get(speed.id)?.value, 10);
  assert.equal(page.rows[0].values.has(temperature.id), false);
  assert.equal(page.rows[1].values.has(speed.id), false);
  assert.equal(page.rows[2].values.size, 2);
});

test('Signal Table Clip range excludes rows outside its Timestamp boundaries', () => {
  const store = new InMemorySignalStore(); store.registerDefinitions([speed]);
  store.appendFrame('a:0', 0, [decoded(speed, 0, 10)]); store.appendFrame('a:1', 1, [decoded(speed, 1, 20)]); store.appendFrame('a:2', 2, [decoded(speed, 2, 30)]);
  assert.deepEqual(store.tablePage([speed.id], 0, 100, { start: 0.5, end: 1.5 }).rows.map((row) => row.timestamp), [1]);
});

test('active Signal Table Clip cache rejects later frames outside its range', () => {
  const store = new InMemorySignalStore(); store.registerDefinitions([speed]);
  store.appendFrame('a:1', 1, [decoded(speed, 1, 20)]);
  assert.equal(store.tablePage([speed.id], 0, 100, { start: 0.5, end: 1.5 }).total, 1);
  store.appendFrame('a:2', 2, [decoded(speed, 2, 30)]);
  store.appendFrame('a:1.25', 1.25, [decoded(speed, 1.25, 25)]);
  assert.deepEqual(store.tablePage([speed.id], 0, 100, { start: 0.5, end: 1.5 }).rows.map((row) => row.timestamp), [1, 1.25]);
});

test('Clip range also bounds nearest values and exported event rows', () => {
  const store = new InMemorySignalStore(); store.registerDefinitions([speed]);
  store.appendFrame('a:0', 0, [decoded(speed, 0, 10)]); store.appendFrame('a:1', 1, [decoded(speed, 1, 20)]); store.appendFrame('a:2', 2, [decoded(speed, 2, 30)]);
  assert.equal(store.nearest([speed.id], 0, { start: 0.5, end: 1.5 })[0]?.sample.timestamp, 1);
  assert.deepEqual([...store.tableEventRows([speed.id], { start: 0.5, end: 1.5 })].map((row) => row.timestamp), [1]);
});

test('a Clip gets the nearest sample outside each edge as a separate carried sample', () => {
  const store = new InMemorySignalStore(); store.registerDefinitions([speed]);
  for (let index = 0; index < 6; index++) store.appendFrame(`a:${index}`, index, [decoded(speed, index, index * 10)]);
  const clip = { start: 1.5, end: 4.5 };
  // A viewport in a whole file keeps one real neighbour on each side.
  assert.deepEqual(store.seriesSlice([speed.id], clip, 100)[0].samples.map((sample) => sample.timestamp), [1, 2, 3, 4, 5]);
  // A Clip: the nearest sample outside each edge keeps its own time and value (so the slopes at the edges are true) and is marked carried.
  const clipped = store.seriesSlice([speed.id], clip, 100, clip)[0];
  assert.deepEqual(clipped.samples.map((sample) => [sample.timestamp, sample.value, sample.carried === true]), [[1, 10, true], [2, 20, false], [3, 30, false], [4, 40, false], [5, 50, true]]);
  assert.equal(clipped.totalSamplesInRange, 3);
  // Zooming inside the Clip keeps edge context, still without leaving the Clip.
  assert.deepEqual(store.seriesSlice([speed.id], { start: 2.5, end: 3.5 }, 100, clip)[0].samples.map((sample) => sample.timestamp), [2, 3, 4]);
  // A Clip that starts exactly on a sample, or before any sample, has no carried value.
  // A Clip whose edges fall exactly on samples has no carried samples.
  assert.deepEqual(store.seriesSlice([speed.id], { start: 2, end: 4 }, 100, { start: 2, end: 4 })[0].samples.map((sample) => [sample.timestamp, sample.carried === true]), [[2, false], [3, false], [4, false]]);
  assert.deepEqual(store.seriesSlice([speed.id], { start: -1, end: 1 }, 100, { start: -1, end: 1 })[0].samples.map((sample) => sample.timestamp), [0, 1]);
});

test('bounded sampling preserves the true first and last items and exact hover uses original samples', () => {
  const samples = Array.from({ length: 10_001 }, (_, index) => ({ timestamp: index / 10, value: index }));
  const bounded = downsampleEven(samples, 4000);
  assert.equal(bounded.length, 4000);
  assert.strictEqual(bounded[0], samples[0]);
  assert.strictEqual(bounded.at(-1), samples.at(-1));
  assert.equal(nearestSample(samples, 123.44)?.timestamp, 123.4);
  assert.equal(samplesInRange(samples, { start: 100, end: 101 }).length, 11);
  assert.equal(samplesInRange(samples, { start: 2000, end: 3000 }).length, 0);
  assert.deepEqual(samplesInRangeWithContext(samples, { start: 100, end: 101 }).map((sample) => sample.timestamp), [99.9, ...samples.slice(1000, 1011).map((sample) => sample.timestamp), 101.1]);
});

test('viewport series retains adjacent samples while reporting only samples inside the range', () => {
  const store = new InMemorySignalStore(); store.registerDefinitions([speed]);
  for (let timestamp = 0; timestamp <= 4; timestamp++) store.appendFrame(`a:${timestamp}`, timestamp, [decoded(speed, timestamp, timestamp * 10)]);
  const [series] = store.seriesSlice([speed.id], { start: 1.25, end: 2.75 }, 100);
  assert.equal(series.totalSamplesInRange, 1);
  assert.deepEqual(series.samples.map((sample) => sample.timestamp), [1, 2, 3]);
});

test('normalization uses global extrema and handles constant and invalid series', () => {
  assert.equal(normalizeValue(15, 10, 20), 50);
  assert.equal(normalizeValue(4, 4, 4), 50);
  assert.ok(Number.isNaN(normalizeValue(Number.NaN, 0, 1)));
});

test('Signal events retain source-neutral interval semantics', () => {
  const store = new InMemorySignalStore(); store.registerDefinitions([speed]);
  store.appendFrame('a:0', 0, [decoded(speed, 0, 1)]); store.appendFrame('a:1', 2, [decoded(speed, 2, 2)]);
  store.appendEvents(speed.id, [{ timestamp: 0.5, endTimestamp: 1.5, kind: 'threshold', severity: 'warning', label: 'High' }]);
  const [series] = store.seriesSlice([speed.id], { start: 0, end: 1 }, 100);
  assert.deepEqual(series.events, [{ timestamp: 0.5, endTimestamp: 1.5, kind: 'threshold', severity: 'warning', label: 'High' }]);
});

test('Signal series identifies real gaps before display downsampling', () => {
  const store = new InMemorySignalStore(); store.registerDefinitions([speed]);
  for (let index = 0; index < 100; index++) store.appendFrame(`a:${index}`, index * 0.01, [decoded(speed, index * 0.01, index)]);
  for (let index = 0; index < 100; index++) store.appendFrame(`b:${index}`, 2 + index * 0.01, [decoded(speed, 2 + index * 0.01, index)]);
  const [series] = store.seriesSlice([speed.id], undefined, 12);
  assert.ok(series.samples.length <= 12);
  assert.deepEqual(series.gaps, [{ startTimestamp: 0.99, endTimestamp: 2 }]);
});

test('Signal series treats missing-quality samples as a gap boundary', () => {
  const store = new InMemorySignalStore(); store.registerDefinitions([speed]);
  store.appendSeries(speed, [
    { timestamp: 0, value: 1, quality: 'valid' },
    { timestamp: 1, value: 2, quality: 'missing' },
    { timestamp: 2, value: 3, quality: 'valid' },
  ]);
  const [series] = store.seriesSlice([speed.id], undefined, 10);
  assert.deepEqual(series.gaps, [{ startTimestamp: 0, endTimestamp: 2 }]);
  assert.equal(series.globalMinimum, 1);
  assert.equal(series.globalMaximum, 3);
});

test('incremental replacement preserves unrelated Signals and merges the same Frame row', () => {
  const store = new InMemorySignalStore(); store.registerDefinitions([speed, temperature]);
  store.appendFrame('shared', 1, [decoded(speed, 1, 10), decoded(temperature, 1, 20)]);
  const replacement = new InMemorySignalStore(); const updatedSpeed = { ...speed, name: 'Updated speed' };
  replacement.registerDefinitions([updatedSpeed]); replacement.appendFrame('shared', 1, [decoded(updatedSpeed, 1, 99)]); replacement.finalize();
  store.replaceDefinitions((definition) => definition.source.type === 'manual-can' && definition.source.frameDefinitionId === 'frame-a', replacement);
  const page = store.tablePage([speed.id, temperature.id], 0, 10);
  assert.equal(page.total, 1);
  assert.equal(page.rows[0].values.get(speed.id)?.value, 99);
  assert.equal(page.rows[0].values.get(temperature.id)?.value, 20);
  assert.equal(store.catalog().find((definition) => definition.id === speed.id)?.name, 'Updated speed');
});

test('measuredSignalIds lists only the Signals that have samples', () => {
  const store = new InMemorySignalStore(); store.registerDefinitions([speed, temperature]);
  store.appendFrame('a:0', 0, [decoded(speed, 0, 10)]); store.finalize();
  assert.deepEqual(store.measuredSignalIds(), [speed.id]); assert.equal(store.catalog().length, 2, 'the catalog still has every definition');
});

test('more than 2000 breaks are all kept: the line after the 2000th break is still drawn', () => {
  const store = new InMemorySignalStore(); store.registerDefinitions([speed]);
  const samples: { timestamp: number; value: number; quality: 'valid' }[] = [];
  // 2100 runs of 300 samples 10 ms apart, each followed by a pause in reception of 1 to 100 s. (Short runs after every
  // pause would be frames sent in bursts on events, not a periodic Signal with dropouts.)
  let start = 0;
  for (let run = 0; run < 2100; run++) { for (let index = 0; index < 300; index++) samples.push({ timestamp: start + index * 0.01, value: index, quality: 'valid' }); start += 2.99 + 1 + (run * 7919 % 1000) / 10; }
  store.appendSeries(speed, samples);
  const [all] = store.seriesSlice([speed.id], undefined, 50_000_000);
  assert.equal(all.gaps.length, 2099);
  const last = samples.length - 1;
  assert.equal(crossesSeriesGap(all.gaps, samples[last - 1].timestamp, samples[last].timestamp), false);
  // A screen-sized budget merges only breaks closer than one drawn point; it never reaches past the data.
  const [screen] = store.seriesSlice([speed.id], undefined, 4000);
  assert.ok(screen.gaps.length <= 4000);
  assert.ok(screen.gaps.at(-1)!.endTimestamp <= samples[last].timestamp);
  assert.equal(crossesSeriesGap(screen.gaps, samples[last - 1].timestamp, samples[last].timestamp), false);
});

test('Table width rows scan every row: the widest value and state name of each column, and first and last time', () => {
  const store = new InMemorySignalStore(); store.registerDefinitions([speed, temperature]);
  for (let index = 0; index < 3000; index++) {
    const value = index === 1777 ? 1234567 : index % 10;
    store.appendFrame(`a:${index}`, index, [decoded(speed, index, value), ...(index === 2222 ? [{ ...decoded(temperature, index, 1), sample: { timestamp: index, value: 1, quality: 'valid' as const, valueLabel: 'とても長い状態の名前' } }] : [])]);
  }
  store.finalize();
  const rows = store.tableWidthRows([speed.id, temperature.id]);
  const ids = rows.map((row) => row.id);
  assert.ok(ids.includes('a:1777')); assert.ok(ids.includes('a:2222'));
  assert.ok(ids.includes('a:0')); assert.ok(ids.includes('a:2999'));
  assert.ok(rows.length <= 8);
});

test('RAW decoded text cells count every Signal tag of a frame, wide characters twice', () => {
  const store = new InMemorySignalStore(); store.registerDefinitions([speed]);
  store.appendFrame('a:0', 0, [decoded(speed, 0, 12)]);
  store.appendFrame('a:1', 1, [{ ...decoded(speed, 1, 1), sample: { timestamp: 1, value: 1, quality: 'valid', valueLabel: '停止' } }]);
  // "Value=12 km/h" = 13 cells + 7 for separator and chip padding.
  assert.equal(store.frameTextCells('a:0'), 20);
  assert.equal(store.frameTextCells('a:1'), 12 + 4 + 3 + 7);
  assert.equal(store.frameTextCells('missing'), 0);
});

test('RAW decoded text cells leave Plugin Signals to the caller, which counts the tags the RAW log shows', () => {
  const plugin: SignalDefinition = { id: 'p:x', name: 'X', source: { type: 'plugin', pluginId: 'p', bindingId: 'b' } };
  const store = new InMemorySignalStore(); store.registerDefinitions([plugin]);
  store.appendFrame('p:0', 0, [{ definition: plugin, sample: { timestamp: 0, value: 0.1 + 0.2, quality: 'valid' } }]);
  assert.equal(store.frameTextCells('p:0'), 0);
});

test('Signals measured apart from frames (External CSV, MF4) get rows of their own times, shown in time order among frame rows', () => {
  const store = new InMemorySignalStore();
  const reference: SignalDefinition = { id: 'mdf:Ref:Speed', name: 'Speed', unit: 'm/s', source: { type: 'mdf-channel', group: 'Ref', channel: 'Speed' } };
  const ambient: SignalDefinition = { id: 'mdf:Ref:Temp', name: 'Temp', unit: '°C', source: { type: 'mdf-channel', group: 'Ref', channel: 'Temp' } };
  store.appendFrame('a:0', 0, [decoded(speed, 0, 10)]);
  store.appendFrame('a:1', 1, [decoded(speed, 1, 30)]);
  // Speed and Temp share 0.5; Temp alone has 0.75; one sample has no time and gets no row.
  store.appendSeriesRows('mdf:Ref', [
    { definition: reference, samples: [{ timestamp: 0.5, value: 1 }, { timestamp: 1.5, value: 3 }] },
    { definition: ambient, samples: [{ timestamp: Number.NaN, value: 0 }, { timestamp: 0.5, value: 20 }, { timestamp: 0.75, value: 21 }] },
  ]);
  store.finalize();
  const page = store.tablePage([speed.id, reference.id, ambient.id], 0, 10);
  assert.deepEqual(page.rows.map((row) => [row.timestamp, [...row.values].map(([id, sample]) => `${id}=${sample.value}`).join(' ')]), [
    [0, 'frame-a:speed=10'],
    [0.5, 'mdf:Ref:Speed=1 mdf:Ref:Temp=20'],
    [0.75, 'mdf:Ref:Temp=21'],
    [1, 'frame-a:speed=30'],
    [1.5, 'mdf:Ref:Speed=3'],
  ]);
  assert.equal(store.tablePage([ambient.id], 0, 10).total, 2);
});

test('merging rows in a few time-ordered runs gives the same stable order as sorting', async () => {
  const { mergedOrder, stableOrder } = await import('../src/core/storage/column');
  for (const runs of [1, 2, 3, 7, 70]) {
    const times = new Float64Array(Array.from({ length: runs }, (_, run) => Array.from({ length: 50 + run }, (_, i) => Math.floor((i * 7 + run * 3) / 4))).flat());
    assert.deepEqual(Array.from(mergedOrder(times, times.length)), Array.from(stableOrder(times.length, (left, right) => times[left] - times[right])), `${runs} runs`);
  }
});

test('a short run of rows added after many frame rows is merged in place, with the same rows, values and lookups as a full sort', () => {
  const build = (frames: number) => {
    const store = new InMemorySignalStore();
    for (let i = 0; i < frames; i++) store.appendFrame(`a:${i}`, i / 10, [decoded(speed, i / 10, i)]);
    const reference: SignalDefinition = { id: 'external:r:v', name: 'V', source: { type: 'external-csv', sourceId: 'r', column: 'v' } };
    store.appendSeriesRows('external:r', [{ definition: reference, samples: [0.05, 0.3, 0.3, 2.95].map((timestamp, i) => ({ timestamp, value: 100 + i })) }]);
    store.finalize();
    return { store, reference };
  };
  const { store, reference } = build(40);
  const page = store.tablePage([speed.id, reference.id], 0, 100);
  assert.equal(page.total, 44);
  const times = page.rows.map((row) => row.timestamp);
  assert.deepEqual(times, [...times].sort((left, right) => left - right));
  // At 0.3 the frame's row stays first, then the two added rows in the order they came.
  const at = page.rows.findIndex((row) => row.timestamp === 0.3);
  assert.deepEqual(page.rows.slice(at, at + 3).map((row) => [...row.values.values()].map((sample) => sample.value)), [[3], [101], [102]]);
  assert.deepEqual(store.samplesForFrame('a:5').map((item) => item.sample.value), [5]);
  assert.deepEqual(store.tablePage([reference.id], 0, 10).rows.map((row) => row.values.get(reference.id)!.value), [100, 101, 102, 103]);
});

test('a Signal whose intervals alternate short and long is one line, not a gap at every long interval', () => {
  // The same frame received twice per 20 ms cycle (0.3 ms apart), and a frame sent in bursts of three every 100 ms.
  for (const offsets of [[0, 0.0003], [0, 0.01, 0.02]]) {
    const cycle = offsets.length === 2 ? 0.02 : 0.1;
    const store = new InMemorySignalStore(); store.registerDefinitions([speed]);
    const samples: { timestamp: number; value: number; quality: 'valid' }[] = [];
    for (let index = 0; index < 3000; index++) for (const offset of offsets) samples.push({ timestamp: index * cycle + offset, value: index % 50, quality: 'valid' });
    store.appendSeries(speed, samples);
    assert.deepEqual(store.seriesSlice([speed.id], undefined, 1500)[0].gaps, []);
    assert.deepEqual(store.seriesSlice([speed.id], { start: 10, end: 11 }, 1500)[0].gaps, []);
  }
});

test('a pause in reception is still a gap when the Signal otherwise arrives in alternating intervals', () => {
  const store = new InMemorySignalStore(); store.registerDefinitions([speed]);
  const samples: { timestamp: number; value: number; quality: 'valid' }[] = [];
  for (let index = 0; index < 3000; index++) if (index < 1000 || index >= 1100) for (const offset of [0, 0.0003]) samples.push({ timestamp: index * 0.02 + offset, value: 1, quality: 'valid' });
  store.appendSeries(speed, samples);
  assert.deepEqual(store.seriesSlice([speed.id], undefined, 1500)[0].gaps, [{ startTimestamp: 999 * 0.02 + 0.0003, endTimestamp: 1100 * 0.02 }]);
});

test('a gap in a zoomed view stays a gap even when it is a large part of the view', () => {
  // 100 Hz with no reception from 0.99 s to 10 s; a view of little more than the gap holds only a few samples.
  const store = new InMemorySignalStore(); store.registerDefinitions([speed]);
  const samples: { timestamp: number; value: number; quality: 'valid' }[] = [];
  for (let index = 0; index < 2000; index++) if (index < 100 || index >= 1000) samples.push({ timestamp: index * 0.01, value: index, quality: 'valid' });
  store.appendSeries(speed, samples);
  for (const range of [{ start: 0.99, end: 10 }, { start: 0.99, end: 10.05 }, { start: 0.5, end: 10 }, { start: 0, end: 20 }]) {
    const [series] = store.seriesSlice([speed.id], range, 1500);
    assert.ok(crossesSeriesGap(series.gaps, 0.99, 10), `${range.start}–${range.end} s`);
  }
});

test('samples without a time, before or after a timed one, leave the timed sample its row and its value', () => {
  const reference: SignalDefinition = { id: 'mdf:Ref:Speed', name: 'Speed', unit: 'm/s', source: { type: 'mdf-channel', group: 'Ref', channel: 'Speed' } };
  for (const samples of [[{ timestamp: 1, value: 7 }, { timestamp: Number.NaN, value: 8 }, { timestamp: Number.NaN, value: 9 }], [{ timestamp: Number.NaN, value: 8 }, { timestamp: Number.NaN, value: 9 }, { timestamp: 1, value: 7 }]]) {
    const store = new InMemorySignalStore();
    store.appendSeriesRows('mdf:Ref', [{ definition: reference, samples }]);
    store.finalize();
    const page = store.tablePage([reference.id], 0, 10);
    assert.equal(page.total, 1);
    assert.equal(page.rows[0].timestamp, 1);
    assert.equal(page.rows[0].values.get(reference.id)?.value, 7);
  }
});

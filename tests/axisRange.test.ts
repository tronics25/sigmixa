import test from 'node:test';
import assert from 'node:assert/strict';
import { axisSpan, editableAxisSpan, readAxisRange } from '../src/core/signal/axisRange';
import { reportGraphs } from '../src/extension/report/reportGraphs';

test('an automatic end lies 5% outside the values, one set by hand is exact and is never crossed', () => {
  const values = { minimum: 10, maximum: 50 }; const manual = (range?: { minimum?: number; maximum?: number }) => axisSpan(values, { mode: 'manual', units: range ? { rpm: range } : {} }, 'rpm');
  for (const setting of [undefined, { mode: 'visible' }, { mode: 'global' }] as const) assert.deepEqual(axisSpan(values, setting, 'rpm'), { minimum: 8, maximum: 52 });
  assert.deepEqual(axisSpan(values, { mode: 'visible', includeZero: true }, 'rpm'), { minimum: -2.5, maximum: 52.5 });
  assert.deepEqual(manual(), { minimum: 8, maximum: 52 });
  assert.deepEqual(manual({}), { minimum: 8, maximum: 52 });
  assert.deepEqual(manual({ minimum: 0 }), { minimum: 0, maximum: 52 });
  assert.deepEqual(manual({ maximum: 40 }), { minimum: 8, maximum: 40 });
  assert.deepEqual(manual({ minimum: -1, maximum: 1 }), { minimum: -1, maximum: 1 });
  assert.deepEqual(manual({ minimum: 100 }), { minimum: 100, maximum: 105 });
  assert.deepEqual(manual({ maximum: 0 }), { minimum: -1, maximum: 0 });
});

test('a value that does not change is drawn inside its axis, also with one end set by hand', () => {
  const flat = (value: number) => ({ minimum: value, maximum: value });
  assert.deepEqual(axisSpan(flat(100), undefined, ''), { minimum: 95, maximum: 105 });
  assert.deepEqual(axisSpan(flat(-100), undefined, ''), { minimum: -105, maximum: -95 });
  assert.deepEqual(axisSpan(flat(0), undefined, ''), { minimum: -1, maximum: 1 });
  assert.deepEqual(axisSpan(flat(100), { mode: 'manual', units: { '': { minimum: 0 } } }, ''), { minimum: 0, maximum: 105 });
});

test('a shown span becomes numbers to edit that still hold it', () => {
  assert.deepEqual(editableAxisSpan({ minimum: 0, maximum: 120 }), { minimum: 0, maximum: 120 });
  assert.deepEqual(editableAxisSpan({ minimum: 0.1 + 0.2, maximum: 120.123456 }), { minimum: 0.3, maximum: 120.2 });
  assert.deepEqual(editableAxisSpan({ minimum: -0.00123456, maximum: 0.00123456 }), { minimum: -0.001235, maximum: 0.001235 });
  const large = editableAxisSpan({ minimum: 1e9 + 0.1234, maximum: 1e9 + 1 }); assert.ok(large.minimum! <= 1e9 + 0.1234 && large.maximum! >= 1e9 + 1 && large.maximum! - large.minimum! < 0.9);
});

test('settings of older files read as before, and only usable manual ranges are taken', () => {
  assert.deepEqual(readAxisRange(undefined), { mode: 'visible', includeZero: false });
  assert.deepEqual(readAxisRange({ mode: 'global', includeZero: true }), { mode: 'global', includeZero: true });
  // A `manual` from before it could be chosen was always shown as the visible values.
  assert.deepEqual(readAxisRange({ mode: 'manual', minimum: 1, maximum: 2 } as never), { mode: 'visible', includeZero: false });
  const stored = { mode: 'manual', includeZero: true, units: { 'km/h': { minimum: 0, maximum: 200 }, rpm: { maximum: 6000 }, V: { minimum: 5, maximum: 5 }, '': { minimum: '1', maximum: 3 } } };
  assert.deepEqual(readAxisRange(stored as never), { mode: 'manual', includeZero: true, units: { 'km/h': { minimum: 0, maximum: 200 }, rpm: { maximum: 6000 }, '': { maximum: 3 } } });
  assert.deepEqual(readAxisRange({ mode: 'visible', units: { rpm: { maximum: 6000 } } }).units, { rpm: { maximum: 6000 } }, 'kept while not used');
});

test('a report graph has the range of the screen', () => {
  const units = { 'km/h': { minimum: 0, maximum: 200 }, rpm: { maximum: 6000 } };
  const [graph] = reportGraphs({ visualizeViews: [{ id: 'g', kind: 'graph', name: 'Speed', settings: { chartSelectedIds: ['a'], chartAxisRange: { mode: 'manual', includeZero: true, units } } }] });
  assert.deepEqual(graph.axisRange, { mode: 'manual', includeZero: true, units });
});

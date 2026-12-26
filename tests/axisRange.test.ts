import test from 'node:test';
import assert from 'node:assert/strict';
import { editableAxisSpan, manualAxisSpan, readAxisRange } from '../src/core/signal/axisRange';
import { reportGraphs } from '../src/extension/report/reportGraphs';

test('an end left out is automatic, and never crosses the end that is set', () => {
  const shown = { minimum: 10, maximum: 50 };
  assert.deepEqual(manualAxisSpan(shown, undefined), shown);
  assert.deepEqual(manualAxisSpan(shown, {}), shown);
  assert.deepEqual(manualAxisSpan(shown, { minimum: 0 }), { minimum: 0, maximum: 50 });
  assert.deepEqual(manualAxisSpan(shown, { maximum: 40 }), { minimum: 10, maximum: 40 });
  assert.deepEqual(manualAxisSpan(shown, { minimum: -1, maximum: 1 }), { minimum: -1, maximum: 1 });
  assert.deepEqual(manualAxisSpan(shown, { minimum: 100 }), { minimum: 100, maximum: 105 });
  assert.deepEqual(manualAxisSpan(shown, { maximum: 0 }), { minimum: -1, maximum: 0 });
  assert.deepEqual(manualAxisSpan({ minimum: 5, maximum: 5 }, {}), { minimum: 5, maximum: 5 });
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

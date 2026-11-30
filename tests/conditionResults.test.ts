import test from 'node:test';
import assert from 'node:assert/strict';
import './support/canvasGlobals';
import { conditionGraphMarkers, conditionResultLabels } from '../src/webview/raw/conditionResults';
import { drawClipSpans } from '../src/webview/shared/clipSpans';
import { createSvgCanvas } from '../src/webview/shared/svgCanvas';

test('C202: graph markers follow the visible range and keep the selected result number', () => {
  const hits = Array.from({ length: 2_001 }, (_, index) => ({ start: index, end: index + 0.001 }));
  const full = conditionGraphMarkers(hits, undefined, 2_000);
  assert.equal(full.visible, 2_001);
  assert.equal(full.markers.length, 2_000);
  assert.equal(full.markers.find((marker) => marker.highlighted)?.name, '#2001');

  const view = { start: 1_999.5, end: 2_000.5 };
  const zoomed = conditionGraphMarkers(hits, view, 2_000);
  assert.equal(zoomed.visible, 1);
  assert.deepEqual(zoomed.markers.map((marker) => marker.name), ['#2001']);

  const vector = createSvgCanvas(200, 100);
  drawClipSpans(vector.context, zoomed.markers, view, (time) => (time - view.start) * 200, 20, 60, '#d18616');
  assert.match(vector.toSvg(), />#2001<\/text>/, 'even a subpixel interval has a readable selected label');
});

test('C203: short intervals keep distinct start and end labels and a nonzero duration', () => {
  const hit = { start: 1, end: 1.0002 };
  const start = 1_788_084_000;
  const reference = { start, offset: start };
  assert.deepEqual(conditionResultLabels(hit, 'relative', reference), ['1.000000 s', '1.000200 s', '0.000200 s']);
  assert.deepEqual(conditionResultLabels(hit, 'datetime', reference), ['10:00:01.000000', '10:00:01.000200', '0.000200 s']);
  assert.deepEqual(conditionResultLabels({ start: 0, end: 0.000000001 }, 'datetime', reference), ['10:00:00.000000000', '10:00:00.000000001', '0.000000001 s']);
  assert.deepEqual(conditionResultLabels({ start: 10, end: 20 }, 'relative', undefined), ['10.000 s', '20.000 s', '10.000 s']);
});

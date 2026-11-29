import test from 'node:test';
import assert from 'node:assert/strict';
import { rawFormPart, rawFormShows, rawTimeRange } from '../src/webview/raw/rawFormParts';

const shows = (...parts: string[]) => rawFormShows(parts.map((part) => rawFormPart(part, parts.length === 1)));

test('the RAW form shows inclusive time bounds; > and < are edited in the box', () => {
  assert.equal(shows('time >= 10', 'time <= 20', 'dir == Rx', 'ch == 1', 'decoded', '"Door"'), true);
  assert.equal(shows('time > 10'), false);
  assert.equal(shows('time < 20'), false);
  assert.equal(shows('time >= 10', 'time < 20'), false);
  assert.equal(shows('[Speed] > 10'), true, 'a Signal row is the form\'s own');
});

test('in the box, every time bound applies: the range keeps the strictest of each side', () => {
  const range = (...parts: string[]) => { const { from, to } = rawTimeRange(parts.map((part) => rawFormPart(part, false))); return [from && `${from.exclusive ? '>' : '>='} ${from.value}`, to && `${to.exclusive ? '<' : '<='} ${to.value}`]; };
  assert.deepEqual(range('time > 10', 'time >= 10'), ['> 10', undefined]);
  assert.deepEqual(range('time >= 10', 'time > 10'), ['> 10', undefined]);
  assert.deepEqual(range('time <= 20', 'time < 20', 'time < 30'), [undefined, '< 20']);
  assert.deepEqual(range('time > 9', 'time >= 11', 'dir == Rx'), ['>= 11', undefined]);
});

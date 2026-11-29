import test from 'node:test';
import assert from 'node:assert/strict';
import { rawFormPart, rawFormShows, rawRepeatedPart, rawTimeRange } from '../src/webview/raw/rawFormParts';
import { parseCondition } from '../src/core/condition/conditionExpression';
import { ConditionRunner, type ConditionFrame } from '../src/core/condition/conditionEngine';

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

test('a form field written twice is edited in the box: ch and dir stay conditions as written, so contradictions match nothing', () => {
  for (const parts of [['ch == 1', 'ch == 2'], ['dir == Rx', 'dir == Tx'], ['time >= 10', 'time >= 12'], ['time <= 20', 'time <= 30'], ['decoded', 'bus events'], ['"Door"', '/Lock/']]) {
    assert.equal(shows(...parts), false, parts.join(' and '));
  }
  assert.equal(shows('ch == 1', 'dir == Rx', 'time >= 10', 'time <= 20'), true, 'each field once');
  // In the box, `dir` and `ch` are not the form's: they are the condition, read from each row.
  const matches = (text: string, channel: number, direction: 'Rx' | 'Tx') => {
    const frame = { canId: 0x100, channel, direction, dlcCode: 8, data: new Uint8Array(8), timestamp: 1 } as ConditionFrame;
    return new ConditionRunner(parseCondition(text).node!, new Map(), () => undefined).evaluate(1, frame);
  };
  for (const [channel, direction] of [[1, 'Rx'], [2, 'Rx'], [1, 'Tx'], [2, 'Tx']] as const) {
    assert.equal(matches('ch == 1 and ch == 2', channel, direction), false);
    assert.equal(matches('dir == Rx and dir == Tx', channel, direction), false);
  }
  // Time bounds keep their intersection.
  assert.deepEqual(rawTimeRange(['time >= 10', 'time >= 12'].map((part) => rawFormPart(part, false))).from, { side: 'from', value: '12', exclusive: false });
  // The frame filter and the keyword cannot be conditions: written twice, the box says to write them once.
  const repeated = (...parts: string[]) => rawRepeatedPart(parts.map((part) => rawFormPart(part, parts.length === 1)));
  assert.equal(repeated('decoded', 'ch == 1', 'bus events'), 2);
  assert.equal(repeated('"Door"', '"Lock"'), 1);
  assert.equal(repeated('ch == 1', 'ch == 2', 'decoded', '"Door"'), undefined, 'ch twice is a condition, not a mistake');
});

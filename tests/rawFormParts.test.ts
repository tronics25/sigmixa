import test from 'node:test';
import assert from 'node:assert/strict';
import { joinConditionForm, splitConditionParts } from '../src/webview/shared/conditionForm';
import { rawBoxFilter, rawBoxParts, rawFormPart, rawFormShows, rawRepeatedPart, rawTimeRange } from '../src/webview/raw/rawFormParts';
import { boxTimestamp, setTimeDisplayMode, setTimeReference } from '../src/webview/shared/timeDisplay';
import type { TimeDisplayMode, TimeReference } from '../src/core/time/timeFormat';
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

const seconds = (value: string) => Number(value);

test('C189: the box is the only source of the RAW filter: an expression replaced by another keeps nothing of the one before', () => {
  assert.deepEqual(rawBoxFilter('time > 100', seconds), { condition: '', timeStart: 100, timeStartExclusive: true });
  // Replaced by an expression with `or` (the form shows nothing of it): only the new expression filters.
  assert.deepEqual(rawBoxFilter('ch == 1 or ch == 2', seconds), { condition: 'ch == 1 or ch == 2' });
  assert.deepEqual(rawBoxFilter('dir == Rx and dir == Tx', seconds), { condition: 'dir == Rx and dir == Tx' });
  assert.deepEqual(rawBoxFilter('[Speed] > 1 or "Door"', seconds), { condition: '[Speed] > 1 or "Door"' });
  assert.deepEqual(rawBoxFilter('', seconds), { condition: '' });
  // The form's own parts, when each is written once, are filters; the rest is the condition.
  assert.deepEqual(rawBoxFilter('dir == Rx and ch == 2 and time >= 1 and time <= 3 and decoded and [Speed] > 1 and "Door"', seconds), {
    condition: 'dir == Rx and ch == 2 and [Speed] > 1', direction: 'Rx', channel: 2, timeStart: 1, timeEnd: 3, decoded: 'true', keyword: 'Door', regex: false,
  });
  // Edited in the box: dir and ch stay the condition, the time range is the strictest bound of each side.
  assert.deepEqual(rawBoxFilter('dir == Rx and time > 10 and time >= 12 and /Lo+ck/', seconds), { condition: 'dir == Rx', timeStart: 12, keyword: 'Lo+ck', regex: true });
});

test('C190: time in the RAW box is seconds from the measurement start, whatever format the table shows times in', () => {
  const at = (reference: TimeReference, mode: TimeDisplayMode) => { setTimeReference(reference); setTimeDisplayMode(mode); return rawBoxFilter('time > 10 and time <= 20', boxTimestamp); };
  try {
    // An ASC log: timestamps are seconds from the start. A BLF log: clock seconds, the measurement started at `start`.
    for (const [reference, start] of [[{ start: 1_700_000_000, offset: 1_700_000_000, utcOffsetMinutes: 540 }, 0], [{ start: 1_700_000_000, offset: 0, utcOffsetMinutes: 540 }, 1_700_000_000]] as const) {
      const expected = { condition: '', timeStart: start + 10, timeStartExclusive: true, timeEnd: start + 20 };
      for (const mode of ['relative', 'datetime', 'unix'] as const) assert.deepEqual(at(reference, mode), expected, `${JSON.stringify(reference)} shown as ${mode}`);
    }
  } finally { setTimeReference(undefined); setTimeDisplayMode(undefined); }
});


test('RAW form filters apply to all the branches of its Signal OR', () => {
  const signals = splitConditionParts('[Speed] > 10 or [Gear] == 2 and [Speed] < 5').parts;
  const text = joinConditionForm(['dir == Rx', 'time >= 1'], signals, ['/Door and Lock/']);
  assert.equal(text, 'dir == Rx and time >= 1 and ([Speed] > 10 or [Gear] == 2 and [Speed] < 5) and /Door and Lock/');
  const filter = rawBoxFilter(text, seconds);
  assert.deepEqual(filter, { direction: 'Rx', timeStart: 1, condition: 'dir == Rx and ([Speed] > 10 or [Gear] == 2 and [Speed] < 5)', keyword: 'Door and Lock', regex: true });
  const node = parseCondition(filter.condition).node;
  assert.ok(node?.kind === 'and'); assert.equal(node.items.at(-1)!.kind, 'or');
});

test('the RAW duration field holds the Signal expression while frame and keyword filters stay outside it', () => {
  const rows = splitConditionParts('[Speed] > 20 or [Gear] == 2').parts;
  const hold = { value: '500', unit: 'ms' } as const;
  const grouped = '([Speed] > 20 or [Gear] == 2 for 500ms)';
  const withFilters = joinConditionForm(['dir == Rx', 'time >= 10'], rows, ['/Door/'], hold);
  assert.equal(withFilters, `dir == Rx and time >= 10 and ${grouped} and /Door/`);
  assert.deepEqual(rawBoxFilter(withFilters, seconds), { condition: `dir == Rx and ${grouped}`, direction: 'Rx', timeStart: 10, keyword: 'Door', regex: true });
  const parsed = parseCondition(rawBoxFilter(withFilters, seconds).condition).node;
  assert.ok(parsed?.kind === 'and'); const last = parsed.items.at(-1)!;
  assert.equal(last.kind === 'hold' && last.item.kind, 'or');
  const withOnlyKeyword = joinConditionForm([], rows, ['/Door/'], hold);
  assert.equal(rawBoxParts(withOnlyKeyword).locked, false, 'a parenthesized hold and keyword can both be edited');
  assert.deepEqual(rawBoxFilter(withOnlyKeyword, seconds), { condition: grouped, keyword: 'Door', regex: true });
  assert.equal(joinConditionForm(['dir == Rx'], [], [], hold), 'dir == Rx', 'no Signal expression to add a duration to');

  const typed = 'dir == Rx and [Speed] > 20 for 500ms';
  assert.equal(rawBoxParts(typed).locked, true, 'a typed hold across RAW direction and Signal must retain its scope');
  assert.deepEqual(rawBoxFilter(typed, seconds), { condition: typed });
});

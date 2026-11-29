import test from 'node:test';
import assert from 'node:assert/strict';
import { ChunkedFrameStore, type FrameFilter } from '../src/core/frame/frameStore';
import { busEventMatches } from '../src/core/frame/busEventRows';
import type { CanFrame } from '../src/core/frame/canFrame';
import type { BusEvent } from '../src/core/frame/busEvent';
import { rawTimeBound, rawTimeBoundText, stricterTimeBound, type RawTimeBound } from '../src/webview/raw/rawTimeBounds';

const frame = (timestamp: number): CanFrame => ({ id: `s:${timestamp}`, sourceId: 's', timestamp, canId: 0x100, extended: false, direction: 'Rx', channel: 1, dlcCode: 1, dataLength: 1, data: new Uint8Array([timestamp]) });

/** What the RAW Log's form sends for a part of its condition box: the bound, kept strict when written with `>` or `<`. */
function filterOf(part: string): FrameFilter {
  const bound = rawTimeBound(part); assert.ok(bound, part);
  return bound.side === 'from' ? { timeStart: Number(bound.value), ...(bound.exclusive ? { timeStartExclusive: true } : {}) } : { timeEnd: Number(bound.value), ...(bound.exclusive ? { timeEndExclusive: true } : {}) };
}

test('the RAW Log\'s time bounds keep > and < strict: the row at exactly the bound is left out', () => {
  const store = new ChunkedFrameStore(); store.append([frame(9), frame(10), frame(11)]);
  const times = (part: string) => store.query({ offset: 0, limit: 10, filter: filterOf(part) }).rows.map((row) => row.timestamp);
  assert.deepEqual(times('time > 10'), [11]);
  assert.deepEqual(times('time >= 10'), [10, 11]);
  assert.deepEqual(times('time < 10'), [9]);
  assert.deepEqual(times('time <= 10'), [9, 10]);
  // The form writes back what was typed, operator included.
  for (const part of ['time > 10', 'time >= 10', 'time < 10', 'time <= 10']) assert.equal(rawTimeBoundText(rawTimeBound(part)!), part);
  // Bus events at the bound follow the same rule.
  const event = { kind: 'errorFrame', timestamp: 10, channel: 1 } as BusEvent;
  assert.equal(busEventMatches(event, filterOf('time > 10')), false);
  assert.equal(busEventMatches(event, filterOf('time >= 10')), true);
  assert.equal(busEventMatches(event, filterOf('time < 10')), false);
  assert.equal(busEventMatches(event, filterOf('time <= 10')), true);
});

test('several time bounds on one side give their intersection: the strictest, and at the same time the strict one', () => {
  const store = new ChunkedFrameStore(); store.append([frame(9), frame(10), frame(11), frame(19), frame(20), frame(21)]);
  /** What the form keeps of the box's parts, in the order they are read. */
  const kept = (parts: readonly string[]) => {
    const sides: { from?: RawTimeBound; to?: RawTimeBound } = {};
    for (const part of parts) { const bound = rawTimeBound(part)!; sides[bound.side] = stricterTimeBound(sides[bound.side], bound); }
    return Object.values(sides).map((bound) => rawTimeBoundText(bound!));
  };
  const times = (parts: readonly string[]) => store.query({ offset: 0, limit: 10, filter: Object.assign({}, ...kept(parts).map(filterOf)) }).rows.map((row) => row.timestamp);
  assert.deepEqual(times(['time > 10', 'time >= 10']), [11, 19, 20, 21]);
  assert.deepEqual(times(['time >= 10', 'time > 10']), [11, 19, 20, 21]);
  assert.deepEqual(times(['time < 20', 'time <= 20']), [9, 10, 11, 19]);
  assert.deepEqual(times(['time <= 20', 'time < 20']), [9, 10, 11, 19]);
  // The larger start and the smaller end, whatever their operators.
  assert.deepEqual(times(['time > 9', 'time >= 11', 'time <= 21', 'time < 20']), [11, 19]);
  assert.deepEqual(times(['time >= 11', 'time > 9', 'time < 20', 'time <= 21']), [11, 19]);
  assert.deepEqual(kept(['time >= 10', 'time > 10', 'time <= 20', 'time < 20']), ['time > 10', 'time < 20']);
});

test('C195: in a BLF log two rows 0.24 µs apart are different times, alike for the condition, the time bounds and bus events', () => {
  const START = Date.UTC(2026, 7, 30, 10, 0, 0) / 1000; const LATER = START + 2 ** -22;
  assert.ok(LATER > START && LATER - START < 2.5e-7);
  const BLF = { start: START, offset: 0 };
  const event = (timestamp: number): BusEvent => ({ timestamp, channel: 1, kind: 'errorFrame' } as BusEvent);
  const strictStart: FrameFilter = { timeStart: START, timeStartExclusive: true };
  const store = new ChunkedFrameStore(); store.append([frame(START), frame(LATER)]);
  assert.deepEqual(store.query({ offset: 0, limit: 10, filter: strictStart }, { cacheKey: '', timeReference: BLF }).rows.map((row) => row.timestamp), [LATER], 'frames, time bound');
  for (const filter of [{ condition: 'time > 0' }, strictStart]) {
    assert.deepEqual([START, LATER].filter((timestamp) => busEventMatches(event(timestamp), filter, [], BLF)), [LATER], JSON.stringify(filter));
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { ChunkedFrameStore, type FrameFilter } from '../src/core/frame/frameStore';
import { busEventMatches } from '../src/core/frame/busEventRows';
import type { CanFrame } from '../src/core/frame/canFrame';
import type { BusEvent } from '../src/core/frame/busEvent';
import { rawTimeBound, rawTimeBoundText } from '../src/webview/raw/rawTimeBounds';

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

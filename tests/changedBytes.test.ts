import test from 'node:test';
import assert from 'node:assert/strict';
import { changedBytes } from '../src/core/frame/changedBytes';
import { ChunkedFrameStore } from '../src/core/frame/frameStore';
import type { CanFrame } from '../src/core/frame/canFrame';
import { changedRanges } from '../src/webview/raw/rawBytes';

const frame = (index: number, rest: Partial<CanFrame> = {}): CanFrame => ({ id: `s:${index}`, sourceId: 's', timestamp: index, canId: 1, extended: false, direction: 'Rx', channel: 1, dlcCode: 1, dataLength: 1, data: Uint8Array.of(index & 255), ...rest });

test('changed bytes are those that differ or that the frame before did not have', () => {
  assert.equal(changedBytes(Uint8Array.of(1, 2), undefined), undefined, 'the first frame has no marks');
  assert.equal(changedBytes(Uint8Array.of(1, 2), Uint8Array.of(1, 2)), undefined);
  assert.deepEqual(changedBytes(Uint8Array.of(1, 9, 3, 4), Uint8Array.of(1, 2)), [1, 2, 3]);
  assert.equal(changedBytes(Uint8Array.of(1), Uint8Array.of(1, 2)), undefined, 'a shorter frame marks nothing it does not have');
  assert.equal(changedBytes(new Uint8Array(), Uint8Array.of(1)), undefined);
  assert.deepEqual(changedBytes(Uint8Array.of(0), new Uint8Array()), [0]);
});

test('neighbouring changed bytes are one range of the text', () => {
  assert.deepEqual(changedRanges([0, 1, 3]), [[0, 5], [9, 11]]); assert.deepEqual(changedRanges(undefined), []);
});

test('the frame before has the same CAN ID, kind of ID, channel and direction', () => {
  const store = new ChunkedFrameStore(3);
  store.append([frame(0), frame(1, { extended: true }), frame(2, { channel: 2 }), frame(3, { direction: 'Tx' }), frame(4, { canId: 2 }), frame(5), frame(6, { extended: true }), frame(7, { channel: 2 }), frame(8, { direction: 'Tx' })]);
  assert.deepEqual(Array.from({ length: 9 }, (_, ordinal) => store.previousOrdinal(ordinal)), [undefined, undefined, undefined, undefined, undefined, 0, 1, 2, 3]);
  assert.equal(store.previousOrdinal(-1), undefined); assert.equal(store.previousOrdinal(9), undefined);
});

test('a frame far behind others of its ID is found, also after more frames come and after clearing', () => {
  const store = new ChunkedFrameStore(100); const brute = (list: CanFrame[], at: number) => { for (let back = at - 1; back >= 0; back--) if (list[back].canId === list[at].canId && list[back].channel === list[at].channel && list[back].direction === list[at].direction) return back; return undefined; };
  const all = Array.from({ length: 6000 }, (_, index) => frame(index, { canId: index % 5 === 0 ? 7 : 1, channel: index % 1700 === 3 ? 300 : 1, direction: index % 900 === 1 ? 'Tx' : 'Rx' }));
  const check = (count: number) => { for (let at = 0; at < count; at++) assert.equal(store.previousOrdinal(at), brute(all, at), `frame ${at} of ${count}`); };
  store.append(all.slice(0, 2500)); check(2500);
  store.append(all.slice(2500)); check(6000);
  store.clear(); store.append(all.slice(0, 10)); check(10);
});

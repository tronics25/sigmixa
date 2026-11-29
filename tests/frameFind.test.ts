import test from 'node:test';
import { strict as assert } from 'node:assert';
import { arrayMatches, findTarget, FrameFindScan, matchIndexOf, matchRow, type FindMatches } from '../src/core/frame/frameFind';
import type { CanFrame } from '../src/core/frame/canFrame';

test('findTarget goes to the next or previous match and wraps around once every row is searched', () => {
  const matches = arrayMatches([3, 7, 12]);
  assert.equal(findTarget(matches, 0, 'first', true), 0);
  assert.equal(findTarget(matches, 7, 'first', true), 1, 'first: at the row itself');
  assert.equal(findTarget(matches, 7, 'next', true), 2);
  assert.equal(findTarget(matches, 12, 'next', true), 0, 'wraps to the first');
  assert.equal(findTarget(matches, 3, 'previous', true), 2, 'wraps to the last');
  assert.equal(findTarget(matches, 8, 'previous', true), 1);
  assert.equal(findTarget(matches, undefined, 'next', true), 0);
  assert.equal(findTarget(matches, undefined, 'previous', true), 2);
  assert.equal(findTarget(arrayMatches([]), 0, 'next', true), undefined, 'no match');
  // While rows are still being searched a match past the end may come: no wrap yet.
  assert.equal(findTarget(matches, 12, 'next', false), undefined);
  assert.equal(findTarget(matches, 3, 'previous', false), undefined);
  assert.equal(findTarget(matches, 4, 'next', false), 1);
});

test('matchRow finds a match\'s row from counts alone, and matchIndexOf says which match a row is', () => {
  const rows = [2, 5, 6, 40];
  const counted: FindMatches = { length: rows.length, lowerBound: (row) => rows.filter((value) => value < row).length };
  assert.deepEqual(rows.map((_, index) => matchRow(counted, index, 50)), rows);
  assert.equal(matchIndexOf(counted, 6, 50), 2);
  assert.equal(matchIndexOf(counted, 7, 50), undefined);
  assert.equal(matchIndexOf(arrayMatches(rows), 40, 50), 3);
  assert.equal(matchIndexOf(arrayMatches(rows), undefined, 50), undefined);
});

test('FrameFindScan counts rows among the filter\'s frames, in steps, and reads frames that come later', () => {
  const frames: CanFrame[] = Array.from({ length: 2000 }, (_, index) => ({ id: String(index), timestamp: index, canId: index % 4, extended: false, direction: 'Rx', channel: 1, dlc: 1, dlcCode: 1, dataLength: 1, data: new Uint8Array([index % 256]) } as unknown as CanFrame));
  const source = { size: 1000, frame: (ordinal: number) => frames[ordinal] };
  let made = 0;
  // The filter shows even CAN IDs; the search wants CAN ID 2 (every second shown row, from row 1).
  const scan = new FrameFindScan(source, (_, frame) => { made++; return frame()!.canId % 2 === 0; }, (_, frame) => frame()!.canId === 2);
  scan.step(0);
  assert.ok(!scan.complete && scan.count > 0, 'a step reads part of the log');
  while (!scan.step(5)) { /* reads on */ }
  assert.equal(scan.filtered, 500); assert.equal(scan.count, 250);
  assert.deepEqual([scan.rowAt(0), scan.rowAt(1), scan.rowAt(249)], [1, 3, 499]);
  assert.equal(made, 1000, 'each frame is made once for both tests');
  assert.equal(scan.lowerBound(4), 2);
  source.size = 2000; assert.ok(!scan.complete, 'frames read later are searched too');
  while (!scan.step(5)) { /* reads on */ }
  assert.equal(scan.count, 500); assert.equal(scan.rowAt(499), 999);
  const everyRow = new FrameFindScan(source, undefined, (ordinal) => ordinal % 500 === 0);
  everyRow.step(1000); assert.deepEqual([everyRow.count, everyRow.rowAt(3)], [4, 1500], 'without a filter rows are frames');
});

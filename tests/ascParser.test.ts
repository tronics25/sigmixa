import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAscLine } from '../src/parsers/asc/ascLineParser';

const context = { sourceId: 'fixture', line: 1, sequence: 0, base: 'hex' as const };

test('parses Classic CAN without changing the original timestamp', () => {
  const result = parseAscLine(' 12.345600 1 181 Rx d 3 01 A2 ff', context);
  assert.equal(result.type, 'frame');
  if (result.type !== 'frame') return;
  assert.equal(result.frame.timestamp, 12.3456);
  assert.equal(result.frame.dlcCode, 3);
  assert.equal(result.frame.dataLength, 3);
  assert.deepEqual(Array.from(result.frame.data), [1, 0xa2, 0xff]);
});

test('parses CAN FD DLC code separately from actual length', () => {
  const result = parseAscLine('3.5 CANFD 2 Tx 18FF00A1x FrameName 1 0 f 12 00 01 02 03 04 05 06 07 08 09 0A 0B', context);
  assert.equal(result.type, 'frame');
  if (result.type !== 'frame') return;
  assert.equal(result.frame.extended, true);
  assert.equal(result.frame.dlcCode, 15);
  assert.equal(result.frame.dataLength, 12);
});

test('reports malformed rows rather than silently dropping them', () => {
  const result = parseAscLine('this is not a frame', context);
  assert.equal(result.type, 'diagnostic');
  if (result.type === 'diagnostic') assert.equal(result.diagnostic.code, 'ASC_UNSUPPORTED_ROW');
});

test('does not zero-fill a truncated payload', () => {
  const result = parseAscLine('1.0 1 123 Rx d 4 01 02', context);
  assert.equal(result.type, 'diagnostic');
});

test('reads the standard Vector ASC header and footer lines without a warning', () => {
  for (const line of [
    'Begin Triggerblock Sat Nov 28 04:59:46.401 2026', 'begin triggerblock', 'Begin TriggerBlock',
    ' 0.000000 Start of measurement', 'Start of measurement', '   12.5 start of measurement',
    'End TriggerBlock', 'End Triggerblock  ',
    'internal events logged', 'no internal events logged', '// version 9.0.0', 'timestamps absolute',
  ]) assert.deepEqual(parseAscLine(line, context), { type: 'ignored' }, line);
});

test('still warns about rows that only begin like a standard line', () => {
  for (const line of ['End TriggerBlock 1 123 Rx d 1 00', '0.0 Start of measurement now', '1.0 1 Start of measurement']) {
    const result = parseAscLine(line, context);
    assert.equal(result.type, 'diagnostic', line);
  }
});

test('warns about a standard-looking line with words a writer does not put there (whole line must match)', () => {
  for (const line of [
    'Begin Triggerblock extra words here', 'Begin Triggerblock Sat Nov 28 04:59:46.401 2026 trailing', 'Begin TriggerBlockX',
    'internal events logged and more', 'no internal events', 'internal events', 'timestamps absolute later', 'timestamps sometimes',
    'base hex timestamps absolute extra', 'base octal',
  ]) assert.equal(parseAscLine(line, context).type, 'diagnostic', line);
});

test('the standard base and date lines are still read silently', () => {
  for (const [line, base] of [['base hex  timestamps absolute', 'hex'], ['base dec timestamps relative', 'dec'], ['Base Hex', 'hex'], ['timestamps relative', undefined]] as const) {
    const result = parseAscLine(line, context);
    assert.deepEqual(result, base ? { type: 'base', base } : { type: 'ignored' }, line);
  }
  assert.equal(parseAscLine('date Sat Nov 28 04:59:46.390 2026', context).type, 'date');
  assert.equal(parseAscLine('date Sat Nov 28 04:59:46.390 pm 2026', context).type, 'date');
});

test('a date line whose date cannot be read is reported as an unsupported row, not skipped', () => {
  for (const line of ['date unreadable', 'date', 'date Sun Feb 30 12:00:00 2026', 'date Sun Aug 30 25:00:00 2026', 'date Sat Nov 28 04:59:46.390 2026 trailing', 'DATE 2026-11-28 04:59:46']) {
    const result = parseAscLine(line, context);
    assert.equal(result.type, 'diagnostic', line);
    if (result.type === 'diagnostic') assert.equal(result.diagnostic.code, 'ASC_UNSUPPORTED_ROW', line);
  }
});

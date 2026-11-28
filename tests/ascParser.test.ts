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

test('ASC error frames and controller error states are read as bus events', async () => {
  const { busEventOf } = await import('../src/core/frame/busEvent');
  const context = { sourceId: 'bus.asc', line: 1, sequence: 0, base: 'hex' as const };
  const event = (line: string) => { const result = parseAscLine(line, context); return result.type === 'diagnostic' ? busEventOf(result.diagnostic) : result.type; };
  assert.deepEqual(event('   1.500000 1  ErrorFrame'), { timestamp: 1.5, channel: 1, kind: 'errorFrame' });
  assert.deepEqual(event('   1.600000 2  ErrorFrame  ECC: 10100010'), { timestamp: 1.6, channel: 2, kind: 'errorFrame', text: 'ECC: 10100010' });
  assert.deepEqual(event('   1.700000 CANFD   1 Rx ErrorFrame Stuff Error 0 0 0 Data 0 0 0 0 0'), { timestamp: 1.7, channel: 1, kind: 'errorFrame', direction: 'Rx', errorType: 'Stuff error' });
  assert.deepEqual(event('   1.800000 CANFD   1 Tx ErrorFrame 0 0 0'), { timestamp: 1.8, channel: 1, kind: 'errorFrame', direction: 'Tx' });
  assert.deepEqual(event('   2.000000 CAN 1 Status:chip status error passive - TxErr: 128 RxErr: 0'), { timestamp: 2, channel: 1, kind: 'errorPassive', tec: 128, rec: 0 });
  assert.deepEqual(event('   2.100000 CAN 1 Status:chip status warning level - TxErr: 96 RxErr: 0'), { timestamp: 2.1, channel: 1, kind: 'errorWarning', tec: 96, rec: 0 });
  assert.deepEqual(event('   2.200000 CAN 1 Status:chip status busoff'), { timestamp: 2.2, channel: 1, kind: 'busOff' });
  assert.deepEqual(event('   2.300000 CAN 1 Status:chip status error active'), { timestamp: 2.3, channel: 1, kind: 'errorActive' });
  // Counters alone give the state.
  assert.deepEqual(event('   2.400000 CAN 3 Status:TxErr: 0 RxErr: 130'), { timestamp: 2.4, channel: 3, kind: 'errorPassive', tec: 0, rec: 130 });
  // A status line that says nothing about the state stays an unsupported row.
  const other = parseAscLine('   2.500000 CAN 1 Status:something else', context);
  assert.equal(other.type === 'diagnostic' && other.diagnostic.code, 'ASC_UNSUPPORTED_ROW');
});

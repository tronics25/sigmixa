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

test('reads the measurement rows CANoe writes (statistics, system variables, triggers, J1939 TP, Tx requests) without a warning', () => {
  for (const line of [
    '   7.006470 2  Statistic: D 0 R 0 XD 0 XR 0 E 0 O 0 B 0.00%', '  18.015997 1  Statistic: D 2 R 0 XD 0 XR 0 E 0 O 0 B 0.04%',
    '   6.836299    SV: 2 0 1 ::ZST::BusType = 0', '   6.836299 TriggerEvent: TriggerBlock[Logging] Start DirectLogging',
    '   3.297743 1  J1939TP FEE3p        6    0  0   -   Rx   d 23 A0 0F A6 60 3B D1 40',
    '   2.699961 2  400             TxRq d 8 0C 02 A0 04 04 04 00 00  Length = 0 BitCount = 0 ID = 1024',
  ]) assert.deepEqual(parseAscLine(line, context), { type: 'ignored' }, line);
});

test('a remote frame written without its DLC is read with DLC 0', () => {
  const result = parseAscLine('   2.520002 3 200 Tx r Length = 1704000 BitCount = 145 ID = 88888888x', context);
  assert.equal(result.type, 'frame');
  if (result.type !== 'frame') return;
  assert.deepEqual([result.frame.canId, result.frame.channel, result.frame.dlcCode, result.frame.dataLength], [0x200, 3, 0, 0]);
  const withDlc = parseAscLine('   2.584921 4 300 Tx r 8 Length = 1704000', context);
  assert.ok(withDlc.type === 'frame' && withDlc.frame.dlcCode === 8 && withDlc.frame.dataLength === 0);
  // A data frame still needs its DLC.
  assert.equal(parseAscLine('   2.6 1 300 Rx d Length = 1', context).type, 'diagnostic');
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

test('ASC error frames and controller error states are read as bus events', async () => {
  const { busEventOf } = await import('../src/core/frame/busEvent');
  const context = { sourceId: 'bus.asc', line: 1, sequence: 0, base: 'hex' as const };
  const event = (line: string) => { const result = parseAscLine(line, context); return result.type === 'diagnostic' ? busEventOf(result.diagnostic) : result.type; };
  assert.deepEqual(event('   1.500000 1  ErrorFrame'), { timestamp: 1.5, channel: 1, kind: 'errorFrame' });
  // The SJA1000 ECC register: error code (bits 7-6) and direction (bit 5).
  assert.deepEqual(event('   1.600000 2  ErrorFrame  ECC: 10100010'), { timestamp: 1.6, channel: 2, kind: 'errorFrame', errorType: 'Stuff error', direction: 'Rx' });
  // Vector's details, as in the BLF CanErrorFrameExt: ID, direction and error from CodeExt, the position when Flags says so.
  assert.deepEqual(event('   1.610000 2  ErrorFrame Flags = 0xe CodeExt = 0x20a2 Code = 0x82 ID = 0 DLC = 0 Position = 5 Length = 11300'), { timestamp: 1.61, channel: 2, kind: 'errorFrame', canId: 0, extended: false, direction: 'Rx', errorType: 'Stuff error', position: 5 });
  assert.deepEqual(event('   1.620000 2  ErrorFrame\tFlags = 0xfffe\tCodeExt = 0x31d9\tCode = 0xc7\tID = 0x400\tDLC = 8\tPosition = 99\tLength = 1110015\tData = 0xc  0x2  0xa0  0x4  0x4  0x4  0  0'), { timestamp: 1.62, channel: 2, kind: 'errorFrame', canId: 0x400, extended: false, direction: 'Tx', position: 99, text: 'Error code 7' });
  assert.deepEqual(event('   1.640000 1  ErrorFrame Flags = 0x2 CodeExt = 0x3104 Code = 0xc4 ID = 418119424x DLC = 8'), { timestamp: 1.64, channel: 1, kind: 'errorFrame', canId: 418119424, extended: true, direction: 'Tx', errorType: 'CRC error' });
  // Any other text is kept as written.
  assert.deepEqual(event('  30.806898 5  ErrorFrame Not acknowledge'), { timestamp: 30.806898, channel: 5, kind: 'errorFrame', text: 'Not acknowledge' });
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

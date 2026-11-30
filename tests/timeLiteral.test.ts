import test from 'node:test';
import assert from 'node:assert/strict';
import { timeLiteralKind, timeLiteralText, timestampOfTimeLiteral } from '../src/core/time/timeLiteral';
import { rawBoxFilter } from '../src/webview/raw/rawFormParts';
import { boxTimeText, boxTimestamp, setTimeDisplayMode, setTimeReference, setTimeSpanEnd } from '../src/webview/shared/timeDisplay';
import type { TimeDisplayMode, TimeReference } from '../src/core/time/timeFormat';

/** 2026-08-30 10:00:00 on the log's clock. */
const START = Date.UTC(2026, 7, 30, 10, 0, 0) / 1000;
/** An ASC log (timestamps from the start) and a BLF log (clock seconds), both started at START, in Japan. */
const ASC: TimeReference = { start: START, offset: START, utcOffsetMinutes: 540 };
const BLF: TimeReference = { start: START, offset: 0 };
const timestamp = (text: string, reference: TimeReference | undefined) => { const read = timestampOfTimeLiteral(text, reference); assert.ok('timestamp' in read, `${text}: ${JSON.stringify(read)}`); return read.timestamp; };

function shownAs<T>(reference: TimeReference | undefined, mode: TimeDisplayMode, run: () => T): T {
  setTimeReference(reference); setTimeDisplayMode(mode);
  try { return run(); } finally { setTimeReference(undefined); setTimeDisplayMode(undefined); }
}

test('C190: a time\'s meaning is decided by how it is written: clock with ":", Unix seconds from 1e9, else seconds from the start', () => {
  assert.deepEqual(['10:00:00.123', '9:05', '2026-08-30T10:00:00', '10', '-1.5', '0x10', '1e3', '1790000000', 'abc', '10:'].map((text) => timeLiteralKind(text)),
    ['clock', 'clock', 'clock', 'relative', 'relative', 'relative', 'relative', 'unix', undefined, undefined]);
  for (const reference of [ASC, BLF]) {
    const tenSeconds = timestamp('10', reference);
    assert.equal(tenSeconds, reference.offset ? 10 : START + 10);
    assert.equal(timestamp('10:00:10', reference), tenSeconds, 'the clock time 10 s after the start');
    assert.equal(timestamp('2026-08-30 10:00:10', reference), tenSeconds, 'with its date');
    // Unix seconds are UTC: 10:00:10 in Japan is 01:00:10 UTC; without a known time zone the clock stands in for UTC.
    assert.equal(timestamp(String(START + 10 - (reference.utcOffsetMinutes ?? 0) * 60), reference), tenSeconds, 'Unix seconds');
  }
});

test('C190: a time of day is on the start\'s date; the next day\'s only in a log past midnight that reaches it', () => {
  const late: TimeReference = { start: Date.UTC(2026, 7, 30, 23, 59, 58) / 1000, offset: Date.UTC(2026, 7, 30, 23, 59, 58) / 1000 };
  const read = (text: string, end?: number) => { const result = timestampOfTimeLiteral(text, late, end); assert.ok('timestamp' in result); return result.timestamp; };
  assert.equal(read('23:59:59', 10), 1);
  assert.equal(read('23:59:58', 10), 0, 'the start itself');
  assert.equal(read('00:00:01', 10), 3, 'the next day: the log runs past midnight to 10 s');
  assert.equal(read('00:00:01', 1), 3 - 86_400, 'a log ending before midnight: the start\'s date');
  assert.equal(read('00:00:20', 10), 22 - 86_400, 'past the log\'s end the next day: the start\'s date');
  assert.equal(read('00:00:01'), 3 - 86_400, 'the end not known: the start\'s date');
  // `time >= 09:00` in a log from 10:00: before the start, so every row.
  assert.equal(timestamp('09:00', ASC), -3600);
  // The box reads with the log's end as the screen knows it.
  setTimeReference(late); setTimeDisplayMode('datetime');
  try {
    assert.equal(rawBoxFilter('time >= 00:00:01', boxTimestamp).timeStart, 3 - 86_400, 'end not known yet');
    setTimeSpanEnd(10); assert.equal(rawBoxFilter('time >= 00:00:01', boxTimestamp).timeStart, 3);
    assert.equal(boxTimeText('3'), '00:00:01.000000', 'shown as the time of day it reads back as');
  } finally { setTimeSpanEnd(undefined); setTimeReference(undefined); setTimeDisplayMode(undefined); }
});

test('C190: a clock time or Unix seconds needs the log\'s measurement start: without one it is an error', () => {
  for (const text of ['10:00:00', '1790000000', '2026-08-30T10:00:00']) {
    const read = timestampOfTimeLiteral(text, undefined);
    assert.ok('error' in read && /measurement start/.test(read.error.message), `${text}: ${JSON.stringify(read)}`);
  }
  assert.equal(timestamp('10', undefined), 10, 'seconds are the log\'s seconds');
});

test('C190: with times shown as Unix seconds, the time field shows `time >= 10` in Unix seconds (and in each format as RAW shows it)', () => {
  // The box keeps `time >= 10`; its field shows that moment in the format times are shown in.
  assert.equal(shownAs(ASC, 'unix', () => boxTimeText('10')), String(START + 10 - 540 * 60));
  assert.equal(shownAs(BLF, 'unix', () => boxTimeText('10')), String(START + 10));
  assert.equal(shownAs(ASC, 'datetime', () => boxTimeText('10')), '10:00:10.000000', 'as the table\'s TIME column shows it');
  assert.equal(shownAs(ASC, 'relative', () => boxTimeText('10')), '10');
  assert.equal(shownAs(ASC, 'relative', () => boxTimeText('10:00:10.5')), '10.5');
  assert.equal(shownAs(ASC, 'datetime', () => boxTimeText('10:00:10.5')), '10:00:10.5', 'written in the shown format: as written');
  assert.equal(shownAs(undefined, 'unix', () => boxTimeText('10')), '10', 'without a start only seconds');
  // What a field shows reads back as the same moment.
  for (const mode of ['relative', 'datetime', 'unix'] as const) for (const reference of [ASC, BLF]) {
    const moment = timestamp('12.345678', reference);
    assert.ok(Math.abs(timestamp(timeLiteralText(moment, mode, reference), reference) - moment) < 1e-6, `${mode} ${JSON.stringify(reference)}`);
  }
  // A log over 24 h: a time of day would be read as the first day's, so its date is written.
  assert.equal(timeLiteralText(86_400 + 5, 'datetime', ASC), '2026-08-31T10:00:05.000000');
});

test('C190: the box selects the same rows in every display format, and a clock time or Unix seconds the same as the seconds from the start', () => {
  for (const reference of [ASC, BLF]) {
    const relative = shownAs(reference, 'relative', () => rawBoxFilter('time > 10 and time <= 20', boxTimestamp));
    const unixEnd = String(START + 20 - (reference.utcOffsetMinutes ?? 0) * 60);
    for (const mode of ['relative', 'datetime', 'unix'] as const) {
      for (const text of ['time > 10 and time <= 20', `time > 10:00:10 and time <= ${unixEnd}`, 'time > 2026-08-30T10:00:10 and time <= 10:00:20.000']) {
        assert.deepEqual(shownAs(reference, mode, () => rawBoxFilter(text, boxTimestamp)), relative, `${text} shown as ${mode} in ${JSON.stringify(reference)}`);
      }
    }
    // Several bounds on a side written in different ways: the later start is kept.
    assert.deepEqual(shownAs(reference, 'relative', () => rawBoxFilter('time >= 10:00:15 and time >= 12', boxTimestamp)).timeStart, timestamp('15', reference));
  }
});

test('C194: a time with an extreme exponent or too many digits is read as a time or a normal error, never an exception', async () => {
  const { timeLiteralTicks } = await import('../src/core/time/timeLiteral');
  for (const text of ['1e-10000000000', '0e99999999999', '1.5e-400', '0.' + '0'.repeat(5000) + '1', '1e300', '-1e300']) for (const reference of [ASC, BLF, undefined]) {
    let read: ReturnType<typeof timeLiteralTicks> | undefined;
    assert.doesNotThrow(() => { read = timeLiteralTicks(text, reference); }, text);
    assert.ok(read && ('error' in read ? read.error.message.length > 0 : Number.isFinite(read.ticks)), `${text}: ${JSON.stringify(read)}`);
  }
  assert.deepEqual(timeLiteralTicks('1e-10000000000', BLF), { ticks: 0 }, 'below a tick: the start');
  assert.ok('error' in timeLiteralTicks('1e300', ASC), 'past any log: an error');
});

test('a relative log keeps the decimal fraction of its measurement start', () => {
  const start = START + 0.001;
  const reference = { start, offset: start };
  assert.equal(timestamp('10:00:00.001', reference), 0);
  assert.equal(timestamp('10:00:00.101', reference), 0.1);
});

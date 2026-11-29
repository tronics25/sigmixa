import { formatClockDateTime, formatClockTime, timestampFromDisplay, type TimeDisplayMode, type TimeReference } from './timeFormat';

/**
 * A time written in a condition (`time >= …`, the RAW Log's time fields). What it means is decided by how it is written,
 * never by the format times are shown in, so switching the format never changes a written condition:
 *
 * - with `:` (`10:00:00.123`, also `2024-12-31T10:00:00.123`): the wall-clock time of the log's clock;
 * - a plain number from 1e9 on: Unix seconds;
 * - any other plain number: seconds from the measurement start.
 */
export type TimeLiteralKind = 'clock' | 'unix' | 'relative';

/** From 1e9 on a plain number is Unix seconds (2001-09-09 onward); no log runs that long from its start. */
export const UNIX_SECONDS_FROM = 1e9;

/** A wall-clock time, with or without a date: `H:MM`, `H:MM:SS`, `H:MM:SS.ffffff`, and `YYYY-MM-DD` before it (` ` or `T`). */
export const CLOCK_LITERAL_SOURCE = '(?:\\d{4}-\\d{1,2}-\\d{1,2}[ T])?\\d{1,2}:\\d{2}(?::\\d{2}(?:\\.\\d+)?)?';
const CLOCK = new RegExp(`^${CLOCK_LITERAL_SOURCE}$`);
const TIME_OF_DAY = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?$/;
const NUMBER = /^-?(?:0x[0-9a-f]+|(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)$/i;

/** How a written time is meant (see `TimeLiteralKind`); undefined when it is no time. */
export function timeLiteralKind(text: string | number): TimeLiteralKind | undefined {
  if (typeof text === 'number') return Number.isFinite(text) ? (text >= UNIX_SECONDS_FROM ? 'unix' : 'relative') : undefined;
  const written = text.trim();
  if (CLOCK.test(written)) return 'clock';
  if (!NUMBER.test(written)) return undefined;
  return timeLiteralKind(numberOf(written));
}

const numberOf = (text: string) => text.toLowerCase().startsWith('-0x') ? -parseInt(text.slice(3), 16) : Number(text);

export interface TimeLiteralError { readonly message: string; readonly japanese: string }
export type TimeLiteralResult = { readonly timestamp: number } | { readonly error: TimeLiteralError };
export type TimeLiteralTicks = { readonly ticks: number } | { readonly error: TimeLiteralError };

/**
 * Times are compared in whole nanoseconds from the measurement start (`timeTicks`), the one conversion every time
 * comparison goes through (the condition's `time`, the RAW Log's time bounds for frames and bus events, a Clip's edges):
 * two rows are the same instant exactly when their ticks are equal. A nanosecond is finer than any stored timestamp
 * (a BLF clock time near 1.7e9 is held to about 0.24 µs), so rows a file tells apart stay apart and in order.
 */
export function timeTicksPerSecond(reference: TimeReference | undefined): number {
  void reference; return 1e9;
}

/** The timestamp of the measurement start, where ticks count from (the log's 0 s when it has no start). */
export function timeOrigin(reference: TimeReference | undefined): number { return timestampFromDisplay(0, 'relative', reference); }

/** A timestamp's ticks from the measurement start (see `timeTicksPerSecond`): how every row's time is compared. */
export function timeTicks(timestamp: number, reference: TimeReference | undefined): number {
  return Math.round((timestamp - timeOrigin(reference)) * timeTicksPerSecond(reference));
}

/** The timestamp of ticks from the measurement start; its ticks are these again (`timeTicks`). */
export function timestampOfTicks(ticks: number, reference: TimeReference | undefined): number {
  return timeOrigin(reference) + ticks / timeTicksPerSecond(reference);
}

/** How two timestamps compare as times (`timeTicks`): negative, 0 (the same instant) or positive. */
export function compareTimes(a: number, b: number, reference: TimeReference | undefined): number {
  if (a === b) return 0;
  const left = timeTicks(a, reference); const right = timeTicks(b, reference);
  return left === right && !Number.isSafeInteger(left) ? Math.sign(a - b) : Math.sign(left - right);
}

/** The first representable timestamp at or after the given ticks, for a condition's duration deadline. */
export function timestampAtOrAfterTicks(ticks: number, reference: TimeReference | undefined): number {
  const timestamp = timestampOfTicks(ticks, reference);
  if (!Number.isFinite(timestamp) || timeTicks(timestamp, reference) >= ticks) return timestamp;
  const bits = new DataView(new ArrayBuffer(8));
  bits.setFloat64(0, timestamp);
  bits.setBigUint64(0, bits.getBigUint64(0) + (timestamp < 0 ? -1n : 1n));
  return bits.getFloat64(0);
}

/** Seconds from the measurement start at the log's time resolution: equal for the same instant, in order otherwise. */
export function timeFromStart(timestamp: number, reference: TimeReference | undefined): number {
  return timeTicks(timestamp, reference) / timeTicksPerSecond(reference);
}

/**
 * The timestamp a written time stands for. The one reading of `time` for every place a condition is read: the RAW
 * Log's box and form, frames and bus events, alone or joined with `and` / `or`.
 *
 * A time of day is taken on the measurement start's date, also when that is before the start (`time >= 09:00` in a log
 * from 10:00 keeps every row). Only in a log that runs past midnight is a time earlier than the start the next day's,
 * when that moment is within the log (`end`: its last timestamp; unknown: the start's date). A wall-clock time or Unix
 * seconds need the log's start: without one it is an error, never a guess.
 */
export function timestampOfTimeLiteral(text: string | number, reference: TimeReference | undefined, end?: number): TimeLiteralResult {
  const read = timeLiteralTicks(text, reference, end);
  return 'error' in read ? read : { timestamp: timestampOfTicks(read.ticks, reference) };
}

/**
 * A written time as ticks from the measurement start (see `timestampOfTimeLiteral` for how it is read). Its digits are
 * read as written, never through a float sum with a large clock time, so `10:00:00.1`, its Unix seconds and `0.1` in a
 * log started at 10:00:00 are all exactly the row 0.1 s after the start.
 */
export function timeLiteralTicks(text: string | number, reference: TimeReference | undefined, end?: number): TimeLiteralTicks {
  // The ticks of the timestamp it stands for, as a row stored at that instant has them (`timeTicks`).
  const read = writtenTicks(text, reference, end);
  return 'error' in read ? read : { ticks: timeTicks(timestampOfTicks(read.ticks, reference), reference) };
}

function writtenTicks(text: string | number, reference: TimeReference | undefined, end?: number): TimeLiteralTicks {
  const kind = timeLiteralKind(text);
  if (!kind) return { error: { message: `Not a time: ${text}`, japanese: `時刻として読めません: ${text}` } };
  const written = typeof text === 'number' ? numberText(text) : text.trim();
  const perSecond = BigInt(timeTicksPerSecond(reference));
  const seconds = kind === 'clock' ? 0n : decimalTicks(written, perSecond);
  if (seconds === undefined) return { error: { message: `Out of range for a time: ${written}`, japanese: `時刻として範囲外です: ${written}` } };
  if (kind === 'relative') return { ticks: Number(seconds) };
  if (!reference) return { error: { message: `${written}: this log has no measurement start time; write seconds from the start.`, japanese: `${written}: このログには計測開始の時刻がありません。開始からの秒で書いてください` } };
  // A relative log stores its clock separately from the rows. Use its decimal start to avoid exposing the
  // epoch double's rounding in those finer-grained row times (for example, an ASC start with milliseconds).
  const start = reference.offset === reference.start
    ? decimalTicks(numberText(reference.start), perSecond) ?? clockTicks(reference.start, perSecond)
    : clockTicks(reference.start, perSecond);
  if (kind === 'unix') return { ticks: Number(seconds + BigInt(Math.round((reference.utcOffsetMinutes ?? 0) * 60)) * perSecond - start) };
  const dated = DATED.exec(written);
  const day = TIME_OF_DAY.exec(dated ? dated[4] : written);
  if (!day) return { error: { message: `Not a time of day: ${written}`, japanese: `時刻として読めません: ${written}` } };
  const [, hourText, minuteText, secondText = '0', fractionText = ''] = day;
  const hour = Number(hourText); const minute = Number(minuteText); const second = Number(secondText);
  if (hour > 23 || minute > 59 || second > 59) return { error: { message: `Not a time of day: ${written}`, japanese: `時刻として読めません: ${written}` } };
  let daySeconds = Math.floor(reference.start / 86_400) * 86_400;
  if (dated) {
    const [, yearText, monthText, dateText] = dated;
    const milliseconds = Date.UTC(Number(yearText), Number(monthText) - 1, Number(dateText));
    const check = new Date(milliseconds);
    if (Number(monthText) < 1 || Number(monthText) > 12 || check.getUTCDate() !== Number(dateText)) return { error: { message: `Not a date and time: ${written}`, japanese: `日時として読めません: ${written}` } };
    daySeconds = milliseconds / 1000;
  }
  const clock = BigInt(daySeconds + hour * 3600 + minute * 60 + second) * perSecond + (decimalTicks(`0.${fractionText || '0'}`, perSecond) ?? 0n);
  const ticks = clock - start;
  if (dated || ticks >= 0n || end === undefined || !Number.isFinite(end)) return { ticks: Number(ticks) };
  // Earlier in the day than the start, in a log that reaches that time the next day: the next day's (past midnight).
  const nextDay = ticks + 86_400n * perSecond;
  return { ticks: Number(nextDay <= BigInt(timeTicks(end, reference)) ? nextDay : ticks) };
}

const DATED = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](.*)$/;

/** A number as its decimal digits (the shortest that reads back as it). */
const numberText = (value: number) => String(value);

/** Longest digits and largest magnitude (seconds, 1e15 ≈ 30 million years) a written time may have. */
const MAX_DIGITS = 400; const MAX_SECONDS_EXPONENT = 15;

/**
 * Decimal seconds as written (`-1.5`, `1e-3`, `0x10`, `1790000000.123456789`) in ticks, rounded to the nearest tick
 * (halves away from zero), with no binary rounding of the digits. Undefined past `MAX_DIGITS` / `MAX_SECONDS_EXPONENT`;
 * below half a tick it is 0, however small the exponent, so no huge power is ever built.
 */
function decimalTicks(text: string, perSecond: bigint): bigint | undefined {
  const negative = text.startsWith('-'); const body = negative || text.startsWith('+') ? text.slice(1) : text;
  if (body.length > MAX_DIGITS) return undefined;
  if (/^0x/i.test(body)) { const ticks = BigInt(body) * perSecond; return negative ? -ticks : ticks; }
  const match = /^(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(body);
  if (!match) return undefined;
  const [, whole = '', fraction = '', exponentText = '0'] = match;
  const significant = `${whole}${fraction}`.replace(/^0+/, '');
  if (!significant) return 0n;
  const digits = BigInt(significant);
  // digits × 10^(exponent − fraction digits) seconds, a number of about 10^(magnitude) seconds.
  const power = Number(exponentText) - fraction.length; const magnitude = power + significant.length;
  if (!Number.isFinite(magnitude) || magnitude > MAX_SECONDS_EXPONENT) return undefined;
  if (magnitude < -String(perSecond).length) return 0n;
  let ticks: bigint;
  if (power >= 0) ticks = digits * 10n ** BigInt(power) * perSecond;
  else { const divisor = 10n ** BigInt(-power); const scaled = digits * perSecond; ticks = (scaled * 2n + divisor) / (2n * divisor); }
  return negative ? -ticks : ticks;
}

/**
 * Clock seconds (the measurement start) in ticks, read exactly as the double holds it, so a written time is counted
 * from the same instant the rows' ticks are (`timeTicks`).
 */
function clockTicks(seconds: number, perSecond: bigint): bigint {
  const whole = Math.floor(seconds);
  return BigInt(whole) * perSecond + BigInt(Math.round((seconds - whole) * Number(perSecond)));
}

/**
 * A timestamp written as a time in a format: seconds from the start, Unix seconds, or the wall-clock time as the RAW
 * Log's table shows it (`14:09:43.491113`). Reading it back with `timestampOfTimeLiteral` gives the same moment (within
 * a µs; `end`: the log's last timestamp, as it is read with). Without a start only seconds can be written.
 */
export function timeLiteralText(timestamp: number, mode: TimeDisplayMode, reference: TimeReference | undefined, end?: number): string {
  if (!Number.isFinite(timestamp)) return '';
  const effective = reference ? mode : 'relative';
  if (effective === 'datetime') {
    // The time of day as the table shows it; with its date when that would be read as another day (a log over 24 h).
    const clock = timestamp + reference!.offset; const time = formatClockTime(clock);
    const back = timestampOfTimeLiteral(time, reference, end);
    return 'timestamp' in back && Math.abs(back.timestamp - timestamp) < 1e-5 ? time : formatClockDateTime(clock).replace(' ', 'T');
  }
  const seconds = Number(timestampToShown(timestamp, effective, reference).toFixed(6));
  return String(seconds);
}

const timestampToShown = (timestamp: number, mode: 'relative' | 'unix', reference: TimeReference | undefined) => timestamp - timestampFromDisplay(0, mode, reference);

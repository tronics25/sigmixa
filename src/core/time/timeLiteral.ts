import { formatClockDateTime, formatClockTime, timestampFromClockText, timestampFromDisplay, type TimeDisplayMode, type TimeReference } from './timeFormat';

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

/**
 * The log timestamp a written time stands for. The one reading of `time` for every place a condition is read: the RAW
 * Log's box and form, frames and bus events, alone or joined with `and` / `or`.
 *
 * A time of day is taken on the measurement start's date, also when that is before the start (`time >= 09:00` in a log
 * from 10:00 keeps every row). Only in a log that runs past midnight is a time earlier than the start the next day's,
 * when that moment is within the log (`end`: its last timestamp; unknown: the start's date). A wall-clock time or Unix
 * seconds need the log's start: without one it is an error, never a guess.
 */
export function timestampOfTimeLiteral(text: string | number, reference: TimeReference | undefined, end?: number): TimeLiteralResult {
  const kind = timeLiteralKind(text);
  if (!kind) return { error: { message: `Not a time: ${text}`, japanese: `時刻として読めません: ${text}` } };
  const written = String(text).trim();
  if (kind === 'relative') return { timestamp: timestampFromDisplay(typeof text === 'number' ? text : numberOf(written), 'relative', reference) };
  if (!reference) return { error: { message: `${written}: this log has no measurement start time; write seconds from the start.`, japanese: `${written}: このログには計測開始の時刻がありません。開始からの秒で書いてください` } };
  if (kind === 'unix') return { timestamp: timestampFromDisplay(typeof text === 'number' ? text : numberOf(written), 'unix', reference) };
  const day = TIME_OF_DAY.exec(written);
  if (!day) {
    const full = /:\d{2}:\d{2}/.test(written) ? written : `${written}:00`;
    const timestamp = timestampFromClockText(full, reference);
    return timestamp === undefined ? { error: { message: `Not a date and time: ${written}`, japanese: `日時として読めません: ${written}` } } : { timestamp };
  }
  const [, hourText, minuteText, secondText = '0', fractionText] = day;
  const hour = Number(hourText); const minute = Number(minuteText); const second = Number(secondText);
  if (hour > 23 || minute > 59 || second > 59) return { error: { message: `Not a time of day: ${written}`, japanese: `時刻として読めません: ${written}` } };
  const ofDay = hour * 3600 + minute * 60 + second + (fractionText ? Number(`0.${fractionText}`) : 0);
  const startDay = Math.floor(reference.start / 86_400) * 86_400;
  const clock = startDay + ofDay;
  // Earlier in the day than the start, in a log that reaches that time the next day: the next day's (past midnight).
  const nextDay = clock + 86_400 - reference.offset;
  if (clock < reference.start - 1e-9 && end !== undefined && Number.isFinite(end) && nextDay <= end + 1e-9) return { timestamp: nextDay };
  return { timestamp: clock - reference.offset };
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

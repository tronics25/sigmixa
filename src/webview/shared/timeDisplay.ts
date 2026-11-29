import { chartTicks } from './chartAxes';
import { displaySeconds, effectiveTimeMode, formatClockDate, formatClockTime, formatExportTime, formatTimeRange, formatUtcOffset, timeColumnLabel, timestampFromDisplay, type TimeDisplayMode, type TimeReference } from '../../core/time/timeFormat';
import { timeLiteralKind, timeLiteralText, timestampOfTimeLiteral } from '../../core/time/timeLiteral';
import { t } from './i18n';
import type { ViewContextAction } from './viewContextAction';

/**
 * How one log screen shows times. Timestamps stay as they are everywhere; only text is made here, in three widths:
 * table cells (time of day to the µs), graph labels (to the ms) and copies (the full date and time).
 */
let reference: TimeReference | undefined;
let chosen: TimeDisplayMode | undefined;
const listeners = new Set<() => void>();

export function setTimeReference(next: TimeReference | undefined): void {
  if (JSON.stringify(next) === JSON.stringify(reference)) return;
  reference = next; listeners.forEach((listener) => listener());
}
export function setTimeDisplayMode(next: TimeDisplayMode | undefined): void {
  if (next === chosen) return;
  chosen = next; listeners.forEach((listener) => listener());
}
/** The log's last timestamp, by which a time of day in a condition past midnight is read (see `timestampOfTimeLiteral`). */
let spanEnd: number | undefined;
/** Sets the log's last timestamp; true when it changed (times of day in the condition box may then be read again). */
export function setTimeSpanEnd(next: number | undefined): boolean { if (next === spanEnd) return false; spanEnd = next; return true; }
export function onTimeDisplayChange(listener: () => void): () => void { listeners.add(listener); return () => listeners.delete(listener); }

export function timeReference(): TimeReference | undefined { return reference; }
/**
 * The TIME heading's right-click menu (RAW Log and Signal Table): the date and time, or seconds from the start. The date
 * and time need the log's start. `choose` saves the choice with the log's view settings.
 */
export function timeFormatActions(choose: (mode: TimeDisplayMode) => void): ViewContextAction[] {
  const mode = timeMode();
  return [
    { label: t('Show as date and time', '日時で表示'), icon: 'blank', checked: mode === 'datetime', enabled: Boolean(reference), run: () => { setTimeDisplayMode('datetime'); choose('datetime'); } },
    { label: t('Show as seconds from start', '開始からの秒で表示'), icon: 'blank', checked: mode !== 'datetime', run: () => { setTimeDisplayMode('relative'); choose('relative'); } },
  ];
}

/** Views offer the date and time and seconds from the start; Unix seconds stay for External CSV import only. */
export function isShownTimeMode(value: unknown): value is 'datetime' | 'relative' { return value === 'datetime' || value === 'relative'; }

/** What the user chose, also while the log's start is not known (sent with copy and export requests). */
export function chosenTimeMode(): TimeDisplayMode | undefined { return chosen; }
/** What is shown: seconds only while the start is not known. */
export function timeMode(): TimeDisplayMode { return effectiveTimeMode(chosen, reference); }

/** The number shown for a timestamp in the current mode (clock seconds for `datetime`). */
export function shownSeconds(timestamp: number): number { return displaySeconds(timestamp, timeMode(), reference); }
/**
 * The timestamp of a time written in a condition box (`time >= 10`, `time >= 10:00:00.123`), read by how it is written,
 * whatever format times are shown in (`timestampOfTimeLiteral`); NaN when this log cannot read it.
 */
export function boxTimestamp(literal: string): number { const read = timestampOfTimeLiteral(literal, reference, spanEnd); return 'timestamp' in read ? read.timestamp : Number.NaN; }
/**
 * A time of the box as its form field shows it: in the format times are shown in (seconds from the start, Unix seconds,
 * or the time of day as the table has it). Written in that format already, it is shown as written.
 */
export function boxTimeText(literal: string): string {
  const mode = timeMode(); const kind = timeLiteralKind(literal);
  if (kind === (mode === 'datetime' ? 'clock' : mode)) return literal.trim();
  const timestamp = boxTimestamp(literal);
  return Number.isFinite(timestamp) ? timeLiteralText(timestamp, mode, reference, spanEnd) : literal.trim();
}
/** What the time fields take: any way of writing a time; they show the format times are shown in. */
export function boxTimeLabel(): string {
  return reference ? t('Seconds from the start, Unix seconds or a clock time (10:00:00.123); shown as the table shows times', '開始からの秒・Unix秒・時刻（10:00:00.123）のどれでも書けます。表示は表の時刻の形式です') : t('Seconds', '秒');
}

/** Table cells: `14:09:43.491113`, or seconds with six decimals. */
export function timeCellText(timestamp: number): string {
  return timeMode() === 'datetime' ? formatClockTime(shownSeconds(timestamp)) : shownSeconds(timestamp).toFixed(6);
}
/** Copies and text exports made in the Webview: the full date and time. */
export function timeCopyText(timestamp: number): string { return formatExportTime(timestamp, timeMode(), reference, (value) => value.toFixed(6)); }
/** The time column's heading. */
export function timeColumnHeading(): string { return timeColumnLabel(timeMode(), reference); }
/** The time column's tooltip: the measurement start (with its UTC offset, only when the file records one). */
export function timeColumnTitle(): string {
  const heading = timeColumnHeading();
  if (!reference) return heading;
  const zone = formatUtcOffset(reference);
  return `${heading}\n${t('Measurement start', '計測開始')} ${formatClockDate(reference.start, 3)} ${formatClockTime(reference.start, 3)}${zone ? ` ${zone}` : ''}`;
}

/** Graph markers, cursors and readouts: `14:09:43.491`, or seconds in the caller's format followed by `s`. */
export function timeLabel(timestamp: number, seconds: (value: number) => string = (value) => value.toFixed(6)): string {
  return timeMode() === 'datetime' ? formatClockTime(shownSeconds(timestamp), 3) : `${seconds(shownSeconds(timestamp))} s`;
}
/** A time range, with the date once: `2024-12-31 14:09:43.491–14:09:53.000`, or `1.5–9.5 s`. */
export function timeRangeLabel(start: number, end: number, seconds: (value: number) => string = (value) => value.toFixed(6)): string {
  return formatTimeRange(start, end, timeMode(), reference, seconds);
}

/**
 * Time axis grid lines over a timestamp range: readable steps of the shown time (whole seconds of the clock, say), each
 * with its label. A date is added where the day differs from the range's first day.
 */
export function timeTicks(start: number, end: number, intervals: number): { readonly timestamp: number; readonly label: string }[] {
  const mode = timeMode();
  const values = chartTicks(shownSeconds(start), shownSeconds(end), intervals);
  if (mode !== 'datetime') return values.map((value) => ({ timestamp: timestampFromDisplay(value, mode, reference), label: `${value} s` }));
  const step = values.length > 1 ? values[1] - values[0] : Math.max(end - start, 1e-6);
  const digits = Math.max(0, Math.min(6, Math.ceil(-Math.log10(step) - 1e-9)));
  const firstDay = formatClockDate(shownSeconds(start), digits);
  return values.map((value) => {
    const day = formatClockDate(value, digits); const time = formatClockTime(value, digits);
    return { timestamp: timestampFromDisplay(value, mode, reference), label: day === firstDay ? time : `${day.slice(5)} ${time}` };
  });
}

import { CLOCK_LITERAL_SOURCE } from '../../core/time/timeLiteral';

const number = `(${CLOCK_LITERAL_SOURCE}|-?\\d+(?:\\.\\d+)?(?:e[+-]?\\d+)?)`;
const FROM = new RegExp(`^time\\s*>(=?)\\s*${number}$`, 'i');
const TO = new RegExp(`^time\\s*<(=?)\\s*${number}$`, 'i');

/**
 * A time bound of the RAW Log's condition box (`time >= 10`, `time < 20`, `time >= 10:00:00.123`): which side of the
 * range, the time as written (read by how it is written, see `timestampOfTimeLiteral`), and whether it is strict (`>` or `<`: a row at exactly that time is left out).
 */
export interface RawTimeBound { readonly side: 'from' | 'to'; readonly value: string; readonly exclusive: boolean }

/** The time bound a part of the condition box is, if any. */
export function rawTimeBound(part: string): RawTimeBound | undefined {
  let match = FROM.exec(part.trim()); if (match) return { side: 'from', value: match[2], exclusive: !match[1] };
  match = TO.exec(part.trim()); if (match) return { side: 'to', value: match[2], exclusive: !match[1] };
  return undefined;
}

/** The part of the condition box a time bound is written as. */
export function rawTimeBoundText(bound: RawTimeBound): string {
  return `time ${bound.side === 'from' ? '>' : '<'}${bound.exclusive ? '' : '='} ${bound.value}`;
}

/**
 * Of two bounds on the same side, the one that keeps both: the later start or the earlier end, and at the same time the
 * strict one. The box's parts are joined by `and`, so several bounds on a side give their intersection. `timestampOf`:
 * the moment a bound's time stands for (bounds may be written in different ways).
 */
export function stricterTimeBound(current: RawTimeBound | undefined, next: RawTimeBound, timestampOf: (value: string) => number = Number): RawTimeBound {
  if (!current || current.side !== next.side) return next;
  const a = timestampOf(current.value); const b = timestampOf(next.value);
  if (a === b) return current.exclusive ? current : next;
  return (next.side === 'from' ? b > a : b < a) ? next : current;
}

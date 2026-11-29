const number = '(-?\\d+(?:\\.\\d+)?)';
const FROM = new RegExp(`^time\\s*>(=?)\\s*${number}$`, 'i');
const TO = new RegExp(`^time\\s*<(=?)\\s*${number}$`, 'i');

/**
 * A time bound of the RAW Log's condition box (`time >= 10`, `time < 20`): which side of the range, the typed seconds, and
 * whether it is strict (`>` or `<`: a row at exactly that time is left out).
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

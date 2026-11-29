import { rawTimeBound, stricterTimeBound, type RawTimeBound } from './rawTimeBounds';

/** A keyword written alone, without quotes: words with nothing a condition is made of. */
export const plainKeyword = (text: string) => !/[[\]<>=!()&|"/]/.test(text) && !/(^|\s)(and|or|not|for|changes)(\s|$)/i.test(text);
const PARTS = { dir: /^dir\s*==\s*"?(rx|tx)"?$/i, ch: /^ch\s*==\s*(\d+)$/i, decoded: /^(?:(not\s+)?decoded|(e2e)\s+errors?|(bus)\s+events?)$/i, quoted: /^"((?:[^"\\]|\\.)*)"$/, regex: /^\/(.+)\/$/ };

/** A part of the RAW Log's condition box that one of the form's fields stands for (the time bounds: one field per side). */
export type RawFormPart =
  | { readonly field: 'dir'; readonly value: 'Rx' | 'Tx' }
  | { readonly field: 'ch'; readonly value: string }
  | { readonly field: 'from' | 'to'; readonly bound: RawTimeBound }
  | { readonly field: 'decoded'; readonly value: 'true' | 'false' | 'e2e' | 'bus' }
  | { readonly field: 'keyword'; readonly value: string; readonly regex: boolean };

/** The form field a part of the box is, if any; `only`: the part is the whole text (then plain words are a keyword). */
export function rawFormPart(part: string, only: boolean): RawFormPart | undefined {
  let match: RegExpExecArray | null;
  if ((match = PARTS.dir.exec(part))) return { field: 'dir', value: match[1].toLowerCase() === 'rx' ? 'Rx' : 'Tx' };
  if ((match = PARTS.ch.exec(part))) return { field: 'ch', value: match[1] };
  const bound = rawTimeBound(part); if (bound) return { field: bound.side, bound };
  if ((match = PARTS.decoded.exec(part))) return { field: 'decoded', value: match[2] ? 'e2e' : match[3] ? 'bus' : match[1] ? 'false' : 'true' };
  if ((match = PARTS.quoted.exec(part))) return { field: 'keyword', value: match[1].replace(/\\(.)/g, '$1'), regex: false };
  if ((match = PARTS.regex.exec(part))) return { field: 'keyword', value: match[1], regex: true };
  if (only && plainKeyword(part)) return { field: 'keyword', value: part, regex: false };
  return undefined;
}

/**
 * Whether the form can show the box's parts: each field once (the form neither merges nor overwrites), and its time
 * fields are inclusive (以上・以下), so `time > N` and `time < N` are edited in the box.
 */
export function rawFormShows(parts: readonly (RawFormPart | undefined)[]): boolean {
  const fields = new Set<string>();
  for (const part of parts) {
    if (!part) continue;
    if (fields.has(part.field) || ((part.field === 'from' || part.field === 'to') && part.bound.exclusive)) return false;
    fields.add(part.field);
  }
  return true;
}

/** The time range the box's bounds keep together (they are joined by `and`): the strictest bound of each side. */
export function rawTimeRange(parts: readonly (RawFormPart | undefined)[]): { readonly from?: RawTimeBound; readonly to?: RawTimeBound } {
  let from: RawTimeBound | undefined; let to: RawTimeBound | undefined;
  for (const part of parts) {
    if (part?.field === 'from') from = stricterTimeBound(from, part.bound);
    else if (part?.field === 'to') to = stricterTimeBound(to, part.bound);
  }
  return { ...(from ? { from } : {}), ...(to ? { to } : {}) };
}

/**
 * The first part that repeats the frame filter or the keyword (which no condition can stand for, so they cannot be
 * kept as written); undefined when there is none.
 */
export function rawRepeatedPart(parts: readonly (RawFormPart | undefined)[]): number | undefined {
  const seen = new Set<string>();
  for (let index = 0; index < parts.length; index++) {
    const field = parts[index]?.field; if (field !== 'decoded' && field !== 'keyword') continue;
    if (seen.has(field)) return index; seen.add(field);
  }
  return undefined;
}

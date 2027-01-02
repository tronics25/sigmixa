import { parseCondition, walkCondition, type ConditionSignalName } from '../../core/condition/conditionExpression';
import { splitConditionParts } from '../shared/conditionForm';
import { conditionProblem } from '../shared/conditionInput';
import { rawTimeBound, stricterTimeBound, type RawTimeBound } from './rawTimeBounds';
import type { FrameFilter } from '../../core/frame/frameStore';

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

/**
 * The time range the box's bounds keep together (they are joined by `and`): the strictest bound of each side.
 * `timestampOf`: the moment a bound's time stands for.
 */
export function rawTimeRange(parts: readonly (RawFormPart | undefined)[], timestampOf: (value: string) => number = Number): { readonly from?: RawTimeBound; readonly to?: RawTimeBound } {
  let from: RawTimeBound | undefined; let to: RawTimeBound | undefined;
  for (const part of parts) {
    if (part?.field === 'from') from = stricterTimeBound(from, part.bound, timestampOf);
    else if (part?.field === 'to') to = stricterTimeBound(to, part.bound, timestampOf);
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

/** What the RAW Log filters by: made from the box's text alone, each time, so nothing of an earlier text is left. */
export interface RawBoxFilter {
  /** The parts that are no form field and what they are read with (with `or`: the whole text), as one condition. */
  readonly condition: string;
  readonly direction?: 'Rx' | 'Tx'; readonly channel?: number; readonly decoded?: 'true' | 'false' | 'e2e' | 'bus';
  readonly keyword?: string; readonly regex?: boolean;
  /** Log timestamps (the box's times read by how they are written); exclusive: `>` / `<`. */
  readonly timeStart?: number; readonly timeStartExclusive?: true; readonly timeEnd?: number; readonly timeEndExclusive?: true;
}

/** The parts of the box's text, each with the form field it is (undefined: a condition part). */
export function rawBoxParts(text: string): { readonly parts: readonly { readonly text: string; readonly start: number; readonly end: number; readonly field?: RawFormPart }[]; readonly or: boolean; readonly locked: boolean; readonly complete: boolean } {
  const { parts, or, complete } = splitConditionParts(text.trim());
  if (or) return { parts: parts.map((part) => ({ ...part })), or, locked: false, complete };
  const read = parts.map((part) => rawFormPart(part.text, parts.length === 1));
  // A trailing `for` applies to the full condition, including direction, channel and time bounds.
  const conditions = parts.filter((_, index) => read[index]?.field !== 'decoded' && read[index]?.field !== 'keyword');
  const wrapped = conditions.length === 1 && conditions[0].text.startsWith('(') && conditions[0].text.endsWith(')');
  const holds = !wrapped && /\bfor\b/i.test(text) && parseCondition(conditions.map((part) => part.text).join(' and '), { signalPresence: true }).node?.kind === 'hold';
  const locked = holds || !rawFormShows(read);
  return {
    parts: parts.map((part, index) => {
      const field = read[index];
      if (!field || (locked && (field.field === 'dir' || field.field === 'ch'))
        || (holds && (field.field === 'from' || field.field === 'to'))) return part;
      return { ...part, field };
    }),
    or, locked, complete,
  };
}

/** The parts that are read as one condition: beside one, CH and direction also choose whose values it reads, and `bus events` which rows it shows. */
function conditionPartsOf<P extends { readonly field?: RawFormPart }>(parts: readonly P[]): readonly P[] {
  return parts.some((part) => !part.field) ? parts.filter(({ field }) => !field || field.field === 'ch' || field.field === 'dir' || (field.field === 'decoded' && field.value === 'bus')) : [];
}
/** The first problem of the box's condition, at its place in the box: each part as it is written, then all of them as they are read, together. */
export function rawConditionProblem(text: string, names: readonly ConditionSignalName[]): ReturnType<typeof conditionProblem> {
  const { parts, or } = rawBoxParts(text); if (or) return conditionProblem(text, names);
  const kept = conditionPartsOf(parts);
  for (const part of kept) { const written = part.field ? undefined : parseCondition(part.text, { signalPresence: true }).error; if (written) return { ...conditionProblem(part.text, names)!, start: written.start + part.start, end: written.end + part.start }; }
  const problem = kept.length ? conditionProblem(kept.map((part) => part.text).join(' and '), names) : undefined; if (!problem) return undefined;
  const placed = (at: number, isEnd: boolean) => { let from = 0; for (const part of kept) { const length = part.text.length; if (at < from + length || (isEnd && at === from + length)) return part.start + Math.max(0, at - from); from += length + ' and '.length; } return kept[kept.length - 1].end; };
  return { ...problem, start: placed(problem.start, false), end: placed(problem.end, true) };
}

/**
 * The RAW Log's filter, from the box's text alone (the form only shows and edits that text). With `or` the whole text is
 * the condition; else each form field's part filters and the rest is the condition. `toTimestamp`: the log timestamp of
 * a time bound's time as written (`boxTimestamp`: by how it is written, never by the format times are shown in).
 */
export function rawBoxFilter(text: string, toTimestamp: (literal: string) => number): RawBoxFilter {
  const { parts, or } = rawBoxParts(text);
  if (or) return { condition: text.trim() };
  const fields = parts.map((part) => part.field);
  const pick = <F extends RawFormPart['field']>(field: F) => fields.find((part): part is Extract<RawFormPart, { field: F }> => part?.field === field);
  const { from, to } = rawTimeRange(fields, toTimestamp);
  const dir = pick('dir'); const ch = pick('ch'); const decoded = pick('decoded'); const keyword = pick('keyword');
  const kept = conditionPartsOf(parts);
  return {
    condition: kept.map((part) => part.text).join(' and '),
    ...(dir ? { direction: dir.value } : {}), ...(ch ? { channel: Number(ch.value) } : {}), ...(decoded ? { decoded: decoded.value } : {}),
    ...(keyword ? { keyword: keyword.value, regex: keyword.regex } : {}),
    ...(from ? { timeStart: toTimestamp(from.value), ...(from.exclusive ? { timeStartExclusive: true as const } : {}) } : {}),
    ...(to ? { timeEnd: toTimestamp(to.value), ...(to.exclusive ? { timeEndExclusive: true as const } : {}) } : {}),
  };
}

/** A start after the end (or equal, with a strict side) keeps no row: the box says so instead of filtering. */
export function rawRangeInvalid(box: RawBoxFilter): boolean {
  return box.timeStart !== undefined && box.timeEnd !== undefined && (box.timeStart > box.timeEnd || (box.timeStart === box.timeEnd && Boolean(box.timeStartExclusive || box.timeEndExclusive)));
}

/** Whether a condition looks for a keyword itself (`"Door" or [Speed] > 1`), so the shown CONTENT matters to it. */
function searchesText(condition: string): boolean {
  const { node } = parseCondition(condition, { signalPresence: true }); let found = false;
  if (node) walkCondition(node, (item) => { found ||= item.kind === 'text'; });
  return found;
}

/** The frame filter a box's text stands for (the RAW Log's filter, and its find bar's search); `contentMode`: the CONTENT a keyword is looked for in. */
export function rawFrameFilter(box: RawBoxFilter, contentMode: 'raw' | 'decoded'): FrameFilter {
  const { condition, direction, channel, timeStart, timeEnd, decoded } = box;
  const trimmedKeyword = box.keyword?.trim();
  const keyword = trimmedKeyword && box.regex ? box.keyword : trimmedKeyword;
  return {
    ...(condition ? { condition } : {}), ...(keyword ? { search: keyword, searchRegex: Boolean(box.regex), searchContent: contentMode } : condition && searchesText(condition) ? { searchContent: contentMode } : {}), ...(direction ? { direction } : {}),
    ...(Number.isFinite(channel) ? { channel } : {}), ...(Number.isFinite(timeStart) ? { timeStart, ...(box.timeStartExclusive ? { timeStartExclusive: true } : {}) } : {}), ...(Number.isFinite(timeEnd) ? { timeEnd, ...(box.timeEndExclusive ? { timeEndExclusive: true } : {}) } : {}),
    ...(decoded === 'e2e' ? { e2eFailures: true } : decoded === 'bus' ? { busEvents: true } : decoded ? { decoded: decoded === 'true' } : {}),
  };
}

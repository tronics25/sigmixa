import type { ConditionSignalName } from '../../core/condition/conditionExpression';
import { conditionTargets } from '../shared/findTargets';
import { rawBoxParts } from './rawFormParts';

/** A RAW Log column a find marks whole. */
export type RawFindCell = 'time' | 'direction' | 'canId' | 'name' | 'channel' | 'dlc' | 'content';

/** What to mark in a row the find bar's search matched. */
export interface RawFindTargets {
  /** The keyword (case ignored), marked where it is written. */
  readonly keyword?: RegExp;
  /** The Signals of its conditions: their "Name = value" in CONTENT. */
  readonly signals: readonly { readonly frame?: string; readonly name: string }[];
  /** Columns marked whole: the frame fields it compares. */
  readonly cells: ReadonlySet<RawFindCell>;
}

const FIELD_CELLS: Readonly<Record<string, RawFindCell>> = { dir: 'direction', ch: 'channel', time: 'time', id: 'canId', dlc: 'dlc', data: 'content' };

/** What the find bar's text (read as the filter reads its box) marks in the rows it matches. */
export function rawFindTargets(text: string, names: readonly ConditionSignalName[]): RawFindTargets {
  const { parts, or } = rawBoxParts(text);
  const cells = new Set<RawFindCell>(); const ids = new Set<string>(); let keyword: RegExp | undefined;
  const condition = (part: string) => {
    const read = conditionTargets(part, names);
    for (const field of read.fields) if (FIELD_CELLS[field]) cells.add(FIELD_CELLS[field]);
    for (const id of read.signalIds) ids.add(id);
  };
  if (or) condition(text);
  else for (const part of parts) {
    const field = part.field;
    if (!field) { condition(part.text); continue; }
    if (field.field === 'dir') cells.add('direction');
    else if (field.field === 'ch') cells.add('channel');
    else if (field.field === 'from' || field.field === 'to') cells.add('time');
    else if (field.field === 'decoded') cells.add(field.value === 'true' || field.value === 'false' ? 'content' : 'name');
    else if (field.field === 'keyword') {
      try { keyword = new RegExp(field.regex ? field.value : field.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'); } catch { keyword = undefined; }
      // A pattern that matches nothing visible (an empty match) marks nothing.
      if (keyword && keyword.test('')) keyword = undefined;
    }
  }
  const signals = names.filter((name) => !name.alias && ids.has(name.id)).map((name) => ({ ...(name.frame ? { frame: name.frame } : {}), name: name.name }));
  return { ...(keyword ? { keyword } : {}), signals, cells };
}

/** The pieces of `text` the keyword marks, as [text, marked] runs; one unmarked run when it marks none. */
export function markedRuns(text: string, keyword: RegExp | undefined): readonly (readonly [string, boolean])[] {
  if (!keyword || !text) return [[text, false]];
  const runs: [string, boolean][] = []; let at = 0; keyword.lastIndex = 0;
  for (let match = keyword.exec(text); match; match = keyword.exec(text)) {
    if (!match[0]) { keyword.lastIndex++; continue; }
    if (match.index > at) runs.push([text.slice(at, match.index), false]);
    runs.push([match[0], true]); at = match.index + match[0].length;
  }
  if (at < text.length) runs.push([text.slice(at), false]);
  return runs.length ? runs : [[text, false]];
}

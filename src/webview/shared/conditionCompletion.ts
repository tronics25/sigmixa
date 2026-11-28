import { signalReference, tokenizeCondition, type ConditionSignalName, type ConditionToken } from '../../core/condition/conditionExpression';

export interface ConditionChoice { readonly label: string; readonly detail?: string; readonly insert: string }
/** Choices for the part of a condition at the caret, and the text they replace (`from`..`to`). */
export interface ConditionChoices { readonly from: number; readonly to: number; readonly items: readonly ConditionChoice[]; readonly kind: 'signal' | 'operator' | 'joiner' }

export const CONDITION_OPERATORS: readonly ConditionChoice[] = [
  { label: '>', detail: '上回る / greater than', insert: '>' }, { label: '>=', detail: '以上 / at least', insert: '>=' },
  { label: '<', detail: '下回る / less than', insert: '<' }, { label: '<=', detail: '以下 / at most', insert: '<=' },
  { label: '==', detail: '等しい / equals', insert: '==' }, { label: '!=', detail: '等しくない / differs', insert: '!=' },
  { label: 'changes', detail: '変化する / changes', insert: 'changes' },
];
const JOINERS: readonly ConditionChoice[] = [
  { label: 'and', insert: 'and' }, { label: 'or', insert: 'or' }, { label: 'for', detail: '… 3s', insert: 'for' },
];
const MAX_CHOICES = 200;

/**
 * What to offer at the caret: Signals while a name is typed (or a name is clicked), comparisons where one goes (or one
 * is clicked), and `and` / `or` / `for` after a finished comparison. `picked`: the caret came from a click on a part,
 * so that whole part is replaced; otherwise only what is typed so far.
 */
export function conditionChoices(text: string, caret: number, names: readonly ConditionSignalName[], picked = false): ConditionChoices | undefined {
  const { tokens } = tokenizeCondition(text);
  const at = tokens.find((token) => caret > token.start && caret <= token.end) ?? (picked ? tokens.find((token) => caret === token.start) : undefined);
  const before = tokens.filter((token) => token.end <= (at ? at.start : caret));
  const previous = before[before.length - 1];
  if (at && (at.kind === 'signal' || at.kind === 'unknown' && at.text.startsWith('['))) {
    const from = bareStart(text, before, at); const end = bareEnd(text, tokens, at);
    return signalChoices(text, from, picked ? end : caret, end, names, picked);
  }
  if (at && at.kind === 'operator' && at.text !== '&') return { from: at.start, to: at.end, items: CONDITION_OPERATORS, kind: 'operator' };
  if (at && at.kind === 'keyword' && /^(changes)$/i.test(at.text)) return { from: at.start, to: at.end, items: CONDITION_OPERATORS, kind: 'operator' };
  if (at && at.kind === 'keyword' && /^(and|or|for|&&|\|\|)$/i.test(at.text)) return { from: at.start, to: at.end, items: JOINERS, kind: 'joiner' };
  if (at) return undefined;
  // Between parts: what may come next.
  if (!previous || previous.kind === 'operator' || previous.kind === 'keyword' && !/^changes$/i.test(previous.text) && !/^for$/i.test(previous.text) || previous.kind === 'paren' && previous.text === '(') {
    if (previous?.kind === 'operator' && previous.text !== '&') return undefined; // a value is typed after a comparison
    return signalChoices(text, caret, caret, caret, names, false);
  }
  const beforePrevious = before[before.length - 2];
  // `Vehicle |`: a name with spaces is still being typed while the words so far are no Signal's whole name.
  if (previous.kind === 'signal' && !previous.text.startsWith('[')) {
    const from = bareStart(text, before.slice(0, -1), previous); const words = text.slice(from, previous.end).toLowerCase();
    if (!names.some((name) => name.name.toLowerCase() === words)) return signalChoices(text, from, caret, caret, names, false);
  }
  if (previous.kind === 'signal' || previous.kind === 'field') return { from: caret, to: caret, items: CONDITION_OPERATORS, kind: 'operator' };
  if ((previous.kind === 'number' || previous.kind === 'string' || /^changes$/i.test(previous.text) || previous.kind === 'paren') && beforePrevious) return { from: caret, to: caret, items: JOINERS, kind: 'joiner' };
  return undefined;
}

/** Where a name typed without brackets starts: bare words separated only by spaces are one name (`Vehicle Speed`). */
function bareStart(text: string, before: readonly ConditionToken[], token: ConditionToken): number {
  if (token.kind !== 'signal' || token.text.startsWith('[')) return token.start;
  let from = token.start;
  for (let index = before.length - 1; index >= 0; index--) {
    const word = before[index];
    if (word.kind !== 'signal' || word.text.startsWith('[') || text.slice(word.end, from).trim()) break;
    from = word.start;
  }
  return from;
}

/** Where such a name ends: the bare words that follow it with only spaces between. */
function bareEnd(text: string, tokens: readonly ConditionToken[], token: ConditionToken): number {
  if (token.kind !== 'signal' || token.text.startsWith('[')) return token.end;
  let end = token.end;
  for (let index = tokens.indexOf(token) + 1; index < tokens.length; index++) {
    const word = tokens[index];
    if (word.kind !== 'signal' || word.text.startsWith('[') || text.slice(end, word.start).trim()) break;
    end = word.end;
  }
  return end;
}

function signalChoices(text: string, from: number, caret: number, to: number, names: readonly ConditionSignalName[], picked: boolean): ConditionChoices {
  const typed = text.slice(from, caret);
  // `[Frame].[Sig` → frame "Frame", name "Sig"; `[Sig` → either; bare words alike.
  const match = /^\[?([^\]]*?)(?:\]\.\[?([^\]]*))?$/.exec(typed) ?? /^([^.]*)(?:\.(.*))?$/.exec(typed);
  const first = (match?.[1] ?? '').toLowerCase().trim(); const second = match?.[2]?.toLowerCase();
  const query = picked ? '' : first;
  // A name no other Signal has is written alone (`[Speed]`); a shared one with its frame.
  const ids = new Map<string, Set<string>>();
  for (const name of names) { const key = name.name.toLowerCase(); const set = ids.get(key) ?? new Set<string>(); set.add(name.id); ids.set(key, set); }
  const items: ConditionChoice[] = [];
  for (const name of names) {
    if (name.alias) continue;
    const frame = (name.frame ?? '').toLowerCase(); const own = name.name.toLowerCase();
    const fits = second !== undefined && !picked ? frame === first && own.includes(second) : !query || own.includes(query) || frame.includes(query);
    if (!fits) continue;
    const unique = (ids.get(own)?.size ?? 0) <= 1;
    items.push({ label: name.name, detail: [name.frame, name.unit].filter(Boolean).join(' · '), insert: signalReference(unique ? { name: name.name } : name) });
    if (items.length >= MAX_CHOICES) break;
  }
  return { from, to: Math.max(caret, to), items, kind: 'signal' };
}

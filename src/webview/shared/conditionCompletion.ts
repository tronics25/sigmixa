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
  if (at && (at.kind === 'signal' || at.kind === 'unknown' && at.text.startsWith('['))) return signalChoices(at, picked ? at.end : caret, names, picked);
  if (at && at.kind === 'operator' && at.text !== '&') return { from: at.start, to: at.end, items: CONDITION_OPERATORS, kind: 'operator' };
  if (at && at.kind === 'keyword' && /^(changes)$/i.test(at.text)) return { from: at.start, to: at.end, items: CONDITION_OPERATORS, kind: 'operator' };
  if (at && at.kind === 'keyword' && /^(and|or|for|&&|\|\|)$/i.test(at.text)) return { from: at.start, to: at.end, items: JOINERS, kind: 'joiner' };
  if (at) return undefined;
  // Between parts: what may come next.
  if (!previous || previous.kind === 'operator' || previous.kind === 'keyword' && !/^changes$/i.test(previous.text) && !/^for$/i.test(previous.text) || previous.kind === 'paren' && previous.text === '(') {
    if (previous?.kind === 'operator' && previous.text !== '&') return undefined; // a value is typed after a comparison
    return signalChoices(undefined, caret, names, false);
  }
  const beforePrevious = before[before.length - 2];
  if (previous.kind === 'signal' || previous.kind === 'field') return { from: caret, to: caret, items: CONDITION_OPERATORS, kind: 'operator' };
  if ((previous.kind === 'number' || previous.kind === 'string' || /^changes$/i.test(previous.text) || previous.kind === 'paren') && beforePrevious) return { from: caret, to: caret, items: JOINERS, kind: 'joiner' };
  return undefined;
}

function signalChoices(token: ConditionToken | undefined, caret: number, names: readonly ConditionSignalName[], picked: boolean): ConditionChoices {
  const typed = token ? token.text.slice(0, caret - token.start) : '';
  // `[Frame].[Sig` → frame "Frame", name "Sig"; `[Sig` → either; bare words alike.
  const match = /^\[?([^\]]*?)(?:\]\.\[?([^\]]*))?$/.exec(typed) ?? /^([^.]*)(?:\.(.*))?$/.exec(typed);
  const first = (match?.[1] ?? '').toLowerCase(); const second = match?.[2]?.toLowerCase();
  const query = picked ? '' : first;
  const items: ConditionChoice[] = [];
  for (const name of names) {
    if (name.alias) continue;
    const frame = (name.frame ?? '').toLowerCase(); const own = name.name.toLowerCase();
    const fits = second !== undefined && !picked ? frame === first && own.includes(second) : !query || own.includes(query) || frame.includes(query);
    if (!fits) continue;
    items.push({ label: name.name, detail: [name.frame, name.unit].filter(Boolean).join(' · '), insert: signalReference(name) });
    if (items.length >= MAX_CHOICES) break;
  }
  return { from: token ? token.start : caret, to: token ? (picked ? token.end : Math.max(caret, token.end)) : caret, items, kind: 'signal' };
}

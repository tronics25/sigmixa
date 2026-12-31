import { conditionCombinations } from './conditionCombinations';
import { conditionSpan, momentProblem, parseCondition, resolveConditionSignals, walkCondition, type ConditionError, type ConditionNode, type ConditionSignalName } from './conditionExpression';
import { rowChoiceError } from './conditionRows';
import { conditionTimeError } from './conditionTime';
import type { TimeReference } from '../time/timeFormat';

/** Where a condition is used: the RAW Log's rows, the Table's rows, or Visualize's search (a point in time). */
export type ConditionPlace = 'raw' | 'table' | 'search';

/**
 * Reads a condition for a place over a log's names: its tree, or its first problem; neither when it is empty. Screens
 * and the log document both ask here, so what a box accepts is what is evaluated.
 */
export function readCondition(text: string, place: ConditionPlace, names: readonly ConditionSignalName[], reference: TimeReference | undefined, end?: number): { readonly node?: ConditionNode; readonly error?: ConditionError } {
  const { node, error } = parseCondition(text, { signalPresence: true });
  if (error || !node) return { error };
  const found = placeProblem(node, text, place) ?? nameProblem(node, place, names) ?? conditionTimeError(node, reference, end);
  return found ? { error: found } : { node };
}

function placeProblem(node: ConditionNode, text: string, place: ConditionPlace): ConditionError | undefined {
  if (place === 'search') return momentProblem(node, text, 'search');
  if (place === 'raw') return undefined;
  let found: ConditionError | undefined;
  walkCondition(node, (item) => {
    if (found || (item.kind !== 'text' && item.kind !== 'state')) return;
    const { start, end } = conditionSpan(item); const written = text.slice(start, end);
    found = { message: `${written}: for RAW Log rows only`, japanese: `${written}: RAW ログでだけ使えます`, start, end };
  });
  return found;
}

function nameProblem(node: ConditionNode, place: ConditionPlace, names: readonly ConditionSignalName[]): ConditionError | undefined {
  const resolved = resolveConditionSignals(node, names); if ('error' in resolved) return resolved.error;
  const moments: ConditionNode[] = place === 'search' ? [node] : []; walkCondition(node, (item) => { if (item.kind === 'while') moments.push(item.right); });
  for (const moment of moments) { const combined = conditionCombinations([moment], names); if ('error' in combined) return combined.error; }
  return place === 'search' ? undefined : rowChoiceError(node, resolved);
}

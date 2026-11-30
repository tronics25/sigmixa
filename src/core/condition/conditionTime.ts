import type { TimeReference } from '../time/timeFormat';
import { timeLiteralTicks, timeTicksPerSecond } from '../time/timeLiteral';
import type { CompareOperator, ConditionError, ConditionNode, ConditionOperand } from './conditionExpression';

type TimeLiteralOperand = Extract<ConditionOperand, { kind: 'number' | 'time' }>;

interface ClockComparison {
  readonly other: ConditionOperand;
  readonly operator: CompareOperator;
  readonly timeOnLeft: boolean;
}

/** Comparisons directly against the running clock, wherever they occur in the expression. */
export function conditionClockComparisons(node: ConditionNode): ClockComparison[] {
  const found: ClockComparison[] = [];
  const isTime = (item: ConditionOperand) => item.kind === 'field' && item.field === 'time';
  const visit = (item: ConditionNode) => {
    if (item.kind === 'compare') {
      if (isTime(item.left)) found.push({ other: item.right, operator: item.operator, timeOnLeft: true });
      else if (isTime(item.right)) found.push({ other: item.left, operator: item.operator, timeOnLeft: false });
    } else if ('items' in item) item.items.forEach(visit);
    else if (item.kind === 'hold' || item.kind === 'not') visit(item.item);
  };
  visit(node);
  return found;
}

/** Written boundaries use the same clock as the rows, unlike a Signal's value, which is already in seconds. */
function timeLiterals(node: ConditionNode): TimeLiteralOperand[] {
  return conditionClockComparisons(node).map(({ other }) => other)
    .filter((other): other is TimeLiteralOperand => other.kind === 'number' || other.kind === 'time');
}

const literalOf = (operand: TimeLiteralOperand) => operand.kind === 'time' ? operand.text : operand.text ?? operand.value;

/** The first time compared with `time` that this log cannot read (a clock time or Unix seconds without a start). */
export function conditionTimeError(node: ConditionNode, reference: TimeReference | undefined, end?: number): ConditionError | undefined {
  for (const operand of timeLiterals(node)) {
    const read = timeLiteralTicks(literalOf(operand), reference, end);
    if ('error' in read) return { ...read.error, start: operand.start ?? 0, end: operand.end ?? 0 };
  }
  return undefined;
}

/**
 * What each value compared with `time` is in seconds from the measurement start, where `time` reads 0, at the log's
 * time resolution (`timeLiteralTicks`), so it equals a row's `time` (`timeFromStart`) at the same instant (NaN when it
 * cannot be read: it then matches nothing; `conditionTimeError` says why). `end`: the log's last timestamp, by which a
 * time of day earlier than the start is the next day's.
 */
export function conditionTimeValues(node: ConditionNode, reference: TimeReference | undefined, end?: number): Map<ConditionOperand, number> {
  const perSecond = timeTicksPerSecond(reference); const values = new Map<ConditionOperand, number>();
  for (const operand of timeLiterals(node)) {
    const read = timeLiteralTicks(literalOf(operand), reference, end);
    values.set(operand, 'ticks' in read ? read.ticks / perSecond : Number.NaN);
  }
  return values;
}

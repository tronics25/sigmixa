import { timestampFromDisplay, type TimeReference } from '../time/timeFormat';
import { timestampOfTimeLiteral } from '../time/timeLiteral';
import type { ConditionError, ConditionNode, ConditionOperand } from './conditionExpression';

type TimeLiteralOperand = Extract<ConditionOperand, { kind: 'number' | 'time' }>;

/** The values compared with `time` (`time >= 10`, `10:00:00 < time`), each read by how it is written. */
function timeLiterals(node: ConditionNode): TimeLiteralOperand[] {
  const found: TimeLiteralOperand[] = [];
  const isTime = (item: ConditionOperand) => item.kind === 'field' && item.field === 'time';
  const literal = (item: ConditionOperand): item is TimeLiteralOperand => item.kind === 'number' || item.kind === 'time';
  const visit = (item: ConditionNode) => {
    if (item.kind === 'compare') { if (isTime(item.left) && literal(item.right)) found.push(item.right); if (isTime(item.right) && literal(item.left)) found.push(item.left); }
    else if ('items' in item) item.items.forEach(visit);
    else if (item.kind !== 'changes') visit(item.item);
  };
  visit(node); return found;
}

const literalOf = (operand: TimeLiteralOperand) => operand.kind === 'time' ? operand.text : operand.text ?? operand.value;

/** The first time compared with `time` that this log cannot read (a clock time or Unix seconds without a start). */
export function conditionTimeError(node: ConditionNode, reference: TimeReference | undefined, end?: number): ConditionError | undefined {
  for (const operand of timeLiterals(node)) {
    const read = timestampOfTimeLiteral(literalOf(operand), reference, end);
    if ('error' in read) return { ...read.error, start: operand.start ?? 0, end: operand.end ?? 0 };
  }
  return undefined;
}

/**
 * What each value compared with `time` is in seconds from the measurement start, where `time` reads 0 (NaN when it
 * cannot be read: it then matches nothing; `conditionTimeError` says why). `end`: the log's last timestamp, by which a
 * time of day earlier than the start is the next day's (see `timestampOfTimeLiteral`).
 */
export function conditionTimeValues(node: ConditionNode, reference: TimeReference | undefined, end?: number): Map<ConditionOperand, number> {
  const origin = conditionTimeOrigin(reference); const values = new Map<ConditionOperand, number>();
  for (const operand of timeLiterals(node)) {
    const read = timestampOfTimeLiteral(literalOf(operand), reference, end);
    values.set(operand, 'timestamp' in read ? read.timestamp - origin : Number.NaN);
  }
  return values;
}

/** The timestamp where a condition's `time` reads 0: the measurement start (the log's 0 s when it has none). */
export function conditionTimeOrigin(reference: TimeReference | undefined): number { return timestampFromDisplay(0, 'relative', reference); }

import { parseCondition, resolveConditionSignals, type ConditionSignalName } from '../../core/condition/conditionExpression';

/** What a condition reads, to mark it in a found row: its Signals (of every frame their names stand for) and the frame fields it compares (`data[n]` as `data`). */
export function conditionTargets(text: string, names: readonly ConditionSignalName[]): { readonly signals: ReadonlySet<ConditionSignalName>; readonly fields: ReadonlySet<string> } {
  const parsed = parseCondition(text, { signalPresence: true });
  const fields = new Set(parsed.tokens.filter((token) => token.kind === 'field').map((token) => /^data\[/i.test(token.text) ? 'data' : token.text.toLowerCase()));
  const resolved = parsed.node ? resolveConditionSignals(parsed.node, names) : undefined;
  return { signals: new Set(resolved && 'signals' in resolved ? [...resolved.signals.values()].flat().filter((item) => !item.absent) : []), fields };
}

/**
 * The Table cells a find condition is about: the columns of its Signals, and the time cell when it compares `time` or
 * reads no Signal shown (a direction): then the row is marked by its time.
 */
export function tableFindCells(text: string, names: readonly ConditionSignalName[], shown: readonly string[]): { readonly ids: ReadonlySet<string>; readonly time: boolean } {
  const { signals, fields } = conditionTargets(text, names); const signalIds = new Set([...signals].map((item) => item.id));
  const ids = new Set(shown.filter((id) => signalIds.has(id)));
  return { ids, time: fields.has('time') || ids.size === 0 };
}

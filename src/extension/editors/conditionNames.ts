import type { ConditionSignalName } from '../../core/condition/conditionExpression';
import { formatCanId } from '../../core/frame/canId';
import { matchesByPgn } from '../../core/frame/j1939';
import type { SigMixaProject } from '../../core/project/schema';
import type { SignalDefinition } from '../../core/signal/signal';

/**
 * The names a condition can call a log's Signals by: `[Frame].[Signal]` with the frame's name (or its CAN ID, as
 * `[0x2A0].[Signal]`), the Plugin group or the MF4/MDF channel group; `[Signal]` alone for Signals of no frame.
 */
export function conditionSignalNames(definitions: readonly SignalDefinition[], project: SigMixaProject, measuredIds?: ReadonlySet<string>): ConditionSignalName[] {
  const frameOf = new Map<string, { name: string; id: string }>();
  for (const frame of project.frames) {
    const id = `0x${formatCanId(frame.canId, frame.extended)}`;
    for (const signal of [...frame.signals, ...(frame.derivedSignals ?? [])]) frameOf.set(signal.id, { name: frame.name?.trim() || id, id });
  }
  const frames = new Map(project.frames.map((frame) => [frame.id, frame]));
  const result: ConditionSignalName[] = [];
  // A J1939 definition's Signals as received with another CAN ID: under the Frame's name, and its CAN ID (`[0CF00421]`).
  const received: { readonly entry: ConditionSignalName; readonly canId: string }[] = [];
  for (const definition of definitions) {
    if (measuredIds && !measuredIds.has(definition.id)) continue;
    const base = { id: definition.id, name: definition.name, ...(definition.unit ? { unit: definition.unit } : {}), ...(definition.hasValueLabels ? { hasValueLabels: true } : {}) };
    const template = definition.source.type === 'manual-can' ? frames.get(definition.source.frameDefinitionId) : undefined;
    if (template && definition.frameRef && matchesByPgn(template)) {
      const canId = definition.frameRef.canId.toString(16).toUpperCase().padStart(8, '0');
      const entry = { ...base, frame: template.name?.trim() || canId };
      received.push({ entry, canId }); result.push(entry);
      result.push({ ...base, frame: `0x${formatCanId(definition.frameRef.canId, definition.frameRef.extended)}`, alias: true });
      continue;
    }
    const frame = frameOf.get(definition.id);
    if (frame) { result.push({ ...base, frame: frame.name }); if (frame.id !== frame.name) result.push({ ...base, frame: frame.id, alias: true }); continue; }
    const group = definition.source.type === 'mdf-channel' ? definition.source.group : definition.group;
    result.push(group ? { ...base, frame: group } : base);
  }
  // A Frame name several CAN IDs share is offered with the CAN ID, which names one of them; the name stays an alias.
  const count = new Map<string, number>();
  for (const { entry } of received) { const key = `${entry.frame}\u0000${entry.name}`; count.set(key, (count.get(key) ?? 0) + 1); }
  for (const { entry, canId } of received) {
    const shared = (count.get(`${entry.frame}\u0000${entry.name}`) ?? 0) > 1;
    const at = result.indexOf(entry);
    result.splice(at, 1, ...(shared ? [{ ...entry, frame: canId }, { ...entry, alias: true as const }] : [entry, { ...entry, frame: canId, alias: true as const }]));
  }
  return result;
}

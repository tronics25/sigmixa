import type { ConditionSignalName } from '../../core/condition/conditionExpression';
import { formatCanId } from '../../core/frame/canId';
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
  const result: ConditionSignalName[] = [];
  for (const definition of definitions) {
    if (measuredIds && !measuredIds.has(definition.id)) continue;
    const base = { id: definition.id, name: definition.name, ...(definition.unit ? { unit: definition.unit } : {}), ...(definition.hasValueLabels ? { hasValueLabels: true } : {}) };
    const frame = frameOf.get(definition.id);
    if (frame) { result.push({ ...base, frame: frame.name }); if (frame.id !== frame.name) result.push({ ...base, frame: frame.id, alias: true }); continue; }
    const group = definition.source.type === 'mdf-channel' ? definition.source.group : definition.group;
    result.push(group ? { ...base, frame: group } : base);
  }
  return result;
}

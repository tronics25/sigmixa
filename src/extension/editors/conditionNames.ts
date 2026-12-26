import { frameKeyOf, type ConditionSignalName } from '../../core/condition/conditionExpression';
import { frameTags } from '../../core/frame/frameTags';
import { formatCanId } from '../../core/frame/canId';
import { concreteSignalId, matchesByPgn, nodesBySourceAddress } from '../../core/frame/j1939';
import type { ManualFrameDefinition } from '../../core/manual/manualDefinition';
import type { SigMixaProject } from '../../core/project/schema';
import type { SignalDefinition } from '../../core/signal/signal';

const signalsOf = (frame: ManualFrameDefinition) => [...frame.signals, ...(frame.derivedSignals ?? [])];

/** What a received Frame can be called. A J1939 Frame is received with CAN IDs other than its own: each is written as `[0CF00421]`. */
function frameNaming(frame: ManualFrameDefinition, frameRef: { readonly canId: number; readonly extended: boolean }): Required<Pick<ConditionSignalName, 'frame' | 'frameIds' | 'frameRef'>> {
  const id = `0x${formatCanId(frameRef.canId, frameRef.extended)}`; const frameIds = matchesByPgn(frame) ? [frameRef.canId.toString(16).toUpperCase().padStart(8, '0'), id] : [id];
  return { frame: frame.name?.trim() || frameIds[0], frameIds, frameRef: { canId: frameRef.canId, extended: frameRef.extended } };
}

/** The defined Frames a log received, as a condition can name them or tell them by their tags and nodes. */
export function conditionFrameNames(received: readonly { readonly canId: number; readonly extended: boolean }[], definitionOf: (canId: number, extended: boolean) => ManualFrameDefinition | undefined, project: SigMixaProject): ConditionSignalName[] {
  const nodes = nodesBySourceAddress(project.database?.nodes);
  return received.flatMap((ref) => {
    const definition = definitionOf(ref.canId, ref.extended); if (!definition) return [];
    return [{ id: `frame:${frameKeyOf(ref)}`, name: '', ...frameNaming(definition, ref), absent: true as const, frameTags: frameTags(definition, (address) => nodes.get(address)) }];
  });
}

/**
 * The names a condition can call a log's Signals by: `[Frame].[Signal]` with the frame's name (or its CAN ID, as
 * `[0x2A0].[Signal]`), the Plugin group or the MF4/MDF channel group; `[Signal]` alone for every frame that has it.
 */
export function conditionSignalNames(definitions: readonly SignalDefinition[], project: SigMixaProject, measuredIds?: ReadonlySet<string>): ConditionSignalName[] {
  const frameOf = new Map<string, ManualFrameDefinition>();
  for (const frame of project.frames) for (const signal of signalsOf(frame)) frameOf.set(signal.id, frame);
  const frames = new Map(project.frames.map((frame) => [frame.id, frame]));
  const result: ConditionSignalName[] = [];
  /** The frames received with values, by CAN ID, and how their Signals' IDs are made. */
  const received = new Map<string, { readonly definition: ManualFrameDefinition; readonly naming: Pick<ConditionSignalName, 'frame' | 'frameIds' | 'frameRef'>; readonly idOf: (id: string) => string }>();
  for (const definition of definitions) {
    if (measuredIds && !measuredIds.has(definition.id)) continue;
    const base = { id: definition.id, name: definition.name, ...(definition.unit ? { unit: definition.unit } : {}), ...(definition.hasValueLabels ? { hasValueLabels: true } : {}) };
    const template = definition.source.type === 'manual-can' ? frames.get(definition.source.frameDefinitionId) : undefined;
    const byPgn = template && definition.frameRef && matchesByPgn(template);
    const frame = byPgn ? template : frameOf.get(definition.id);
    if (!frame) {
      const group = definition.source.type === 'mdf-channel' ? definition.source.group : definition.group;
      result.push(group ? { ...base, frame: group } : base); continue;
    }
    const frameRef = byPgn ? definition.frameRef! : { canId: frame.canId, extended: frame.extended };
    const key = `${frame.id}:${frameRef.canId}`; let entry = received.get(key);
    if (!entry) {
      entry = { definition: frame, naming: frameNaming(frame, frameRef), idOf: byPgn && frameRef.canId !== frame.canId ? (signal) => concreteSignalId(signal, frameRef.canId) : (signal) => signal };
      received.set(key, entry);
    }
    result.push({ ...base, ...entry.naming });
  }
  // A Signal one frame has values of and another only defines (multiplexed, not sent yet) belongs to both.
  const listed = new Set(result.map((item) => item.id)); const names = new Set(result.map((item) => item.name));
  for (const { definition, naming, idOf } of received.values()) for (const signal of signalsOf(definition)) {
    if (names.has(signal.name) && !listed.has(idOf(signal.id))) result.push({ id: idOf(signal.id), name: signal.name, ...naming, absent: true });
  }
  return result;
}

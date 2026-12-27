import { j1939CanId, j1939Pgn, j1939Priority, j1939SourceAddress, matchesByPgn, nodeAddresses, transmittersOf } from '../frame/j1939';
import type { ManualFrameDefinition } from '../manual/manualDefinition';
import { frameKey, overrideKey } from './analysisGroups';
import type { SigMixaProject } from './schema';

/**
 * The project after its nodes' source addresses changed (`before` has the earlier ones). Which frames a PGN matches follows
 * the nodes anyway; here the CAN ID of a Frame that had its node's earlier address gets the new one too, so other tools
 * read the same source from an exported DBC. A CAN ID another Frame of its level has is not taken.
 */
export function followNodeAddresses(before: SigMixaProject, project: SigMixaProject): SigMixaProject {
  const old = nodeAddresses(before.database?.nodes); const now = nodeAddresses(project.database?.nodes);
  if ([...now].every(([name, address]) => (old.get(name) ?? address) === address)) return project;
  const next = (frame: ManualFrameDefinition): number => {
    if (!matchesByPgn(frame)) return frame.canId;
    const source = j1939SourceAddress(frame.canId); const nodes = transmittersOf(frame);
    if (nodes.some((name) => now.get(name) === source)) return frame.canId;
    const node = nodes.find((name) => old.get(name) === source && now.has(name));
    return node === undefined ? frame.canId : j1939CanId(j1939Priority(frame.canId), j1939Pgn(frame.canId), now.get(node)!, frame.canId);
  };
  const key = overrideKey(project);
  const level = (frames: readonly ManualFrameDefinition[]) => {
    const moved = frames.map((frame) => { const canId = next(frame); return canId === frame.canId ? frame : { ...frame, canId }; });
    const count = new Map<string, number>(); for (const frame of moved) count.set(key(frame), (count.get(key(frame)) ?? 0) + 1);
    return moved.map((frame, index) => frame === frames[index] || count.get(key(frame)) === 1 ? frame : frames[index]);
  };
  return { ...project, frames: level(project.frames), ...(project.analysisGroups ? { analysisGroups: project.analysisGroups.map((group) => ({ ...group, frames: level(group.frames) })) } : {}) };
}

/** The Frames of every level whose CAN ID differs between two versions of a project, by ID and level. */
export function changedCanIds(before: SigMixaProject, after: SigMixaProject): { readonly frameId: string; readonly groupId?: string; readonly from: number; readonly to: number }[] {
  const levels = (project: SigMixaProject) => [{ id: undefined as string | undefined, frames: project.frames }, ...(project.analysisGroups ?? [])];
  const known = new Map(levels(before).flatMap((level) => level.frames.map((frame) => [`${level.id ?? ''}|${frame.id}`, frame] as const)));
  return levels(after).flatMap((level) => level.frames.flatMap((frame) => {
    const previous = known.get(`${level.id ?? ''}|${frame.id}`);
    return previous && frameKey(previous) !== frameKey(frame) ? [{ frameId: frame.id, ...(level.id === undefined ? {} : { groupId: level.id }), from: previous.canId, to: frame.canId }] : [];
  }));
}

import { deviatingSource, j1939CanId, j1939Pgn, j1939Priority, j1939SourceAddress, nodeAddresses, transmittersOf } from '../frame/j1939';
import type { ManualFrameDefinition } from '../manual/manualDefinition';
import { frameKey, overrideKey } from './analysisGroups';
import type { SigMixaProject } from './schema';

/**
 * The project after its nodes changed (`before` has the earlier ones). The CAN ID of a Frame matched by PGN gets the new
 * source address of its node, so the Frame follows it, also in an exported DBC. One that deviated from its nodes before
 * (`deviatingSource`) stays as it is. `keep`: leave a CAN ID as it is where another Frame of its level has the new one.
 */
export function followNodeAddresses(before: SigMixaProject, project: SigMixaProject, keep = false): SigMixaProject {
  if (before.database?.nodes === project.database?.nodes) return project;
  const old = nodeAddresses(before.database?.nodes); const now = nodeAddresses(project.database?.nodes);
  const key = overrideKey(project);
  const level = (frames: readonly ManualFrameDefinition[], earlier: readonly ManualFrameDefinition[]) => {
    const known = new Map(earlier.map((frame) => [frame.id, frame]));
    const moved = frames.map((frame) => {
      const previous = known.get(frame.id); if (!previous || deviatingSource(frame, now) === undefined || deviatingSource(previous, old) !== undefined) return frame;
      const source = j1939SourceAddress(frame.canId); const names = transmittersOf(frame);
      // Of several nodes, the one whose address the CAN ID had; a renamed one is at the same place.
      const node = names[transmittersOf(previous).findIndex((name) => old.get(name) === source)]; const address = (node === undefined ? undefined : now.get(node)) ?? names.flatMap((name) => now.get(name) ?? [])[0];
      return { ...frame, canId: j1939CanId(j1939Priority(frame.canId), j1939Pgn(frame.canId), address, frame.canId) };
    });
    if (!keep) return moved;
    const count = new Map<string, number>(); for (const frame of moved) count.set(key(frame), (count.get(key(frame)) ?? 0) + 1);
    return moved.map((frame, index) => frame === frames[index] || count.get(key(frame)) === 1 ? frame : frames[index]);
  };
  const groups = new Map((before.analysisGroups ?? []).map((group) => [group.id, group.frames]));
  return { ...project, frames: level(project.frames, before.frames), ...(project.analysisGroups ? { analysisGroups: project.analysisGroups.map((group) => ({ ...group, frames: level(group.frames, groups.get(group.id) ?? []) })) } : {}) };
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

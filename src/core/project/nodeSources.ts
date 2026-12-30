import { chosenSources, deviatingSource, j1939CanId, j1939Destination, j1939Pgn, j1939Priority, j1939SourceAddress, matchesByPgn, nodeAddresses, nodesBySourceAddress, transmittersOf, withDestination } from '../frame/j1939';
import { frameSenders, withSenders } from '../frame/frameSenders';
import type { FrameSource, ManualFrameDefinition } from '../manual/manualDefinition';
import { frameKey, placeKey } from './analysisGroups';
import type { SigMixaProject } from './schema';

/**
 * The project after its nodes changed (`before` has the earlier ones). The CAN ID of a Frame matched by PGN gets the new
 * source address of its node, so the Frame follows it, also in an exported DBC, and so do the addresses chosen for it that
 * were its nodes' own. One that deviated from its nodes before
 * (`deviatingSource`) stays as it is. The destination address of a Frame follows its node too. `keep`: leave a CAN ID as it is where another Frame of its level has the new one.
 */
export function followNodeAddresses(before: SigMixaProject, project: SigMixaProject, keep = false): SigMixaProject {
  if (before.database?.nodes === project.database?.nodes) return project;
  const old = nodeAddresses(before.database?.nodes); const now = nodeAddresses(project.database?.nodes);
  const key = placeKey(project);
  const oldNodes = before.database?.nodes ?? []; const nodes = project.database?.nodes ?? []; const oldOwners = nodesBySourceAddress(oldNodes);
  /** A Frame for one destination goes to the node that had that address; a renamed one is at the same place. */
  const toMovedNode = (frame: ManualFrameDefinition, previous: ManualFrameDefinition | undefined): ManualFrameDefinition => {
    const address = previous && matchesByPgn(previous) && matchesByPgn(frame) ? j1939Destination(previous) : undefined; if (address === undefined || j1939Destination(frame) !== address) return frame;
    const owner = oldOwners.get(address); if (owner === undefined) return frame;
    const name = nodes.some((node) => node.name === owner) || nodes.length !== oldNodes.length ? owner : nodes[oldNodes.findIndex((node) => node.name === owner)].name;
    const next = now.get(name); return next === undefined || next === address ? frame : { ...frame, ...withDestination(frame.canId, next) };
  };
  /** Sources chosen one by one: a node's own address becomes its new one, any other stays. A node that gets its first address is matched by it. */
  const chosenMoved = (frame: ManualFrameDefinition, chosen: readonly FrameSource[], earlier: readonly FrameSource[]) => {
    const next = chosen.map((item, index) => { const node = earlier[index]?.node; const own = node !== undefined && old.get(node) === item.address && item.node !== undefined ? now.get(item.node) : undefined; return own === undefined ? item : { ...item, address: own }; });
    const first = transmittersOf(frame).filter((name) => !old.has(name) && now.has(name) && !chosen.some((item) => item.node === name)).map((name) => ({ address: now.get(name)!, node: name }));
    if (!first.length && next.every((item, index) => item === chosen[index])) return frame;
    const kept = next.some((item) => item.address === j1939SourceAddress(frame.canId)); const moved = next[chosen.findIndex((item) => item.address === j1939SourceAddress(frame.canId))];
    const canId = kept ? frame.canId : j1939CanId(j1939Priority(frame.canId), j1939Pgn(frame.canId), moved.address, frame.canId);
    const changed = { ...frame, canId, sourceAddresses: [...next, ...first] }; return { ...changed, ...withSenders(changed, frameSenders(changed, project.database?.nodes), project.database?.nodes) };
  };
  const level = (frames: readonly ManualFrameDefinition[], earlier: readonly ManualFrameDefinition[]) => {
    const known = new Map(earlier.map((frame) => [frame.id, frame]));
    const moved = frames.map((item) => {
      const frame = toMovedNode(item, known.get(item.id)); const previous = known.get(frame.id); const chosen = previous && chosenSources(frame); if (chosen) return chosenMoved(frame, chosen, chosenSources(previous) ?? chosen);
      if (!previous || deviatingSource(frame, now) === undefined || deviatingSource(previous, old) !== undefined) return frame;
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

/** The Frames of every level whose CAN ID, destination 00 or chosen source addresses differ between two versions of a project, by ID and level. */
export function changedCanIds(before: SigMixaProject, after: SigMixaProject): { readonly frameId: string; readonly groupId?: string; readonly from: number; readonly to: number; readonly destination?: { readonly from?: 0; readonly to?: 0 }; readonly sources?: { readonly from?: readonly FrameSource[]; readonly to?: readonly FrameSource[] } }[] {
  const levels = (project: SigMixaProject) => [{ id: undefined as string | undefined, frames: project.frames }, ...(project.analysisGroups ?? [])];
  const known = new Map(levels(before).flatMap((level) => level.frames.map((frame) => [`${level.id ?? ''}|${frame.id}`, frame] as const)));
  return levels(after).flatMap((level) => level.frames.flatMap((frame) => {
    const previous = known.get(`${level.id ?? ''}|${frame.id}`);
    const sources = previous && JSON.stringify(previous.sourceAddresses) !== JSON.stringify(frame.sourceAddresses) ? { sources: { from: previous.sourceAddresses, to: frame.sourceAddresses } } : undefined;
    return previous && (sources || frameKey(previous) !== frameKey(frame) || previous.destinationAddress !== frame.destinationAddress) ? [{ frameId: frame.id, ...(level.id === undefined ? {} : { groupId: level.id }), from: previous.canId, to: frame.canId, ...(previous.destinationAddress === frame.destinationAddress ? {} : { destination: { from: previous.destinationAddress, to: frame.destinationAddress } }), ...sources }] : [];
  }));
}

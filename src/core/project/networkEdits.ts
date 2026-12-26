import { parseAttributeValue } from '../dbc/attributeEditing';
import { DBC_SOURCE_ENCODINGS } from '../dbc/database';
import type { ManualFrameDefinition } from '../manual/manualDefinition';
import { j1939MatchKey } from '../frame/j1939';
import { frameKey, sharedSignalIds } from './analysisGroups';
import { conflictKey, frameConflicts, newFrameConflicts, type FrameConflict } from './networkConflicts';
import { compactNetwork, networkFrames, networkMisfit, networkNameKey, networkOf, projectNetworks, withFrameNetwork, withNetworks, type NetworkMisfit, type ProjectNetwork } from './networks';
import type { SigMixaProject } from './schema';

export type NetworkEditError =
  | { readonly error: 'changed' | 'last' }
  | { readonly error: 'name' | 'duplicateName' | 'attribute' | 'used'; readonly network: ProjectNetwork }
  | { readonly error: 'misfit'; readonly network: ProjectNetwork; readonly misfit: NetworkMisfit; readonly count: number }
  | { readonly error: 'conflict'; readonly conflict: FrameConflict };

/** The whole table of networks saved at once, so two rows can swap their channels. `before`: the table it was made from. */
export function applyNetworks(project: SigMixaProject, before: readonly ProjectNetwork[], value: readonly ProjectNetwork[]): { readonly project: SigMixaProject } | NetworkEditError {
  const current = projectNetworks(project).map(compactNetwork);
  if (JSON.stringify(current) !== JSON.stringify(before.map(compactNetwork))) return { error: 'changed' };
  const next = value.map(compactNetwork); if (!next.length) return { error: 'last' };
  const names = new Set<string>(); const ids = new Set<string>();
  for (const network of next) {
    if (!network.id || ids.has(network.id) || !network.name.trim() || network.name !== network.name.trim() || /[\r\n]/.test(network.name)) return { error: 'name', network };
    const key = networkNameKey(network.name); if (names.has(key)) return { error: 'duplicateName', network };
    names.add(key); ids.add(network.id);
    if (network.sourceEncoding !== undefined && !DBC_SOURCE_ENCODINGS.includes(network.sourceEncoding)) return { error: 'attribute', network };
    const previous = current.find((item) => item.id === network.id);
    for (const [name, item] of Object.entries(network.attributes ?? {})) {
      if (item === previous?.attributes?.[name]) continue;
      const definition = project.database?.attributeDefinitions?.find((entry) => entry.objectType === '' && entry.name === name); if (!definition) continue;
      const parsed = parseAttributeValue(definition, String(item)); if ('error' in parsed || parsed.value !== item) return { error: 'attribute', network };
    }
    if (previous) for (const misfit of ['pgn', 'fd'] as const) {
      // Only what this edit rules out: a Frame that did not fit before does not keep the rest from being edited.
      const count = networkFrames(project, network.id).filter((frame) => networkMisfit(frame, network) === misfit && !networkMisfit(frame, previous)).length;
      if (count) return { error: 'misfit', network, misfit, count };
    }
  }
  const removed = current.find((network) => !ids.has(network.id) && networkFrames(project, network.id).length); if (removed) return { error: 'used', network: removed };
  const result = withNetworks(project, next); const [conflict] = newFrameConflicts(project, result);
  return conflict ? { error: 'conflict', conflict } : { project: result };
}

export interface NetworkMove { readonly id: string; readonly misfits: Readonly<Record<NetworkMisfit, number>>; readonly conflicts: number;
  /** Frames a group overrides (or that share their Signals with another level's): the two would both apply. */
  readonly overridden: number }
/** The Frames of one level moved to a network together. */
export function moveFramesToNetwork(project: SigMixaProject, frameIds: ReadonlySet<string>, networkId: string): SigMixaProject {
  const networks = projectNetworks(project); const move = (frame: ManualFrameDefinition) => frameIds.has(frame.id) && frame.origin?.type !== 'plugin' ? withFrameNetwork(frame, networks, networkId) : frame;
  return { ...project, frames: project.frames.map(move) };
}
/**
 * The project with only the Frames, of every level, that moving these can matter to: those with a CAN ID, PGN, Signal ID
 * or ID of one of them, and those with one of theirs in turn. No other Frame can meet, hide or uncover one of these.
 */
function relatedFrames(project: SigMixaProject, chosen: readonly ManualFrameDefinition[]): SigMixaProject {
  const keysOf = (frame: ManualFrameDefinition): string[] => {
    const pgn = j1939MatchKey(frame); const keys = [`c${frameKey(frame)}`, `i${frame.id}`]; if (pgn !== undefined) keys.push(`p${pgn}`);
    for (const signal of frame.signals) keys.push(`s${signal.id}`);
    for (const signal of frame.derivedSignals ?? []) keys.push(`s${signal.id}`);
    return keys;
  };
  const having = new Map<string, ManualFrameDefinition[]>();
  for (const frames of [project.frames, ...(project.analysisGroups ?? []).map((group) => group.frames)]) for (const frame of frames) for (const key of keysOf(frame)) {
    const list = having.get(key); if (list) list.push(frame); else having.set(key, [frame]);
  }
  // A Set visits what is added to it on the way. Each key is followed once.
  const related = new Set(chosen);
  for (const frame of related) for (const key of keysOf(frame)) { for (const other of having.get(key) ?? []) related.add(other); having.delete(key); }
  const keep = (frames: readonly ManualFrameDefinition[]) => frames.filter((frame) => related.has(frame));
  return { ...project, frames: keep(project.frames), ...(project.analysisGroups ? { analysisGroups: project.analysisGroups.map((group) => ({ ...group, frames: keep(group.frames) })) } : {}) };
}
/** For each network, how many of the Frames cannot be moved there: they do not fit it, or meet a Frame it already has. */
export function networkMoves(project: SigMixaProject, frameIds: ReadonlySet<string>): NetworkMove[] {
  const chosen = project.frames.filter((frame) => frameIds.has(frame.id) && frame.origin?.type !== 'plugin'); const networks = projectNetworks(project);
  const related = relatedFrames(project, chosen); const sharedKey = (item: ReturnType<typeof sharedSignalIds>[number]) => `${item.place ?? ''}|${item.signalId}`;
  const knownConflicts = new Set(frameConflicts(related).map(conflictKey)); const knownShared = new Set(sharedSignalIds(related).map(sharedKey));
  return networks.map((network) => {
    const misfits = { pgn: 0, fd: 0 }; for (const frame of chosen) { const misfit = networkMisfit(frame, network); if (misfit) misfits[misfit]++; }
    // Nothing moves.
    if (chosen.every((frame) => networkOf(networks, frame) === network)) return { id: network.id, misfits, conflicts: 0, overridden: 0 };
    const moved = moveFramesToNetwork(related, frameIds, network.id); const met = new Set<string>(); const shared = new Set<string>();
    for (const conflict of frameConflicts(moved)) if (!knownConflicts.has(conflictKey(conflict))) met.add(conflict.frames.find((frame) => frameIds.has(frame.id))?.id ?? conflict.frames[0].id);
    for (const item of sharedSignalIds(moved)) if (!knownShared.has(sharedKey(item))) for (const frame of item.frames) if (frameIds.has(frame.id)) shared.add(frame.id);
    return { id: network.id, misfits, conflicts: met.size, overridden: shared.size };
  });
}

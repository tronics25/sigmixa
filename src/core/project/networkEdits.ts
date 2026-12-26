import { parseAttributeValue } from '../dbc/attributeEditing';
import { DBC_SOURCE_ENCODINGS } from '../dbc/database';
import type { ManualFrameDefinition } from '../manual/manualDefinition';
import { sharedSignalIds } from './analysisGroups';
import { newFrameConflicts, type FrameConflict } from './networkConflicts';
import { compactNetwork, networkFrames, networkMisfit, networkNameKey, projectNetworks, withFrameNetwork, withNetworks, type NetworkMisfit, type ProjectNetwork } from './networks';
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
/** For each network, how many of the Frames cannot be moved there: they do not fit it, or meet a Frame it already has. */
export function networkMoves(project: SigMixaProject, frameIds: ReadonlySet<string>): NetworkMove[] {
  const chosen = project.frames.filter((frame) => frameIds.has(frame.id) && frame.origin?.type !== 'plugin');
  return projectNetworks(project).map((network) => {
    const misfits = { pgn: 0, fd: 0 }; for (const frame of chosen) { const misfit = networkMisfit(frame, network); if (misfit) misfits[misfit]++; }
    const moved = moveFramesToNetwork(project, frameIds, network.id);
    const met = new Set(newFrameConflicts(project, moved).map((conflict) => conflict.frames.find((frame) => frameIds.has(frame.id))?.id ?? conflict.frames[0].id));
    const known = new Set(sharedSignalIds(project).map((item) => `${item.place ?? ''}|${item.signalId}`)); const shared = new Set<string>();
    for (const item of sharedSignalIds(moved)) if (!known.has(`${item.place ?? ''}|${item.signalId}`)) for (const frame of item.frames) if (frameIds.has(frame.id)) shared.add(frame.id);
    return { id: network.id, misfits, conflicts: met.size, overridden: shared.size };
  });
}

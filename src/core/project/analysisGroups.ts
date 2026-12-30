import { frameSenders, withSenders } from '../frame/frameSenders';
import { hasDestination, j1939MatchKey, j1939Sources, matchesByPgn, nodeAddresses } from '../frame/j1939';
import { mapSignalIds, type ManualFrameDefinition } from '../manual/manualDefinition';
import { networkOf, projectNetworks, type ProjectNetwork } from './networks';
import type { AnalysisGroup, PluginRegistration, SigMixaProject } from './schema';

export function frameKey(frame: Pick<ManualFrameDefinition, 'canId' | 'extended'>): string {
  return `${frame.extended ? 'e' : 's'}:${frame.canId}`;
}
/** A Frame's CAN ID together with its network (a Plugin's Frame is on every network). */
export function overrideKey(project: Pick<SigMixaProject, 'networks'>): (frame: ManualFrameDefinition) => string {
  const networks = projectNetworks(project); if (networks.length === 1) return frameKey;
  return (frame) => `${frameKey(frame)}${networkSuffix(networks, frame)}`;
}
/** The same, with destination 00 of a PGN apart from any destination, as both can have one CAN ID. */
export function placeKey(project: Pick<SigMixaProject, 'networks'>): (frame: ManualFrameDefinition) => string {
  const key = overrideKey(project); return (frame) => matchesByPgn(frame) && frame.destinationAddress === 0 ? `${key(frame)}>00` : key(frame);
}
function networkSuffix(networks: readonly ProjectNetwork[], frame: ManualFrameDefinition): string {
  const network = frame.origin?.type === 'plugin' ? networks[0] : networkOf(networks, frame); return network === networks[0] ? '' : `@${network.id}`;
}

/** A Frame of the levels above that a group's Frame takes the place of. */
export interface OverriddenFrame {
  readonly frame: ManualFrameDefinition;
  /** The two are the same Frame: one CAN ID, or one PGN for the same destination from the same source addresses. Only this is asked about and fixes the group's Frame. */
  readonly same: boolean;
  /** Only these source addresses of a PGN are taken over, or all it has while the group's Frame has more; absent when `same`. */
  readonly sources?: readonly number[];
  /** Nothing is left of it in the group. */
  readonly whole: boolean;
}
type Place = OverriddenFrame & { readonly index: number };

/**
 * Finds the Frames of `above` a group's Frame takes the place of. By CAN ID: the one with the same CAN ID and network.
 * By PGN: those of the PGN, destination and network with a source address of it, whatever their priority. A PGN from any source and
 * one from some sources stand beside each other, as they do within one level. Reads `above` anew each time.
 */
function placesAbove(project: Pick<SigMixaProject, 'networks' | 'database'>, above: readonly (ManualFrameDefinition | undefined)[]): (own: ManualFrameDefinition) => Place[] {
  const networks = projectNetworks(project); const key = overrideKey(project); const addresses = nodeAddresses(project.database?.nodes);
  const pgnKey = (frame: ManualFrameDefinition) => `p:${j1939MatchKey(frame)}${networkSuffix(networks, frame)}`;
  const having = new Map<string, number[]>(); const add = (name: string, index: number) => { const list = having.get(name); if (list) list.push(index); else having.set(name, [index]); };
  above.forEach((frame, index) => { if (!frame) return; add(key(frame), index); if (matchesByPgn(frame)) add(pgnKey(frame), index); });
  return (own) => {
    const byPgn = matchesByPgn(own); const found: Place[] = [];
    for (const index of having.get(key(own)) ?? []) { const frame = above[index]; if (frame && !(byPgn && matchesByPgn(frame))) found.push({ index, frame, same: true, whole: true }); }
    if (!byPgn) return found;
    const mine = j1939Sources(own, addresses);
    for (const index of having.get(pgnKey(own)) ?? []) {
      const frame = above[index]; if (!frame) continue;
      const theirs = j1939Sources(frame, addresses);
      if (!mine || !theirs) { if (mine === theirs) found.push({ index, frame, same: true, whole: true }); continue; }
      const sources = theirs.filter((source) => mine.includes(source)); if (!sources.length) continue;
      const whole = sources.length === theirs.length; const same = whole && mine.length === theirs.length;
      found.push({ index, frame, same, whole, ...(same ? {} : { sources }) });
    }
    return found;
  };
}

/** What Frames of a group whose level above is `parentId` override there. */
export function overriddenFrames(project: SigMixaProject, parentId: string | undefined): (own: ManualFrameDefinition) => readonly OverriddenFrame[] {
  return placesAbove(project, resolveGroupProject(project, parentId).frames);
}
/** The definition above that a group's Frame is an override of, worked out from the definitions as they are now. */
export function overrideAbove(project: SigMixaProject, groupId: string, own: ManualFrameDefinition): ManualFrameDefinition | undefined {
  const group = project.analysisGroups?.find((item) => item.id === groupId); if (!group || !Number.isInteger(own.canId)) return undefined;
  return overriddenFrames(project, group.parentId)(own).find((item) => item.same)?.frame;
}

/** The levels from the one directly below the common definitions down to `groupId`. */
export function groupChain(project: SigMixaProject, groupId?: string): AnalysisGroup[] {
  const chain: AnalysisGroup[] = []; const seen = new Set<string>();
  let group = project.analysisGroups?.find((item) => item.id === groupId);
  while (group && !seen.has(group.id)) { chain.unshift(group); seen.add(group.id); group = group.parentId ? project.analysisGroups?.find((item) => item.id === group!.parentId) : undefined; }
  return chain;
}

/** Whole-frame overlays, level by level from the common definitions down to `groupId`; a level never mutates the ones above it. */
export function resolveGroupProject(project: SigMixaProject, groupId?: string): SigMixaProject {
  return groupChain(project, groupId).reduce(overlayGroup, project);
}

/** The networks as a group's logs have them: on the group's channels where it gives them, else as in the level above. */
export function groupNetworks(above: readonly ProjectNetwork[], group: Pick<AnalysisGroup, 'networkChannels'>): readonly ProjectNetwork[] {
  return above.map((network) => { const channels = group.networkChannels?.[network.id]; return channels?.length ? { ...network, channels } : network; });
}

/** A Frame without the source addresses a level below took over. The same object each time, as decoding keeps things by it. */
const reducedFrames = new WeakMap<ManualFrameDefinition, Map<string, ManualFrameDefinition>>();
function withoutSources(frame: ManualFrameDefinition, sources: readonly number[]): ManualFrameDefinition {
  let known = reducedFrames.get(frame); if (!known) reducedFrames.set(frame, known = new Map());
  const overriddenSources = [...frame.overriddenSources ?? [], ...sources].sort((a, b) => a - b); const key = overriddenSources.join();
  let reduced = known.get(key); if (!reduced) known.set(key, reduced = { ...frame, overriddenSources });
  return reduced;
}

/** The Frames above with a group's own over them: each stands where the first one it replaces stood, or at the end. */
function overlayFrames(project: SigMixaProject, own: readonly ManualFrameDefinition[]): readonly ManualFrameDefinition[] {
  if (!own.length) return project.frames;
  const frames: (ManualFrameDefinition | undefined)[] = [...project.frames]; const key = placeKey(project); const find = placesAbove(project, frames);
  const mine = new Map<string, number>(); const used = new Set<number>();
  for (const frame of own) {
    let place = mine.get(key(frame));
    for (const item of find(frame)) {
      // Another of the group's Frames may stand there by now: that one stays.
      if (used.has(item.index)) continue;
      if (item.whole) { frames[item.index] = undefined; place ??= item.index; } else frames[item.index] = withoutSources(item.frame, item.sources!);
    }
    if (place === undefined) place = frames.push(frame) - 1; else frames[place] = frame;
    mine.set(key(frame), place); used.add(place);
  }
  return frames.filter((frame) => frame !== undefined);
}

function overlayGroup(project: SigMixaProject, group: AnalysisGroup): SigMixaProject {
  const resolved = overlayFrames(project, group.frames);
  const ids = new Set(resolved.map((frame) => frame.id));
  // A log must stay openable after the receiver changes or removes a Plugin: skip the group's bindings to it instead of failing.
  const required = group.definitionDependencies?.plugins ?? [];
  const unusable = new Set(unusablePackagePlugins(required, project.plugins).map((plugin) => plugin.id));
  const usable = resolvePackagePlugins(required.filter((plugin) => !unusable.has(plugin.id)), project.plugins);
  return {
    ...project,
    lookupTables: overlayById(project.lookupTables, group.definitionDependencies?.lookupTables ?? []),
    calculations: overlayById(project.calculations, group.definitionDependencies?.calculations ?? []),
    externalCsvSources: overlayById(project.externalCsvSources, group.definitionDependencies?.externalCsvSources ?? []),
    plugins: overlayById(project.plugins, usable),
    frames: resolved,
    ...(group.networkChannels ? { networks: groupNetworks(projectNetworks(project), group) } : {}),
    pluginBindings: overlayById(project.pluginBindings, (group.definitionDependencies?.pluginBindings ?? []).filter((binding) => !unusable.has(binding.pluginId))).filter((binding) => ids.has(binding.frameId)),
  };
}

/**
 * The definition a new Frame in `groupId` for this CAN ID would override: the one with the same CAN ID and network in the
 * levels above it, else the PGN matched from just its source address, for its destination or any.
 */
export function overrideTemplate(project: SigMixaProject, groupId: string, canId: number, extended: boolean, id: string, networkId?: string): ManualFrameDefinition | undefined {
  const wanted: ManualFrameDefinition = { id, name: '', canId, extended, frameLength: 8, signals: [], ...(networkId === undefined ? {} : { networkId }) };
  const byPgn = (id: number) => overrideAbove(project, groupId, { ...wanted, canId: id, j1939: true });
  const above = overrideAbove(project, groupId, wanted) ?? (extended ? byPgn(canId) ?? (hasDestination(canId >>> 8) ? byPgn((canId & ~0xff00) >>> 0) : undefined) : undefined);
  return above && copyForOverride(project, above, id);
}
/**
 * The starting point of an override: the same name, length and Signals as above (same Signal IDs, so graphs and tables
 * that show them keep working), so only the differences have to be edited. It does not follow the one above afterwards.
 */
export function copyForOverride(project: Pick<SigMixaProject, 'database'>, above: ManualFrameDefinition, id: string): ManualFrameDefinition {
  const { overriddenSources, ...frame } = structuredClone(above); const copy: ManualFrameDefinition = { ...frame, id, origin: { type: 'manual' } };
  if (!overriddenSources?.length) return copy;
  // A group in between has the other source addresses.
  const nodes = project.database?.nodes;
  return { ...copy, ...withSenders(copy, frameSenders(copy, nodes).filter((sender) => sender.source !== undefined && !overriddenSources.includes(sender.source)), nodes) };
}

/** A Signal ID of its own for a group's Frame: always the same one, so an editor still holding the earlier ID gets it too. */
export function ownSignalId(signalId: string, frameId: string): string { return `${signalId}~${frameId}`; }
/** The same for the ID of a group's Frame. */
export function ownFrameId(frameId: string, groupId: string): string { return `${frameId}~${groupId}`; }
/**
 * Gives a group's Frame Signal IDs of its own where a Frame above it that applies beside it has the same ones: an
 * override starts with the IDs of the definition above, and once either gets another CAN ID, PGN, source address or
 * network, the values of two Frames would land in one Signal. The definition above keeps its IDs. A Frame whose own ID is
 * that of one above gets another too, with the Plugins bound to it.
 */
export function separateSharedSignals(project: SigMixaProject): SigMixaProject {
  if (!project.analysisGroups?.some((group) => group.frames.length)) return project;
  let result = project;
  // From the top down: what a group's Frames are called decides for the groups in it.
  for (const { id } of [...project.analysisGroups].sort((a, b) => groupChain(project, a.id).length - groupChain(project, b.id).length)) {
    const own = result.analysisGroups!.find((group) => group.id === id)!.frames; if (!own.length) continue;
    const mine = new Set(own); const beside = resolveGroupProject(result, id).frames.filter((frame) => !mine.has(frame));
    const taken = new Set(beside.flatMap(signalIdsOf)); const takenFrames = new Set(beside.map((frame) => frame.id)); const renamed = new Map<string, string>();
    const frames = own.map((item) => {
      let frame = item;
      if (takenFrames.has(frame.id)) { let next = ownFrameId(frame.id, id); while (takenFrames.has(next) || own.some((other) => other.id === next)) next = ownFrameId(next, id); renamed.set(frame.id, next); frame = { ...frame, id: next }; }
      const ids = new Set(signalIdsOf(frame)); if (![...ids].some((entry) => taken.has(entry))) return frame;
      return mapSignalIds(frame, (item) => { if (!taken.has(item)) return item; let next = ownSignalId(item, frame.id); while (taken.has(next) || ids.has(next)) next = ownSignalId(next, frame.id); return next; });
    });
    if (frames.some((frame, index) => frame !== own[index])) result = updateGroup(result, id, (group) => ({ ...group, frames, ...(renamed.size && group.definitionDependencies ? { definitionDependencies: { ...group.definitionDependencies,
      pluginBindings: group.definitionDependencies.pluginBindings.map((binding) => ({ ...binding, frameId: renamed.get(binding.frameId) ?? binding.frameId })) } } : {}) }));
  }
  return result;
}
const signalIdsOf = (frame: ManualFrameDefinition): string[] => [...frame.signals, ...(frame.derivedSignals ?? [])].map((signal) => signal.id);

export function updateGroup(project: SigMixaProject, groupId: string, update: (group: AnalysisGroup) => AnalysisGroup): SigMixaProject {
  if (!project.analysisGroups?.some((group) => group.id === groupId)) throw new Error('Analysis group was not found.');
  return { ...project, analysisGroups: project.analysisGroups.map((group) => group.id === groupId ? update(group) : group) };
}

/** Only accepted Frames move. Callers confirm replacements before saving this result atomically. */
export function promoteGroupFrames(project: SigMixaProject, groupId: string, acceptedIds: readonly string[]): SigMixaProject {
  const group = project.analysisGroups?.find((item) => item.id === groupId);
  if (!group) throw new Error('Analysis group was not found.');
  // Promotion goes one level up: into the parent level when there is one, otherwise into the common definitions.
  const parent = group.parentId ? project.analysisGroups?.find((item) => item.id === group.parentId) : undefined;
  if (parent) {
    const asCommon: SigMixaProject = { ...project, frames: parent.frames, analysisGroups: [group], plugins: project.plugins,
      pluginBindings: parent.definitionDependencies?.pluginBindings ?? [], lookupTables: parent.definitionDependencies?.lookupTables ?? [],
      calculations: parent.definitionDependencies?.calculations ?? [], externalCsvSources: parent.definitionDependencies?.externalCsvSources ?? [] };
    const moved = promoteGroupFrames(asCommon, groupId, acceptedIds);
    const child = moved.analysisGroups![0];
    return { ...project, analysisGroups: project.analysisGroups!.map((item) => item.id === groupId ? child : item.id === parent.id ? { ...parent, frames: moved.frames,
      definitionDependencies: { plugins: parent.definitionDependencies?.plugins ?? [], pluginBindings: moved.pluginBindings, lookupTables: moved.lookupTables, calculations: moved.calculations, externalCsvSources: moved.externalCsvSources } } : item) };
  }
  const accepted = new Set(acceptedIds);
  const moving = group.frames.filter((frame) => accepted.has(frame.id));
  const find = placesAbove(project, project.frames); const replaced = new Set(moving.flatMap((frame) => find(frame).flatMap((item) => item.same ? [item.frame] : [])));
  const frames = [...project.frames.filter((frame) => !replaced.has(frame)), ...moving];
  if (!moving.length) return project;
  const ids = new Set(frames.map((frame) => frame.id));
  if (ids.size !== frames.length) throw new Error('Frame ID conflicts with an unrelated common Frame.');
  const signalIds = frames.flatMap((frame) => [...frame.signals, ...(frame.derivedSignals ?? [])].map((signal) => signal.id));
  if (new Set(signalIds).size !== signalIds.length) throw new Error('Signal ID conflicts with another common Frame.');
  // Preserve calculation dependencies. A conflicting dependency is not covered by
  // the CAN-ID overwrite confirmation, so leave the project unchanged in that case.
  const lookupTables = mergeDependencies(project.lookupTables, group.definitionDependencies?.lookupTables ?? []);
  const calculations = mergeDependencies(project.calculations, group.definitionDependencies?.calculations ?? []);
  const externalCsvSources = mergeDependencies(project.externalCsvSources, group.definitionDependencies?.externalCsvSources ?? []);
  const localBindings = (group.definitionDependencies?.pluginBindings ?? []).filter(binding => accepted.has(binding.frameId));
  const requiredPlugins = new Set(localBindings.map(binding => binding.pluginId));
  resolvePackagePlugins((group.definitionDependencies?.plugins ?? []).filter(plugin => requiredPlugins.has(plugin.id)), project.plugins);
  const pluginBindings = mergeDependencies(project.pluginBindings.filter(binding => ids.has(binding.frameId)), localBindings);
  return updateGroup({ ...project, frames, lookupTables, calculations, externalCsvSources, pluginBindings }, groupId, (current) => ({ ...current, frames: current.frames.filter((frame) => !accepted.has(frame.id)),
    definitionDependencies: current.definitionDependencies ? { ...current.definitionDependencies, pluginBindings: current.definitionDependencies.pluginBindings.filter(binding => !accepted.has(binding.frameId)) } : undefined }));
}

/** Never trust a sender's executable path or change the receiver's shared Plugin runtime configuration. */
export function resolvePackagePlugins(required: readonly PluginRegistration[], installed: readonly PluginRegistration[]): PluginRegistration[] {
  return required.map(plugin => {
    const local = matchingPlugin(plugin, installed);
    if (!local) {
      throw new Error(`Plugin “${plugin.id}” (${plugin.version}): register and enable the same version and configuration in the Plugins pane before importing or using these definitions.`);
    }
    return { ...local, enabled: plugin.enabled };
  });
}
function matchingPlugin(plugin: PluginRegistration, installed: readonly PluginRegistration[]): PluginRegistration | undefined {
  const local = installed.find(candidate => candidate.id === plugin.id);
  return !local || local.version !== plugin.version || stable(local.config) !== stable(plugin.config) || local.configSchemaVersion !== plugin.configSchemaVersion || (plugin.enabled && !local.enabled) ? undefined : local;
}
/** The required Plugins that are not registered and enabled here with the same version and configuration. */
export function unusablePackagePlugins(required: readonly PluginRegistration[], installed: readonly PluginRegistration[]): PluginRegistration[] {
  return required.filter(plugin => !matchingPlugin(plugin, installed));
}
/** The Plugins an analysis group's own definitions need but cannot use; their group bindings are skipped. */
export function groupUnusablePlugins(project: SigMixaProject, groupId: string | undefined): PluginRegistration[] {
  const group = project.analysisGroups?.find((item) => item.id === groupId);
  return unusablePackagePlugins(group?.definitionDependencies?.plugins ?? [], project.plugins);
}
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') return JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, stable(item)])));
  return JSON.stringify(value) ?? 'undefined';
}

function overlayById<T extends { readonly id: string }>(common: readonly T[], local: readonly T[]): T[] {
  return [...new Map([...common, ...local].map((item) => [item.id, item])).values()];
}

function mergeDependencies<T extends { readonly id: string }>(common: readonly T[], local: readonly T[]): T[] {
  for (const item of local) {
    const existing = common.find((candidate) => candidate.id === item.id);
    if (existing && JSON.stringify(existing) !== JSON.stringify(item)) throw new Error(`Dependency “${item.id}” conflicts with a common definition. Resolve the dependency before promoting Frames.`);
  }
  return overlayById(common, local);
}

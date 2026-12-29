import type { SigMixaProject } from './schema';
import { decodeProjection, type ManualFrameDefinition } from '../manual/manualDefinition';
import { projectNetworks } from './networks';
import { j1939Sources, nodeAddresses, usesJ1939 } from '../frame/j1939';

export interface ManualAnalysisDelta {
  readonly frameIds: ReadonlySet<string>;
  readonly canRefs: readonly { readonly canId: number; readonly extended: boolean }[];
}

/**
 * Returns the manual CAN subset that can be safely rebuilt independently.
 * Stateful Plugin or External CSV changes deliberately request a full rebuild.
 */
export function manualAnalysisDelta(previous: SigMixaProject, next: SigMixaProject): ManualAnalysisDelta | undefined {
  if (JSON.stringify(previous.plugins) !== JSON.stringify(next.plugins)
    || JSON.stringify(previous.pluginBindings) !== JSON.stringify(next.pluginBindings)
    || JSON.stringify(previous.externalCsvSources) !== JSON.stringify(next.externalCsvSources)
    || pluginRoutingSignature(previous) !== pluginRoutingSignature(next)
    || channelSignature(previous) !== channelSignature(next)
    || sourceSignature(previous) !== sourceSignature(next)) return undefined;
  const before = new Map(previous.frames.map((frame) => [frame.id, frame]));
  const after = new Map(next.frames.map((frame) => [frame.id, frame]));
  const frameIds = new Set<string>();
  // Attribute assignments, nodes (but for their source addresses, above) and Signal groups affect metadata. The decode projection keeps J1939 matching.
  const decoded = (frame: ManualFrameDefinition | undefined) => JSON.stringify(frame && decodeProjection(frame));
  for (const id of new Set([...before.keys(), ...after.keys()])) if (decoded(before.get(id)) !== decoded(after.get(id))) frameIds.add(id);
  // Exact matches can displace a wildcard, so a change in a J1939 definition set can affect extra IDs in the log.
  if (frameIds.size && (previous.frames.some(usesJ1939) || next.frames.some(usesJ1939))) return undefined;
  // Where networks name channels, one CAN ID can be several Frames: the others' values would have to be read again too.
  if (frameIds.size && projectNetworks(next).some((network) => network.channels?.length)) {
    const changed = [...frameIds].flatMap((id) => [before.get(id), after.get(id)]); const keys = new Set(changed.flatMap((frame) => frame ? [canKey(frame.canId, frame.extended)] : []));
    if ([...frameIds].some((id) => before.has(id) && after.has(id) && before.get(id)!.networkId !== after.get(id)!.networkId)
      || [...previous.frames, ...next.frames].some((frame) => !frameIds.has(frame.id) && keys.has(canKey(frame.canId, frame.extended)))) return undefined;
  }
  const refs = new Map<string, { readonly canId: number; readonly extended: boolean }>();
  for (const id of frameIds) for (const frame of [before.get(id), after.get(id)]) if (frame) refs.set(canKey(frame.canId, frame.extended), { canId: frame.canId, extended: frame.extended });
  return { frameIds, canRefs: [...refs.values()] };
}

/** Which network's Frames apply on which channel; nothing while no network names one. */
function channelSignature(project: SigMixaProject): string {
  const networks = projectNetworks(project); return networks.some((network) => network.channels?.length) ? JSON.stringify(networks.map(({ id, channels }) => [id, channels ?? []])) : '';
}

/** Which sources the Frames matched by PGN are taken from: their nodes' addresses may change without the Frames. */
export function sourceSignature(project: Pick<SigMixaProject, 'frames' | 'analysisGroups' | 'database'>): string {
  const addresses = nodeAddresses(project.database?.nodes);
  return JSON.stringify([project.frames, ...(project.analysisGroups ?? []).map((group) => group.frames)].map((frames) => frames.flatMap((frame) => usesJ1939(frame) ? [[frame.id, j1939Sources(frame, addresses)]] : [])));
}

function pluginRoutingSignature(project: SigMixaProject): string {
  const frames = new Map(project.frames.map((frame) => [frame.id, frame]));
  return JSON.stringify(project.pluginBindings.map((binding) => {
    const frame = frames.get(binding.frameId);
    return [binding.id, binding.pluginId, binding.frameId, binding.enabled, frame?.canId, frame?.extended];
  }));
}

function canKey(canId: number, extended: boolean): string { return `${extended ? 'e' : 's'}:${canId}`; }

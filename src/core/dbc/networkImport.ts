import type { Diagnostic } from '../diagnostics/diagnostic';
import { claimedSources, otherClaims, withDefaultSources } from '../frame/frameSenders';
import { chosenSources, j1939Pgn, j1939SourceAddress, j1939Sources, matchesByPgn, nodeAddresses, usesJ1939 } from '../frame/j1939';
import type { ManualFrameDefinition } from '../manual/manualDefinition';
import { overrideKey } from '../project/analysisGroups';
import { newFrameConflicts } from '../project/networkConflicts';
import { changedCanIds, followNodeAddresses } from '../project/nodeSources';
import { busTypeAllowsFd, busTypeOf, compactNetwork, freeNetworkName, isFdFrame, isInitialNetwork, networkFrames, networkMisfit, networkOf, networkValues, projectNetworks, protocolAllowsPgn, protocolOf, splitDatabase, withFrameNetwork, withNetworks, type ProjectNetwork, type SharedDatabase } from '../project/networks';
import type { SigMixaProject } from '../project/schema';
import { mergeDbcDatabase, replaceDbcFrame, type DbcDatabase, type DbcMergeMode } from './database';

export interface ImportedDbc { readonly frames: readonly ManualFrameDefinition[]; readonly database: DbcDatabase }

/** A DBC goes to the first network without asking while nothing has been put in it. */
export function importsToFirstNetwork(project: SigMixaProject): boolean {
  const networks = projectNetworks(project);
  return networks.length === 1 && isInitialNetwork(networks[0]) && !project.frames.length && !project.analysisGroups?.some((group) => group.frames.length);
}

/** The network a DBC describes: named by its DBName, else by its file. */
export function networkOfDbc(imported: ImportedDbc, fileName: string, id: string, others: readonly ProjectNetwork[]): ProjectNetwork {
  const { values } = splitDatabase(imported.database); const dbName = values.attributes?.DBName;
  const name = typeof dbName === 'string' && dbName.trim() ? dbName : fileName.replace(/\.dbc$/i, '');
  return fitNetwork(compactNetwork({ id, name: freeNetworkName(others, name), ...values }), imported.frames);
}
/** The network with a protocol and bus type that allow the Frames. */
function fitNetwork(network: ProjectNetwork, frames: readonly ManualFrameDefinition[]): ProjectNetwork {
  const attributes = { ...network.attributes };
  if (frames.some(usesJ1939) && !protocolAllowsPgn(protocolOf(network))) attributes.ProtocolType = 'J1939';
  if (frames.some(isFdFrame) && !busTypeAllowsFd(busTypeOf(network))) attributes.BusType = 'CAN FD';
  return Object.keys(attributes).length ? { ...network, attributes } : network;
}
/** An existing network a DBC is added to: it keeps its values, and takes those of the DBC it has none for. */
function filledNetwork(project: SigMixaProject, network: ProjectNetwork, imported: ImportedDbc): ProjectNetwork {
  const { values } = splitDatabase(imported.database);
  const filled: ProjectNetwork = { ...network, ...networkValues({ ...values, ...networkValues(network), attributes: { ...values.attributes, ...network.attributes } }) };
  // A protocol or bus type is not taken over where the network's own Frames would not fit it.
  const fits = networkFrames(project, network.id).every((frame) => networkMisfit(frame, network) || !networkMisfit(frame, filled));
  if (fits) return fitNetwork(filled, imported.frames);
  const attributes = Object.fromEntries(Object.entries(filled.attributes ?? {}).filter(([name]) => name !== 'ProtocolType' && name !== 'BusType' || network.attributes?.[name] !== undefined));
  return fitNetwork({ ...filled, attributes }, imported.frames);
}

export interface DbcImportPlan {
  readonly project: SigMixaProject;
  /** Imported Frames that meet one already there. */
  readonly conflicts: number;
  /** Shared definitions (nodes, value tables …) that differ from those of the same name. */
  readonly sharedConflicts: number;
  readonly added: number; readonly skipped: number;
  /** The Frames replaced (or, when several met one imported Frame, removed). */
  readonly replacedIds: readonly string[]; readonly replaced: number;
  readonly diagnostics: readonly Diagnostic[];
}

/** The Frames of a DBC with the source addresses they are matched by, beside `there`, the Frames of the network they are added to. */
function importedSources(frames: readonly ManualFrameDefinition[], there: readonly ManualFrameDefinition[], nodes: SharedDatabase['nodes']): ManualFrameDefinition[] {
  const own = otherClaims(frames, nodes); const addresses = nodeAddresses(nodes);
  const byPgn = new Map<number, ManualFrameDefinition[]>(); for (const frame of there) if (matchesByPgn(frame)) byPgn.set(j1939Pgn(frame.canId), [...byPgn.get(j1939Pgn(frame.canId)) ?? [], frame]);
  return frames.map((frame) => {
    if (!matchesByPgn(frame) || chosenSources(frame)) return frame;
    // One that is matched by the imported CAN ID itself is the same Frame: replaced by it, or staying in its place.
    const others = (byPgn.get(j1939Pgn(frame.canId)) ?? []).filter((item) => !j1939Sources(item, addresses)?.includes(j1939SourceAddress(frame.canId)));
    return withDefaultSources(frame, [...own(frame), ...others.flatMap((item) => claimedSources(item, nodes))], nodes);
  });
}

/**
 * The project with a DBC added to `target`: one of its networks as it is, that network with other values, or a new one.
 * Duplicates are replaced or left out by `mode`.
 */
export function planDbcImport(project: SigMixaProject, imported: ImportedDbc, target: ProjectNetwork, mode: DbcMergeMode, sourceId: string): DbcImportPlan {
  const before = projectNetworks(project); const existing = before.find((network) => network.id === target.id);
  const network = target === existing ? filledNetwork(project, existing, imported) : target;
  const base = withNetworks(project, existing ? before.map((item) => item === existing ? network : item) : [...before, network]);
  const networks = projectNetworks(base);
  const { shared } = splitDatabase(imported.database); const merged = mergeDbcDatabase(base.database, shared ?? {}, mode, sourceId);
  const root = new Set(base.frames);
  // The Frames there are follow a node whose source address the DBC changes. A Frame of the DBC meets one as it was or as it is then.
  const database = merged.database satisfies SharedDatabase | undefined; const followed = followNodeAddresses(base, { ...base, database }, true);
  const placed = importedSources(imported.frames.map((frame) => withFrameNetwork(frame, networks, network.id)), followed.frames.filter((frame) => networkOf(networks, frame).id === network.id), database?.nodes);
  const isImported = new Set(placed); const earlier = new Map(followed.frames.map((frame, index) => [frame, base.frames[index]]));
  const met = new Map<ManualFrameDefinition, Set<ManualFrameDefinition>>(); const blocked = new Set<ManualFrameDefinition>();
  const versions = changedCanIds(base, followed).length ? [{ ...base, database }, followed] : [followed];
  for (const { frames } of versions.flatMap((there) => newFrameConflicts(base, { ...there, frames: [...there.frames, ...placed] }))) {
    const own = frames.find((frame) => isImported.has(frame)); const found = frames.find((frame) => !isImported.has(frame)); if (!own || !found) continue;
    const other = earlier.get(found) ?? found;
    met.set(own, (met.get(own) ?? new Set()).add(other));
    // A Plugin's Frame, and one of a group, stay as they are.
    if (!root.has(other) || other.origin?.type === 'plugin') blocked.add(own);
  }
  const frames: (ManualFrameDefinition | undefined)[] = [...followed.frames]; const place = new Map(base.frames.map((frame, index) => [frame, index]));
  const chosen: { readonly frame: ManualFrameDefinition; readonly instead?: ManualFrameDefinition }[] = [];
  const diagnostics: Diagnostic[] = []; const replacedIds: string[] = []; let added = 0; let replaced = 0; let skipped = 0;
  for (const frame of placed) {
    const others = [...met.get(frame) ?? []];
    if (!others.length) { chosen.push({ frame }); added++; continue; }
    if (mode === 'skip' || blocked.has(frame)) { skipped++; continue; }
    const left = others.filter((other) => frames[place.get(other)!] !== undefined);
    if (!left.length) { chosen.push({ frame }); added++; continue; }
    chosen.push({ frame, instead: left[0] }); replaced++; for (const other of left) frames[place.get(other)!] = undefined;
    replacedIds.push(...left.map((other) => other.id));
  }
  // Only what stays keeps its IDs from being used again: a Frame in the place of another has the same Signal IDs.
  withFreeIds({ ...base, frames: frames.filter((frame) => frame !== undefined) }, chosen.map(({ frame }) => frame)).forEach((frame, index) => {
    const { instead } = chosen[index]; if (!instead) { frames.push(frame); return; }
    const next = replaceDbcFrame(instead, frame, sourceId); diagnostics.push(...next.diagnostics); frames[place.get(instead)!] = next.frame;
  });
  const conflicts = (items: readonly Diagnostic[]) => items.filter((item) => !NETWORK_DEFINITION.test(item.id));
  const { database: _previous, ...rest } = followed;
  return {
    project: { ...rest, frames: frames.filter((frame) => frame !== undefined), ...(merged.database ? { database: merged.database satisfies SharedDatabase } : {}) },
    conflicts: met.size, sharedConflicts: conflicts(mergeDbcDatabase(base.database, shared ?? {}, 'skip', sourceId).diagnostics).length,
    added, replaced, skipped, replacedIds, diagnostics: [...diagnostics, ...conflicts(merged.diagnostics)],
  };
}
/** What each network says for itself is no conflict between two DBCs, nor is how they define it. */
const NETWORK_DEFINITION = /^dbc-merge:attribute definition:(?:DBName|BusType|ProtocolType):/;

/**
 * The IDs a DBC gives its Frames and Signals follow from the CAN ID, so another network's Frame may have them already:
 * those Frames get IDs with a number (`dbc-n2-s-100`).
 */
export function withFreeIds(project: SigMixaProject, frames: readonly ManualFrameDefinition[]): ManualFrameDefinition[] {
  const key = overrideKey(project); const owners = new Map<string, Set<string>>();
  const idsOf = (frame: ManualFrameDefinition) => [frame.id, ...[...frame.signals, ...(frame.derivedSignals ?? [])].map((signal) => signal.id)];
  const own = (frame: ManualFrameDefinition) => { for (const id of idsOf(frame)) owners.set(id, (owners.get(id) ?? new Set()).add(key(frame))); };
  for (const frame of [...project.frames, ...(project.analysisGroups ?? []).flatMap((group) => group.frames)]) own(frame);
  return frames.map((frame) => {
    const mine = key(frame); const free = (candidate: ManualFrameDefinition) => idsOf(candidate).every((id) => [...owners.get(id) ?? []].every((owner) => owner === mine));
    let result = frame;
    for (let n = 2; !free(result); n++) result = renamed(frame, `n${n}`);
    own(result); return result;
  });
}
function renamed(frame: ManualFrameDefinition, mark: string): ManualFrameDefinition {
  const id = (value: string) => value.startsWith('dbc-') ? `dbc-${mark}-${value.slice(4)}` : `${value}-${mark}`;
  return {
    ...frame, id: id(frame.id),
    signals: frame.signals.map((signal) => ({ ...signal, id: id(signal.id),
      ...(signal.multiplexing?.type === 'conditional' && signal.multiplexing.selectorId ? { multiplexing: { ...signal.multiplexing, selectorId: id(signal.multiplexing.selectorId) } } : {}) })),
    ...(frame.derivedSignals ? { derivedSignals: frame.derivedSignals.map((signal) => ({ ...signal, id: id(signal.id) })) } : {}),
    ...(frame.signalGroups ? { signalGroups: frame.signalGroups.map((group) => ({ ...group, signalIds: group.signalIds.map(id) })) } : {}),
  };
}

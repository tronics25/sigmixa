import type { DbcAttributes, DbcDatabase } from '../dbc/database';
import { matchesByPgn, usesJ1939 } from '../frame/j1939';
import type { ManualFrameDefinition } from '../manual/manualDefinition';
import type { AnalysisGroup, SigMixaProject } from './schema';

/** What a DBC says about its network: kept per network, everything else of a DBC is shared by the workspace. */
export type NetworkValues = Pick<DbcDatabase, 'version' | 'bitTiming' | 'comment' | 'attributes' | 'sourceEncoding'>;
/** A CAN network: the channels it is received on (none: all of them) and what its DBC says about it. */
export interface ProjectNetwork extends NetworkValues {
  readonly id: string;
  readonly name: string;
  readonly channels?: readonly number[];
}
/** The channels a group's logs have a network on, by network ID. Absent: as in the level above. */
export type NetworkChannels = Readonly<Record<string, readonly number[]>>;
/** What the workspace's networks share. */
export type SharedDatabase = Omit<DbcDatabase, keyof NetworkValues>;

export const DEFAULT_NETWORK: ProjectNetwork = { id: 'network-1', name: 'Network 1' };
/** The most a channel number can be (as MF4 stores it). */
export const MAX_CHANNEL = 0xffff;

type WithNetworks = Pick<SigMixaProject, 'networks'>;
const DEFAULT_NETWORKS: readonly ProjectNetwork[] = [DEFAULT_NETWORK];
/** The project's networks: at least one, the first being that of the Frames that name none. */
export function projectNetworks(project: WithNetworks): readonly ProjectNetwork[] { return project.networks?.length ? project.networks : DEFAULT_NETWORKS; }

/** The network a Frame belongs to: the one it names, else (or when that one is gone) the first. */
export function networkOf(networks: readonly ProjectNetwork[], frame: Pick<ManualFrameDefinition, 'networkId'>): ProjectNetwork {
  return (frame.networkId !== undefined ? networks.find((network) => network.id === frame.networkId) : undefined) ?? networks[0];
}
export function withFrameNetwork(frame: ManualFrameDefinition, networks: readonly ProjectNetwork[], id: string): ManualFrameDefinition {
  const { networkId: _previous, ...rest } = frame;
  return id === networks[0].id ? rest : { ...rest, networkId: id };
}

/** The network's own values, without the ones that hold nothing. */
export function networkValues(values: NetworkValues): NetworkValues {
  const { version, bitTiming, comment, attributes, sourceEncoding } = values;
  return { ...(version ? { version } : {}), ...(bitTiming ? { bitTiming } : {}), ...(comment ? { comment } : {}),
    ...(attributes && Object.keys(attributes).length ? { attributes } : {}), ...(sourceEncoding ? { sourceEncoding } : {}) };
}
export function compactNetwork(network: ProjectNetwork): ProjectNetwork {
  return { id: network.id, name: network.name, ...(network.channels?.length ? { channels: network.channels } : {}), ...networkValues(network) };
}
/** One network left as it starts is not stored. */
export function storedNetworks(networks: readonly ProjectNetwork[]): readonly ProjectNetwork[] | undefined {
  const compact = networks.map(compactNetwork);
  return !compact.length || compact.length === 1 && isInitialNetwork(compact[0]) && compact[0].id === DEFAULT_NETWORK.id ? undefined : compact;
}
export function isInitialNetwork(network: ProjectNetwork): boolean {
  return network.name === DEFAULT_NETWORK.name && Object.keys(compactNetwork(network)).length === 2;
}

/** A DBC's database apart: what its network keeps, and what the workspace shares. */
export function splitDatabase(database: DbcDatabase): { readonly values: NetworkValues; readonly shared: SharedDatabase | undefined } {
  const { version, bitTiming, comment, attributes, sourceEncoding, ...shared } = database;
  return { values: networkValues({ version, bitTiming, comment, attributes, sourceEncoding }), shared: Object.keys(shared).length ? shared : undefined };
}
/** The database a DBC of one network is written from. */
export function networkDatabase(database: SharedDatabase | undefined, network: NetworkValues): DbcDatabase { return { ...database, ...networkValues(network) }; }

/**
 * The project with other networks. Frames that name no network are the first one's: when another network comes first,
 * they are given its ID, so no Frame changes its network by it.
 */
export function withNetworks(project: SigMixaProject, networks: readonly ProjectNetwork[]): SigMixaProject {
  const before = projectNetworks(project); const { networks: _previous, ...rest } = project;
  const stored = storedNetworks(networks); const after = projectNetworks({ networks: stored });
  const known = new Set(after.map((network) => network.id));
  const move = (frame: ManualFrameDefinition): ManualFrameDefinition => {
    const id = networkOf(before, frame).id; if (!known.has(id)) return withFrameNetwork(frame, after, after[0].id);
    return (frame.networkId ?? after[0].id) === id && frame.networkId !== after[0].id ? frame : withFrameNetwork(frame, after, id);
  };
  const channels = (group: AnalysisGroup): AnalysisGroup => {
    if (!group.networkChannels || Object.keys(group.networkChannels).every((id) => known.has(id))) return group;
    return withGroupChannels(group, group.networkChannels, known);
  };
  return { ...rest, ...(stored ? { networks: stored } : {}), frames: project.frames.map(move),
    ...(project.analysisGroups ? { analysisGroups: project.analysisGroups.map((group) => channels({ ...group, frames: group.frames.map(move) })) } : {}) };
}
/** The group with these channels; a network without any follows the level above. */
export function withGroupChannels(group: AnalysisGroup, channels: NetworkChannels, known?: ReadonlySet<string>): AnalysisGroup {
  const { networkChannels: _previous, ...rest } = group;
  const kept = Object.entries(channels).filter(([id, list]) => list.length && (!known || known.has(id)));
  return kept.length ? { ...rest, networkChannels: Object.fromEntries(kept) } : rest;
}

/** `1, 3` as channel numbers in order; undefined when it is not a list of channels. Empty: every channel. */
export function parseChannels(text: string): readonly number[] | undefined {
  const parts = text.normalize('NFKC').split(/[,、\s]+/).filter(Boolean); const channels = new Set<number>();
  for (const part of parts) { const value = Number(part); if (!/^\d+$/.test(part) || value > MAX_CHANNEL) return undefined; channels.add(value); }
  return [...channels].sort((a, b) => a - b);
}
export function channelsText(channels: readonly number[] | undefined): string { return (channels ?? []).join(', '); }

/** Two networks meet when both name a channel, or neither names any. One named beside one for the rest is told apart. */
export function networksMeet(a: ProjectNetwork, b: ProjectNetwork): boolean {
  if (a.id === b.id) return true;
  if (!a.channels?.length || !b.channels?.length) return !a.channels?.length && !b.channels?.length;
  return a.channels.some((channel) => b.channels!.includes(channel));
}
/** The network of the frames received on a channel: the one that names it, else the one for the rest, else the first. */
export function networkOnChannel(networks: readonly ProjectNetwork[], channel: number | undefined): ProjectNetwork {
  return (channel === undefined ? undefined : networks.find((network) => network.channels?.includes(channel)) ?? networks.find((network) => !network.channels?.length)) ?? networks[0];
}

const attributeText = (attributes: DbcAttributes | undefined, name: string) => { const value = attributes?.[name]; return value === undefined ? '' : String(value).trim(); };
/** ProtocolType and BusType as the DBC has them; '' when it gives none. */
export function protocolOf(network: Pick<ProjectNetwork, 'attributes'>): string { return attributeText(network.attributes, 'ProtocolType'); }
export function busTypeOf(network: Pick<ProjectNetwork, 'attributes'>): string { return attributeText(network.attributes, 'BusType'); }
/** Only CAN and CANopen rule out parameter groups; any other protocol, or none given, allows both kinds of Frame. */
export function protocolAllowsPgn(protocol: string): boolean { return !/^(can|canopen)$/i.test(protocol.trim()); }
export function busTypeAllowsFd(busType: string): boolean { return !/^can$/i.test(busType.trim()); }

export type NetworkMisfit = 'pgn' | 'fd';
/** Whether a Frame is a CAN FD one: marked as such, or longer than Classical CAN allows. */
export function isFdFrame(frame: Pick<ManualFrameDefinition, 'canFd' | 'frameLength'>): boolean { return frame.canFd === true || frame.frameLength > 8; }
/** Why a Frame cannot be in the network, if so. A Plugin's Frames are not bound to a network. */
export function networkMisfit(frame: ManualFrameDefinition, network: Pick<ProjectNetwork, 'attributes'>): NetworkMisfit | undefined {
  if (frame.origin?.type === 'plugin') return undefined;
  if (usesJ1939(frame) && !protocolAllowsPgn(protocolOf(network))) return 'pgn';
  return isFdFrame(frame) && !busTypeAllowsFd(busTypeOf(network)) ? 'fd' : undefined;
}

/** Every Frame of a network, in the workspace's definitions and in every group's. */
export function networkFrames(project: SigMixaProject, id: string): ManualFrameDefinition[] {
  const networks = projectNetworks(project);
  return [...project.frames, ...(project.analysisGroups ?? []).flatMap((group) => group.frames)].filter((frame) => networkOf(networks, frame).id === id);
}
/** The source address column of the nodes is of use with a J1939 network or a Frame matched by PGN. */
export function projectUsesJ1939(project: SigMixaProject): boolean {
  return projectNetworks(project).some((network) => protocolOf(network) === 'J1939')
    || [...project.frames, ...(project.analysisGroups ?? []).flatMap((group) => group.frames)].some(matchesByPgn);
}

/** A name not used by another network: the name itself, or with the first free number. */
export function freeNetworkName(networks: readonly Pick<ProjectNetwork, 'name'>[], wanted: string): string {
  const used = new Set(networks.map((network) => networkNameKey(network.name))); const base = wanted.replace(/[\r\n]+/g, ' ').trim() || 'Network';
  if (!used.has(networkNameKey(base))) return base;
  for (let n = 2; ; n++) if (!used.has(networkNameKey(`${base} ${n}`))) return `${base} ${n}`;
}
/** Names that differ only in case would be one file on export. */
export function networkNameKey(name: string): string { return name.normalize('NFC').trim().toLowerCase(); }
/** The default name of an added network: "Network 2", "Network 3" … */
export function nextNetworkName(networks: readonly Pick<ProjectNetwork, 'name'>[]): string {
  const used = new Set(networks.map((network) => networkNameKey(network.name)));
  for (let n = networks.length + 1; ; n++) if (!used.has(`network ${n}`)) return `Network ${n}`;
}

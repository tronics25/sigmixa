import type { ManualFrameDefinition } from '../manual/manualDefinition';
import { networkOf, projectNetworks } from '../project/networks';
import type { SigMixaProject } from '../project/schema';
import { FrameIndex, j1939Sources, nodeAddresses, usesJ1939 } from './j1939';

/**
 * The Frame definitions of a log and which of them a received frame gets: on a channel a network names, that network's
 * first, then those of the networks that name no channel. Within each, the CAN ID, then the PGN for its destination, then
 * the PGN for any, each from its source before any source (`FrameIndex`). The sources of a PGN are
 * worked out here, once, from the nodes the project has now (`j1939Sources`). A Plugin's Frames apply on every channel.
 */
export class FrameDefinitions {
  /** For every channel no network names, and after the ones that name it. The only map while no network names a channel. */
  private readonly rest: FrameIndex;
  private readonly byChannel?: ReadonlyMap<number, FrameIndex>;
  /** Every definition once; one made for a CAN ID from a J1939 definition follows at the end when it is first met. */
  private readonly all: ManualFrameDefinition[];
  private readonly known: Set<ManualFrameDefinition>;
  /** The sources of each Frame matched by PGN from some sources only. */
  readonly sources: ReadonlyMap<ManualFrameDefinition, readonly number[]>;
  private changes = 0;

  constructor(project: Pick<SigMixaProject, 'frames' | 'networks' | 'database'>) {
    const { frames } = project; const networks = projectNetworks(project);
    this.all = [...frames]; this.known = new Set(frames);
    const addresses = nodeAddresses(project.database?.nodes);
    this.sources = new Map(frames.flatMap((frame) => { const sources = j1939Sources(frame, addresses); return sources ? [[frame, sources] as const] : []; }));
    const index = (list: readonly ManualFrameDefinition[]) => new FrameIndex(list, (frame) => this.sources.get(frame));
    const plugin = (frame: ManualFrameDefinition) => frame.origin?.type === 'plugin';
    // A Plugin's Frames first, so another definition of the same CAN ID takes their place.
    const map = (accepts: (frame: ManualFrameDefinition) => boolean): FrameIndex =>
      index([...frames.filter(plugin), ...frames.filter((frame) => !plugin(frame) && accepts(frame))]);
    const channels = new Set(networks.flatMap((network) => network.channels ?? []));
    if (!channels.size) { this.rest = index(frames); return; }
    this.rest = map((frame) => !networkOf(networks, frame).channels?.length);
    // Channels the same networks name share one map.
    const maps = new Map<string, FrameIndex>(); const byChannel = new Map<number, FrameIndex>();
    for (const channel of channels) {
      const ids = networks.filter((network) => network.channels?.includes(channel)).map((network) => network.id); const key = JSON.stringify(ids);
      let named = maps.get(key); if (!named) { const set = new Set(ids); named = map((frame) => set.has(networkOf(networks, frame).id)); maps.set(key, named); }
      byChannel.set(channel, named);
    }
    this.byChannel = byChannel;
  }

  /** Whether the channel of a frame can matter to which definition it gets. */
  get byChannels(): boolean { return this.byChannel !== undefined; }
  get size(): number { return this.all.length; }
  /** Changes whenever another definition could apply to a CAN ID on some channel. */
  get signature(): string {
    return this.text ??= JSON.stringify([[...this.byChannel ?? []].map(([channel, map]) => [channel, map.values().map((frame) => frame.id)]), this.rest.values().map((frame) => frame.id),
      this.all.map((frame) => [frame.id, frame.canId, frame.extended, usesJ1939(frame), this.sources.get(frame), frame.destinationAddress])]);
  }
  private text?: string;
  /** Counts the definitions added for J1939 CAN IDs, per channel map. */
  get version(): number { return this.changes; }
  values(): readonly ManualFrameDefinition[] { return this.all; }

  lookup(canId: number, extended: boolean, channel: number): ManualFrameDefinition | undefined {
    const named = this.byChannel?.get(channel);
    return (named && this.find(named, canId, extended)) ?? this.find(this.rest, canId, extended);
  }
  /** Whether frames of this CAN ID could get different definitions on different channels. */
  varies(canId: number, extended: boolean): boolean {
    if (!this.byChannel) return false;
    const common = this.find(this.rest, canId, extended);
    for (const map of new Set(this.byChannel.values())) if ((this.find(map, canId, extended) ?? common) !== common) return true;
    return false;
  }
  private find(map: FrameIndex, canId: number, extended: boolean): ManualFrameDefinition | undefined {
    const own = map.own(canId, extended); if (own || !extended) return own;
    const definition = map.lookup(canId, extended);
    if (definition) { this.changes++; if (!this.known.has(definition)) { this.known.add(definition); this.all.push(definition); } }
    return definition;
  }

  /** The definition with exactly this CAN ID that applies on the channel (none where a J1939 definition comes before it). */
  exact(canId: number, extended: boolean, channel: number): ManualFrameDefinition | undefined {
    const named = this.byChannel?.get(channel);
    if (named) { const own = named.own(canId, extended); if (own) return own; if (extended && named.matchesPgn(canId)) return undefined; }
    return this.rest.own(canId, extended);
  }

  /** The maps for a decoder on another thread, by the place of each definition in `values()`; absent when there is only one. */
  layers(place: ReadonlyMap<ManualFrameDefinition, number>): readonly DefinitionLayer[] | undefined {
    if (!this.byChannel) return undefined;
    const places = (map: FrameIndex) => map.values().flatMap((frame) => place.get(frame) ?? []);
    const channels = new Map<FrameIndex, number[]>();
    for (const [channel, map] of this.byChannel) channels.set(map, [...channels.get(map) ?? [], channel]);
    return [{ definitions: places(this.rest) }, ...[...channels].map(([map, list]) => ({ channels: list, definitions: places(map) }))];
  }
}

/** The definitions (by their place in a list) that apply on some channels first, or (without `channels`) on every channel after those. */
export interface DefinitionLayer { readonly channels?: readonly number[]; readonly definitions: readonly number[] }

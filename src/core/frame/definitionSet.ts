import type { ManualFrameDefinition } from '../manual/manualDefinition';
import { networkOf, projectNetworks } from '../project/networks';
import type { SigMixaProject } from '../project/schema';
import { lookupFrameDefinition, pgnMatch, usesJ1939 } from './j1939';

type DefinitionMap = Map<string, ManualFrameDefinition>;
const canKey = (canId: number, extended: boolean) => `${extended ? 'e' : 's'}:${canId}`;

/**
 * The Frame definitions of a log and which of them a received frame gets: on a channel a network names, that network's
 * first, then those of the networks that name no channel. Within each, the CAN ID, then the PGN from its source, then
 * the PGN from any source (`lookupFrameDefinition`). A Plugin's Frames apply on every channel.
 */
export class FrameDefinitions {
  /** For every channel no network names, and after the ones that name it. The only map while no network names a channel. */
  private readonly rest: DefinitionMap;
  private readonly byChannel?: ReadonlyMap<number, DefinitionMap>;
  /** Every definition once; one made for a CAN ID from a J1939 definition follows at the end when it is first met. */
  private readonly all: ManualFrameDefinition[];
  private readonly known: Set<ManualFrameDefinition>;
  private changes = 0;

  constructor(project: Pick<SigMixaProject, 'frames' | 'networks'>) {
    const { frames } = project; const networks = projectNetworks(project);
    this.all = [...frames]; this.known = new Set(frames);
    const plugin = (frame: ManualFrameDefinition) => frame.origin?.type === 'plugin';
    // A Plugin's Frames first, so another definition of the same CAN ID takes their place.
    const map = (accepts: (frame: ManualFrameDefinition) => boolean): DefinitionMap =>
      new Map([...frames.filter(plugin), ...frames.filter((frame) => !plugin(frame) && accepts(frame))].map((frame) => [canKey(frame.canId, frame.extended), frame]));
    const channels = new Set(networks.flatMap((network) => network.channels ?? []));
    if (!channels.size) { this.rest = new Map(frames.map((frame) => [canKey(frame.canId, frame.extended), frame])); return; }
    this.rest = map((frame) => !networkOf(networks, frame).channels?.length);
    // Channels the same networks name share one map.
    const maps = new Map<string, DefinitionMap>(); const byChannel = new Map<number, DefinitionMap>();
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
    return this.text ??= JSON.stringify([[...this.byChannel ?? []].map(([channel, map]) => [channel, [...map.values()].map((frame) => frame.id)]), [...this.rest.values()].map((frame) => frame.id),
      this.all.map((frame) => [frame.id, frame.canId, frame.extended, usesJ1939(frame), frame.j1939Source])]);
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
  private find(map: DefinitionMap, canId: number, extended: boolean): ManualFrameDefinition | undefined {
    const size = map.size; const definition = lookupFrameDefinition(map, canId, extended);
    if (map.size !== size) { this.changes++; if (!this.known.has(definition!)) { this.known.add(definition!); this.all.push(definition!); } }
    return definition;
  }

  /** The definition with exactly this CAN ID that applies on the channel (none where a J1939 definition comes before it). */
  exact(canId: number, extended: boolean, channel: number): ManualFrameDefinition | undefined {
    const key = canKey(canId, extended); const named = this.byChannel?.get(channel);
    if (named) { const own = named.get(key); if (own) return own; if (extended && pgnMatch(named, canId)) return undefined; }
    return this.rest.get(key);
  }

  /** The maps for a decoder on another thread, by the place of each definition in `values()`; absent when there is only one. */
  layers(place: ReadonlyMap<ManualFrameDefinition, number>): readonly DefinitionLayer[] | undefined {
    if (!this.byChannel) return undefined;
    const places = (map: DefinitionMap) => [...map.values()].flatMap((frame) => place.get(frame) ?? []);
    const channels = new Map<DefinitionMap, number[]>();
    for (const [channel, map] of this.byChannel) channels.set(map, [...channels.get(map) ?? [], channel]);
    return [{ definitions: places(this.rest) }, ...[...channels].map(([map, list]) => ({ channels: list, definitions: places(map) }))];
  }
}

/** The definitions (by their place in a list) that apply on some channels first, or (without `channels`) on every channel after those. */
export interface DefinitionLayer { readonly channels?: readonly number[]; readonly definitions: readonly number[] }

import { mapSignalIds, type FrameSource, type ManualFrameDefinition } from '../manual/manualDefinition';

/** The source address kept in the CAN ID of a J1939 Frame that matches any source (the J1939 null address). */
export const J1939_ANY_SOURCE_ADDRESS = 0xfe;
/** The priority a new J1939 Frame is given (the usual one for broadcast parameter groups). */
export const J1939_DEFAULT_PRIORITY = 6;

/** The PS byte is a destination for PDU1 and a group extension for PDU2. */
export function j1939Pgn(canId: number): number {
  const pgn = (canId >>> 8) & 0x3ffff;
  return (pgn & 0xff00) < 0xf000 ? pgn & 0x3ff00 : pgn;
}
/** The destination address of a parameter group sent to every node. */
export const J1939_GLOBAL_ADDRESS = 0xff;
/** Whether frames of a PGN carry a destination address (PDU1: PF below F0). From F0 the low byte belongs to the PGN. */
export function hasDestination(pgn: number): boolean { return (pgn & 0xff00) < 0xf000; }
/** Whether a received frame is of a PGN as it is written: "1801" is PGN 1800 to 01, "1800" is to any destination. */
export function isOfPgn(canId: number, written: number): boolean {
  return (hasDestination(written) && (written & 0xff) ? (canId >>> 8) & 0x3ffff : j1939Pgn(canId)) === written;
}
type Addressed = Pick<ManualFrameDefinition, 'canId' | 'destinationAddress'>;
/**
 * The only destination address a Frame matched by PGN is taken for. Undefined: any, which is 00 or the null address FE in
 * its CAN ID, as DBCs write it. Destination 00 alone is therefore said beside the CAN ID (`destinationAddress`).
 */
export function j1939Destination(frame: Addressed): number | undefined {
  if (!hasDestination(frame.canId >>> 8)) return undefined;
  const address = (frame.canId >>> 8) & 0xff;
  return address === J1939_ANY_SOURCE_ADDRESS ? undefined : address || frame.destinationAddress;
}
/** The fields of a Frame taken for one destination address, or (undefined) for any. */
export function withDestination(canId: number, address: number | undefined): { readonly canId: number; readonly destinationAddress: 0 | undefined } {
  const any = address === undefined || address === J1939_ANY_SOURCE_ADDRESS;
  return { canId: ((canId & ~0xff00) | (any ? 0 : address << 8)) >>> 0, destinationAddress: address === 0 ? 0 : undefined };
}
/** Beyond the 18 bits of a PGN: destination 00 alone, which has the number of the PGN itself. */
const DESTINATION_00 = 0x40000;
const destinationKey = (canId: number, address: number) => j1939Pgn(canId) | (address || DESTINATION_00);
/** What Frames matched by PGN are told apart by before their sources: the PGN with its destination, if it is for one. */
export function j1939MatchKey(frame: Addressed): number {
  const destination = j1939Destination(frame); return destination === undefined ? j1939Pgn(frame.canId) : destinationKey(frame.canId, destination);
}
/** The source address: the low byte of a 29-bit J1939 identifier. */
export function j1939SourceAddress(canId: number): number { return canId & 0xff; }
export function j1939Priority(canId: number): number { return (canId >>> 26) & 7; }
/**
 * The 29-bit identifier of a parameter group sent by `source` with `priority`. A PDU1 group keeps the destination of
 * `destinationFrom` (the identifier it replaces) when its PGN does not give one.
 */
export function j1939CanId(priority: number, pgn: number, source: number, destinationFrom?: number): number {
  const pdu1 = (pgn & 0xff00) < 0xf000;
  const ps = pdu1 && !(pgn & 0xff) && destinationFrom !== undefined ? (destinationFrom >>> 8) & 0xff : pgn & 0xff;
  return (((priority & 7) << 26) | (((pgn & 0x3ff00) | ps) << 8) | (source & 0xff)) >>> 0;
}

export function usesJ1939(frame: ManualFrameDefinition): boolean {
  const stored = frame.attributes?.VFrameFormat;
  return frame.j1939 === true || stored === 'J1939PG' || stored === 3;
}

/** A Frame matched by J1939 parameter group (a 29-bit J1939 definition). */
export function matchesByPgn(frame: ManualFrameDefinition): boolean { return frame.extended && usesJ1939(frame); }

/** The node attribute J1939 DBCs keep a node's source address in (Vector's J1939 template). */
export const NODE_SOURCE_ADDRESS = 'NmStationAddress';
type NodeList = readonly { readonly name: string; readonly attributes?: Readonly<Record<string, string | number>> }[] | undefined;
/** The source address of each node that has one (the null address FE is none). */
export function nodeAddresses(nodes: NodeList): ReadonlyMap<string, number> {
  const result = new Map<string, number>();
  for (const node of nodes ?? []) {
    const value = node.attributes?.[NODE_SOURCE_ADDRESS]; const address = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : Number.NaN;
    if (Number.isInteger(address) && address >= 0 && address <= 0xff && address !== J1939_ANY_SOURCE_ADDRESS && !result.has(node.name)) result.set(node.name, address);
  }
  return result;
}
/** The nodes that have a source address, by address (the first node of an address). */
export function nodesBySourceAddress(nodes: NodeList): ReadonlyMap<number, string> {
  const result = new Map<number, string>();
  for (const [name, address] of nodeAddresses(nodes)) if (!result.has(address)) result.set(address, name);
  return result;
}

/** The nodes that send a Frame, the first one first. */
export function transmittersOf(frame: Pick<ManualFrameDefinition, 'transmitter' | 'extraTransmitters'>): string[] {
  return [...new Set([frame.transmitter, ...(frame.extraTransmitters ?? [])].filter((name): name is string => !!name))];
}
/**
 * The source address in the CAN ID of a Frame matched by PGN, when its sending nodes have others: a DBC may give a Frame
 * a CAN ID its node's address does not fit. Undefined: they agree, or one of them is not given.
 */
export function deviatingSource(frame: ManualFrameDefinition, addresses: ReadonlyMap<string, number>): number | undefined {
  if (!matchesByPgn(frame)) return undefined;
  const source = j1939SourceAddress(frame.canId); if (source === J1939_ANY_SOURCE_ADDRESS) return undefined;
  const own = transmittersOf(frame).flatMap((name) => addresses.get(name) ?? []);
  return own.length && !own.includes(source) ? source : undefined;
}
/** The source addresses chosen one by one for a Frame. Left out when its CAN ID has none of them: another program changed it. */
export function chosenSources(frame: ManualFrameDefinition): readonly FrameSource[] | undefined {
  return matchesByPgn(frame) && frame.sourceAddresses?.some((item) => item.address === j1939SourceAddress(frame.canId)) ? frame.sourceAddresses : undefined;
}
/**
 * The source addresses a Frame matched by PGN must come from: those chosen for it, else those its sending nodes have now, else the one in its CAN ID,
 * which counts beside them where it is none of theirs (`deviatingSource`), so a Frame always applies to its own CAN ID.
 * Undefined: any source (neither gives one, or the Frame is not matched by PGN). Without those a group's own Frame has instead (`overriddenSources`). `addresses`: `nodeAddresses` of the project.
 */
export function j1939Sources(frame: ManualFrameDefinition, addresses: ReadonlyMap<string, number>): readonly number[] | undefined {
  const all = definedSources(frame, addresses); const gone = frame.overriddenSources;
  return all && gone?.length ? all.filter((source) => !gone.includes(source)) : all;
}
function definedSources(frame: ManualFrameDefinition, addresses: ReadonlyMap<string, number>): readonly number[] | undefined {
  if (!matchesByPgn(frame)) return undefined;
  const chosen = chosenSources(frame); if (chosen) return [...new Set(chosen.map((item) => item.address))];
  const own = [...new Set(transmittersOf(frame).flatMap((name) => addresses.get(name) ?? []))];
  const deviating = deviatingSource(frame, addresses); if (deviating !== undefined) return [...own, deviating];
  if (own.length) return own;
  const source = j1939SourceAddress(frame.canId);
  return source === J1939_ANY_SOURCE_ADDRESS ? undefined : [source];
}
/** Whether two Frames of one PGN would claim the same received frame: both any source, or a source of both. A source comes before any source. */
export function sourcesOverlap(left: readonly number[] | undefined, right: readonly number[] | undefined): boolean {
  return left && right ? left.some((source) => right.includes(source)) : left === right;
}

/** Per PGN and destination (`j1939MatchKey`): the definition for any source and those for one source each; null where two claim the same place. */
export interface J1939Entry { any?: ManualFrameDefinition | null; readonly sources: Map<number, ManualFrameDefinition | null> }
export type J1939Index = ReadonlyMap<number, J1939Entry>;

/**
 * The J1939 definitions by PGN, destination and source, worked out once, so a received frame costs a few lookups. Definitions made for one
 * CAN ID from another (`concreteDefinition`) are left out.
 */
export function indexJ1939(definitions: Iterable<ManualFrameDefinition>, sourcesOf: (frame: ManualFrameDefinition) => readonly number[] | undefined): J1939Index {
  const index = new Map<number, J1939Entry>();
  for (const frame of definitions) {
    if (!matchesByPgn(frame) || templates.has(frame)) continue;
    const key = j1939MatchKey(frame);
    let entry = index.get(key); if (!entry) { entry = { sources: new Map() }; index.set(key, entry); }
    const sources = sourcesOf(frame);
    if (!sources) entry.any = entry.any === undefined ? frame : null;
    else for (const source of sources) entry.sources.set(source, entry.sources.has(source) ? null : frame);
  }
  return index;
}

/**
 * The definition a 29-bit identifier matches by PGN: one for its destination address before one for any, and among these
 * the one for its source address before the one for any source.
 */
export function matchJ1939(index: J1939Index, canId: number): ManualFrameDefinition | undefined {
  const source = j1939SourceAddress(canId);
  const find = (key: number) => { const entry = index.get(key); const specific = entry?.sources.get(source); return specific !== undefined ? specific : entry?.any; };
  const own = hasDestination(canId >>> 8) ? find(destinationKey(canId, (canId >>> 8) & 0xff)) : undefined;
  return (own !== undefined ? own : find(j1939Pgn(canId))) ?? undefined;
}
/**
 * Whether a definition applies to its own CAN ID: not when its nodes send it from other sources, nor when it is for any
 * destination and `index` has one for just the destination in that CAN ID.
 */
export function matchesOwnId(frame: ManualFrameDefinition, sources: readonly number[] | undefined, index: J1939Index): boolean {
  if (sources && !sources.includes(j1939SourceAddress(frame.canId))) return false;
  if (!matchesByPgn(frame) || j1939Destination(frame) !== undefined) return true;
  const matched = matchJ1939(index, frame.canId); return !matched || matched === frame || j1939Destination(matched) === undefined;
}

/** The Signal names received with more than one CAN ID, over the logs shown together (each log's CAN IDs per Signal name). */
export function sharedSignalNames(logs: Iterable<ReadonlyMap<string, ReadonlySet<number>>>): ReadonlySet<string> {
  const first = new Map<string, number>(); const shared = new Set<string>();
  for (const names of logs) for (const [name, canIds] of names) for (const canId of canIds) {
    const known = first.get(name); if (known === undefined) first.set(name, canId); else if (known !== canId) shared.add(name);
  }
  return shared;
}

/** A concrete definition → the J1939 definition it was made from. */
const templates = new WeakMap<ManualFrameDefinition, ManualFrameDefinition>();
const concretes = new WeakMap<ManualFrameDefinition, Map<number, ManualFrameDefinition>>();

/** The Signal ID of a J1939 definition's Signal as received with one CAN ID: kept the same for every log, so views keep it. */
export function concreteSignalId(signalId: string, canId: number): string { return `${signalId}@${canId.toString(16).toUpperCase().padStart(8, '0')}`; }
/** The J1939 definition a definition was made from for one CAN ID (`concreteDefinition`). */
export function j1939TemplateOf(definition: ManualFrameDefinition): ManualFrameDefinition | undefined { return templates.get(definition); }

/**
 * A J1939 definition as received with one CAN ID other than its own: the same Frame and Signal names, its Signal IDs
 * followed by `@<CAN ID>`, so the values of each source (and each CAN ID) are kept apart. Made once per definition and
 * CAN ID.
 */
export function concreteDefinition(template: ManualFrameDefinition, canId: number): ManualFrameDefinition {
  let byCanId = concretes.get(template); if (!byCanId) { byCanId = new Map(); concretes.set(template, byCanId); }
  const existing = byCanId.get(canId); if (existing) return existing;
  const definition: ManualFrameDefinition = { ...mapSignalIds(template, (signalId) => concreteSignalId(signalId, canId)), canId };
  templates.set(definition, template); byCanId.set(canId, definition);
  return definition;
}

const canKey = (canId: number, extended: boolean) => `${extended ? 'e' : 's'}:${canId}`;
/** Definitions of which a received frame gets one. Of two with one CAN ID the later counts, unless both are matched by PGN, for different destinations or from different sources. */
export class FrameIndex {
  /** By CAN ID; what the PGN gives for one is added when it is first met. */
  private readonly exact = new Map<string, ManualFrameDefinition>();
  private readonly pgns: J1939Index;
  private readonly frames: ManualFrameDefinition[];

  constructor(definitions: Iterable<ManualFrameDefinition>, sourcesOf: (frame: ManualFrameDefinition) => readonly number[] | undefined) {
    const kept = new Map<string, ManualFrameDefinition[]>();
    for (const frame of definitions) {
      const key = canKey(frame.canId, frame.extended); const others = kept.get(key);
      kept.set(key, others && matchesByPgn(frame) ? [...others.filter((other) => matchesByPgn(other) && (j1939MatchKey(other) !== j1939MatchKey(frame) || !sourcesOverlap(sourcesOf(other), sourcesOf(frame)))), frame] : [frame]);
    }
    this.frames = [...kept.values()].flat();
    this.pgns = indexJ1939(this.frames, sourcesOf);
    for (const frame of this.frames) if (matchesOwnId(frame, sourcesOf(frame), this.pgns)) this.exact.set(canKey(frame.canId, frame.extended), frame);
  }

  /** The definitions, then those made for one CAN ID so far. */
  values(): ManualFrameDefinition[] { return [...new Set([...this.frames, ...this.exact.values()])]; }
  /** The definition with exactly this CAN ID. */
  own(canId: number, extended: boolean): ManualFrameDefinition | undefined { return this.exact.get(canKey(canId, extended)); }
  /** Whether a 29-bit frame matches by PGN. */
  matchesPgn(canId: number): boolean { return this.pgns.size > 0 && matchJ1939(this.pgns, canId) !== undefined; }

  /**
   * The definition of a received frame: its exact CAN ID, else (a 29-bit one) the J1939 definition of its PGN, made concrete
   * for this CAN ID and kept, so later frames find it at once. A standard frame never matches by PGN.
   */
  lookup(canId: number, extended: boolean): ManualFrameDefinition | undefined {
    const key = canKey(canId, extended); const exact = this.exact.get(key);
    if (exact || !extended || !this.pgns.size) return exact;
    const template = matchJ1939(this.pgns, canId); if (!template) return undefined;
    const definition = concreteDefinition(template, canId); this.exact.set(key, definition);
    return definition;
  }
}

/** Two hexadecimal digits of a source address. */
export function sourceAddressText(address: number): string { return address.toString(16).toUpperCase().padStart(2, '0'); }
/** A PGN as written in the editor: hexadecimal, at least four digits ("F004"). */
export function pgnText(pgn: number): string { return pgn.toString(16).toUpperCase().padStart(4, '0'); }

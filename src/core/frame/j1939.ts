import type { ManualFrameDefinition } from '../manual/manualDefinition';

/** The source address kept in the CAN ID of a J1939 Frame that matches any source (the J1939 null address). */
export const J1939_ANY_SOURCE_ADDRESS = 0xfe;
/** The priority a new J1939 Frame is given (the usual one for broadcast parameter groups). */
export const J1939_DEFAULT_PRIORITY = 6;

/** The PS byte is a destination for PDU1 and a group extension for PDU2. */
export function j1939Pgn(canId: number): number {
  const pgn = (canId >>> 8) & 0x3ffff;
  return (pgn & 0xff00) < 0xf000 ? pgn & 0x3ff00 : pgn;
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

/**
 * What two J1939 definitions must not share: the PGN with the same source, or with any source. A Frame that is not
 * matched by PGN has none.
 */
export function j1939MatchKey(frame: ManualFrameDefinition): string | undefined {
  return matchesByPgn(frame) && Number.isInteger(frame.canId) ? `${j1939Pgn(frame.canId)}:${frame.j1939Source ?? '*'}` : undefined;
}

/** Per PGN: the definition for any source and those for one source each; null where two claim the same place. */
export interface J1939Entry { any?: ManualFrameDefinition | null; readonly sources: Map<number, ManualFrameDefinition | null> }
export type J1939Index = ReadonlyMap<number, J1939Entry>;

/** The J1939 definitions by PGN. Definitions made for one CAN ID from another (`concreteDefinition`) are left out. */
export function indexJ1939(definitions: Iterable<ManualFrameDefinition>): J1939Index {
  const index = new Map<number, J1939Entry>();
  for (const frame of definitions) {
    if (!matchesByPgn(frame) || templates.has(frame)) continue;
    const pgn = j1939Pgn(frame.canId);
    let entry = index.get(pgn); if (!entry) { entry = { sources: new Map() }; index.set(pgn, entry); }
    const source = frame.j1939Source;
    if (source === undefined) entry.any = entry.any === undefined ? frame : null;
    else entry.sources.set(source, entry.sources.has(source) ? null : frame);
  }
  return index;
}

/** The definition a 29-bit identifier matches by PGN: the one for its source address, else the one for any source. */
export function matchJ1939(index: J1939Index, canId: number): ManualFrameDefinition | undefined {
  const entry = index.get(j1939Pgn(canId)); if (!entry) return undefined;
  const specific = entry.sources.get(j1939SourceAddress(canId));
  if (specific !== undefined) return specific ?? undefined;
  return entry.any ?? undefined;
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
  const id = (signalId: string) => concreteSignalId(signalId, canId);
  const definition: ManualFrameDefinition = {
    ...template, canId,
    signals: template.signals.map((signal) => ({ ...signal, id: id(signal.id),
      ...(signal.multiplexing?.type === 'conditional' && signal.multiplexing.selectorId ? { multiplexing: { ...signal.multiplexing, selectorId: id(signal.multiplexing.selectorId) } } : {}) })),
    ...(template.derivedSignals ? { derivedSignals: template.derivedSignals.map((signal) => ({ ...signal, id: id(signal.id) })) } : {}),
    ...(template.signalGroups ? { signalGroups: template.signalGroups.map((group) => ({ ...group, signalIds: group.signalIds.map(id) })) } : {}),
    ...(template.e2e ? { e2e: { ...template.e2e, counterSignalId: id(template.e2e.counterSignalId), ...(template.e2e.crcSignalId ? { crcSignalId: id(template.e2e.crcSignalId) } : {}) } } : {}),
  };
  templates.set(definition, template); byCanId.set(canId, definition);
  return definition;
}

const pgnIndexes = new WeakMap<ReadonlyMap<string, ManualFrameDefinition>, J1939Index>();
/**
 * The definition of a received frame: its exact CAN ID, else (a 29-bit one) the J1939 definition of its PGN, made
 * concrete for this CAN ID and added to `definitions`, so later frames find it at once. A standard frame never matches
 * by PGN.
 */
export function lookupFrameDefinition(definitions: Map<string, ManualFrameDefinition>,
  canId: number, extended: boolean): ManualFrameDefinition | undefined {
  const key = `${extended ? 'e' : 's'}:${canId}`;
  const exact = definitions.get(key);
  if (exact || !extended) return exact;
  let pgn = pgnIndexes.get(definitions);
  if (!pgn) { pgn = indexJ1939(definitions.values()); pgnIndexes.set(definitions, pgn); }
  if (!pgn.size) return undefined;
  const template = matchJ1939(pgn, canId); if (!template) return undefined;
  const definition = concreteDefinition(template, canId);
  definitions.set(key, definition);
  return definition;
}

/** The definition a 29-bit frame matches by PGN, without making it concrete (for a quick check). */
export function pgnMatch(definitions: ReadonlyMap<string, ManualFrameDefinition>, canId: number): ManualFrameDefinition | undefined {
  let pgn = pgnIndexes.get(definitions);
  if (!pgn) { pgn = indexJ1939(definitions.values()); pgnIndexes.set(definitions, pgn); }
  return pgn.size ? matchJ1939(pgn, canId) : undefined;
}

/** Two hexadecimal digits of a source address. */
export function sourceAddressText(address: number): string { return address.toString(16).toUpperCase().padStart(2, '0'); }
/** A PGN as written in the editor: hexadecimal, at least four digits ("F004"). */
export function pgnText(pgn: number): string { return pgn.toString(16).toUpperCase().padStart(4, '0'); }

/**
 * How a J1939 Frame is named in titles and lists: "PGN F004 EEC1", followed by its source where it has one
 * (" · Engine" for a node that has the address, else " · SA 00"). Undefined for a Frame matched by CAN ID.
 */
export function j1939FrameLabel(frame: ManualFrameDefinition, nodeOfAddress?: (address: number) => string | undefined): string | undefined {
  if (!matchesByPgn(frame) || !Number.isInteger(frame.canId)) return undefined;
  const source = frame.j1939Source === undefined ? '' : ` · ${nodeOfAddress?.(frame.j1939Source) ?? `SA ${sourceAddressText(frame.j1939Source)}`}`;
  return `PGN ${pgnText(j1939Pgn(frame.canId))}${frame.name ? ` ${frame.name}` : ''}${source}`;
}

/** The node attribute J1939 DBCs keep a node's source address in (Vector's J1939 template). */
export const NODE_SOURCE_ADDRESS = 'NmStationAddress';
/** The nodes that have a source address, by address (the first node of an address). */
export function nodesBySourceAddress(nodes: readonly { readonly name: string; readonly attributes?: Readonly<Record<string, string | number>> }[] | undefined): ReadonlyMap<number, string> {
  const result = new Map<number, string>();
  for (const node of nodes ?? []) {
    const value = node.attributes?.[NODE_SOURCE_ADDRESS]; const address = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : Number.NaN;
    if (Number.isInteger(address) && address >= 0 && address <= 0xff && !result.has(address)) result.set(address, node.name);
  }
  return result;
}

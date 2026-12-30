import type { ManualFrameDefinition } from '../manual/manualDefinition';
import { hasDestination, J1939_ANY_SOURCE_ADDRESS, j1939CanId, j1939MatchKey, j1939Priority, j1939SourceAddress, matchesByPgn, usesJ1939 } from './j1939';

/** What a Frame is matched by: its kind of ID, the ID, the source addresses of a PGN (with the nodes that have them), its destination and its network. */
export function identityText(frame: ManualFrameDefinition): string {
  const pgn = usesJ1939(frame); return JSON.stringify([frame.canId, frame.extended, pgn, frame.networkId ?? null, ...(pgn ? [frame.transmitter ?? null, frame.extraTransmitters ?? [], frame.sourceAddresses ?? [], frame.destinationAddress ?? null] : [])]);
}
/** The Frame matched by what `from` is matched by; everything else in it stays. */
export function withIdentityOf(frame: ManualFrameDefinition, from: ManualFrameDefinition): ManualFrameDefinition {
  if (identityText(frame) === identityText(from)) return frame;
  const { canId, extended, j1939, networkId, transmitter, extraTransmitters, sourceAddresses, destinationAddress } = from; const other = usesJ1939(frame) !== usesJ1939(from);
  const { VFrameFormat: _format, ...rest } = frame.attributes ?? {}; const format = from.attributes?.VFrameFormat; const attributes = format === undefined ? rest : { ...rest, VFrameFormat: format };
  return { ...frame, canId, extended, j1939, networkId, ...(usesJ1939(frame) || usesJ1939(from) ? { transmitter, extraTransmitters, sourceAddresses, destinationAddress } : {}),
    // Choosing another kind of ID changes these too.
    ...(other ? { canFd: from.canFd, attributes: Object.keys(attributes).length ? attributes : undefined } : {}) };
}

/** The Frame with the next CAN ID, or PGN and destination, after its own that none of `others` has; its kind, priority and source addresses stay. Undefined: there is none. */
export function withFreeId(frame: ManualFrameDefinition, others: readonly ManualFrameDefinition[]): ManualFrameDefinition | undefined {
  const ids = new Set(others.filter((item) => item.extended === frame.extended).map((item) => item.canId));
  if (matchesByPgn(frame)) {
    const used = new Set(others.filter((item) => item.extended).map(j1939MatchKey)); const start = (frame.canId >>> 8) & 0x3ffff;
    for (let step = 1; step <= 0x3ffff; step++) {
      const pgn = (start + step) & 0x3ffff; const next = { ...frame, canId: j1939CanId(j1939Priority(frame.canId), pgn, j1939SourceAddress(frame.canId)), destinationAddress: undefined };
      // Below F0 the low byte is a destination: FE there is any, as 00 is.
      if (!(hasDestination(pgn) && (pgn & 0xff) === J1939_ANY_SOURCE_ADDRESS) && !used.has(j1939MatchKey(next))) return next;
    }
    return undefined;
  }
  const count = frame.extended ? 0x20000000 : 0x800;
  for (let step = 1; step < count; step++) { const canId = (frame.canId + step) % count; if (!ids.has(canId)) return { ...frame, canId }; }
  return undefined;
}

/** Besides what it is matched by, the settings of an override that are those of the Frame above: fixed in the group, and following it. */
const FOLLOWED_FIELDS = ['name'] as const satisfies readonly (keyof ManualFrameDefinition)[];
/** Everything an override has from the Frame above, to tell whether it changed. */
export function followedText(frame: ManualFrameDefinition): string { return JSON.stringify([identityText(frame), ...FOLLOWED_FIELDS.map((field) => frame[field] ?? null)]); }
/** The Frame with what an override has from the Frame above as `from` has it; with `before`, only what differs from that. */
export function withFollowedOf(frame: ManualFrameDefinition, from: ManualFrameDefinition, before?: ManualFrameDefinition): ManualFrameDefinition {
  const next = before && identityText(before) === identityText(from) ? frame : withIdentityOf(frame, from);
  const fields = FOLLOWED_FIELDS.filter((field) => (!before || JSON.stringify(before[field]) !== JSON.stringify(from[field])) && next[field] !== from[field]);
  return fields.length ? { ...next, ...Object.fromEntries(fields.map((field) => [field, from[field]])) } : next;
}

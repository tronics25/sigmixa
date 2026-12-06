import type { ManualFrameDefinition } from '../manual/manualDefinition';

/** The PS byte is a destination for PDU1 and a group extension for PDU2. */
export function j1939Pgn(canId: number): number {
  const pgn = (canId >>> 8) & 0x3ffff;
  return (pgn & 0xff00) < 0xf000 ? pgn & 0x3ff00 : pgn;
}

export function usesJ1939(frame: ManualFrameDefinition): boolean {
  const stored = frame.attributes?.VFrameFormat;
  return frame.j1939 === true || stored === 'J1939PG' || stored === 3;
}

export function indexJ1939(definitions: Iterable<ManualFrameDefinition>): ReadonlyMap<number, ManualFrameDefinition | null> {
  const index = new Map<number, ManualFrameDefinition | null>();
  for (const frame of definitions) {
    if (!frame.extended || !usesJ1939(frame)) continue;
    const pgn = j1939Pgn(frame.canId);
    index.set(pgn, index.has(pgn) ? null : frame);
  }
  return index;
}

const pgnIndexes = new WeakMap<ReadonlyMap<string, ManualFrameDefinition>, ReturnType<typeof indexJ1939>>();
export function lookupFrameDefinition(definitions: ReadonlyMap<string, ManualFrameDefinition>,
  canId: number, extended: boolean): ManualFrameDefinition | undefined {
  const exact = definitions.get(`${extended ? 'e' : 's'}:${canId}`);
  if (exact || !extended) return exact;
  let pgn = pgnIndexes.get(definitions);
  if (!pgn) { pgn = indexJ1939(definitions.values()); pgnIndexes.set(definitions, pgn); }
  return pgn.size ? pgn.get(j1939Pgn(canId)) ?? undefined : undefined;
}

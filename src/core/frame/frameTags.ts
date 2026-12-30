import { formatCanId } from './canId';
import { chosenSources, J1939_ANY_SOURCE_ADDRESS, j1939Destination, j1939Pgn, j1939SourceAddress, matchesByPgn, pgnText, sourceAddressText, transmittersOf } from './j1939';
import type { ManualFrameDefinition } from '../manual/manualDefinition';

/** How a Frame is identified, from its own ID settings alone: an 11-bit CAN ID, a 29-bit one, or a PGN. */
export const FRAME_KINDS = ['standard', 'extended', 'pgn'] as const;
export type FrameKind = typeof FRAME_KINDS[number];

/** The user's own tags: at most this many on a Frame, each at most this many characters. */
export const TAG_LENGTH_LIMIT = 40;
export const TAGS_PER_FRAME_LIMIT = 20;

/** What a Frame is classified by in lists: its kind, the nodes that send it and the user's own tags. */
export interface FrameTags {
  readonly kind: FrameKind;
  readonly nodes: readonly string[];
  readonly tags: readonly string[];
}

export function frameKind(frame: ManualFrameDefinition): FrameKind {
  return matchesByPgn(frame) ? 'pgn' : frame.extended ? 'extended' : 'standard';
}

/** The ID a Frame is listed by: its PGN ("F004", for one destination "1800 DA 01"), or its CAN ID ("2A0"). */
export function frameIdText(frame: ManualFrameDefinition): string {
  if (!matchesByPgn(frame) || !Number.isInteger(frame.canId)) return formatCanId(frame.canId, frame.extended);
  const destination = j1939Destination(frame); return pgnText(j1939Pgn(frame.canId)) + (destination === undefined ? '' : ` DA ${sourceAddressText(destination)}`);
}

/** The nodes that send a Frame; of a PGN without any, the node that has the source address in its CAN ID, else "SA 00". */
export function frameNodes(frame: ManualFrameDefinition, nodeOfAddress?: (address: number) => string | undefined): string[] {
  const shown = (address: number) => nodeOfAddress?.(address) ?? `SA ${sourceAddressText(address)}`;
  const chosen = chosenSources(frame); if (chosen) return [...new Set([...transmittersOf(frame), ...chosen.flatMap((item) => item.node === undefined ? [shown(item.address)] : [])])];
  const names = transmittersOf(frame); const source = j1939SourceAddress(frame.canId);
  return names.length || !matchesByPgn(frame) || source === J1939_ANY_SOURCE_ADDRESS ? names : [shown(source)];
}

export function frameTags(frame: ManualFrameDefinition, nodeOfAddress?: (address: number) => string | undefined): FrameTags {
  return { kind: frameKind(frame), nodes: frameNodes(frame, nodeOfAddress), tags: frame.tags ?? [] };
}

/** A typed or stored tag as it is kept: on one line, without spaces around it. Undefined when it cannot be a tag. */
export function parseTag(text: unknown): string | undefined {
  if (typeof text !== 'string') return undefined;
  const tag = text.normalize('NFC').replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim();
  return tag && !tag.includes(',') && [...tag].length <= TAG_LENGTH_LIMIT ? tag : undefined;
}

/** The valid tags of a list, each once: those within the limit of a Frame, and those beyond it. */
export function limitTags(values: readonly unknown[]): { readonly tags: string[]; readonly dropped: string[] } {
  const valid = [...new Set(values.map(parseTag).filter((tag): tag is string => tag !== undefined))];
  return { tags: valid.slice(0, TAGS_PER_FRAME_LIMIT), dropped: valid.slice(TAGS_PER_FRAME_LIMIT) };
}

/** The valid tags of a list, each once and up to the limit; whatever else is in it is left out. */
export function normalizeTags(values: unknown): string[] { return Array.isArray(values) ? limitTags(values).tags : []; }

/** The Frame with exactly these tags; without any, it has no `tags` at all, as a Frame that never had one. */
export function withTags(frame: ManualFrameDefinition, tags: readonly string[]): ManualFrameDefinition {
  const { tags: _previous, ...rest } = frame; const kept = normalizeTags([...tags]);
  return kept.length ? { ...rest, tags: kept } : rest;
}

/**
 * Tags changed in two places since `base` (in an open editor and in the list): what `mine` added and removed, applied
 * to `theirs`.
 */
export function mergeTags(base: readonly string[], mine: readonly string[], theirs: readonly string[]): string[] {
  return normalizeTags([...theirs.filter((tag) => mine.includes(tag) || !base.includes(tag)), ...mine.filter((tag) => !base.includes(tag))]);
}

/** Every tag used in these Frames, in the order lists show them. */
export function usedTags(frames: Iterable<ManualFrameDefinition>): string[] {
  const found = new Set<string>();
  for (const frame of frames) for (const tag of frame.tags ?? []) found.add(tag);
  return sortedNames(found);
}
export function sortedNames(names: Iterable<string>): string[] {
  return [...names].sort((left, right) => left.localeCompare(right, undefined, { numeric: true }) || (left < right ? -1 : left > right ? 1 : 0));
}

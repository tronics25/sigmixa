import type { DbcNode } from '../dbc/database';
import type { ManualFrameDefinition } from '../manual/manualDefinition';
import { chosenSources, deviatingSource, J1939_ANY_SOURCE_ADDRESS, J1939_DEFAULT_PRIORITY, j1939CanId, j1939MatchKey, j1939SourceAddress, j1939Sources, matchesByPgn, nodeAddresses, nodesBySourceAddress, sourceAddressText, transmittersOf, usesJ1939 } from './j1939';

/** A sender of a Frame as the "Sending node" field shows it, one entry per node and source address: a node, or only an address. */
export interface FrameSender { readonly name?: string; readonly source?: number }
type Nodes = readonly DbcNode[] | undefined;
export type SenderPatch = Pick<ManualFrameDefinition, 'canId' | 'transmitter' | 'extraTransmitters' | 'sourceAddresses'>;

const sourceInId = (frame: ManualFrameDefinition): number | undefined => {
  const source = Number.isInteger(frame.canId) && frame.extended ? j1939SourceAddress(frame.canId) : J1939_ANY_SOURCE_ADDRESS;
  return source === J1939_ANY_SOURCE_ADDRESS ? undefined : source;
};
export const sameSender = (left: FrameSender, right: FrameSender): boolean => left.name === right.name && left.source === right.source;

/**
 * The senders of a Frame. The source addresses among them are exactly those a PGN is matched by (`j1939Sources`): the ones
 * chosen for it; else those of its nodes, and the CAN ID's own, as the first node's, where it is none of these.
 * Without a node, an address is shown with the node that has it. A node without an address is there by its name.
 */
export function frameSenders(frame: ManualFrameDefinition, nodes: Nodes): FrameSender[] {
  const names = transmittersOf(frame); if (!usesJ1939(frame)) return names.map((name) => ({ name }));
  const addresses = nodeAddresses(nodes); const owners = nodesBySourceAddress(nodes); const source = sourceInId(frame);
  const bare = (list: readonly string[]): FrameSender[] => list.filter((name) => !addresses.has(name)).map((name) => ({ name }));
  const chosen = chosenSources(frame);
  if (chosen) return [...chosen.map((item) => ({ name: item.node ?? owners.get(item.address), source: item.address })), ...bare(names.filter((name) => !chosen.some((item) => item.node === name)))];
  if (!names.length) return source === undefined ? [] : [{ name: owners.get(source), source }];
  const extra = source !== undefined && (deviatingSource(frame, addresses) !== undefined || !names.some((name) => addresses.has(name)));
  // The CAN ID's address is the first node's, after its own; a node without its own is not there by its name as well.
  return names.flatMap((name, index) => { const own = { name, source: addresses.get(name) }; return !extra || index ? [own] : own.source === undefined ? [{ name, source }] : [own, { name, source }]; });
}
/** "Engine (00)", "Engine", or "SA 21". */
export function senderText({ name, source }: FrameSender): string {
  return source === undefined ? name ?? '' : name === undefined ? `SA ${sourceAddressText(source)}` : `${name} (${sourceAddressText(source)})`;
}

/** The Frame's fields for these senders. The CAN ID keeps its source address while it is one of theirs. */
export function withSenders(frame: ManualFrameDefinition, senders: readonly FrameSender[], nodes: Nodes): SenderPatch {
  const names = [...new Set(senders.flatMap((sender) => sender.name ?? []))]; const addresses = nodeAddresses(nodes);
  // By node, its own address first; then the addresses on their own.
  const place = ({ name, source }: FrameSender) => name === undefined ? names.length * 2 : names.indexOf(name) * 2 + (source === addresses.get(name) ? 0 : 1);
  const list = senders.filter((sender, index) => senders.findIndex((other) => sameSender(other, sender)) === index).sort((left, right) => place(left) - place(right));
  const fields = { transmitter: names[0], extraTransmitters: names.length > 1 ? names.slice(1) : undefined, sourceAddresses: undefined };
  if (!usesJ1939(frame) || !frame.extended || !Number.isInteger(frame.canId)) return { canId: frame.canId, ...fields };
  const sources = list.flatMap((sender) => sender.source ?? []); const own = sourceInId(frame);
  const source = own !== undefined && sources.includes(own) ? own : sources[0] ?? J1939_ANY_SOURCE_ADDRESS;
  const patch: SenderPatch = { canId: ((frame.canId & ~0xff) | source) >>> 0, ...fields };
  // Kept one by one only where the nodes and the CAN ID would say something else.
  const said = frameSenders({ ...frame, ...patch }, nodes);
  if (!sources.length || said.length === list.length && list.every((sender) => said.some((other) => sameSender(other, sender)))) return patch;
  return { ...patch, sourceAddresses: list.flatMap(({ name, source: address }) => address === undefined ? [] : [{ address, ...(name === undefined ? {} : { node: name }) }]) };
}
/** Takes one sender out, or adds it; the others stay. A node there by its name alone gets the address. */
export function toggleSender(frame: ManualFrameDefinition, nodes: Nodes, sender: FrameSender): SenderPatch {
  const senders = frameSenders(frame, nodes);
  if (senders.some((item) => sameSender(item, sender))) return withSenders(frame, senders.filter((item) => !sameSender(item, sender)), nodes);
  return withSenders(frame, [...senders.filter((item) => sender.source === undefined || item.name === undefined || item.name !== sender.name || item.source !== undefined), sender], nodes);
}
/** No node and no source address: a PGN from any source. */
export function withoutSender(frame: ManualFrameDefinition): SenderPatch { return withSenders(frame, [], undefined); }
/** Adds a source address as typed: that of the node that has it, else of the only node there, else on its own. FE: any source. */
export function withSourceAddress(frame: ManualFrameDefinition, nodes: Nodes, address: number): SenderPatch {
  const senders = frameSenders(frame, nodes);
  const base = Number.isInteger(frame.canId) && frame.extended ? frame : { ...frame, extended: true, canId: j1939CanId(J1939_DEFAULT_PRIORITY, 0xf000, J1939_ANY_SOURCE_ADDRESS) };
  if (address === J1939_ANY_SOURCE_ADDRESS) return withSenders(base, senders.filter((sender) => sender.source === undefined), nodes);
  const names = [...new Set(senders.flatMap((sender) => sender.name ?? []))];
  const sender = { name: nodesBySourceAddress(nodes).get(address) ?? (names.length === 1 ? names[0] : undefined), source: address };
  return senders.some((item) => sameSender(item, sender)) ? withSenders(base, senders, nodes) : toggleSender(base, nodes, sender);
}
const withoutChosen = (frame: ManualFrameDefinition): ManualFrameDefinition => frame.sourceAddresses ? { ...frame, sourceAddresses: undefined } : frame;
/** The source addresses a Frame claims among the Frames of its network: those it is matched by, and those it would be without a choice, so what a DBC gives does not depend on choices made elsewhere. */
export function claimedSources(frame: ManualFrameDefinition, nodes: Nodes): number[] {
  const addresses = nodeAddresses(nodes); return [...new Set([frame, withoutChosen(frame)].flatMap((item) => j1939Sources(item, addresses) ?? []))];
}
/**
 * A Frame as a DBC gives it: by its nodes' source addresses and the one in its CAN ID. Where these differ, a node's address
 * another Frame of the PGN in the network claims (`others`) is that Frame's: two of one address would both get nothing.
 */
export function withDefaultSources(frame: ManualFrameDefinition, others: Iterable<number>, nodes: Nodes): ManualFrameDefinition {
  const plain = withoutChosen(frame); const own = deviatingSource(plain, nodeAddresses(nodes)); if (own === undefined) return plain;
  const claimed = new Set(others); const senders = frameSenders(plain, nodes); const left = senders.filter((sender) => sender.source === undefined || sender.source === own || !claimed.has(sender.source));
  if (left.length === senders.length) return plain;
  // The nodes stay the Frame's, whatever it is matched by.
  return { ...plain, sourceAddresses: left.flatMap(({ name, source }) => source === undefined ? [] : [{ address: source, ...(name === undefined ? {} : { node: name }) }]) };
}
/** For Frames of one network: the source addresses the others of its PGN and destination claim. */
export function otherClaims(frames: readonly ManualFrameDefinition[], nodes: Nodes): (frame: ManualFrameDefinition) => number[] {
  const byPgn = new Map<number, { readonly frame: ManualFrameDefinition; readonly sources: readonly number[] }[]>();
  for (const frame of frames) if (matchesByPgn(frame)) { const key = j1939MatchKey(frame); byPgn.set(key, [...byPgn.get(key) ?? [], { frame, sources: claimedSources(frame, nodes) }]); }
  return (frame) => (byPgn.get(j1939MatchKey(frame)) ?? []).flatMap((item) => item.frame === frame ? [] : item.sources);
}
/** Two hexadecimal digits, also as 0x21; undefined for anything else. */
export function parseSourceAddress(text: string): number | undefined {
  const digits = text.trim().replace(/^0x/i, ''); return /^[0-9a-f]{1,2}$/i.test(digits) ? Number.parseInt(digits, 16) : undefined;
}

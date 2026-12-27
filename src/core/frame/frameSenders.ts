import type { DbcNode } from '../dbc/database';
import type { ManualFrameDefinition } from '../manual/manualDefinition';
import { deviatingSource, J1939_ANY_SOURCE_ADDRESS, J1939_DEFAULT_PRIORITY, j1939CanId, j1939SourceAddress, nodeAddresses, nodesBySourceAddress, sourceAddressText, transmittersOf, usesJ1939 } from './j1939';

/** A sender of a Frame as the "Sending node" field shows it: a node, or only a source address. */
export interface FrameSender { readonly name?: string; readonly source?: number }
type Nodes = readonly DbcNode[] | undefined;
export type SenderPatch = Pick<ManualFrameDefinition, 'canId' | 'transmitter' | 'extraTransmitters'>;

const sourceInId = (frame: ManualFrameDefinition): number | undefined => {
  const source = Number.isInteger(frame.canId) && frame.extended ? j1939SourceAddress(frame.canId) : J1939_ANY_SOURCE_ADDRESS;
  return source === J1939_ANY_SOURCE_ADDRESS ? undefined : source;
};

/**
 * The nodes of a Frame, of a PGN with the source address each is matched by: its own, or (when none has one, or the CAN ID
 * has another) that of the CAN ID. Without nodes, the node that has the address of the CAN ID, or the address alone.
 */
export function frameSenders(frame: ManualFrameDefinition, nodes: Nodes): FrameSender[] {
  const names = transmittersOf(frame); if (!usesJ1939(frame)) return names.map((name) => ({ name }));
  const addresses = nodeAddresses(nodes); const source = sourceInId(frame);
  if (!names.length) return source === undefined ? [] : [{ name: nodesBySourceAddress(nodes).get(source), source }];
  const own = names.some((name) => addresses.has(name)); const deviating = deviatingSource(frame, addresses);
  if (deviating !== undefined) return names.map((name) => ({ name, source: addresses.has(name) ? deviating : undefined }));
  return names.map((name) => ({ name, source: own ? addresses.get(name) : source }));
}
/** "Engine (00)", "Engine", or "SA 21". */
export function senderText({ name, source }: FrameSender): string {
  return source === undefined ? name ?? '' : name === undefined ? `SA ${sourceAddressText(source)}` : `${name} (${sourceAddressText(source)})`;
}

function patch(frame: ManualFrameDefinition, names: readonly string[], source: number | undefined): SenderPatch {
  const canId = usesJ1939(frame) && frame.extended && Number.isInteger(frame.canId) ? ((frame.canId & ~0xff) | (source ?? J1939_ANY_SOURCE_ADDRESS)) >>> 0 : frame.canId;
  return { canId, transmitter: names[0], extraTransmitters: names.length > 1 ? names.slice(1) : undefined };
}
/** The source address the CAN ID gets with these nodes: it stays while one of them has it, or while it is no node's and none has one. A deviating one stays with the nodes it deviates from. */
function sourceFor(frame: ManualFrameDefinition, names: readonly string[], nodes: Nodes): number | undefined {
  const addresses = nodeAddresses(nodes); const own = names.flatMap((name) => addresses.get(name) ?? []); const source = sourceInId(frame);
  if (own.length) {
    const addressed = (list: readonly string[]) => list.filter((name) => addresses.has(name)).join('\n');
    return source !== undefined && (own.includes(source) || deviatingSource(frame, addresses) !== undefined && addressed(names) === addressed(transmittersOf(frame))) ? source : own[0];
  }
  return source !== undefined && [...addresses.values()].includes(source) ? undefined : source;
}
/** Adds a node to those that send the Frame, or takes it out. */
export function toggleSender(frame: ManualFrameDefinition, nodes: Nodes, name: string): SenderPatch {
  const shown = frameSenders(frame, nodes).flatMap((sender) => sender.name ?? []);
  const names = shown.includes(name) ? shown.filter((item) => item !== name) : [...shown, name];
  return patch(frame, names, sourceFor(frame, names, nodes));
}
/** Matches a Frame whose CAN ID deviates from its nodes by the source addresses its nodes have. */
export function withNodeAddresses(frame: ManualFrameDefinition, nodes: Nodes, name: string): SenderPatch {
  return patch(frame, transmittersOf(frame), nodeAddresses(nodes).get(name));
}
/** No node and no source address: a PGN from any source. */
export function withoutSender(frame: ManualFrameDefinition): SenderPatch { return patch(frame, [], undefined); }
/** A source address as typed: the node that has it, or the address itself in place of the nodes that have another one. */
export function withSourceAddress(frame: ManualFrameDefinition, nodes: Nodes, address: number): SenderPatch {
  const node = nodesBySourceAddress(nodes).get(address); const shown = frameSenders(frame, nodes).flatMap((sender) => sender.name ?? []);
  const base = Number.isInteger(frame.canId) && frame.extended ? frame : { ...frame, extended: true, canId: j1939CanId(J1939_DEFAULT_PRIORITY, 0xf000, J1939_ANY_SOURCE_ADDRESS) };
  if (node !== undefined) { const names = shown.includes(node) ? shown : [...shown, node]; return patch(base, names, sourceFor(base, names, nodes)); }
  const addresses = nodeAddresses(nodes);
  return patch(base, transmittersOf(frame).filter((name) => !addresses.has(name)), address === J1939_ANY_SOURCE_ADDRESS ? undefined : address);
}
/** Two hexadecimal digits, also as 0x21; undefined for anything else. */
export function parseSourceAddress(text: string): number | undefined {
  const digits = text.trim().replace(/^0x/i, ''); return /^[0-9a-f]{1,2}$/i.test(digits) ? Number.parseInt(digits, 16) : undefined;
}

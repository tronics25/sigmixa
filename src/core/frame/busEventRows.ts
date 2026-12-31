import type { BusEvent } from './busEvent';
import { BUS_EVENT_LABELS, busEventDetail } from './busEvent';
import { formatCanId } from './canId';
import { withinTimeFilter, type FrameFilter } from './frameStore';
import { readCondition } from '../condition/conditionCheck';
import { compareTruth, operandValue, truthOf, type ConditionFrame, type Truth } from '../condition/conditionEngine';
import { conditionTimeValues } from '../condition/conditionTime';
import type { TimeReference } from '../time/timeFormat';
import { timeFromStart } from '../time/timeLiteral';
import { compareOperands, resolveConditionSignals, walkCondition, type ConditionNode, type ConditionOperand, type ConditionSignalName, type ResolvedSignals } from '../condition/conditionExpression';

/** The RAW log's choice to list bus events only (the frames hidden). */
export interface BusEventFilter extends FrameFilter { readonly busEvents?: boolean }

/** The text a bus event row is searched by, as the RAW log shows it. */
export function busEventSearchText(event: BusEvent): string {
  return [BUS_EVENT_LABELS[event.kind], event.canId === undefined ? '' : formatCanId(event.canId, event.extended ?? false), busEventDetail(event), event.tec === undefined ? '' : `TEC ${event.tec}`, event.rec === undefined ? '' : `REC ${event.rec}`].filter(Boolean).join(' ');
}

/**
 * What the right side of a `while` says at a bus event (see `MomentSide`). `ready`: reads the log for it until a deadline
 * (as `performance.now()` counts); true once `at` can tell at once.
 */
export type EventMoments = (side: ConditionNode) => { at(event: BusEvent): Truth; ready(deadline: number): boolean };

/**
 * What a condition says of a bus event. It has a time, a channel, a direction and a text; it is no frame, and what is
 * read from frames or Signals is neither true nor false of it.
 */
function eventTruth(node: ConditionNode, event: BusEvent, signals: ResolvedSignals, times: ReadonlyMap<ConditionOperand, number>, reference: TimeReference | undefined, moment: ReadonlyMap<ConditionNode, ReturnType<EventMoments>>): Truth {
  const judge = (item: ConditionNode) => eventTruth(item, event, signals, times, reference, moment);
  switch (node.kind) {
    case 'and': return Math.min(...node.items.map(judge)) as Truth;
    case 'or': return Math.max(...node.items.map(judge)) as Truth;
    case 'not': return -judge(node.item) as Truth;
    case 'while': return Math.min(judge(node.left), moment.get(node.right)?.at(event) ?? 0) as Truth;
    case 'frames': return -1;
    case 'state': return node.state === 'bus' ? 1 : 0;
    case 'text': return truthOf(textMatches(busEventSearchText(event), node.value, node.regex));
    case 'compare': {
      const frame = { canId: Number.NaN, channel: event.channel, direction: event.direction, dlcCode: Number.NaN, data: new Uint8Array(0), timestamp: event.timestamp } as unknown as ConditionFrame;
      if (compareOperands(node).some((item) => (item.kind === 'field' && !EVENT_FIELDS.has(item.field)) || item.kind === 'data' || (item.kind === 'signal' && signals.has(item)))) return 0;
      const read = (operand: ConditionOperand) => operandValue(operand, times, (signal) => ({ text: signal.name }), frame, () => timeFromStart(event.timestamp, reference));
      return compareTruth(read(node.left), node.operator, read(node.right));
    }
    // `changes` reads a Signal; `for` needs a condition that lasts, which an event (a moment) has not.
    case 'present': case 'changes': case 'hold': return 0;
  }
}
const EVENT_FIELDS: ReadonlySet<string> = new Set(['time', 'ch', 'dir']);

function textMatches(text: string, search: string, regex: boolean): boolean {
  if (regex) { try { return new RegExp(search, 'i').test(text); } catch { return false; } }
  return text.toLowerCase().includes(search.trim().toLowerCase());
}

const NO_NAMES: readonly ConditionSignalName[] = [];
interface EventTest { (event: BusEvent): boolean; readonly sides: readonly ReturnType<EventMoments>[] }
let eventCondition: { readonly text: string; readonly names: readonly ConditionSignalName[]; readonly reference: TimeReference | undefined; readonly end: number | undefined; readonly moments: EventMoments | undefined; readonly test?: EventTest } | undefined;
/**
 * How a condition decides bus events (see `eventTruth`); an invalid one lists none. Signals are resolved against `names`
 * as on frames, so a name means the same on both.
 */
function eventConditionOf(text: string, names: readonly ConditionSignalName[], reference: TimeReference | undefined, end: number | undefined, moments: EventMoments | undefined): EventTest | undefined {
  if (eventCondition?.text === text && eventCondition.names === names && eventCondition.reference === reference && eventCondition.end === end && eventCondition.moments === moments) return eventCondition.test;
  const { node } = readCondition(text, 'raw', names, reference, end);
  const resolved = node ? resolveConditionSignals(node, names) : undefined;
  let test: EventTest | undefined;
  if (node && resolved && 'signals' in resolved) {
    const times = conditionTimeValues(node, reference, end); const sides = new Map<ConditionNode, ReturnType<EventMoments>>();
    if (moments) walkCondition(node, (item) => { if (item.kind === 'while') sides.set(item.right, moments(item.right)); });
    test = Object.assign((event: BusEvent) => eventTruth(node, event, resolved.signals, times, reference, sides) === 1, { sides: [...sides.values()] });
  }
  eventCondition = { text, names, reference, end, moments, test };
  return test;
}

/**
 * Whether a bus event is listed under the RAW log's filter: it has the channel, time and direction asked for (an event
 * without a direction is left out when one is chosen), the CAN ID asked for, the keyword, and a condition it can be
 * decided by (see `eventConditionOf`; `names`: the log's Signals, as the frames' condition is resolved with); asking for
 * frames with or without decoded results, or for E2E errors, leaves events out. `reference`: the log's clock, by which a
 * condition reads `time` (seconds from the measurement start) and the times compared with it; `end`: the log's last
 * timestamp, by which a time of day past midnight is read; `moments`: the log's values, for the right side of `while`.
 */
export function busEventMatches(event: BusEvent, filter: BusEventFilter | undefined, names: readonly ConditionSignalName[] = NO_NAMES, reference?: TimeReference, end?: number, moments?: EventMoments): boolean {
  if (!filter) return true;
  if (filter.decoded !== undefined || filter.e2eFailures) return false;
  const condition = filter.condition?.trim();
  if (condition) { const test = eventConditionOf(condition, names, reference, end, moments); if (!test?.(event)) return false; }
  if (filter.channel !== undefined && event.channel !== filter.channel) return false;
  if (filter.direction && event.direction !== filter.direction) return false;
  if (!withinTimeFilter(event.timestamp, filter, reference)) return false;
  const refs = filter.canIdRefs?.length ? filter.canIdRefs : filter.canIds?.map((canId) => ({ canId, extended: undefined as boolean | undefined }));
  if (refs?.length && !refs.some((ref) => ref.canId === event.canId && (ref.extended === undefined || ref.extended === (event.extended ?? false)))) return false;
  const search = filter.search?.trim();
  if (search && !textMatches(busEventSearchText(event), search, Boolean(filter.searchRegex))) return false;
  return true;
}

/** Reads what the filter's condition needs for the bus events until `deadline`; true once `busEventMatches` can tell at once. */
export function busEventsReady(filter: BusEventFilter | undefined, names: readonly ConditionSignalName[], reference: TimeReference | undefined, end: number | undefined, moments: EventMoments | undefined, deadline: number): boolean {
  const condition = filter?.condition?.trim(); if (!condition) return true;
  return (eventConditionOf(condition, names, reference, end, moments)?.sides ?? []).every((side) => side.ready(deadline));
}

/** One row of a page that mixes frames and bus events: event `index` of the listed events, or the next frame. */
export type MergedItem = { readonly event: number } | { readonly frame: number };

/**
 * Where the rows `offset`… of a list that puts each listed event after the frames up to its time fall. `ranks[j]`: the
 * frames at or before event j's time (ascending, events in time order). Event j is row `ranks[j] + j`.
 */
export function mergedSlice(ranks: ArrayLike<number>, frameTotal: number, offset: number, limit: number): { readonly frameOffset: number; readonly items: readonly MergedItem[] } {
  const total = frameTotal + ranks.length; const end = Math.min(total, offset + limit);
  const position = (index: number) => ranks[index] + index;
  // Events before the first row asked for.
  let low = 0; let high = ranks.length;
  while (low < high) { const middle = (low + high) >>> 1; if (position(middle) < offset) low = middle + 1; else high = middle; }
  let event = low; let frame = offset - low; const frameOffset = frame; const items: MergedItem[] = [];
  for (let row = offset; row < end; row++) {
    if (event < ranks.length && position(event) === row) items.push({ event: event++ });
    else items.push({ frame: frame++ });
  }
  return { frameOffset, items };
}

/** The ranks made never to decrease (frames slightly out of time order could otherwise put events out of order). */
export function monotonicRanks(ranks: Int32Array | number[]): void { for (let index = 1; index < ranks.length; index++) if (ranks[index] < ranks[index - 1]) ranks[index] = ranks[index - 1]; }

import type { BusEvent } from './busEvent';
import { BUS_EVENT_LABELS, busEventDetail } from './busEvent';
import { formatCanId } from './canId';
import { withinTimeFilter, type FrameFilter } from './frameStore';
import { readCondition } from '../condition/conditionCheck';
import { compareTruth, operandValue, truthOf, type ConditionFrame, type Truth } from '../condition/conditionEngine';
import type { ConditionLog } from '../condition/conditionMoment';
import { RowCondition, type ConditionRow } from '../condition/conditionRows';
import type { TimeReference } from '../time/timeFormat';
import { compareOperands, type ConditionNode, type ConditionOperand, type ConditionSignalName } from '../condition/conditionExpression';

/** The RAW log's choice to list bus events only (the frames hidden). */
export interface BusEventFilter extends FrameFilter { readonly busEvents?: boolean }

/** The text a bus event row is searched by, as the RAW log shows it. */
export function busEventSearchText(event: BusEvent): string {
  return [BUS_EVENT_LABELS[event.kind], event.canId === undefined ? '' : formatCanId(event.canId, event.extended ?? false), busEventDetail(event), event.tec === undefined ? '' : `TEC ${event.tec}`, event.rec === undefined ? '' : `REC ${event.rec}`].filter(Boolean).join(' ');
}

/** Which bus events a condition lists. `ready`: reads the log for it until a deadline (as `performance.now()` counts); true once `at` can tell at once. */
export interface EventReading { at(event: BusEvent): boolean; ready(deadline: number): boolean }
export type EventReadings = (node: ConditionNode) => EventReading;

/**
 * What a part of a condition without Signals says of a bus event. It has a time, a channel, a direction and a text; it is
 * no frame, and what is read from frames is neither true nor false of it. `bus events` names it, as `frames` does frames.
 */
export function eventSays(node: ConditionNode, event: BusEvent): Truth {
  if (node.kind === 'state') return node.state === 'bus' ? 1 : 0;
  if (node.kind === 'text') return truthOf(textMatches(busEventSearchText(event), node.value, node.regex));
  if (node.kind !== 'compare' || compareOperands(node).some((item) => (item.kind === 'field' && !EVENT_FIELDS.has(item.field)) || item.kind === 'data')) return 0;
  const frame = { channel: event.channel, direction: event.direction } as unknown as ConditionFrame;
  const read = (operand: ConditionOperand) => operandValue(operand, NO_TIMES, (signal) => ({ text: signal.name }), frame, () => Number.NaN);
  return compareTruth(read(node.left), node.operator, read(node.right));
}
/** The row of a condition (`RowCondition`) a bus event is. */
export function eventRow(event: BusEvent, row: number): ConditionRow { return { row, time: event.timestamp, event: `${event.channel}:${event.direction ?? ''}` }; }

const EVENT_FIELDS: ReadonlySet<string> = new Set(['ch', 'dir']); const NO_TIMES: ReadonlyMap<ConditionOperand, number> = new Map();

function textMatches(text: string, search: string, regex: boolean): boolean {
  if (regex) { try { return new RegExp(search, 'i').test(text); } catch { return false; } }
  return text.toLowerCase().includes(search.trim().toLowerCase());
}

const NO_NAMES: readonly ConditionSignalName[] = [];
let eventCondition: { readonly text: string; readonly names: readonly ConditionSignalName[]; readonly reference: TimeReference | undefined; readonly end: number | undefined; readonly readings: EventReadings | undefined; readonly reading?: EventReading } | undefined;
/**
 * How a condition decides bus events; an invalid one lists none. Signals are resolved against `names` as on frames, so a
 * name means the same on both.
 */
function eventConditionOf(text: string, names: readonly ConditionSignalName[], reference: TimeReference | undefined, end: number | undefined, readings: EventReadings | undefined): EventReading | undefined {
  if (eventCondition?.text === text && eventCondition.names === names && eventCondition.reference === reference && eventCondition.end === end && eventCondition.readings === readings) return eventCondition.reading;
  const { node } = readCondition(text, 'raw', names, reference, end);
  const reading = node && (readings ? readings(node) : withoutValues(node, names, reference, end));
  eventCondition = { text, names, reference, end, readings, reading }; return reading;
}
/** Bus events by themselves, without the values of a log. */
function withoutValues(node: ConditionNode, names: readonly ConditionSignalName[], reference: TimeReference | undefined, end: number | undefined): EventReading | undefined {
  const log: ConditionLog = { count: 0, canRefs: [], names, reference, start: reference?.start ?? 0, end, frame: () => undefined, ordinals: () => new Uint32Array(0), series: () => undefined, reader: () => ({ readFrame: () => undefined, carriesFrame: () => false }) };
  let now: BusEvent; const condition = RowCondition.of(node, log)?.use({ carries: () => false, read: () => undefined, ordinalOf: () => -1, event: (part) => eventSays(part, now) });
  return condition && { ready: () => true, at: (event) => { now = event; return condition.matches(eventRow(event, 0)); } };
}

/**
 * Whether a bus event is listed under the RAW log's filter: it has the channel, time and direction asked for (an event
 * without a direction is left out when one is chosen), the CAN ID asked for, the keyword, and a condition it can be
 * decided by (see `eventConditionOf`; `names`: the log's Signals, as the frames' condition is resolved with); asking for
 * frames with or without decoded results, or for E2E errors, leaves events out. `reference`: the log's clock, by which a
 * condition reads `time` (seconds from the measurement start) and the times compared with it; `end`: the log's last
 * timestamp, by which a time of day past midnight is read; `readings`: reads conditions with the log's values.
 */
export function busEventMatches(event: BusEvent, filter: BusEventFilter | undefined, names: readonly ConditionSignalName[] = NO_NAMES, reference?: TimeReference, end?: number, readings?: EventReadings): boolean {
  if (!filter) return true;
  if (filter.decoded !== undefined || filter.e2eFailures) return false;
  const condition = filter.condition?.trim();
  if (condition) { if (!eventConditionOf(condition, names, reference, end, readings)?.at(event)) return false; }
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
export function busEventsReady(filter: BusEventFilter | undefined, names: readonly ConditionSignalName[], reference: TimeReference | undefined, end: number | undefined, readings: EventReadings | undefined, deadline: number): boolean {
  const condition = filter?.condition?.trim(); if (!condition) return true;
  return eventConditionOf(condition, names, reference, end, readings)?.ready(deadline) ?? true;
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

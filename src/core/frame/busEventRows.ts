import type { BusEvent } from './busEvent';
import { BUS_EVENT_LABELS, busEventDetail } from './busEvent';
import { formatCanId } from './canId';
import { withinTimeFilter, type FrameFilter } from './frameStore';
import { ConditionRunner, type ConditionFrame } from '../condition/conditionEngine';
import type { TimeReference } from '../time/timeFormat';
import { parseCondition, resolveConditionSignals, type ConditionNode, type ConditionOperand, type ConditionSignalName, type ResolvedSignals } from '../condition/conditionExpression';

/** The RAW log's choice to list bus events only (the frames hidden). */
export interface BusEventFilter extends FrameFilter { readonly busEvents?: boolean }

/** The text a bus event row is searched by, as the RAW log shows it. */
export function busEventSearchText(event: BusEvent): string {
  return [BUS_EVENT_LABELS[event.kind], event.canId === undefined ? '' : formatCanId(event.canId, event.extended ?? false), busEventDetail(event), event.tec === undefined ? '' : `TEC ${event.tec}`, event.rec === undefined ? '' : `REC ${event.rec}`].filter(Boolean).join(' ');
}

/**
 * True when every part of the condition can be read from a bus event: `time`, `ch`, `dir`, numbers and text. `signals`: the
 * Signals the condition was resolved to; a Signal operand left out of it is a bare Rx / Tx direction name (see
 * `resolveConditionSignals`), every other one reads a Signal of frames.
 */
function appliesToEvents(node: ConditionNode, signals: ResolvedSignals): boolean {
  const operand = (item: ConditionOperand): boolean => item.kind === 'number' || item.kind === 'time' || item.kind === 'string'
    || (item.kind === 'field' && (item.field === 'time' || item.field === 'ch' || item.field === 'dir'))
    || (item.kind === 'signal' && !signals.has(item));
  switch (node.kind) {
    case 'compare': return operand(node.left) && operand(node.right);
    case 'and': case 'or': return node.items.every((item) => appliesToEvents(item, signals));
    case 'not': return appliesToEvents(node.item, signals);
    // `changes` reads a Signal; `for` needs a condition that lasts, which an event (a moment) has not.
    case 'present': case 'changes': case 'hold': return false;
  }
}

const NO_NAMES: readonly ConditionSignalName[] = [];
let eventCondition: { readonly text: string; readonly names: readonly ConditionSignalName[]; readonly reference: TimeReference | undefined; readonly end: number | undefined; readonly test?: (event: BusEvent) => boolean } | undefined;
/**
 * How a condition decides bus events: by their time, channel and direction. A condition that reads anything of frames
 * only (a CAN ID, a byte, a Signal, including one named Rx or Tx), lasts (`for`) or is invalid lists no event. Signals
 * are resolved against `names` as on frames, so a name means the same on both.
 */
function eventConditionOf(text: string, names: readonly ConditionSignalName[], reference: TimeReference | undefined, end: number | undefined): ((event: BusEvent) => boolean) | undefined {
  if (eventCondition?.text === text && eventCondition.names === names && eventCondition.reference === reference && eventCondition.end === end) return eventCondition.test;
  const node = parseCondition(text, { signalPresence: true }).node;
  const resolved = node ? resolveConditionSignals(node, names) : undefined;
  let test: ((event: BusEvent) => boolean) | undefined;
  if (node && resolved && 'signals' in resolved && appliesToEvents(node, resolved.signals)) {
    test = (event) => {
      const frame = { canId: Number.NaN, channel: event.channel, direction: event.direction, dlcCode: Number.NaN, data: new Uint8Array(0), timestamp: event.timestamp } as unknown as ConditionFrame;
      return new ConditionRunner(node, new Map(), () => undefined, { timeReference: reference, timeEnd: end }).evaluate(event.timestamp, frame);
    };
  }
  eventCondition = { text, names, reference, end, test };
  return test;
}

/**
 * Whether a bus event is listed under the RAW log's filter: it has the channel, time and direction asked for (an event
 * without a direction is left out when one is chosen), the CAN ID asked for, the keyword, and a condition it can be
 * decided by (see `eventConditionOf`; `names`: the log's Signals, as the frames' condition is resolved with); asking for
 * frames with or without decoded results, or for E2E errors, leaves events out. `reference`: the log's clock, by which a
 * condition reads `time` (seconds from the measurement start) and the times compared with it; `end`: the log's last
 * timestamp, by which a time of day past midnight is read.
 */
export function busEventMatches(event: BusEvent, filter: BusEventFilter | undefined, names: readonly ConditionSignalName[] = NO_NAMES, reference?: TimeReference, end?: number): boolean {
  if (!filter) return true;
  if (filter.decoded !== undefined || filter.e2eFailures) return false;
  const condition = filter.condition?.trim();
  if (condition) { const test = eventConditionOf(condition, names, reference, end); if (!test?.(event)) return false; }
  if (filter.channel !== undefined && event.channel !== filter.channel) return false;
  if (filter.direction && event.direction !== filter.direction) return false;
  if (!withinTimeFilter(event.timestamp, filter, reference)) return false;
  const refs = filter.canIdRefs?.length ? filter.canIdRefs : filter.canIds?.map((canId) => ({ canId, extended: undefined as boolean | undefined }));
  if (refs?.length && !refs.some((ref) => ref.canId === event.canId && (ref.extended === undefined || ref.extended === (event.extended ?? false)))) return false;
  const search = filter.search?.trim();
  if (search) {
    const text = busEventSearchText(event);
    if (filter.searchRegex) { try { if (!new RegExp(search, 'i').test(text)) return false; } catch { return false; } }
    else if (!text.toLowerCase().includes(search.toLowerCase())) return false;
  }
  return true;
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

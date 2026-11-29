import type { BusEvent } from './busEvent';
import { BUS_EVENT_LABELS, busEventDetail } from './busEvent';
import { formatCanId } from './canId';
import type { FrameFilter } from './frameStore';

/** The RAW log's choice to list bus events only (the frames hidden). */
export interface BusEventFilter extends FrameFilter { readonly busEvents?: boolean }

/** The text a bus event row is searched by, as the RAW log shows it. */
export function busEventSearchText(event: BusEvent): string {
  return [BUS_EVENT_LABELS[event.kind], event.canId === undefined ? '' : formatCanId(event.canId, event.extended ?? false), busEventDetail(event), event.tec === undefined ? '' : `TEC ${event.tec}`, event.rec === undefined ? '' : `REC ${event.rec}`].filter(Boolean).join(' ');
}

/**
 * Whether a bus event is listed under the RAW log's filter: it has the channel, time and direction asked for (an event
 * without a direction is left out when one is chosen), the CAN ID asked for, and the keyword; asking for frames with or
 * without decoded results leaves events out.
 */
export function busEventMatches(event: BusEvent, filter: BusEventFilter | undefined): boolean {
  if (!filter) return true;
  if (filter.decoded !== undefined) return false;
  if (filter.channel !== undefined && event.channel !== filter.channel) return false;
  if (filter.direction && event.direction !== filter.direction) return false;
  if (filter.timeStart !== undefined && event.timestamp < filter.timeStart) return false;
  if (filter.timeEnd !== undefined && event.timestamp > filter.timeEnd) return false;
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

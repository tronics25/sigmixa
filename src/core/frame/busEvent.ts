import type { Diagnostic } from '../diagnostics/diagnostic';

/**
 * Something that happened on the bus rather than a frame: an error or overload frame, or a controller's change of error
 * state. Logs record them beside the frames (ASC `ErrorFrame` and `Status:chip status …` rows, BLF error, overload and
 * driver error objects, MDF `CAN_ErrorFrame` / `CAN_OverloadFrame` channel groups).
 */
export type BusEventKind = 'errorFrame' | 'overloadFrame' | 'errorActive' | 'errorWarning' | 'errorPassive' | 'busOff';

export interface BusEvent {
  readonly timestamp: number;
  readonly channel: number;
  readonly kind: BusEventKind;
  /** The frame the error hit, when the log says. */
  readonly canId?: number;
  readonly extended?: boolean;
  readonly direction?: 'Rx' | 'Tx';
  /** What went wrong (`Stuff error`, `CRC error`…), as far as the log tells. */
  readonly errorType?: string;
  /** The bit of the frame where the error was found. */
  readonly position?: number;
  /** CAN FD: the error was in the arbitration or the data phase. */
  readonly phase?: 'Arbitration' | 'Data';
  /** The controller's transmit and receive error counters. */
  readonly tec?: number;
  readonly rec?: number;
  /** Other details the log gives as text, shown as written. */
  readonly text?: string;
}

/** The name each kind is shown with (CAN terms, as in the specifications). */
export const BUS_EVENT_LABELS: Readonly<Record<BusEventKind, string>> = {
  errorFrame: 'Error Frame', overloadFrame: 'Overload Frame',
  errorActive: 'Error Active', errorWarning: 'Error Warning', errorPassive: 'Error Passive', busOff: 'Bus Off',
};

export function isStateEvent(kind: BusEventKind): boolean { return kind !== 'errorFrame' && kind !== 'overloadFrame'; }

/**
 * The error state the counters put a controller in (ISO 11898-1): Bus Off above 255 transmit errors, Error Passive from
 * 128 either way, and Error Warning, the level most controllers report, from 96.
 */
export function stateFromCounters(tec: number, rec: number): BusEventKind {
  if (tec > 255) return 'busOff';
  if (tec >= 128 || rec >= 128) return 'errorPassive';
  if (tec >= 96 || rec >= 96) return 'errorWarning';
  return 'errorActive';
}

/** The error codes of ASAM MDF `CAN_ErrorFrame.ErrorType` and of Vector's CAN core (BLF), by number. */
export const MDF_ERROR_TYPES: Readonly<Record<number, string>> = { 1: 'Bit error', 2: 'Form error', 3: 'Stuff error', 4: 'CRC error', 5: 'Ack error' };
export const CAN_CORE_ERROR_TYPES: Readonly<Record<number, string>> = { 0: 'Bit error', 1: 'Form error', 2: 'Stuff error', 3: 'Other error', 4: 'CRC error', 5: 'Ack delimiter error' };

/**
 * Bus events travel with a parser's diagnostics (every reading path, worker threads included, already carries those in
 * order), as a diagnostic with this code that the log document takes out before counting diagnostics.
 */
export const BUS_EVENT_CODE = 'BUS_EVENT';

export function busEventDiagnostic(event: BusEvent, sourceId: string, line?: number): Diagnostic {
  const details: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(event)) if (value !== undefined) details[key] = value as string | number | boolean;
  return { id: `parser:${BUS_EVENT_CODE}:${line ?? event.timestamp}`, source: 'parser', code: BUS_EVENT_CODE, severity: 'info', message: BUS_EVENT_LABELS[event.kind], location: { sourceId, ...(line === undefined ? {} : { line }) }, details };
}

/** The bus event a diagnostic carries; undefined for any other diagnostic. */
export function busEventOf(diagnostic: Diagnostic): BusEvent | undefined {
  if (diagnostic.code !== BUS_EVENT_CODE || !diagnostic.details) return undefined;
  const d = diagnostic.details;
  if (typeof d.timestamp !== 'number' || typeof d.channel !== 'number' || typeof d.kind !== 'string' || !(d.kind in BUS_EVENT_LABELS)) return undefined;
  const number = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : undefined;
  const text = (value: unknown) => typeof value === 'string' && value ? value : undefined;
  const event: BusEvent = {
    timestamp: d.timestamp, channel: d.channel, kind: d.kind as BusEventKind,
    canId: number(d.canId), extended: typeof d.extended === 'boolean' ? d.extended : undefined,
    direction: d.direction === 'Rx' || d.direction === 'Tx' ? d.direction : undefined,
    errorType: text(d.errorType), position: number(d.position), phase: d.phase === 'Arbitration' || d.phase === 'Data' ? d.phase : undefined,
    tec: number(d.tec), rec: number(d.rec), text: text(d.text),
  };
  return Object.fromEntries(Object.entries(event).filter(([, value]) => value !== undefined)) as unknown as BusEvent;
}

/** The DETAIL text of an event: the error, where it was found and in which phase, and any other text the log gave. */
export function busEventDetail(event: BusEvent): string {
  const parts: string[] = [];
  if (event.errorType) parts.push(event.errorType);
  if (event.position !== undefined) parts.push(`bit ${event.position}`);
  if (event.phase) parts.push(`${event.phase} phase`);
  if (event.text) parts.push(event.text);
  return parts.join(' · ');
}

/**
 * Keeps the events of a log in time order, with each channel's error state reported only when it changes (a log may
 * repeat a driver's counters many times in the same state), and with no more than `limit` events in all.
 */
/** Bus events kept for one log at most (about 10 MB); a log with more is told so. */
export const BUS_EVENT_LIMIT = 100_000;

export class BusEventList {
  private readonly items: BusEvent[] = [];
  private readonly ids: number[] = [];
  private nextId = 0;
  private readonly positions = new Map<number, number>();
  private positionsVersion = -1;
  private readonly states = new Map<number, BusEventKind>();
  private sorted = true;
  private version = 0;
  private first = Infinity;
  private last = -Infinity;
  dropped = 0;
  constructor(readonly limit = BUS_EVENT_LIMIT) {}
  get length(): number { return this.items.length; }
  get generation(): number { return this.version; }
  /** The first and last event's times; undefined while there is none. */
  get timeRange(): { readonly start: number; readonly end: number } | undefined { return this.items.length ? { start: this.first, end: this.last } : undefined; }
  add(event: BusEvent): void {
    if (!Number.isFinite(event.timestamp)) return;
    if (isStateEvent(event.kind)) {
      // The first state a channel reports is kept unless it is the normal one.
      const previous = this.states.get(event.channel) ?? 'errorActive';
      this.states.set(event.channel, event.kind);
      if (previous === event.kind) return;
    }
    if (this.items.length >= this.limit) { this.dropped++; return; }
    const last = this.items[this.items.length - 1];
    if (last && last.timestamp > event.timestamp) this.sorted = false;
    this.items.push(event); this.ids.push(this.nextId++); this.version++;
    this.first = Math.min(this.first, event.timestamp); this.last = Math.max(this.last, event.timestamp);
  }
  /** Every event, in time order (events at the same time stay in the order they were read). */
  all(): readonly BusEvent[] {
    if (!this.sorted) {
      const order = this.items.map((event, index) => ({ event, id: this.ids[index] })).sort((a, b) => a.event.timestamp - b.event.timestamp || a.id - b.id);
      for (let index = 0; index < order.length; index++) { this.items[index] = order[index].event; this.ids[index] = order[index].id; }
      this.sorted = true;
    }
    return this.items;
  }
  /**
   * The id of the event at `position` in `all()`. An event keeps its id while the log is read, also when an earlier event
   * read later moves it in `all()`, so the screens name events by id.
   */
  idAt(position: number): number { this.all(); return this.ids[position]; }
  /** Where the event with this id is in `all()`; undefined when there is none. */
  positionOf(id: number): number | undefined {
    this.all();
    if (this.positionsVersion !== this.version) { this.positions.clear(); this.ids.forEach((value, index) => this.positions.set(value, index)); this.positionsVersion = this.version; }
    return this.positions.get(id);
  }
  clear(): void { this.items.length = 0; this.ids.length = 0; this.states.clear(); this.sorted = true; this.dropped = 0; this.first = Infinity; this.last = -Infinity; this.version++; }
}

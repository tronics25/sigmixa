import { MomentCondition, type ConditionFrame, type ConditionSeries, type ConditionValue, type HeldCell, type MomentPlan, type Truth } from './conditionEngine';
import type { ConditionCombination } from './conditionCombinations';
import { asksReception, filterPossible, filterTruth, fitsReception, FrameFacts } from './conditionFilter';
import { operandFilters, resolveConditionSignals, type ConditionNode, type ConditionSignalName, type FrameRoute, type ReceivedFrames, type SignalOperand } from './conditionExpression';
import type { TimeReference } from '../time/timeFormat';
import { compareTimes } from '../time/timeLiteral';

/** A Signal's samples, and the frame each came with (its ordinal, -1 without one). */
export type ReceivedSeries = ConditionSeries & { frameOrdinal(index: number): number };

/** The log as conditions read it. */
export interface ConditionLog {
  /** Received frames, by ordinal. */
  readonly count: number;
  frame(ordinal: number): ConditionFrame | undefined;
  /** The ordinals of a definition's frames, ascending. */
  ordinals(ref: ReceivedFrames): Uint32Array;
  /** The CAN IDs received, each once per definition it has on its channels. */
  readonly canRefs: readonly ReceivedFrames[];
  series(signalId: string): ReceivedSeries | undefined;
  /** Reads Signals (by their place in the list) of frames asked for in ascending order. */
  reader(signalIds: readonly string[]): { readFrame(signal: number, ordinal: number): ConditionValue; carriesFrame(signal: number, ordinal: number): boolean };
  readonly names: readonly ConditionSignalName[];
  readonly reference: TimeReference | undefined;
  /** The first and last time of the log. */
  readonly start: number; readonly end?: number;
}

/** Numbers the streams of a log: the frames of one CAN ID, channel and direction. */
export class StreamNumbers {
  private readonly byId = new Map<number, Map<number, number>>(); private count = 0;
  of(frame: ConditionFrame): number {
    const id = frame.canId * 2 + (frame.extended ? 1 : 0); let routes = this.byId.get(id); if (!routes) { routes = new Map(); this.byId.set(id, routes); }
    const route = frame.channel * 2 + (frame.direction === 'Tx' ? 1 : 0); let number = routes.get(route);
    if (number === undefined) { number = this.count++; routes.set(route, number); }
    return number;
  }
}

/** Whose values an operand reads: a Signal, from the receptions that fit the filters around it and its own options. */
export class Receptions {
  readonly all: boolean; readonly none: boolean;
  constructor(readonly signal: ConditionSignalName, private readonly operand: SignalOperand, private readonly filters: readonly ConditionNode[], private readonly facts: FrameFacts, private readonly route?: FrameRoute) {
    const states = filters.map((filter) => signal.frameRef ? filterPossible(filter, facts, signal) : { yes: true, no: true });
    this.none = states.some((state) => !state.yes); this.all = !this.none && !route && !asksReception(operand) && states.every((state) => !state.no);
  }
  accepts(frame: ConditionFrame | undefined): boolean {
    if (this.all) return true;
    if (this.none || !fitsReception(this.operand, frame)) return false;
    if (this.route && (frame?.channel !== this.route.channel || frame.direction !== this.route.direction)) return false;
    return this.filters.every((filter) => filterTruth(filter, this.facts, frame) === 1);
  }
}

/** The receptions an operand of a condition reads of a Signal; the same ones are the same object. */
function receptionsOf(node: ConditionNode, names: readonly ConditionSignalName[]): (operand: SignalOperand, signal: ConditionSignalName, route?: FrameRoute) => Receptions {
  const resolved = resolveConditionSignals(node, names); const facts = new FrameFacts(node, 'error' in resolved ? { signals: new Map(), frames: new Map() } : resolved, names);
  const filters = operandFilters(node); const made = new Map<string, Receptions>(); const scopes: (readonly ConditionNode[])[] = []; const keys = new Map<SignalOperand, string>();
  const scopeOf = (scope: readonly ConditionNode[]) => { const at = scopes.findIndex((item) => item.length === scope.length && item.every((filter, index) => filter === scope[index])); return at < 0 ? scopes.push(scope) - 1 : at; };
  return (operand, signal, route) => {
    const scope = filters.get(operand) ?? []; let key = keys.get(operand); if (key === undefined) { key = `${scopeOf(scope)}:${operand.options?.channel ?? ''}:${operand.options?.direction ?? ''}`; keys.set(operand, key); }
    const whole = `${key}:${route ? `${route.channel}${route.direction}` : ''}:${signal.id}`; let receptions = made.get(whole); if (!receptions) { receptions = new Receptions(signal, operand, scope, facts, route); made.set(whole, receptions); }
    return receptions;
  };
}

/** The samples of a series at `at`, as a series of its own. */
const samplesAt = (series: ConditionSeries, at: Uint32Array): ConditionSeries => ({ length: at.length, time: (index) => series.time(at[index]), value: (index) => series.value(at[index]), label: (index) => series.label(at[index]), usable: (index) => series.usable(at[index]) });
/** The samples that give a value other than the one before: a held value reads the same from them. */
function changesOf(series: ConditionSeries): ConditionSeries {
  const kept = new Uint32Array(series.length); let count = 0; let value = Number.NaN; let label: string | undefined;
  for (let index = 0; index < series.length; index++) {
    if (!series.usable(index)) continue;
    const next = series.value(index); const text = series.label(index);
    if (count && next === value && text === label) continue;
    kept[count++] = index; value = next; label = text;
  }
  return samplesAt(series, kept.slice(0, count));
}

/** The samples each operand of Visualize's search reads (see `Receptions`), for `ConditionRunner`. */
export function momentSeries(node: ConditionNode, log: ConditionLog): (combination: ConditionCombination) => (signalId: string, operand: SignalOperand) => ConditionSeries | undefined {
  const receptions = receptionsOf(node, log.names); const made = new Map<Receptions, { series: ConditionSeries | undefined; readonly by: ConditionCombination; short?: boolean }>();
  return (combination) => {
    const byId = new Map(combination.signals.map((signal) => [signal.id, signal]));
    return (signalId, operand) => {
      const signal = byId.get(signalId); const wanted = signal && receptions(operand, signal, combination.routes?.get(operand)); if (!wanted) return undefined;
      const before = made.get(wanted);
      if (before) {
        // Read again by another combination: from now on only where its value changes.
        if (before.series && before.by !== combination && !before.short) { before.series = changesOf(before.series); before.short = true; }
        return before.series;
      }
      const series = wanted.none ? undefined : log.series(signalId); let result: ConditionSeries | undefined = series;
      if (series && !wanted.all) {
        const kept = new Uint32Array(series.length); let count = 0;
        for (let index = 0; index < series.length; index++) { const ordinal = series.frameOrdinal(index); if (wanted.accepts(ordinal < 0 ? undefined : log.frame(ordinal))) kept[count++] = index; }
        result = samplesAt(series, kept.slice(0, count));
      }
      made.set(wanted, { series: result, by: combination }); return result;
    };
  };
}

/** The samples of a Signal in the order they were received. */
interface Received { readonly series: ReceivedSeries; /** Where that is not the order of the series. */ readonly order?: Uint32Array }
function receivedOrder(series: ReceivedSeries): Received {
  let last = -1; let ascending = true;
  for (let index = 0; ascending && index < series.length; index++) { const ordinal = series.frameOrdinal(index); if (ordinal >= 0) { ascending = ordinal >= last; last = ordinal; } }
  if (ascending) return { series };
  // What came without a frame stays behind what was received before it.
  const place = new Float64Array(series.length); last = -1;
  for (let index = 0; index < series.length; index++) { const ordinal = series.frameOrdinal(index); if (ordinal >= 0) last = ordinal; place[index] = last; }
  return { series, order: Uint32Array.from(place, (_, index) => index).sort((a, b) => place[a] - place[b] || a - b) };
}

/** Whose values the operands of a row condition read, each made once. */
export class RowReceptions {
  private readonly find: (operand: SignalOperand, signal: ConditionSignalName) => Receptions; private readonly received = new Map<string, Received | undefined>(); private readonly numbers = new Map<Receptions, number>();
  constructor(node: ConditionNode, private readonly log: ConditionLog) { this.find = receptionsOf(node, log.names); }
  of(operand: SignalOperand, signal: ConditionSignalName): Receptions { return this.find(operand, signal); }
  numberOf(receptions: Receptions): number { let number = this.numbers.get(receptions); if (number === undefined) { number = this.numbers.size; this.numbers.set(receptions, number); } return number; }
  /** Its value as last received, read from the start of the log on. */
  last(receptions: Receptions): LastReceived {
    const { id } = receptions.signal; let received = this.received.get(id);
    if (!received && !this.received.has(id)) { const series = this.log.series(id); received = series && receivedOrder(series); this.received.set(id, received); }
    return new LastReceived(receptions, receptions.none ? undefined : received, this.log);
  }
}

/** The value of a Signal last received, for rows asked for in ascending order. */
export class LastReceived implements HeldCell {
  has = false; value = Number.NaN; label: string | undefined; changed = false; private next = 0; private readonly length: number;
  constructor(readonly receptions: Receptions, private readonly received: Received | undefined, private readonly log: ConditionLog) { this.length = received?.series.length ?? 0; }
  private at(): number { return this.received!.order ? this.received!.order[this.next] : this.next; }
  /** The frame its next sample comes with (-1: none), and when. */
  get ordinal(): number { return this.received!.series.frameOrdinal(this.at()); }
  get time(): number { return this.received!.series.time(this.at()); }
  /** Whether its next sample was received by then: with a frame up to `ordinal`, or measured up to `time`. */
  due(ordinal: number, time: number): boolean {
    if (this.next >= this.length) return false;
    const own = this.ordinal; return own >= 0 ? own <= ordinal : compareTimes(this.time, time, this.log.reference) <= 0;
  }
  /** Receives the next sample; true when that changes anything. */
  step(): boolean {
    const { series } = this.received!; const index = this.at(); this.next++;
    if (!series.usable(index)) return false;
    if (!this.receptions.all) { const ordinal = series.frameOrdinal(index); if (!this.receptions.accepts(ordinal < 0 ? undefined : this.log.frame(ordinal))) return false; }
    const value = series.value(index); const label = series.label(index); const changed = this.has && value !== this.value;
    const news = !this.has || changed || changed !== this.changed || label !== this.label;
    this.has = true; this.value = value; this.label = label; this.changed = changed; return news;
  }
  /** Receives everything up to then until `deadline` (as `performance.now()` counts); true once that is done. */
  to(ordinal: number, time: number, deadline = Infinity): boolean {
    for (let read = 0; this.due(ordinal, time);) { this.step(); if (++read % 1024 === 0 && performance.now() >= deadline) return false; }
    return true;
  }
}

/**
 * A `for` of a row condition: what it reads from the rows of one frame, channel and direction is set by them (`frame`,
 * `cells`), the rest is as last received. It is judged at every reception, so a row can tell since when it holds.
 */
export class RowHold {
  private readonly condition: MomentCondition; private now: number; private live: boolean;
  /** `history`: it may hold before its first row; `between`: also by itself, between two receptions. */
  constructor(plan: MomentPlan, cells: ReadonlyMap<SignalOperand, HeldCell>, private readonly sources: readonly LastReceived[], rows: (node: ConditionNode) => Truth | undefined, private readonly frame: () => ConditionFrame | undefined, private readonly log: ConditionLog, history: boolean, private readonly between: boolean) {
    this.condition = new MomentCondition(plan, (operand) => cells.get(operand), undefined, rows); this.now = log.start; this.live = history;
    if (history) this.judge(log.start);
  }
  met(node: ConditionNode): boolean { return this.condition.met(node); }
  /** Lets everything up to then happen, the row itself left out, until `deadline`; true once that is done. */
  before(ordinal: number, time: number, deadline: number): boolean { return this.receive(ordinal, time, deadline); }
  /** At a row, its values set. */
  at(ordinal: number, time: number): void { this.receive(ordinal, time, Infinity); this.live = true; this.judge(time); }

  private judge(time: number): void { if (time > this.now) this.now = time; this.condition.judge(this.now, this.frame()); }
  private receive(ordinal: number, time: number, deadline: number): boolean {
    const { reference } = this.log;
    for (let read = 1; ; read++) {
      let first: LastReceived | undefined; let firstOrdinal = -1; let firstTime = Infinity;
      for (const source of this.sources) {
        if (!source.due(ordinal, time)) continue;
        const at = source.time; const order = at - firstTime || source.ordinal - firstOrdinal; if (!first || order < 0) { first = source; firstOrdinal = source.ordinal; firstTime = at; }
      }
      const turn = this.between && this.live ? this.condition.nextEvent() : Infinity;
      if (turn !== Infinity && compareTimes(turn, time, reference) < 0 && (!first || compareTimes(turn, firstTime, reference) < 0)) this.judge(turn);
      else if (first) {
        let news = first.step();
        for (const source of this.sources) while (source.due(ordinal, time) && source.ordinal === firstOrdinal && source.time === firstTime) news = source.step() || news;
        if (news && this.live) this.judge(firstTime);
      } else return true;
      if (read % 256 === 0 && performance.now() >= deadline) return false;
    }
  }
}

/** The ordinals of the frames that carry a Signal, ascending and once each. */
export function seriesOrdinals(series: ReceivedSeries, count: number): Uint32Array {
  const marks = new Marks(count); for (let index = 0; index < series.length; index++) { const ordinal = series.frameOrdinal(index); if (ordinal >= 0) marks.add(ordinal); }
  return marks.list();
}
/** Lists of ordinals as one, ascending and once each. */
export function mergedOrdinals(lists: readonly Uint32Array[], count: number): Uint32Array {
  if (lists.length <= 1) return lists[0] ?? new Uint32Array(0);
  const marks = new Marks(count); for (const list of lists) for (let index = 0; index < list.length; index++) marks.add(list[index]);
  return marks.list();
}
class Marks {
  private readonly bits: Uint8Array; private total = 0;
  constructor(private readonly count: number) { this.bits = new Uint8Array((count + 7) >> 3); }
  add(ordinal: number): void { if (ordinal >= this.count) return; const bit = 1 << (ordinal & 7); if (!(this.bits[ordinal >> 3] & bit)) { this.bits[ordinal >> 3] |= bit; this.total++; } }
  list(): Uint32Array {
    const result = new Uint32Array(this.total); let at = 0;
    for (let byte = 0; byte < this.bits.length; byte++) { const value = this.bits[byte]; if (value) for (let bit = 0; bit < 8; bit++) if (value & (1 << bit)) result[at++] = byte * 8 + bit; }
    return result;
  }
}

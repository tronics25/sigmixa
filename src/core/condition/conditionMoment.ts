import { MomentCondition, momentPlan, type ConditionFrame, type ConditionSeries, type ConditionValue, type HeldCell, type Truth } from './conditionEngine';
import type { ConditionCombination } from './conditionCombinations';
import { asksReception, filterPossible, filterTruth, fitsReception, FrameFacts } from './conditionFilter';
import { conditionSignals, frameKeyOf, operandFilters, receivedKeys, resolveConditionSignals, signalFrameKey, type ConditionNode, type ConditionSignalName, type ReceivedFrames, type SignalOperand } from './conditionExpression';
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
class Receptions {
  readonly keys: readonly string[]; readonly all: boolean; readonly none: boolean;
  constructor(readonly signal: ConditionSignalName, private readonly operand: SignalOperand, private readonly filters: readonly ConditionNode[], private readonly facts: FrameFacts) {
    this.keys = [signalFrameKey(signal)];
    const states = filters.map((filter) => signal.frameRef ? filterPossible(filter, facts, signal) : { yes: true, no: true });
    this.none = states.some((state) => !state.yes); this.all = !this.none && !asksReception(operand) && states.every((state) => !state.no);
  }
  accepts(frame: ConditionFrame | undefined): boolean {
    if (this.all) return true;
    if (this.none || !fitsReception(this.operand, frame)) return false;
    const keys = frame && !this.signal.frameRef ? [this.facts.keyOf(frame), ...this.keys] : this.keys;
    return this.filters.every((filter) => filterTruth(filter, this.facts, frame, keys) === 1);
  }
}

/** The receptions each operand of a condition reads in a combination of frames; the same ones are the same object. */
function receptionsOf(node: ConditionNode, names: readonly ConditionSignalName[]): (combination: ConditionCombination) => ReadonlyMap<SignalOperand, Receptions> {
  const resolved = resolveConditionSignals(node, names); const facts = new FrameFacts(node, 'error' in resolved ? { signals: new Map(), frames: new Map() } : resolved, names);
  const filters = operandFilters(node); const operands = conditionSignals(node, false); const made = new Map<string, Receptions>(); const scopes: (readonly ConditionNode[])[] = [];
  const scopeOf = (operand: SignalOperand) => { const scope = filters.get(operand) ?? []; let at = scopes.findIndex((item) => item.length === scope.length && item.every((filter, index) => filter === scope[index])); if (at < 0) at = scopes.push(scope) - 1; return { scope, key: `${at}:${operand.options?.channel ?? ''}:${operand.options?.direction ?? ''}` }; };
  const scoped = operands.map((operand) => ({ operand, ...scopeOf(operand) }));
  return ({ ids, signals }) => {
    const result = new Map<SignalOperand, Receptions>(); const byId = new Map(signals.map((signal) => [signal.id, signal]));
    for (const { operand, scope, key } of scoped) {
      const signal = byId.get(ids.get(operand) ?? ''); if (!signal) continue;
      const whole = `${key}:${signal.id}`; let receptions = made.get(whole);
      if (!receptions) { receptions = new Receptions(signal, operand, scope, facts); made.set(whole, receptions); }
      result.set(operand, receptions);
    }
    return result;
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
    const own = receptions(combination);
    return (signalId, operand) => {
      const wanted = own.get(operand); if (!wanted) return undefined;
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

/** A combination of frames the right side of `while` is read with. */
interface Lane { readonly condition: MomentCondition; truth: Truth; due: number; stamp: number }
/** The value last received of what operands read. */
interface Source extends HeldCell { has: boolean; value: number; label?: string; changedAt: number; readonly number: number; readonly receptions: Receptions; readonly lanes: Lane[] }

/**
 * The right side of `while`: whether it holds at a row, by the values received up to it, in the order they were received.
 * Asked for ascending rows only; it reads just the frames that bring its values.
 */
export class MomentSide {
  private readonly lanes: Lane[] = []; private readonly sources: Source[] = [];
  private readonly byFrame = new Map<string, Source[]>(); private readonly byRow: Source[] = [];
  private readonly ordinals: ArrayLike<number>; private next = 0; private now: number; private stamp = 0;
  private readonly streams = new StreamNumbers(); private readonly subscribed: (readonly Source[])[] = [];
  private readonly reader: ReturnType<ConditionLog['reader']>; private readonly keyOf: ReturnType<typeof receivedKeys>;
  /** What happens between frames: the next sample of a Signal without frames, and when lanes may turn by themselves. */
  private readonly events = new EventQueue<Lane | TimedSamples>();
  private yes = 0; private unknown = 0; private dirty: Lane[] = [];

  constructor(node: ConditionNode, combinations: readonly ConditionCombination[], private readonly log: ConditionLog) {
    const plan = momentPlan(node, log.reference, log.end); const receptions = receptionsOf(node, log.names); const made = new Map<Receptions, Source>(); const numbers = new Map<string, number>();
    for (const combination of combinations) {
      const cells = new Map<SignalOperand, Source>();
      const directions = new Set(conditionSignals(node, false).filter((operand) => !combination.ids.has(operand)));
      const lane: Lane = { condition: new MomentCondition(plan, (operand) => cells.get(operand), directions), truth: 0, due: Infinity, stamp: 0 };
      for (const [operand, wanted] of receptions(combination)) {
        let source = made.get(wanted);
        if (!source) {
          let number = numbers.get(wanted.signal.id); if (number === undefined) { number = numbers.size; numbers.set(wanted.signal.id, number); }
          source = { has: false, value: Number.NaN, changedAt: Number.NaN, number, receptions: wanted, lanes: [] }; made.set(wanted, source); if (!wanted.none) this.sources.push(source);
        }
        cells.set(operand, source); if (!source.lanes.includes(lane)) source.lanes.push(lane);
      }
      this.lanes.push(lane);
    }
    this.reader = log.reader([...numbers.keys()]); this.keyOf = receivedKeys(log.names);
    const refs = new Map<string, ReceivedFrames>(); const rows: Uint32Array[] = [];
    for (const source of this.sources) {
      const { signal } = source.receptions; const { frameRef } = signal;
      if (frameRef) { const key = frameKeyOf(frameRef); const list = this.byFrame.get(key); if (list) list.push(source); else this.byFrame.set(key, [source]); refs.set(key, frameRef); continue; }
      const series = log.series(signal.id); if (!series) continue;
      const received = seriesOrdinals(series, log.count); if (received.length) { rows.push(received); this.byRow.push(source); }
      if (received.length < series.length) new TimedSamples(source, series).queue(this.events);
    }
    this.ordinals = mergedOrdinals([...[...refs.values()].map((ref) => log.ordinals(ref)), ...rows], log.count);
    this.now = log.start; this.unknown = this.lanes.length;
    for (const lane of this.lanes) this.judge(lane);
  }

  /** Receives frames up to `ordinal` until `deadline` (as `performance.now()` counts); true once that is done. */
  prepare(ordinal: number, deadline: number): boolean {
    for (let read = 0; this.next < this.ordinals.length && this.ordinals[this.next] <= ordinal;) { this.receive(this.ordinals[this.next++]); if (++read % 256 === 0 && performance.now() >= deadline) return false; }
    return true;
  }

  /** At row `ordinal` (everything up to and including that frame is received), at `time`. */
  at(ordinal: number, time: number): Truth {
    while (this.next < this.ordinals.length && this.ordinals[this.next] <= ordinal) this.receive(this.ordinals[this.next++]);
    this.until(time);
    return this.yes ? 1 : this.unknown || !this.lanes.length ? 0 : -1;
  }

  private receive(ordinal: number): void {
    const frame = this.log.frame(ordinal); if (!frame) return;
    this.until(frame.timestamp);
    const stream = this.streams.of(frame);
    const sources = this.subscribed[stream] ??= [...(this.byFrame.get(this.keyOf(frame)) ?? []), ...this.byRow].filter((source) => source.receptions.accepts(frame));
    for (const source of sources) { const value = this.reader.readFrame(source.number, ordinal); if (value) this.set(source, value.number!, value.text); }
    this.settle();
  }

  private set(source: Source, value: number, label: string | undefined): void {
    if (source.has && value !== source.value) source.changedAt = this.now;
    source.has = true; source.value = value; source.label = label;
    for (const lane of source.lanes) this.touch(lane);
  }
  private touch(lane: Lane): void { if (lane.stamp !== this.stamp + 1) { lane.stamp = this.stamp + 1; this.dirty.push(lane); } }
  private settle(): void { this.stamp++; if (!this.dirty.length) return; for (const lane of this.dirty) this.judge(lane); this.dirty.length = 0; }

  /** Lets time pass up to and including `time`. */
  private until(time: number): void {
    const { reference } = this.log;
    while (this.events.length && compareTimes(this.events.time, time, reference) <= 0) {
      const at = this.events.time; if (at > this.now) this.now = at;
      while (this.events.length && compareTimes(this.events.time, at, reference) <= 0) {
        const item = this.events.pop();
        if (!(item instanceof TimedSamples)) { if (item.due <= at || compareTimes(item.due, at, reference) <= 0) { item.due = Infinity; this.touch(item); } continue; }
        if (item.usable && item.source.receptions.accepts(undefined)) this.set(item.source, item.value, item.label);
        item.advance(this.events);
      }
      this.settle();
    }
    if (time > this.now) this.now = time;
  }

  private judge(lane: Lane): void {
    const before = lane.truth; const truth = lane.condition.judge(this.now); lane.truth = truth;
    if (before !== truth) { if (before === 1) this.yes--; else if (before === 0) this.unknown--; if (truth === 1) this.yes++; else if (truth === 0) this.unknown++; }
    const due = lane.condition.nextEvent();
    if (due !== lane.due) { lane.due = due; if (due !== Infinity) this.events.push(due, lane); }
  }
}

/** The samples of a Signal measured apart from frames, one after the other. */
class TimedSamples {
  private index = -1;
  constructor(readonly source: Source, private readonly series: ReceivedSeries) {}
  get usable(): boolean { return this.series.usable(this.index); }
  get value(): number { return this.series.value(this.index); }
  get label(): string | undefined { return this.series.label(this.index); }
  queue(events: EventQueue<Lane | TimedSamples>): void { this.advance(events); }
  advance(events: EventQueue<Lane | TimedSamples>): void {
    do this.index++; while (this.index < this.series.length && this.series.frameOrdinal(this.index) >= 0);
    if (this.index < this.series.length) events.push(this.series.time(this.index), this);
  }
}

/** Things by time, the earliest first; of the same time, the one put in first. */
class EventQueue<T> {
  private readonly heap: { readonly time: number; readonly order: number; readonly item: T }[] = []; private order = 0;
  get length(): number { return this.heap.length; }
  get time(): number { return this.heap[0].time; }
  private before(a: number, b: number): boolean { const left = this.heap[a]; const right = this.heap[b]; return left.time < right.time || (left.time === right.time && left.order < right.order); }
  private swap(a: number, b: number): void { const kept = this.heap[a]; this.heap[a] = this.heap[b]; this.heap[b] = kept; }
  push(time: number, item: T): void {
    this.heap.push({ time, order: this.order++, item });
    for (let at = this.heap.length - 1; at > 0;) { const parent = (at - 1) >> 1; if (!this.before(at, parent)) break; this.swap(at, parent); at = parent; }
  }
  pop(): T {
    const first = this.heap[0]; const last = this.heap.pop()!; if (!this.heap.length) return first.item;
    this.heap[0] = last;
    for (let at = 0; ;) { const left = at * 2 + 1; let least = at; if (left < this.heap.length && this.before(left, least)) least = left; if (left + 1 < this.heap.length && this.before(left + 1, least)) least = left + 1; if (least === at) break; this.swap(at, least); at = least; }
    return first.item;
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

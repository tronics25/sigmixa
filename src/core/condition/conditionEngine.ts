import { conditionSignals, isFilter, walkCondition, type CompareOperator, type ConditionNode, type ConditionOperand, type SignalOperand } from './conditionExpression';
import { conditionClockComparisons, conditionTimeValues, type ClockComparison } from './conditionTime';
import { compareTimes, timeFromStart, timeTicks, timestampAtOrAfterTicks } from '../time/timeLiteral';
import type { TimeReference } from '../time/timeFormat';

/** One Signal's samples in time order, as the condition reads them. */
export interface ConditionSeries {
  readonly length: number;
  time(index: number): number;
  value(index: number): number;
  /** The state name of a sample (value table), if it has one. */
  label(index: number): string | undefined;
  /** False for a sample that is not a real value (invalid, missing, not finite). */
  usable(index: number): boolean;
}

/** What a RAW Log row offers to the frame fields (`id`, `ch`, `dir`, `dlc`, `data[n]`). */
export interface ConditionFrame {
  readonly canId: number; readonly extended?: boolean; readonly channel: number; readonly direction: 'Rx' | 'Tx'; readonly dlcCode: number; readonly data: Uint8Array; readonly timestamp: number;
}

/**
 * A Signal's value at a time: its last usable sample at or before that time ("held" until the next one, never
 * interpolated). Moving forward reads on from where it was; moving back finds the place again by binary search.
 */
class HeldValue implements HeldCell {
  /** Samples at or before `at` are `[0, cursor)`. */
  private cursor = 0; private at = -Infinity;
  value = Number.NaN; label: string | undefined; has = false;
  /** The time the value last changed to a different value (not the first sample). */
  changedAt = Number.NaN;
  constructor(readonly series: ConditionSeries, private readonly reference: TimeReference | undefined) {}

  nextTime(): number { return this.cursor < this.series.length ? this.series.time(this.cursor) : Infinity; }

  moveTo(time: number): void {
    const series = this.series;
    if (compareTimes(time, this.at, this.reference) < 0 || (series.length - this.cursor > 64 && compareTimes(series.time(this.cursor + 64), time, this.reference) <= 0)) { this.seek(time); return; }
    this.at = time;
    while (this.cursor < series.length && compareTimes(series.time(this.cursor), time, this.reference) <= 0) {
      const index = this.cursor++;
      if (!series.usable(index)) continue;
      const value = series.value(index);
      if (this.has && value !== this.value) this.changedAt = series.time(index);
      this.value = value; this.label = series.label(index); this.has = true;
    }
  }

  private seek(time: number): void {
    const series = this.series; this.at = time;
    let low = 0; let high = series.length;
    while (low < high) { const middle = (low + high) >>> 1; if (compareTimes(series.time(middle), time, this.reference) <= 0) low = middle + 1; else high = middle; }
    this.cursor = low; this.has = false; this.value = Number.NaN; this.label = undefined; this.changedAt = Number.NaN;
    let last = low - 1; while (last >= 0 && !series.usable(last)) last--;
    if (last < 0) return;
    this.value = series.value(last); this.label = series.label(last); this.has = true;
    let before = last - 1; while (before >= 0 && !series.usable(before)) before--;
    if (before >= 0 && series.value(before) !== this.value) this.changedAt = series.time(last);
  }
}

/** What a condition reads somewhere: a number, a text (a state name, a direction), or both; undefined when there is nothing to read. */
export type ConditionValue = { readonly number?: number; readonly text?: string } | undefined;

/**
 * What a condition says: true (1), false (-1), or neither (0) when what it reads is not there. `not` turns the sign,
 * `and` takes the lowest and `or` the highest, so "neither" never becomes true.
 */
export type Truth = 1 | 0 | -1;
export const truthOf = (value: boolean): Truth => value ? 1 : -1;

/** A comparison; neither when a side has nothing to read. */
export function compareTruth(left: ConditionValue, operator: CompareOperator, right: ConditionValue): Truth {
  return left && right ? truthOf(compare(left, operator, right)) : 0;
}

/** Reads an operand: `signal` gives a Signal's value (or a direction name's), `frame` the fields, `seconds` the clock. */
export function operandValue(operand: ConditionOperand, timeValues: ReadonlyMap<ConditionOperand, number>, signal: (operand: SignalOperand) => ConditionValue, frame: ConditionFrame | undefined, seconds: () => number): ConditionValue {
  switch (operand.kind) {
    case 'number': return { number: timeValues.get(operand) ?? operand.value };
    case 'time': { const value = timeValues.get(operand); return value === undefined ? undefined : { number: value }; }
    case 'string': return { text: operand.value };
    case 'signal': return signal(operand);
    case 'field':
      if (operand.field === 'time') return { number: seconds() };
      if (!frame || operand.field === 'tag' || operand.field === 'node') return undefined;
      return operand.field === 'id' ? { number: frame.canId } : operand.field === 'ch' ? { number: frame.channel } : operand.field === 'dlc' ? { number: frame.dlcCode } : { text: frame.direction };
    case 'data': return frame && operand.index < frame.data.length ? { number: frame.data[operand.index] } : undefined;
    case 'mask': {
      const value = operandValue(operand.value, timeValues, signal, frame, seconds)?.number; const mask = operandValue(operand.mask, timeValues, signal, frame, seconds)?.number;
      if (value === undefined || mask === undefined || !Number.isFinite(value) || !Number.isFinite(mask)) return undefined;
      // Bits of whole numbers up to 2^53, without JavaScript's 32-bit `&`.
      return { number: bitAnd(Math.trunc(value), Math.trunc(mask)) };
    }
  }
}

/**
 * The first time after `time` at which a comparison with the running clock turns, everything else staying as it is;
 * Infinity when none does.
 */
export function nextClockChange(time: number, comparisons: readonly ClockComparison[], valueOf: (operand: ConditionOperand) => ConditionValue, reference: TimeReference | undefined): number {
  const now = timeFromStart(time, reference);
  let next = Infinity;
  for (const { other, operator, timeOnLeft } of comparisons) {
    // Between rows, the other operand is held at its last value, provided it does not itself read the clock.
    if (readsClock(other)) continue;
    const value = valueOf(other);
    const boundary = value?.number;
    if (boundary === undefined || !Number.isFinite(boundary) || now > boundary) continue;
    const matchesAt = (seconds: number): boolean => {
      const clock = { number: seconds };
      return timeOnLeft ? compare(clock, operator, value) : compare(value, operator, clock);
    };
    let ticks = timeTicks(boundary, undefined);
    let candidate = timestampAtOrAfterTicks(ticks, reference);
    let at = timeFromStart(candidate, reference);
    if (at < boundary) {
      candidate = timestampAtOrAfterTicks(ticks + 1, reference);
      at = timeFromStart(candidate, reference);
    }
    if (compareTimes(candidate, time, reference) > 0 && matchesAt(at) !== matchesAt(now)) {
      next = Math.min(next, candidate);
    } else if (at === boundary) {
      // Inclusive comparisons and equality can turn at the first representable instant past the boundary.
      ticks = timeTicks(candidate, reference) + 1;
      const after = timestampAtOrAfterTicks(ticks, reference);
      if (compareTimes(after, time, reference) > 0 && matchesAt(timeFromStart(after, reference)) !== matchesAt(now)) next = Math.min(next, after);
    }
  }
  return next;
}

/** A `for` that is running: since when, and from when on it holds. */
export interface RunningHold { readonly since: number; readonly deadline: number }
export function startHold(time: number, seconds: number, reference: TimeReference | undefined): RunningHold {
  return { since: time, deadline: timestampAtOrAfterTicks(timeTicks(time, reference) + timeTicks(seconds, undefined), reference) };
}

/** A Signal's value as last received: what a condition at a point in time reads. */
export interface HeldCell {
  readonly has: boolean; readonly value: number; readonly label?: string;
  /** When it last changed (Visualize); or, for rows, whether the value received last was another than the one before. */
  readonly changedAt?: number; readonly changed?: boolean;
}

/** What conditions at a point in time share, however many combinations of frames they are read with. */
export interface MomentPlan {
  readonly node: ConditionNode; readonly reference: TimeReference | undefined;
  /** The values compared with `time`, in seconds from the start, each read by how it is written (`conditionTimeValues`). */
  readonly timeValues: ReadonlyMap<ConditionOperand, number>;
  readonly clock: readonly ClockComparison[];
  /** The parts that only choose whose values are read (see `momentSources`): nothing is left to judge of them. */
  readonly filters: ReadonlySet<ConditionNode>;
}
export function momentPlan(node: ConditionNode, reference?: TimeReference, end?: number): MomentPlan {
  const filters = new Set<ConditionNode>(); walkCondition(node, (item) => { if (isFilter(item)) filters.add(item); });
  return { node, reference, timeValues: conditionTimeValues(node, reference, end), clock: conditionClockComparisons(node), filters };
}

/**
 * A condition at a point in time, over the values last received. Call `evaluate` in time order (a time may repeat): it
 * keeps what `for` needs between calls.
 */
export class MomentCondition {
  private readonly holds = new Map<ConditionNode, RunningHold>(); private readonly lasted = new Set<ConditionNode>();
  private time = -Infinity; private changing = false; private frame?: ConditionFrame;
  /** When the condition became true: the start of a `for` that holds, else the last evaluated time. */
  since = Number.NaN;

  /**
   * `cells`: per Signal operand its value; one without a cell never has a value. `rows`: what rows say of the parts that
   * only they can tell (undefined: of none); then `changes` holds from the value that changed to the next one.
   */
  constructor(private readonly plan: MomentPlan, private readonly cells: (operand: SignalOperand) => HeldCell | undefined, private readonly names: ReadonlySet<SignalOperand> = NO_OPERANDS, private readonly rows?: (node: ConditionNode) => Truth | undefined) {}

  /** Whether a `for` of it has lasted long enough, as last judged. */
  met(node: ConditionNode): boolean { return this.lasted.has(node); }

  /** The next time the answer may change by itself: the clock passes a written time, a `for` is met, or a change is over. */
  nextEvent(): number {
    const { reference, clock } = this.plan;
    let next = clock.length && this.time > -Infinity ? nextClockChange(this.time, clock, (operand) => this.value(operand, this.frame), reference) : Infinity;
    for (const { deadline } of this.holds.values()) if (compareTimes(deadline, this.time, reference) > 0) next = Math.min(next, deadline);
    return this.changing ? Math.min(next, timestampAtOrAfterTicks(timeTicks(this.time, reference) + 1, reference)) : next;
  }

  judge(time: number, frame?: ConditionFrame): Truth {
    if (compareTimes(time, this.time, this.plan.reference) < 0) this.holds.clear();
    this.time = time; this.frame = frame; this.since = time; this.changing = false;
    const { node } = this.plan; const result = this.test(node, frame);
    if (node.kind === 'hold' && result === 1) this.since = this.holds.get(node)?.since ?? time;
    return result;
  }

  private test(node: ConditionNode, frame?: ConditionFrame): Truth {
    if (this.rows) { const told = this.rows(node); if (told !== undefined) return told; } else if (!frame && this.plan.filters.has(node)) return 1;
    switch (node.kind) {
      // Every part is evaluated each time (not short-circuited), so each `for` sees every time.
      case 'and': { let all: Truth = 1; for (const item of node.items) { const one = this.test(item, frame); if (one < all) all = one; } return all; }
      case 'or': { let any: Truth = -1; for (const item of node.items) { const one = this.test(item, frame); if (one > any) any = one; } return any; }
      case 'not': return -this.test(node.item, frame) as Truth;
      case 'compare': return compareTruth(this.value(node.left, frame), node.operator, this.value(node.right, frame));
      case 'changes': {
        const held = this.cells(node.signal); if (!held?.has) return 0;
        if (held.changedAt === undefined) return truthOf(held.changed === true);
        if (compareTimes(held.changedAt, this.time, this.plan.reference) !== 0) return -1;
        this.changing = true; return 1;
      }
      case 'hold': {
        const inner = this.test(node.item, frame); this.lasted.delete(node);
        // A row that does not tell ends no `for`.
        if (inner !== 1) { if (inner === -1) this.holds.delete(node); return inner; }
        let hold = this.holds.get(node);
        if (!hold) { hold = startHold(this.time, node.seconds, this.plan.reference); this.holds.set(node, hold); }
        if (compareTimes(this.time, hold.deadline, this.plan.reference) < 0) return -1;
        this.lasted.add(node); return 1;
      }
      // Parts of rows, which a point in time has not (`momentProblem`).
      case 'present': case 'frames': case 'text': case 'state': return 0;
    }
  }

  private value(operand: ConditionOperand, frame: ConditionFrame | undefined): ConditionValue { return operandValue(operand, this.plan.timeValues, this.signalValue, frame, this.seconds); }
  // Made once: they are asked at every evaluation.
  private readonly signalValue = (signal: SignalOperand): ConditionValue => {
    if (this.names.has(signal)) return { text: signal.name }; // Rx / Tx beside `dir`
    const held = this.cells(signal); return held?.has ? { number: held.value, text: held.label } : undefined;
  };
  private readonly seconds = (): number => timeFromStart(this.time, this.plan.reference);
}
const NO_OPERANDS: ReadonlySet<SignalOperand> = new Set();

/** A condition at a series of times over Signals' samples, as Visualize's search reads it. */
export class ConditionRunner {
  private readonly held: readonly HeldValue[];
  private readonly condition: MomentCondition;
  private clockFrom = Infinity;
  /** The log's clock: `time` is seconds from its measurement start, at the log's time resolution (`timeFromStart`). */
  readonly timeReference: TimeReference | undefined;

  /**
   * `series`: the samples each operand reads. `timeReference`: the log's clock, by which `time` and the times compared
   * with it are read (none: the log's seconds); `timeEnd`: the log's last timestamp, by which a time of day past
   * midnight is read (see `timestampOfTimeLiteral`).
   */
  constructor(node: ConditionNode, signalIds: ReadonlyMap<SignalOperand, string>, series: (signalId: string, operand: SignalOperand) => ConditionSeries | undefined, options: { readonly timeReference?: TimeReference; readonly timeEnd?: number } = {}) {
    this.timeReference = options.timeReference;
    const cells = new Map<SignalOperand, HeldValue>(); const names = new Set<SignalOperand>(); const made = new Map<ConditionSeries, HeldValue>();
    for (const operand of conditionSignals(node, false)) {
      const id = signalIds.get(operand); if (id === undefined) { names.add(operand); continue; }
      const found = series(id, operand); if (!found) continue;
      let held = made.get(found); if (!held) { held = new HeldValue(found, this.timeReference); made.set(found, held); }
      cells.set(operand, held);
    }
    this.held = [...made.values()];
    this.condition = new MomentCondition(momentPlan(node, options.timeReference, options.timeEnd), (operand) => cells.get(operand), names);
  }

  get since(): number { return this.condition.since; }
  /** Evaluate from `time` on, also before the first sample: a condition may read only the clock. */
  scheduleClockFrom(time: number): void { this.clockFrom = time; }
  /** The next sample, clock transition or `for` deadline, whichever comes first. Infinity when none remains. */
  nextTime(): number { let next = Math.min(this.clockFrom, this.condition.nextEvent()); for (const value of this.held) next = Math.min(next, value.nextTime()); return next; }
  evaluate(time: number, frame?: ConditionFrame): boolean {
    if (time >= this.clockFrom) this.clockFrom = Infinity;
    for (const value of this.held) value.moveTo(time);
    return this.condition.judge(time, frame) === 1;
  }
}

function readsClock(operand: ConditionOperand): boolean {
  return operand.kind === 'field' && operand.field === 'time'
    || operand.kind === 'mask' && (readsClock(operand.value) || readsClock(operand.mask));
}

function bitAnd(a: number, b: number): number {
  if (a < 0 || b < 0) return a & b;
  const split = 2 ** 32;
  return (Math.floor(a / split) & Math.floor(b / split)) * split + (((a % split) & (b % split)) >>> 0);
}

export function compare(left: ConditionValue, operator: CompareOperator, right: ConditionValue): boolean {
  if (!left || !right) return false;
  // A state name is compared as text (`[Gear] == "D"`); a value with no name never equals a name.
  if (left.text !== undefined && right.number === undefined || right.text !== undefined && left.number === undefined) {
    const a = left.text; const b = right.text; if (a === undefined || b === undefined) return false;
    const equal = a.toLowerCase() === b.toLowerCase();
    return operator === '==' ? equal : operator === '!=' ? !equal : false;
  }
  const a = left.number; const b = right.number;
  if (a === undefined || b === undefined || Number.isNaN(a) || Number.isNaN(b)) return false;
  switch (operator) {
    case '>': return a > b; case '>=': return a >= b; case '<': return a < b; case '<=': return a <= b;
    case '==': return a === b; case '!=': return a !== b;
  }
}

export interface ConditionInterval { readonly start: number; readonly end: number }
export interface IntervalSearch {
  readonly start: ConditionRunner;
  /** Absent: an interval lasts while the start condition holds. */
  readonly end?: ConditionRunner;
  /** Seconds the end may come after the start; absent: any time. */
  readonly within?: number;
  /** Seconds added before and after each interval. */
  readonly margin: number;
  /** Only intervals starting inside it are found (an opened Clip's range); margins stay inside it too. */
  readonly range?: { readonly start: number; readonly end: number };
  /** The log's first and last time (its frames and measured values): margins stop there, and nothing after it is found. */
  readonly bounds?: { readonly start: number; readonly end: number };
  readonly limit: number;
}
export interface IntervalResult { readonly intervals: ConditionInterval[]; readonly truncated: boolean }

/** Times evaluated between yields. */
export const CONDITION_STEP = 50_000;

/**
 * Finds the intervals of Visualize's condition search, in steps (yields every CONDITION_STEP times). The start counts
 * when its condition turns true (from false; at the first sample, from "no value yet"); the end is the first time after
 * that its condition turns true. Evaluation includes samples, clock transitions and duration deadlines.
 */
export function* findIntervals(search: IntervalSearch, startsBy = Infinity): Generator<void, IntervalResult> {
  const intervals: ConditionInterval[] = []; let truncated = false;
  const { start, end, within, range } = search;
  const reference = start.timeReference;
  const withinTicks = within === undefined ? Infinity : timeTicks(within, undefined);
  const first = search.bounds?.start ?? Math.min(start.nextTime(), end?.nextTime() ?? Infinity);
  if (Number.isFinite(first)) {
    start.scheduleClockFrom(first);
    end?.scheduleClockFrom(first);
  }
  let startWas = false; let endWas = false; let open = Number.NaN; let lastTime = Number.NaN;
  const pending: number[] = []; let head = 0;
  const lower = search.range?.start ?? search.bounds?.start ?? -Infinity; const upper = search.range?.end ?? search.bounds?.end ?? Infinity;
  const push = (from: number, to: number): boolean => {
    if (intervals.length >= search.limit) { truncated = true; return false; }
    const first = Math.min(upper, Math.max(lower, from - search.margin));
    if (first > startsBy) { truncated = true; return false; }
    const last = Math.max(first, Math.min(upper, to + search.margin));
    intervals.push({ start: first, end: last }); return true;
  };
  let steps = 0;
  for (;;) {
    const time = Math.min(start.nextTime(), end?.nextTime() ?? Infinity);
    // Nothing after the end of the range or of the log is looked at: a `for` met only then never holds.
    if (!Number.isFinite(time) || compareTimes(time, upper, reference) > 0) break;
    const inRange = !range || compareTimes(time, range.start, reference) >= 0;
    const endNow = end ? end.evaluate(time) : false;
    const startNow = start.evaluate(time);
    if (end) {
      if (endNow && !endWas && inRange) {
        while (head < pending.length && timeTicks(time, reference) - timeTicks(pending[head], reference) > withinTicks) head++;
        if (head < pending.length) { if (!push(pending[head], time)) break; pending.length = 0; head = 0; }
      }
      if (startNow && !startWas && inRange) pending.push(start.since);
      if (within !== undefined) while (head < pending.length && timeTicks(time, reference) - timeTicks(pending[head], reference) > withinTicks) head++;
      if (head > 1024 && head * 2 > pending.length) { pending.splice(0, head); head = 0; }
    } else {
      if (startNow && !startWas && inRange) open = start.since;
      if (!startNow && startWas && !Number.isNaN(open)) { if (!push(open, time)) break; open = Number.NaN; }
    }
    startWas = startNow; endWas = endNow; lastTime = time;
    if (++steps % CONDITION_STEP === 0) yield;
  }
  // Still holding when the samples end: it lasts to the end of the range (or of the log).
  if (!end && !Number.isNaN(open) && !truncated) push(open, Number.isFinite(upper) ? Math.max(upper, open) : lastTime);
  return { intervals, truncated };
}

/** An interval and the search (by its index) that found it. */
export interface FoundInterval extends ConditionInterval { readonly search: number }

/**
 * The intervals of several searches (a condition read with each combination of frames), by their start: the first
 * `limit` of them all. Each search is read on its own, so a start is never paired with another combination's end.
 */
export function* findIntervalsOfEach(searches: readonly (() => IntervalSearch)[], limit: number): Generator<void, { readonly intervals: FoundInterval[]; readonly truncated: boolean }> {
  let intervals: FoundInterval[] = []; let truncated = false;
  const keepFirst = () => { intervals.sort((a, b) => a.start - b.start || a.end - b.end || a.search - b.search); if (intervals.length > limit) { intervals = intervals.slice(0, limit); truncated = true; } };
  for (let search = 0; search < searches.length; search++) {
    // With the limit reached, only what starts by the last one kept can still take a place.
    if (intervals.length >= limit) keepFirst();
    const found = yield* findIntervals({ ...searches[search](), limit }, intervals.length >= limit ? intervals[limit - 1].start : Infinity); truncated ||= found.truncated;
    for (const { start, end } of found.intervals) intervals.push({ start, end, search });
    if (searches.length > 1) { if (intervals.length > limit) keepFirst(); yield; }
  }
  if (searches.length > 1) keepFirst();
  return { intervals, truncated };
}

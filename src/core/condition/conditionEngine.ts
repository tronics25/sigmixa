import { conditionSignals, conditionUsesFrameFields, type CompareOperator, type ConditionNode, type ConditionOperand, type SignalOperand } from './conditionExpression';
import { conditionClockComparisons, conditionTimeValues } from './conditionTime';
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
class HeldValue {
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

type Value = { readonly number?: number; readonly text?: string } | undefined;

/**
 * Evaluates one condition at a series of times, in time order (a time may repeat). Keeps what `changes` and `for`
 * need between calls, so call `evaluate` once per time, oldest first.
 */
export class ConditionRunner {
  private readonly held = new Map<string, HeldValue>();
  private readonly holds = new Map<ConditionNode, { readonly since: number; readonly deadline: number }>();
  private lastTime = -Infinity;
  private clockComparisons?: ReturnType<typeof conditionClockComparisons>;
  private nextClockTime = Infinity;
  /** When the condition became true: the start of a `for` that holds, else the last evaluated time. */
  since = Number.NaN;

  /** The log's clock: `time` is seconds from its measurement start, at the log's time resolution (`timeFromStart`). */
  readonly timeReference: TimeReference | undefined;
  private readonly rowHasSignal?: (rowIndex: number, signalId: string) => boolean;
  /** The values compared with `time`, in seconds from the start, each read by how it is written (`conditionTimeValues`). */
  private readonly timeValues: ReadonlyMap<ConditionOperand, number>;

  /**
   * `timeReference`: the log's clock, by which `time` and the times compared with it are read (none: the log's seconds);
   * `timeEnd`: the log's last timestamp, by which a time of day past midnight is read (see `timestampOfTimeLiteral`).
   */
  constructor(private readonly node: ConditionNode, private readonly signalIds: ReadonlyMap<SignalOperand, string>, series: (signalId: string) => ConditionSeries | undefined, options: {
    readonly timeReference?: TimeReference;
    readonly timeEnd?: number;
    readonly rowHasSignal?: (rowIndex: number, signalId: string) => boolean;
  } = {}) {
    this.rowHasSignal = options.rowHasSignal;
    this.timeReference = options.timeReference;
    this.timeValues = conditionTimeValues(node, options.timeReference, options.timeEnd);
    for (const operand of conditionSignals(node, false)) {
      const id = signalIds.get(operand);
      if (id === undefined || this.held.has(id)) continue;
      const found = series(id);
      if (found) this.held.set(id, new HeldValue(found, this.timeReference));
    }
  }

  /**
   * Also evaluate clock transitions between rows. RAW needs this for holds, and cannot read frame fields until its
   * first frame. Table and Visualize pass no frame and start at the log's start.
   */
  scheduleClockFrom(time: number, firstFrame?: ConditionFrame): boolean {
    if (firstFrame && !hasHold(this.node)) return false;
    this.clockComparisons = conditionClockComparisons(this.node);
    if (!this.clockComparisons.length) return false;
    this.nextClockTime = firstFrame && conditionUsesFrameFields(this.node, false) ? firstFrame.timestamp : time;
    return true;
  }

  /**
   * The next sample, clock transition or `for` deadline, whichever comes first. Infinity when none remains.
   */
  nextTime(): number {
    let next = this.nextClockTime; for (const value of this.held.values()) next = Math.min(next, value.nextTime());
    for (const { deadline } of this.holds.values()) if (compareTimes(deadline, this.lastTime, this.timeReference) > 0) next = Math.min(next, deadline);
    return next;
  }

  evaluate(time: number, frame?: ConditionFrame, rowIndex?: number): boolean {
    if (compareTimes(time, this.lastTime, this.timeReference) < 0) this.holds.clear();
    this.lastTime = time;
    for (const value of this.held.values()) value.moveTo(time);
    this.since = time;
    const result = this.test(this.node, time, frame, rowIndex);
    if (this.clockComparisons?.length) this.nextClockTime = this.clockChangeAfter(time, this.clockComparisons, frame);
    if (this.node.kind === 'hold' && result) this.since = this.holds.get(this.node)?.since ?? time;
    return result;
  }

  /**
   * Evaluates every time before `time` at which the condition may change (each sample of the Signals it reads, and the
   * moment a holding `for` is met), so a row asked for afterwards at `time` sees what happened between rows: a `for`
   * that stopped holding in between starts again.
   */
  advanceBefore(time: number, previousFrame?: ConditionFrame, previousRowIndex?: number): void {
    for (let next = this.nextTime(); compareTimes(next, time, this.timeReference) < 0; next = this.nextTime()) this.evaluate(next, previousFrame, previousRowIndex);
  }

  private clockChangeAfter(time: number, comparisons: ReturnType<typeof conditionClockComparisons>, frame?: ConditionFrame): number {
    const reference = this.timeReference;
    const now = timeFromStart(time, reference);
    let next = Infinity;
    for (const { other, operator, timeOnLeft } of comparisons) {
      // Between rows, the other operand is held at its last value, provided it does not itself read the clock.
      if (readsClock(other)) continue;
      const value = this.value(other, frame);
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

  /** True when the frame carries a sample of a Signal the condition reads (its value is taken from that frame). */
  readsSignal(signalId: string): boolean { return this.held.has(signalId); }

  private test(node: ConditionNode, time: number, frame?: ConditionFrame, rowIndex?: number): boolean {
    switch (node.kind) {
      case 'and': { let all = true; for (const item of node.items) if (!this.test(item, time, frame, rowIndex)) all = false; return all; }
      case 'or': { let any = false; for (const item of node.items) if (this.test(item, time, frame, rowIndex)) any = true; return any; }
      case 'not': return !this.test(node.item, time, frame, rowIndex);
      case 'present': {
        const id = this.signalIds.get(node.signal);
        return id !== undefined && rowIndex !== undefined && this.rowHasSignal?.(rowIndex, id) === true;
      }
      case 'changes': { const held = this.heldOf(node.signal); return Boolean(held && compareTimes(held.changedAt, time, this.timeReference) === 0); }
      case 'hold': {
        // Every part is evaluated each time (not short-circuited), so each `for` sees every time.
        const inner = this.test(node.item, time, frame, rowIndex);
        if (!inner) { this.holds.delete(node); return false; }
        let hold = this.holds.get(node);
        if (!hold) {
          const ticks = timeTicks(time, this.timeReference) + timeTicks(node.seconds, undefined);
          hold = { since: time, deadline: timestampAtOrAfterTicks(ticks, this.timeReference) };
          this.holds.set(node, hold);
        }
        return compareTimes(time, hold.deadline, this.timeReference) >= 0;
      }
      case 'compare': return compare(this.value(node.left, frame), node.operator, this.value(node.right, frame));
    }
  }

  private heldOf(operand: SignalOperand): HeldValue | undefined { const id = this.signalIds.get(operand); return id === undefined ? undefined : this.held.get(id); }

  private value(operand: ConditionOperand, frame?: ConditionFrame): Value {
    switch (operand.kind) {
      case 'number': return { number: this.timeValues.get(operand) ?? operand.value };
      case 'time': { const value = this.timeValues.get(operand); return value === undefined ? undefined : { number: value }; }
      case 'string': return { text: operand.value };
      case 'signal': {
        const id = this.signalIds.get(operand);
        if (id === undefined) return { text: operand.name }; // Rx / Tx beside `dir`
        const held = this.held.get(id); if (!held?.has) return undefined;
        return { number: held.value, text: held.label };
      }
      case 'field':
        if (operand.field === 'time') return { number: timeFromStart(this.lastTime, this.timeReference) };
        if (!frame) return undefined;
        return operand.field === 'id' ? { number: frame.canId } : operand.field === 'ch' ? { number: frame.channel } : operand.field === 'dlc' ? { number: frame.dlcCode } : { text: frame.direction };
      case 'data': return frame && operand.index < frame.data.length ? { number: frame.data[operand.index] } : undefined;
      case 'mask': {
        const value = this.value(operand.value, frame)?.number; const mask = this.value(operand.mask, frame)?.number;
        if (value === undefined || mask === undefined || !Number.isFinite(value) || !Number.isFinite(mask)) return undefined;
        // Bits of whole numbers up to 2^53, without JavaScript's 32-bit `&`.
        return { number: bitAnd(Math.trunc(value), Math.trunc(mask)) };
      }
    }
  }
}

function hasHold(node: ConditionNode): boolean {
  if (node.kind === 'hold') return true;
  if ('items' in node) return node.items.some(hasHold);
  return node.kind === 'not' && hasHold(node.item);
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

export function compare(left: Value, operator: CompareOperator, right: Value): boolean {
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
export function* findIntervals(search: IntervalSearch): Generator<void, IntervalResult> {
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
export function* findIntervalsOfEach(searches: readonly IntervalSearch[], limit: number): Generator<void, { readonly intervals: FoundInterval[]; readonly truncated: boolean }> {
  let intervals: FoundInterval[] = []; let truncated = false;
  const keepFirst = () => { intervals.sort((a, b) => a.start - b.start || a.end - b.end || a.search - b.search); if (intervals.length > limit) { intervals = intervals.slice(0, limit); truncated = true; } };
  for (let search = 0; search < searches.length; search++) {
    const found = yield* findIntervals({ ...searches[search], limit }); truncated ||= found.truncated;
    for (const { start, end } of found.intervals) intervals.push({ start, end, search });
    if (searches.length > 1) { if (intervals.length > limit) keepFirst(); yield; }
  }
  if (searches.length > 1) keepFirst();
  return { intervals, truncated };
}

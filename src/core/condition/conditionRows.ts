import { conditionCombinations, tooManyCombinations } from './conditionCombinations';
import { compareTruth, nextClockChange, operandValue, startHold, truthOf, type ConditionFrame, type ConditionValue, type RunningHold, type Truth } from './conditionEngine';
import { ANY, asksReception, constant, fitsReception, FrameFacts, NEITHER, possible, type Possible } from './conditionFilter';
import { compareOperands, conditionParts, conditionSignals, frameKeyOf, resolveConditionSignals, signalFrameKey, walkCondition, type ConditionError, type ConditionNode, type ConditionSignalName, type ResolvedCondition, type SignalOperand } from './conditionExpression';
import { mergedOrdinals, MomentSide, seriesOrdinals, StreamNumbers, type ConditionLog } from './conditionMoment';
import { conditionClockComparisons, conditionTimeValues, type ClockComparison } from './conditionTime';
import { compareTimes, timeFromStart } from '../time/timeLiteral';

/** One row reads a condition with at most this many choices of its own Signals (`[Wheel*]` stands for one at a time). */
export const ROW_CHOICE_LIMIT = 10_000;

export interface ConditionRowOptions {
  /** Whether a row carries a Signal, for the Signal written alone (the Table: only one it shows). */
  readonly carries: (row: number, signal: number) => boolean;
  /** The values of a row; Signals by their place in `signalIds`. */
  readonly read: (row: number, signal: number) => ConditionValue;
  /** Keywords and state words, which the RAW Log alone has. */
  readonly special?: (node: Extract<ConditionNode, { kind: 'text' | 'state' }>, row: number, frame: ConditionFrame) => boolean;
  /** The last frame received at a row. */
  readonly ordinalOf: (row: number, time: number) => number;
}

/** What rows of one frame (or one group of measured values) read a condition with. */
interface Plan {
  readonly keys: readonly string[]; readonly constants: ReadonlyMap<ConditionNode, Truth>;
  /** Per choice of Signals: the number of the one each operand stands for. */
  readonly bindings: readonly ReadonlyMap<SignalOperand, number>[];
  readonly possible: Possible; readonly changing: readonly number[]; readonly read: readonly number[];
}
/** What is kept of the rows of one frame, channel and direction. */
interface Stream {
  readonly plan: Plan; readonly holds: readonly Map<ConditionNode, RunningHold>[];
  readonly previous: Map<number, number>; readonly changes: Map<number, Truth>;
  readonly values: Map<number, ConditionValue>; frame?: ConditionFrame; row: number; time: number;
}

/**
 * A condition judged row by row: a Signal has a value only in the rows that carry it, and what reads another one is
 * neither true nor false there. `changes` and `for` follow the rows of the same frame, channel and direction. Rows are
 * asked for in the order they were received.
 */
export class RowCondition {
  /** The Signals it reads, in the order `read` and `carries` number them. */
  readonly signalIds: readonly string[];
  private readonly signals: readonly ConditionSignalName[]; private readonly numbers: ReadonlyMap<string, number>;
  private readonly facts: FrameFacts; private readonly timeValues: ReturnType<typeof conditionTimeValues>;
  private readonly operands: readonly SignalOperand[]; private readonly stateful: boolean;
  /** Set when a `for` may start or be met between rows: it reads the clock, or holds another `for`. */
  private readonly between: readonly ClockComparison[] | undefined;
  private readonly sides = new Map<ConditionNode, MomentSide>();
  private readonly plans = new Map<string, Plan>(); private readonly numbersOfStreams = new StreamNumbers();
  private readonly streams: Stream[] = []; private readonly groups = new Map<string, Stream>();
  // Where it is.
  private row = 0; private time = 0; private frame?: ConditionFrame; private stream!: Stream; private choice = 0; private held = false;

  private constructor(private readonly node: ConditionNode, private readonly resolved: ResolvedCondition, private readonly log: ConditionLog) {
    this.facts = new FrameFacts(node, resolved, log.names); this.timeValues = conditionTimeValues(node, log.reference, log.end);
    const signals = new Map<string, ConditionSignalName>(); const own = rowOperands(node);
    for (const operand of own) for (const signal of resolved.signals.get(operand) ?? []) signals.set(signal.id, signal);
    this.signals = [...signals.values()]; this.signalIds = [...signals.keys()]; this.numbers = new Map(this.signalIds.map((id, index) => [id, index]));
    this.operands = own; const holds: ConditionNode[] = []; let stateful = false;
    walkRow(node, (item) => { if (item.kind === 'hold') holds.push(item); if (item.kind === 'hold' || item.kind === 'changes') stateful = true; });
    this.stateful = stateful;
    const clock = holds.flatMap((hold) => conditionClockComparisons(hold)); const nested = holds.some((hold) => conditionParts(hold).some((item) => { let found = false; walkCondition(item, (part) => { found ||= part.kind === 'hold'; }); return found; }));
    this.between = clock.length || nested ? clock : undefined;
  }

  /** A checked condition over a log; undefined when it cannot be read there. */
  static of(node: ConditionNode, log: ConditionLog): RowCondition | undefined {
    const resolved = resolveConditionSignals(node, log.names); if ('error' in resolved) return undefined;
    const made = new RowCondition(node, resolved, log); if (made.choiceError()) return undefined;
    let valid = true;
    walkCondition(node, (item) => {
      if (item.kind !== 'while') return;
      const combined = conditionCombinations([item.right], log.names); if ('error' in combined) { valid = false; return; }
      made.sides.set(item, new MomentSide(item.right, combined.combinations, log));
    });
    return valid ? made : undefined;
  }

  /** Why its names stand for too many Signals of one frame; undefined when they do not. */
  private choiceError(): ConditionError | undefined { return rowChoiceError(this.node, this.resolved); }

  private options!: ConditionRowOptions;
  use(options: ConditionRowOptions): this { this.options = options; return this; }

  /** The frames whose rows it can match, ascending; undefined when that is every one. */
  candidates(): Uint32Array | undefined {
    const refs = this.log.canRefs; const lists: Uint32Array[] = []; let every = true; const received = new Map<string, Uint32Array>();
    for (const signal of this.signals) if (!signal.frameRef) { const series = this.log.series(signal.id); const list = series && seriesOrdinals(series, this.log.count); if (list?.length) received.set(signal.id, list); }
    const matching = refs.filter((ref) => {
      const key = frameKeyOf(ref); if (this.possibleOf(ref, key, this.planSignals(key, undefined).filter((signal) => signal.frameRef)).yes) return true;
      if (received.size && this.possibleOf(ref, key, this.planSignals(key, undefined)).yes) { if (this.stateful) return true; every = false; for (const list of received.values()) lists.push(list); return false; }
      every = false; return false;
    });
    if (every) return undefined;
    return mergedOrdinals([...matching.map((ref) => this.log.ordinals(ref)), ...new Set(lists)], this.log.count);
  }

  /** Gets what the next row needs ready until `deadline`; true once it is. */
  prepare(row: number, time: number, deadline: number): boolean {
    if (this.sides.size) { const ordinal = this.options.ordinalOf(row, time); for (const side of this.sides.values()) if (!side.prepare(ordinal, deadline)) return false; }
    return true;
  }

  /** Whether the next row (of a frame, or of the group of measured values `group`) matches. */
  matches(row: number, time: number, frame: ConditionFrame | undefined, group?: string): boolean {
    const stream = frame ? this.streams[this.numbersOfStreams.of(frame)] ??= this.open(this.planOf(this.facts.keyOf(frame), frame, undefined)) : this.streamOf(group);
    const { plan } = stream; if (!plan.possible.yes) return false;
    this.stream = stream;
    if (this.between) this.advance(stream, time);
    this.row = row; this.time = time; this.frame = frame; this.held = false;
    for (const signal of plan.changing) {
      const value = this.options.read(row, signal)?.number; const before = stream.previous.get(signal);
      stream.changes.set(signal, value === undefined ? 0 : truthOf(before !== undefined && before !== value));
      if (value !== undefined) stream.previous.set(signal, value);
    }
    let matched = false;
    for (this.choice = 0; this.choice < plan.bindings.length; this.choice++) if (this.test(this.node) === 1) { matched = true; if (!this.stateful) break; }
    if (this.between) { for (const signal of plan.read) { const value = this.options.read(row, signal); if (value) stream.values.set(signal, value); } stream.frame = frame; stream.row = row; }
    stream.time = time;
    return matched;
  }

  private streamOf(group = ''): Stream { let stream = this.groups.get(group); if (!stream) { stream = this.open(this.planOf(`group:${group}`, undefined, group)); this.groups.set(group, stream); } return stream; }
  private open(plan: Plan): Stream { return { plan, holds: plan.bindings.map(() => new Map()), previous: new Map(), changes: new Map(), values: new Map(), row: -1, time: Number.NaN }; }

  /** Lets time pass between two rows of a stream, their values staying as last received. */
  private advance(stream: Stream, time: number): void {
    const { reference, start } = this.log; this.held = true; this.frame = stream.frame; this.row = stream.row;
    const judge = (at: number) => { this.time = at; stream.time = at; for (this.choice = 0; this.choice < stream.plan.bindings.length; this.choice++) this.test(this.node); };
    if (Number.isNaN(stream.time)) { if (compareTimes(start, time, reference) >= 0) return; judge(start); }
    for (;;) {
      let next = Infinity;
      for (this.choice = 0; this.choice < stream.plan.bindings.length; this.choice++) {
        if (this.between!.length) { this.time = stream.time; next = Math.min(next, nextClockChange(stream.time, this.between!, (operand) => this.value(operand), reference)); }
        for (const { deadline } of stream.holds[this.choice].values()) if (compareTimes(deadline, stream.time, reference) > 0) next = Math.min(next, deadline);
      }
      if (next === Infinity || compareTimes(next, time, reference) >= 0) return;
      judge(next);
    }
  }

  private test(node: ConditionNode): Truth {
    switch (node.kind) {
      // Where `for` or `changes` is used, every part is evaluated for every row, so each sees them all.
      case 'and': { let all: Truth = 1; for (const item of node.items) { const one = this.test(item); if (one < all) { all = one; if (all === -1 && !this.stateful) break; } } return all; }
      case 'or': { let any: Truth = -1; for (const item of node.items) { const one = this.test(item); if (one > any) { any = one; if (any === 1 && !this.stateful) break; } } return any; }
      case 'not': return -this.test(node.item) as Truth;
      case 'while': {
        const left = this.test(node.left); if (left === -1 || this.held) return left;
        return Math.min(left, this.sides.get(node)!.at(this.options.ordinalOf(this.row, this.time), this.time)) as Truth;
      }
      case 'hold': return this.hold(node);
      case 'changes': { const signal = this.stream.plan.bindings[this.choice].get(node.signal); return signal === undefined ? 0 : this.stream.changes.get(signal) ?? 0; }
      case 'compare': {
        const known = this.constant(node); if (known !== undefined) return known;
        return compareTruth(this.value(node.left), node.operator, this.value(node.right));
      }
      case 'present': {
        const known = this.constant(node); if (known !== undefined) return known;
        if (this.row < 0) return 0;
        if (!fitsReception(node.signal, this.frame)) return -1;
        return truthOf(this.stream.plan.keys.some((key) => this.facts.names(node.signal, key))
          || (this.resolved.signals.get(node.signal) ?? []).some((signal) => { const number = this.numbers.get(signal.id); return number !== undefined && this.stream.plan.read.includes(number) && this.options.carries(this.row, number); }));
      }
      case 'frames': return this.constant(node) ?? 1;
      case 'text': case 'state': return !this.frame || !this.options.special ? 0 : truthOf(this.options.special(node, this.row, this.frame));
    }
  }

  /** What is the same for every row of the frame; before its first row nothing of it is known. */
  private constant(node: ConditionNode): Truth | undefined { const known = this.stream.plan.constants.get(node); return known !== undefined && this.row < 0 ? 0 : known; }

  /** Neither at a row that does not carry the Signal, which does not end a `for` either. */
  private hold(node: Extract<ConditionNode, { kind: 'hold' }>): Truth {
    const holds = this.stream.holds[this.choice]; const inner = this.test(node.item); const { reference } = this.log;
    let hold = holds.get(node);
    if (hold && compareTimes(this.time, hold.since, reference) < 0) { holds.delete(node); hold = undefined; }
    if (inner === 0) return 0;
    if (inner === -1) { holds.delete(node); return -1; }
    if (!hold) { hold = startHold(this.time, node.seconds, reference); holds.set(node, hold); }
    return truthOf(compareTimes(this.time, hold.deadline, reference) >= 0);
  }

  private value(operand: Parameters<typeof operandValue>[0]): ConditionValue {
    return operandValue(operand, this.timeValues, this.signalValue, this.frame, this.seconds);
  }
  private readonly signalValue = (operand: SignalOperand): ConditionValue => {
    if (!this.resolved.signals.has(operand)) return { text: operand.name }; // Rx / Tx beside `dir`
    const signal = this.stream.plan.bindings[this.choice].get(operand); if (signal === undefined || !fitsReception(operand, this.frame)) return undefined;
    return this.held ? this.stream.values.get(signal) : this.options.read(this.row, signal);
  };
  private readonly seconds = (): number => timeFromStart(this.time, this.log.reference);

  /** The Signals rows of a frame (`group`: of measured values) may carry; those of a Plugin may come with any frame. */
  private planSignals(key: string, group: string | undefined): readonly ConditionSignalName[] {
    return this.signals.filter((signal) => signal.frameRef ? signalFrameKey(signal) === key : !group || signal.frame === undefined || signal.frame === group);
  }

  private possibleOf(frame: { readonly canId: number; readonly extended?: boolean } | undefined, key: string | undefined, signals: readonly ConditionSignalName[]): Possible {
    const ids = new Set(signals.map((signal) => signal.id)); const carries = (operand: SignalOperand) => (this.resolved.signals.get(operand) ?? []).some((signal) => ids.has(signal.id));
    return possible(this.node, (node) => {
      if (node.kind === 'frames') return constant(1);
      if (node.kind === 'present') return frame && this.facts.names(node.signal, key!) ? asksReception(node.signal) ? ANY : constant(1) : carries(node.signal) || !frame ? ANY : constant(-1);
      if (node.kind === 'changes') return carries(node.signal) ? ANY : NEITHER;
      if (node.kind !== 'compare') return ANY;
      const known = key === undefined ? undefined : this.facts.classTruth(node, key); if (known !== undefined) return constant(known);
      if (compareOperands(node).some((operand) => operand.kind === 'signal' && this.resolved.signals.has(operand) && !carries(operand))) return NEITHER;
      const { left, operator, right } = node; const fixed = [left, right].every((operand) => operand.kind === 'number' || (operand.kind === 'field' && operand.field === 'id'));
      if (frame && fixed) { const read = (operand: typeof left) => ({ number: operand.kind === 'number' ? operand.value : frame.canId }); return constant(compareTruth(read(left), operator, read(right))); }
      return ANY;
    });
  }

  private planOf(key: string, frame: ConditionFrame | undefined, group: string | undefined): Plan {
    const known = this.plans.get(key); if (known) return known;
    const signals = this.planSignals(key, group); const ids = new Set(signals.map((signal) => signal.id)); const constants = new Map<ConditionNode, Truth>(); const changing = new Set<number>();
    const keys = frame ? [key, ...new Set(signals.filter((signal) => !signal.frameRef).map(signalFrameKey))] : [key];
    walkRow(this.node, (node) => {
      if (node.kind === 'frames') constants.set(node, 1);
      else if (node.kind === 'compare' && this.facts.isClass(node)) constants.set(node, frame ? this.facts.classTruth(node, key)! : 0);
      else if (node.kind === 'present' && !asksReception(node.signal)) {
        if (this.facts.names(node.signal, key)) constants.set(node, 1);
        else if (!(this.resolved.signals.get(node.signal) ?? []).some((signal) => ids.has(signal.id)) && !keys.some((item) => this.facts.names(node.signal, item))) constants.set(node, -1);
      }
      else if (node.kind === 'changes') for (const signal of this.resolved.signals.get(node.signal) ?? []) if (ids.has(signal.id)) changing.add(this.numbers.get(signal.id)!);
    });
    const plan: Plan = { keys, constants, bindings: rowChoices(this.operandsWithValues(), this.resolved, (signal) => ids.has(signal.id)).map((choice) => new Map([...choice].map(([operand, signal]) => [operand, this.numbers.get(signal.id)!]))),
      possible: this.possibleOf(frame, frame && key, signals), changing: [...changing], read: signals.map((signal) => this.numbers.get(signal.id)!) };
    this.plans.set(key, plan); return plan;
  }
  private operandsWithValues(): readonly SignalOperand[] { const alone = new Set<SignalOperand>(); walkRow(this.node, (node) => { if (node.kind === 'present') alone.add(node.signal); }); return this.operands.filter((operand) => !alone.has(operand)); }
}

/** Visits what the rows themselves are judged by: not the right side of `while`. */
function walkRow(node: ConditionNode, visit: (node: ConditionNode) => void): void { visit(node); for (const part of node.kind === 'while' ? [node.left] : conditionParts(node)) walkRow(part, visit); }
function rowOperands(node: ConditionNode): SignalOperand[] {
  const result: SignalOperand[] = []; walkRow(node, (item) => { if (item.kind === 'compare' || item.kind === 'changes' || item.kind === 'present') result.push(...conditionSignals(item)); }); return result;
}

/** Each way the names of a condition stand for one Signal each of a frame; a name the frame does not have is left out. */
function rowChoices(operands: readonly SignalOperand[], resolved: ResolvedCondition, has: (signal: ConditionSignalName) => boolean): ReadonlyMap<SignalOperand, ConditionSignalName>[] {
  let choices: Map<SignalOperand, ConditionSignalName>[] = [new Map()];
  for (const { operands: same, signals } of rowNames(operands, resolved)) {
    const own = signals.filter(has); if (!own.length) continue;
    choices = choices.flatMap((choice) => own.map((signal) => { const next = new Map(choice); for (const operand of same) next.set(operand, signal); return next; }));
  }
  return choices;
}
/** Operands that stand for the same Signals are one name. */
function rowNames(operands: readonly SignalOperand[], resolved: ResolvedCondition): Iterable<{ readonly operands: SignalOperand[]; readonly signals: readonly ConditionSignalName[] }> {
  const names = new Map<string, { readonly operands: SignalOperand[]; readonly signals: readonly ConditionSignalName[] }>();
  for (const operand of operands) {
    const signals = resolved.signals.get(operand); if (!signals) continue;
    const key = JSON.stringify(signals.map((signal) => signal.id).sort()); const known = names.get(key); if (known) known.operands.push(operand); else names.set(key, { operands: [operand], signals });
  }
  return names.values();
}

/** Why the names of a row condition stand for too many Signals of one frame; undefined when they do not. */
export function rowChoiceError(node: ConditionNode, resolved: ResolvedCondition): ConditionError | undefined {
  const alone = new Set<SignalOperand>(); walkRow(node, (item) => { if (item.kind === 'present') alone.add(item.signal); });
  const names = [...rowNames(rowOperands(node).filter((operand) => !alone.has(operand)), resolved)]; const totals = new Map<string, number>();
  const counts = names.map(({ signals }) => { const found = new Map<string, number>(); for (const signal of signals) { const key = signalFrameKey(signal); found.set(key, (found.get(key) ?? 0) + 1); } return found; });
  for (const found of counts) for (const [key, count] of found) totals.set(key, (totals.get(key) ?? 1) * count);
  const widest = names.reduce<typeof names[number] | undefined>((a, b) => !a || b.signals.length > a.signals.length ? b : a, undefined);
  return widest && [...totals.values()].some((total) => total > ROW_CHOICE_LIMIT) ? tooManyCombinations(widest.operands[0], ROW_CHOICE_LIMIT) : undefined;
}

/**
 * Which RAW Log rows a condition matches. Rows are decided in order of their ordinals, from the first on, however the
 * screen asks for them, so `changes`, `for` and `while` see every row once and the same row always gives the same answer.
 */
export class ConditionFrameMatcher {
  private readonly found: Uint8Array;
  /** Candidates before `next` are evaluated; every ordinal up to `decidedThrough` is decided. */
  private next = 0; private decidedThrough = -1;
  /** The candidate ordinals, ascending; undefined when every row is one. */
  readonly candidates: ArrayLike<number> | undefined;

  constructor(private readonly condition: RowCondition, readonly count: number, private readonly frameAt: (ordinal: number) => ConditionFrame | undefined) {
    this.found = new Uint8Array((count + 7) >> 3); this.candidates = condition.candidates();
  }

  matches(ordinal: number): boolean {
    if (!(ordinal >= 0 && ordinal < this.count)) return false;
    this.ready(ordinal, Infinity);
    return (this.found[ordinal >> 3] & (1 << (ordinal & 7))) !== 0;
  }

  /** Decides rows up to `ordinal` until `deadline` (as `performance.now()` counts); true once `matches` can tell at once. */
  ready(ordinal: number, deadline: number): boolean {
    if (ordinal <= this.decidedThrough) return true;
    const list = this.candidates; const total = list ? list.length : this.count;
    for (let read = 0; this.next < total;) {
      const candidate = list ? list[this.next] : this.next;
      if (candidate > ordinal) break;
      const frame = this.frameAt(candidate);
      if (frame) {
        if (deadline !== Infinity && !this.condition.prepare(candidate, frame.timestamp, deadline)) return false;
        if (this.condition.matches(candidate, frame.timestamp, frame)) this.found[candidate >> 3] |= 1 << (candidate & 7);
      }
      this.next++;
      if (++read % 256 === 0 && performance.now() >= deadline) return false;
    }
    this.decidedThrough = ordinal; return true;
  }
}

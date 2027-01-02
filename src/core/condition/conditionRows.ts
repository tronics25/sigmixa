import { combineChoices, CONDITION_COMBINATION_LIMIT, namedChoices, type Choice } from './conditionCombinations';
import { compareTruth, momentPlan, operandValue, truthOf, type ConditionFrame, type ConditionValue, type HeldCell, type MomentPlan, type Truth } from './conditionEngine';
import { ANY, asksReception, constant, filterTruth, fitsReception, FrameFacts, NEITHER, possible, type Possible } from './conditionFilter';
import { compareOperands, conditionFrames, conditionParts, conditionSignals, frameKeyOf, isFilterComparison, resolveConditionSignals, signalFrameKey, walkCondition, type ConditionError, type ConditionNode, type ConditionSignalName, type ResolvedCondition, type SignalOperand } from './conditionExpression';
import { LastReceived, mergedOrdinals, RowHold, RowReceptions, seriesOrdinals, StreamNumbers, type ConditionLog, type Receptions } from './conditionMoment';
import { conditionClockComparisons, conditionTimeValues } from './conditionTime';
import { timeFromStart } from '../time/timeLiteral';

/** A row whose Frame has every Signal a condition names reads it with at most this many choices of them (`[Wheel*]` stands for one at a time). */
export const ROW_CHOICE_LIMIT = 10_000;

export interface ConditionRowOptions {
  /** Whether a row carries a Signal, for the Signal written alone (the Table: only one it shows). */
  readonly carries: (row: number, signal: number) => boolean;
  /** The values of a row; Signals by their place in `signalIds`. */
  readonly read: (row: number, signal: number) => ConditionValue;
  /** Keywords and state words, which the RAW Log alone has. */
  readonly special?: (node: Extract<ConditionNode, { kind: 'text' | 'state' }>, row: number, frame: ConditionFrame) => boolean;
  /** What a bus event says of a part without Signals. */
  readonly event?: (node: ConditionNode, row: number) => Truth;
  /** The last frame received at a row. */
  readonly ordinalOf: (row: number, time: number) => number;
}

/** A row: of a frame, of a group of measured values, or a bus event (`event`: its channel and direction). */
export interface ConditionRow { readonly row: number; readonly time: number; readonly frame?: ConditionFrame; readonly group?: string; readonly event?: string }

/**
 * What a condition says at a row: false (-1), neither (0), or true. True at the same time (1) is not enough to show the
 * row: it also has to carry a Signal or be of a Frame that is named there (3). What tells of the row alone (`dlc == 8`,
 * `ch == 1`, a text) names nothing and needs nothing (2).
 */
type Code = -1 | 0 | 1 | 2 | 3;
const both = (a: Code, b: Code): Code => Math.min(a, b) < 1 ? Math.min(a, b) as Code : a === 3 || b === 3 ? 3 : Math.min(a, b) as Code;
const either = (a: Code, b: Code): Code => Math.max(a, b) as Code;
/** What a condition can say at the rows of a Frame, a bit per code. */
const codes = (...list: readonly Code[]): number => list.reduce<number>((bits, code) => bits | 1 << (code + 1), 0);
const SHOWN = codes(2, 3);
const ALL: readonly Code[] = [-1, 0, 1, 2, 3];
const combined = (a: number, b: number, join: (a: Code, b: Code) => Code): number => {
  let bits = 0; for (const one of ALL) if (a & codes(one)) for (const other of ALL) if (b & codes(other)) bits |= codes(join(one, other)); return bits;
};

/** A Signal as the rows of one frame, channel and direction (or group) carry it. */
class OwnValue implements HeldCell { has = false; value = Number.NaN; label: string | undefined; changed = false; row = -1; constructor(readonly number: number) {} }
type Cell = OwnValue | LastReceived;
interface Binding { readonly cells: ReadonlyMap<SignalOperand, Cell>; readonly holds: ReadonlyMap<ConditionNode, RowHold> }
/** The rows of one frame, channel and direction, or of one group of measured values. */
interface Stream {
  readonly number: number; readonly key: string; readonly constants: Map<ConditionNode, Truth>;
  own: readonly OwnValue[]; last: readonly LastReceived[]; holds: readonly RowHold[]; bindings: readonly Binding[];
  /** What the last row said of the parts of a `for` that only it can tell. */
  readonly said: Map<ConditionNode, Truth>; frame?: ConditionFrame;
}
interface HoldNode { readonly node: ConditionNode; readonly plan: MomentPlan; readonly signals: readonly SignalOperand[]; readonly parts: readonly ConditionNode[]; readonly between: boolean }

const ownSignal = (signal: ConditionSignalName, key: string | undefined, group: string | undefined): boolean => !signal.absent
  && (signal.frameRef ? key !== undefined && signalFrameKey(signal) === key : key === undefined && (!group || signal.frame === undefined || signal.frame === group));

/**
 * A condition judged row by row: a Signal has the value the row carries, else the one last received, so `and` joins what
 * holds at the same time. A name several Frames have is read from the row's own Frame where it has it. `changes` and
 * `for` follow the rows of the same frame, channel and direction for its own Signals. Rows are asked for in the order
 * they were received.
 */
export class RowCondition {
  /** The Signals rows carry, in the order `read` and `carries` number them. */
  readonly signalIds: readonly string[];
  private readonly signals: readonly ConditionSignalName[]; private readonly numbers: ReadonlyMap<string, number>;
  private readonly facts: FrameFacts; private readonly timeValues: ReturnType<typeof conditionTimeValues>; private readonly receptions: RowReceptions;
  private readonly holdNodes: readonly HoldNode[]; private readonly sharedHolds = new Map<string, RowHold>(); private readonly lastReceived = new Map<Receptions, LastReceived>();
  private readonly streamNumbers = new StreamNumbers(); private readonly streams: Stream[] = []; private readonly groups = new Map<string, Stream>(); private count = 0;
  private readonly possibleKeys = new Map<string, boolean>();
  // Where it is.
  private row = 0; private time = 0; private ordinal = -1; private frame?: ConditionFrame; private event = false; private stream!: Stream; private binding!: Binding;

  private constructor(private readonly node: ConditionNode, private readonly resolved: ResolvedCondition, private readonly choices: readonly Choice[], private readonly log: ConditionLog) {
    this.facts = new FrameFacts(node, resolved, log.names); this.timeValues = conditionTimeValues(node, log.reference, log.end); this.receptions = new RowReceptions(node, log);
    const signals = new Map<string, ConditionSignalName>(); for (const list of resolved.signals.values()) for (const signal of list) signals.set(signal.id, signal);
    this.signals = [...signals.values()]; this.signalIds = [...signals.keys()]; this.numbers = new Map(this.signalIds.map((id, index) => [id, index]));
    this.holdNodes = outerHolds(node).map((hold) => {
      const parts: ConditionNode[] = []; let nested = false; walkCondition(hold, (item) => { if (!conditionParts(item).length) parts.push(item); nested ||= item !== hold && item.kind === 'hold'; });
      return { node: hold, plan: momentPlan(hold, log.reference, log.end), signals: conditionSignals(hold, false).filter((operand) => resolved.signals.has(operand)), parts, between: nested || conditionClockComparisons(hold).length > 0 };
    });
  }

  /** A checked condition over a log; undefined when it cannot be read there. */
  static of(node: ConditionNode, log: ConditionLog): RowCondition | undefined {
    const resolved = resolveConditionSignals(node, log.names); const choices = namedChoices([node], log.names);
    return 'error' in resolved || 'error' in choices ? undefined : new RowCondition(node, resolved, choices.list, log);
  }

  private options!: ConditionRowOptions;
  use(options: ConditionRowOptions): this { this.options = options; return this; }

  /** The frames whose rows it can match, ascending; undefined when that is every one. */
  candidates(): Uint32Array | undefined {
    const lists: Uint32Array[] = []; let every = true; const received = new Map<string, Uint32Array>();
    for (const signal of this.signals) if (!signal.frameRef) { const series = this.log.series(signal.id); const list = series && seriesOrdinals(series, this.log.count); if (list?.length) received.set(signal.id, list); }
    const matching = this.log.canRefs.filter((ref) => {
      const key = frameKeyOf(ref); if (this.possibleAt(key, false)) return true;
      // Rows a Signal without a Frame (of a Plugin) comes with.
      if (received.size && this.possibleAt(key, true)) { if (this.holdNodes.length) return true; lists.push(...received.values()); }
      every = false; return false;
    });
    if (every) return undefined;
    return mergedOrdinals([...matching.map((ref) => this.log.ordinals(ref)), ...new Set(lists)], this.log.count);
  }
  private possibleAt(key: string, carried: boolean): boolean {
    const name = `${carried}:${key}`; let known = this.possibleKeys.get(name); if (known === undefined) { known = (possibleCodes(this.node, this.resolved, this.facts, key, carried) & SHOWN) !== 0; this.possibleKeys.set(name, known); } return known;
  }

  /** Gets what the next row needs ready until `deadline` (as `performance.now()` counts); true once it is. */
  prepare(at: ConditionRow, deadline: number): boolean {
    const stream = this.streamOf(at); if (!stream) return true;
    const ordinal = this.options.ordinalOf(at.row, at.time); const before = at.frame ? ordinal - 1 : ordinal;
    return stream.last.every((last) => last.to(ordinal, at.time, deadline)) && stream.holds.every((hold) => hold.before(before, at.time, deadline));
  }

  /** Whether the next row matches. */
  matches(at: ConditionRow): boolean {
    const stream = this.streamOf(at); if (!stream) return false;
    const { row, time, frame } = at; const ordinal = this.options.ordinalOf(row, time);
    for (const hold of stream.holds) hold.before(frame ? ordinal - 1 : ordinal, time, Infinity);
    this.stream = stream; this.row = row; this.time = time; this.ordinal = ordinal; this.frame = frame; this.event = at.event !== undefined; stream.frame = frame;
    for (const own of stream.own) {
      const value = this.options.read(row, own.number); if (!value) continue;
      own.changed = own.has && own.value !== value.number; own.has = true; own.value = value.number!; own.label = value.text; own.row = row;
    }
    if (stream.holds.length) {
      for (const { parts } of this.holdNodes) for (const part of parts) if (!stream.constants.has(part) && (part.kind === 'present' || part.kind === 'text' || part.kind === 'state')) stream.said.set(part, Math.min(1, this.test(part, true)) as Truth);
      for (const hold of stream.holds) hold.at(ordinal, time);
    }
    for (const binding of stream.bindings) { this.binding = binding; if (this.test(this.node, true) > 1) return true; }
    return false;
  }

  /** The stream of a row; undefined when none of its rows can match. */
  private streamOf({ row, frame, group = '', event }: ConditionRow): Stream | undefined {
    if (frame) {
      const number = this.streamNumbers.of(frame); const known = this.streams[number]; if (known) return known.bindings.length ? known : undefined;
      const key = this.facts.keyOf(frame); const stream = this.open(key, this.possibleAt(key, true), (signal) => ownSignal(signal, key, undefined), frame, undefined); this.streams[number] = stream; return stream.bindings.length ? stream : undefined;
    }
    const key = event === undefined ? `group:${group}` : `event:${event}`; let stream = this.groups.get(key);
    if (!stream) { stream = this.open(key, true, (signal) => event === undefined && ownSignal(signal, undefined, group), undefined, event === undefined ? undefined : row); this.groups.set(key, stream); }
    return stream;
  }

  private open(key: string, canMatch: boolean, has: (signal: ConditionSignalName) => boolean, frame: ConditionFrame | undefined, event: number | undefined): Stream {
    const stream: Stream = { number: this.count++, key, constants: new Map(), own: [], last: [], holds: [], bindings: [], said: new Map(), frame: undefined };
    if (!canMatch) return stream;
    const { constants } = stream;
    walkCondition(this.node, (node) => {
      if (node.kind === 'frames') constants.set(node, event === undefined ? 1 : -1);
      else if (node.kind === 'compare' && isFilterComparison(node)) constants.set(node, event === undefined ? filterTruth(node, this.facts, frame) : this.options.event!(node, event));
      else if (event !== undefined && (node.kind === 'present' || node.kind === 'state')) constants.set(node, node.kind === 'state' ? this.options.event!(node, event) : 0);
      else if (node.kind === 'present' && this.facts.names(node.signal, key)) constants.set(node, truthOf(fitsReception(node.signal, frame)));
    });
    const owns = (operand: SignalOperand, signal: ConditionSignalName) => has(signal) && this.receptions.of(operand, signal).accepts(frame);
    const made = combineChoices(this.choices, ROW_CHOICE_LIMIT, (choice, signal) => choice.operands.some((operand) => owns(operand, signal)));
    const found = 'error' in made ? [] : made.combinations.length ? made.combinations : [{ ids: new Map<SignalOperand, string>(), signals: [] as readonly ConditionSignalName[] }];
    const own = new Map<string, OwnValue>(); const last = new Set<LastReceived>(); const holds = new Set<RowHold>(); const bindings: Binding[] = [];
    for (const { ids, signals } of found) {
      const byId = new Map(signals.map((signal) => [signal.id, signal])); const cells = new Map<SignalOperand, Cell>();
      for (const [operand, id] of ids) {
        const signal = byId.get(id)!;
        if (owns(operand, signal)) { let cell = own.get(id); if (!cell) { cell = new OwnValue(this.numbers.get(id)!); own.set(id, cell); } cells.set(operand, cell); continue; }
        const receptions = this.receptions.of(operand, signal); let cell = this.lastReceived.get(receptions); if (!cell) { cell = this.receptions.last(receptions); this.lastReceived.set(receptions, cell); }
        last.add(cell); cells.set(operand, cell);
      }
      const ofNodes = new Map<ConditionNode, RowHold>();
      for (const node of this.holdNodes) { const hold = this.holdOf(node, stream, cells); holds.add(hold); walkCondition(node.node, (item) => { if (item.kind === 'hold') ofNodes.set(item, hold); }); }
      bindings.push({ cells, holds: ofNodes });
    }
    stream.own = [...own.values()]; stream.last = [...last]; stream.holds = [...holds]; stream.bindings = bindings; return stream;
  }

  /** The `for` as the rows of a stream read it; one that reads nothing of these rows is the same for others. */
  private holdOf({ node, plan, signals, parts, between }: HoldNode, stream: Stream, cells: ReadonlyMap<SignalOperand, Cell>): RowHold {
    const { constants } = stream; const own = signals.some((operand) => cells.get(operand) instanceof OwnValue); const ofRow = (part: ConditionNode) => !constants.has(part) && (part.kind === 'present' || part.kind === 'text' || part.kind === 'state' || (part.kind === 'compare' && compareOperands(part).some((item) => item.kind === 'data' || (item.kind === 'field' && item.field !== 'time'))));
    const key = JSON.stringify([this.holdNodes.findIndex((item) => item.node === node), own || parts.some(ofRow) ? stream.number : -1, signals.map((operand) => { const cell = cells.get(operand); return cell instanceof LastReceived ? this.receptions.numberOf(cell.receptions) : cell ? -2 - cell.number : -1; }), parts.map((part) => constants.get(part) ?? 9)]);
    const known = this.sharedHolds.get(key); if (known) return known;
    const values = new Map<SignalOperand, HeldCell>(); const sources = new Map<Receptions, LastReceived>();
    for (const operand of signals) {
      const cell = cells.get(operand); if (!cell) continue;
      if (cell instanceof OwnValue) { values.set(operand, cell); continue; }
      let source = sources.get(cell.receptions); if (!source) { source = this.receptions.last(cell.receptions); sources.set(cell.receptions, source); } values.set(operand, source);
    }
    const before = (part: ConditionNode): Possible => constants.has(part) ? constant(constants.get(part)!) : ofRow(part) || conditionSignals(part, false).some((operand) => values.get(operand) instanceof OwnValue) ? NEITHER : ANY;
    // A `for` inside it may have begun before the first row too.
    let history = false; walkCondition(node, (item) => { if (item.kind === 'hold') history ||= possible(item, before).yes; });
    const rows = (part: ConditionNode): Truth | undefined => constants.get(part) ?? (part.kind === 'present' || part.kind === 'text' || part.kind === 'state' ? stream.said.get(part) ?? 0 : undefined);
    const hold = new RowHold(plan, values, [...sources.values()], rows, () => stream.frame, this.log, history, between); this.sharedHolds.set(key, hold); return hold;
  }

  /** `wanted` false: what its opposite says. */
  private test(node: ConditionNode, wanted: boolean): Code {
    switch (node.kind) {
      case 'and': case 'or': {
        if ((node.kind === 'and') === wanted) { let all: Code = 2; for (const item of node.items) { all = both(all, this.test(item, wanted)); if (all === -1) break; } return all; }
        let any: Code = -1; for (const item of node.items) { any = either(any, this.test(item, wanted)); if (any === 3) break; } return any;
      }
      case 'not': return this.test(node.item, !wanted);
      case 'hold': {
        const now = this.test(node.item, true); if (now === 0) return 0;
        const met = now > 0 && this.binding.holds.get(node)!.met(node);
        if (wanted) return met ? now : -1;
        return met ? -1 : conditionSignals(node).some((operand) => this.carried(operand)) ? 3 : 1;
      }
      case 'compare': {
        const known = this.stream.constants.get(node); if (known !== undefined) return told(known, wanted, 2);
        const signals = compareOperands(node).filter((operand): operand is SignalOperand => operand.kind === 'signal' && this.resolved.signals.has(operand));
        const truth = compareTruth(this.value(node.left), node.operator, this.value(node.right));
        return told(truth, wanted, !signals.length ? 2 : truth && signals.some((operand) => this.carried(operand)) ? 3 : 1);
      }
      case 'changes': {
        const cell = this.cell(node.signal); if (!cell?.has) return 0;
        const carried = this.carried(node.signal); return told(truthOf(carried && cell.changed), wanted, carried ? 3 : 1);
      }
      case 'frames': return told(this.stream.constants.get(node)!, wanted, wanted ? 3 : 2);
      case 'present': {
        const truth = this.stream.constants.get(node) === 1 ? 1 : this.stream.constants.get(node) === 0 ? 0 : truthOf(fitsReception(node.signal, this.frame) && this.named(node.signal));
        return told(truth, wanted, wanted ? 3 : 2);
      }
      case 'text': case 'state': {
        if (this.event) return told(this.options.event!(node, this.row), wanted, wanted && node.kind === 'state' ? 3 : 2);
        return told(!this.frame || !this.options.special ? 0 : truthOf(this.options.special(node, this.row, this.frame)), wanted, 2);
      }
    }
  }

  /** Whether the row carries a Signal that an element alone stands for, or one of the group it names. */
  private named(operand: SignalOperand): boolean {
    for (const signal of this.resolved.signals.get(operand) ?? []) if (this.comesWith(signal) && this.options.carries(this.row, this.numbers.get(signal.id)!)) return true;
    return this.resolved.frames.has(operand) && this.signals.some((signal) => !signal.frameRef && this.facts.names(operand, signalFrameKey(signal)) && this.options.read(this.row, this.numbers.get(signal.id)!) !== undefined);
  }
  private comesWith(signal: ConditionSignalName): boolean { return signal.frameRef ? signalFrameKey(signal) === this.stream.key : true; }

  /** Whether the row carries the value an operand reads. */
  private carried(operand: SignalOperand): boolean {
    const cell = this.binding.cells.get(operand); if (!cell) return false;
    if (cell instanceof OwnValue) return cell.row === this.row;
    const { signal } = cell.receptions; return !signal.frameRef && !this.event && cell.receptions.accepts(this.frame) && this.options.read(this.row, this.numbers.get(signal.id)!) !== undefined;
  }
  private cell(operand: SignalOperand): Cell | undefined { const cell = this.binding.cells.get(operand); if (cell instanceof LastReceived) cell.to(this.ordinal, this.time); return cell; }
  private value(operand: Parameters<typeof operandValue>[0]): ConditionValue { return operandValue(operand, this.timeValues, this.signalValue, this.frame, this.seconds); }
  private readonly signalValue = (operand: SignalOperand): ConditionValue => {
    if (!this.resolved.signals.has(operand)) return { text: operand.name }; // Rx / Tx beside `dir`
    const cell = this.cell(operand); return cell?.has ? { number: cell.value, text: cell.label } : undefined;
  };
  private readonly seconds = (): number => timeFromStart(this.time, this.log.reference);
}

/** A truth, or its opposite, as the code `shown` when it is true. */
function told(truth: Truth, wanted: boolean, shown: 1 | 2 | 3): Code { const said = wanted ? truth : -truth as Truth; return said === 1 ? shown : said === 0 ? 0 : -1; }

/** Each `for` that is in no other. */
function outerHolds(node: ConditionNode): readonly ConditionNode[] { return node.kind === 'hold' ? [node] : conditionParts(node).flatMap(outerHolds); }

/** What a condition can say (`codes`) at the rows of a Frame. `carried`: these may also carry Signals without a Frame. */
function possibleCodes(root: ConditionNode, resolved: ResolvedCondition, facts: FrameFacts, key: string, carried: boolean): number {
  const shows = (operand: SignalOperand) => (resolved.signals.get(operand) ?? []).some((signal) => signal.frameRef ? !signal.absent && signalFrameKey(signal) === key : carried);
  const fixed = (truth: Truth, wanted: boolean, shown: 2 | 3) => codes(told(truth, wanted, wanted ? shown : 2));
  const visit = (node: ConditionNode, wanted: boolean): number => {
    switch (node.kind) {
      case 'and': case 'or': return node.items.map((item) => visit(item, wanted)).reduce((a, b) => combined(a, b, (node.kind === 'and') === wanted ? both : either));
      case 'not': return visit(node.item, !wanted);
      case 'hold': return wanted ? visit(node.item, true) | codes(-1) : codes(-1, 0, 1, ...(conditionSignals(node).some(shows) ? [3 as const] : []));
      case 'frames': return fixed(1, wanted, 3);
      case 'present': return facts.names(node.signal, key) && !asksReception(node.signal) ? fixed(1, wanted, 3) : facts.names(node.signal, key) || shows(node.signal) || (carried && resolved.frames.has(node.signal)) ? codes(-1, wanted ? 3 : 2) : fixed(-1, wanted, 3);
      case 'text': case 'state': return codes(-1, 0, 2);
      case 'changes': return shows(node.signal) ? codes(-1, 0, 3, ...(wanted ? [] : [1 as const])) : codes(0, wanted ? -1 : 1);
      case 'compare': {
        const known = facts.classTruth(node, key) ?? facts.idTruth(node, key); if (known !== undefined) return fixed(known, wanted, 2);
        const signals = compareOperands(node).filter((operand): operand is SignalOperand => operand.kind === 'signal' && resolved.signals.has(operand));
        return signals.length ? codes(-1, 0, 1, ...(signals.some(shows) ? [3 as const] : [])) : codes(-1, 0, 2);
      }
    }
  };
  return visit(root, true);
}

/** Why the names of a row condition stand for too many Signals at the rows of some Frame; undefined when they do not. */
export function rowChoiceError(node: ConditionNode, resolved: ResolvedCondition, names: readonly ConditionSignalName[]): ConditionError | undefined {
  const choices = namedChoices([node], names); if ('error' in choices) return choices.error;
  const { list } = choices; if (list.reduce((total, { usable }) => total * Math.max(1, usable.length), 1) <= CONDITION_COMBINATION_LIMIT) return undefined;
  const facts = new FrameFacts(node, resolved, names); let others = false;
  const check = (has: (signal: ConditionSignalName) => boolean): ConditionError | undefined => {
    const own = list.map(({ usable }) => usable.filter(has).length); const limit = own.every(Boolean) ? ROW_CHOICE_LIMIT : CONDITION_COMBINATION_LIMIT;
    if (own.reduce((total, count, index) => total * (count || Math.max(1, list[index].usable.length)), 1) <= limit) return undefined;
    const made = combineChoices(list, limit, (_, signal) => has(signal)); return 'error' in made ? made.error : undefined;
  };
  for (const { key, frameRef } of conditionFrames(names).values()) {
    if (!frameRef || !(possibleCodes(node, resolved, facts, key, true) & SHOWN)) continue;
    const has = (signal: ConditionSignalName) => ownSignal(signal, key, undefined);
    if (!list.some(({ usable }) => usable.some(has))) { if (others) continue; others = true; }
    const error = check(has); if (error) return error;
  }
  const measured = names.filter((signal) => !signal.frameRef && !signal.absent);
  for (const group of new Set(measured.map((signal) => signal.frame ?? ''))) { const error = check((signal) => ownSignal(signal, undefined, group)); if (error) return error; }
  return undefined;
}

/**
 * Which RAW Log rows a condition matches. Rows are decided in order of their ordinals, from the first on, however the
 * screen asks for them, so `changes`, `for` and the values last received see every row once and the same row always gives
 * the same answer.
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
        const row = { row: candidate, time: frame.timestamp, frame };
        if (deadline !== Infinity && !this.condition.prepare(row, deadline)) return false;
        if (this.condition.matches(row)) this.found[candidate >> 3] |= 1 << (candidate & 7);
      }
      this.next++;
      if (++read % 256 === 0 && performance.now() >= deadline) return false;
    }
    this.decidedThrough = ordinal; return true;
  }
}

import { FrameFacts, filterPossible } from './conditionFilter';
import { conditionSignals, distinctFrame, isFilter, joinedByAnd, operandFilters, resolveConditionSignals, signalFrameKey, type ConditionError, type ConditionNode, type ConditionSignalName, type FrameRoute, type SignalOperand } from './conditionExpression';
import { sourceProblem, sourcesOf } from './conditionSources';

/**
 * A condition at a point in time over more combinations is refused. One name alone makes a combination per frame that
 * has it; names of unrelated frames multiply.
 */
export const CONDITION_COMBINATION_LIMIT = 1000;

export function tooManyCombinations({ start, end }: SignalOperand, limit: number): ConditionError {
  const count = limit.toLocaleString('en-US');
  return { message: `More than ${count} combinations of frames; write the frame too, as [Frame].[Signal]`, japanese: `フレームの組み合わせが ${count} 通りを超えています。フレームも書いてください（[フレーム].[シグナル]）`, start, end };
}

/** One choice of frames a condition is read with: the Signal each operand stands for. */
export interface ConditionCombination {
  readonly ids: ReadonlyMap<SignalOperand, string>;
  /** The Signals chosen, each once. */
  readonly signals: readonly ConditionSignalName[];
  /** The frames that tell this combination from the others, as they are written in a condition. */
  readonly frames: readonly string[];
  /** The channel and direction an operand is read from, where its frame came on several. */
  readonly routes?: ReadonlyMap<SignalOperand, FrameRoute>;
}

/** Operands that stand for the same Signals always take the same one of them. */
export interface Choice { readonly operands: SignalOperand[]; readonly signals: readonly ConditionSignalName[]; /** Those its filters leave. */ usable: readonly ConditionSignalName[]; readonly ids: ReadonlySet<string>; readonly byFrame: ReadonlyMap<string, readonly ConditionSignalName[]> }

/**
 * The combinations of frames conditions are read with together (a start and an end condition take the same frames).
 *
 * Signals that come in the same frame are read from the same frame: two frames that both have both Signals are never
 * mixed (`[EngineSpeed] > 1000 and [Torque] > 50` with two engines: each engine's own values). Signals of frames that do
 * not have each other's Signals are combined in every way. Filters joined by `and` to a whole condition (`tag == "X" and …`)
 * leave out the frames they never fit. A frame that came on several channels or in both directions is read from each
 * apart. What does not say which frame is meant beside another is an error (`sourceProblem`).
 */
export function conditionCombinations(nodes: readonly ConditionNode[], names: readonly ConditionSignalName[], texts?: readonly string[]): { readonly combinations: readonly ConditionCombination[] } | { readonly error: ConditionError } {
  const problem = sourceProblem(nodes, names, texts); if (problem) return { error: problem };
  const choices = namedChoices(nodes, names); if ('error' in choices) return choices;
  const made = combineChoices(choices.list, CONDITION_COMBINATION_LIMIT); return 'error' in made ? made : byRoute(made.combinations, nodes, names);
}

/** Each combination once per channel and direction its frames came on. */
function byRoute(combinations: readonly ConditionCombination[], nodes: readonly ConditionNode[], names: readonly ConditionSignalName[]): { readonly combinations: readonly ConditionCombination[] } | { readonly error: ConditionError } {
  if (!names.some((item) => (item.frameRef?.routes?.length ?? 0) > 1)) return { combinations };
  const routes = new Map<SignalOperand, (signal: ConditionSignalName) => readonly FrameRoute[]>();
  for (const node of nodes) {
    const resolved = resolveConditionSignals(node, names); if ('error' in resolved) return resolved;
    const facts = new FrameFacts(node, resolved, names); const filters = operandFilters(node);
    for (const operand of conditionSignals(node, false)) routes.set(operand, (signal) => sourcesOf(operand, [signal], filters.get(operand) ?? [], facts, names).flatMap(({ route }) => route ?? []));
  }
  const result: ConditionCombination[] = [];
  for (const combination of combinations) {
    const byId = new Map(combination.signals.map((signal) => [signal.id, signal])); const groups = new Map<string, { readonly operands: SignalOperand[]; readonly routes: readonly FrameRoute[] }>();
    for (const [operand, id] of combination.ids) {
      const signal = byId.get(id)!; const list = routes.get(operand)!(signal); if (list.length < 2) continue;
      const key = JSON.stringify([signalFrameKey(signal), list]); const group = groups.get(key); if (group) group.operands.push(operand); else groups.set(key, { operands: [operand], routes: list });
    }
    let made: readonly ConditionCombination[] = [combination];
    for (const group of groups.values()) {
      const channels = new Set(group.routes.map(({ channel }) => channel)).size > 1; const directions = new Set(group.routes.map(({ direction }) => direction)).size > 1;
      if (result.length + made.length * group.routes.length > CONDITION_COMBINATION_LIMIT) return { error: tooManyCombinations(group.operands[0], CONDITION_COMBINATION_LIMIT) };
      made = made.flatMap((item) => group.routes.map((route) => ({
        ...item, routes: new Map([...item.routes ?? [], ...group.operands.map((operand) => [operand, route] as const)]),
        frames: [...item.frames, [channels ? `CH${route.channel}` : '', directions ? route.direction : ''].filter(Boolean).join(' ')],
      })));
    }
    result.push(...made);
  }
  return { combinations: result };
}

/** The names of conditions, and the Signals each may stand for. */
export function namedChoices(nodes: readonly ConditionNode[], names: readonly ConditionSignalName[]): { readonly list: readonly Choice[] } | { readonly error: ConditionError } {
  const choices = new Map<string, Choice>();
  for (const node of nodes) {
    const resolved = resolveConditionSignals(node, names); if ('error' in resolved) return resolved;
    const facts = new FrameFacts(node, resolved, names); const filters = joinedByAnd(node.kind === 'hold' ? node.item : node).filter(isFilter);
    for (const operand of conditionSignals(node, false)) {
      const signals = resolved.signals.get(operand); if (!signals) continue;
      const fits = (signal: ConditionSignalName) => filters.every((filter) => filterPossible(filter, facts, signal).yes);
      const key = JSON.stringify(signals.map((item) => item.id).sort());
      const known = choices.get(key); if (known) { known.operands.push(operand); if (filters.length) known.usable = known.usable.filter(fits); continue; }
      const byFrame = new Map<string, ConditionSignalName[]>();
      for (const signal of signals) { const frame = signalFrameKey(signal); const list = byFrame.get(frame); if (list) list.push(signal); else byFrame.set(frame, [signal]); }
      choices.set(key, { operands: [operand], signals, usable: filters.length ? signals.filter(fits) : signals, ids: new Set(signals.map((item) => item.id)), byFrame });
    }
  }
  return { list: [...choices.values()] };
}

/**
 * Every way the names stand for one Signal each. `own`: whether a row's Frame gives a name that Signal; a name it gives
 * any stands for those alone. A name without a Signal left stands for none.
 */
export function combineChoices(all: readonly Choice[], limit: number, own?: (choice: Choice, signal: ConditionSignalName) => boolean): { readonly combinations: readonly ConditionCombination[] } | { readonly error: ConditionError } {
  const list: Choice[] = [];
  for (const choice of all) { const mine = own ? choice.usable.filter((signal) => own(choice, signal)) : []; if (mine.length) list.push({ ...choice, usable: mine }); else if (choice.usable.length) list.push(choice); }
  const found: ConditionSignalName[][] = []; const picked: ConditionSignalName[] = [];
  const together = (index: number, signal: ConditionSignalName, other: number): boolean => {
    const a = list[index]; const b = list[other]; const second = picked[other];
    if (signal.id === second.id) return true;
    if (a.ids.has(second.id) && b.ids.has(signal.id)) return false;
    const frame = signalFrameKey(signal); const otherFrame = signalFrameKey(second);
    return frame === otherFrame || !(a.byFrame.has(otherFrame) && b.byFrame.has(frame));
  };
  // Signals of exactly the same frames follow the first of them, so only its frame is looked at.
  const leader = list.map((choice, index) => list.findIndex((other, at) => at < index && other.byFrame.size === choice.byFrame.size && [...choice.byFrame.keys()].every((frame) => other.byFrame.has(frame))));
  // A Signal without values is taken only beside one with values from its frame.
  const useful = () => picked.every((item) => !item.absent || picked.some((other) => !other.absent && signalFrameKey(other) === signalFrameKey(item)));
  let steps = 0;
  /** False when there are too many. */
  const choose = (index: number): boolean => {
    if (index === list.length) { if (useful()) found.push([...picked]); return found.length <= limit; }
    const { usable } = list[index];
    for (const signal of leader[index] < 0 ? usable : list[index].byFrame.get(signalFrameKey(picked[leader[index]]))!.filter((item) => usable.includes(item))) {
      if (++steps > limit * 100) return false;
      let fits = true; for (let other = 0; fits && other < index; other++) fits = together(index, signal, other);
      if (!fits) continue;
      picked.push(signal); const within = choose(index + 1); picked.pop();
      if (!within) return false;
    }
    return true;
  };
  if (!choose(0)) {
    return { error: tooManyCombinations(list.reduce((a, b) => b.signals.length > a.signals.length ? b : a).operands[0], limit) };
  }
  const differing = list.map((_, index) => found.some((item) => item[index].id !== found[0][index].id));
  return {
    combinations: found.map((signals) => {
      const ids = new Map<SignalOperand, string>(); const frames = new Set<string>();
      list.forEach((choice, index) => {
        for (const operand of choice.operands) ids.set(operand, signals[index].id);
        if (differing[index]) frames.add(distinctFrame(signals[index], choice.signals) ?? signals[index].name);
      });
      return { ids, signals: [...new Set(signals)], frames: [...frames] };
    }),
  };
}

import { compare } from '../condition/conditionEngine';
import { conditionSignals, parseCondition, type ConditionNode, type ConditionOperand } from '../condition/conditionExpression';
import { extractRaw, extractBits, floatFromBits } from './bits';
import { valueLabelFor, type ManualFrameDefinition, type ManualSignalDefinition, type MultiplexerRange } from './manualDefinition';
import { convertScaleOffset } from './scaleOffset';

type Value = { readonly number?: number; readonly text?: string };
type Reading = (signal: ManualSignalDefinition) => Value | undefined;
type Test = (read: Reading) => boolean | undefined;

export function isMultiplexer(signal: ManualSignalDefinition): boolean {
  return signal.multiplexing?.type === 'multiplexer' ||
    (signal.multiplexing?.type === 'conditional' && signal.multiplexing.isMultiplexer === true);
}

export function compileFrameCondition(text: string, byName: ReadonlyMap<string, ManualSignalDefinition>) {
  const node = parseCondition(text, { definition: true }).node;
  if (!node) return undefined;
  const operands = conditionSignals(node);
  if (!operands.length || operands.some(operand => operand.frame !== undefined || !byName.has(operand.name))) return undefined;
  const operand = (value: ConditionOperand): ((read: Reading) => Value | undefined) | undefined => {
    if (value.kind === 'number') return () => ({ number: value.value });
    if (value.kind === 'string') return () => ({ text: value.value });
    if (value.kind === 'signal') return (read: Reading) => read(byName.get(value.name)!);
    return undefined;
  };
  function compile(part: ConditionNode): Test | undefined {
    if (part.kind === 'compare') {
      const left = operand(part.left), right = operand(part.right);
      if (!left || !right) return undefined;
      return read => {
        const a = left(read), b = right(read);
        return a && b ? compare(a, part.operator, b) : undefined;
      };
    }
    if (part.kind === 'not') {
      const test = compile(part.item);
      return test && (read => { const result = test(read); return result === undefined ? undefined : !result; });
    }
    if (part.kind !== 'and' && part.kind !== 'or') return undefined;
    const tests = part.items.map(compile);
    if (tests.some(test => !test)) return undefined;
    const decisive = part.kind === 'or';
    return read => {
      let unknown = false;
      for (const test of tests) {
        const result = test!(read);
        if (result === decisive) return decisive;
        if (result === undefined) unknown = true;
      }
      return unknown ? undefined : !decisive;
    };
  }
  const test = compile(node);
  if (test) return { test, dependencies: operands.map(value => byName.get(value.name)!) };
  return undefined;
}

export function renameFrameConditionSignal(text: string, before: string, after: string): string {
  const references = conditionSignals(parseCondition(text, { definition: true }).node).filter(operand => operand.frame === undefined && operand.name === before);
  for (const reference of references.reverse()) text = text.slice(0, reference.start) + `[${after.replace(/\]/g, ']]')}]` + text.slice(reference.end);
  return text;
}

export function activationModel(signals: readonly ManualSignalDefinition[]) {
  const byId = new Map(signals.map(signal => [signal.id, signal]));
  const byName = new Map(signals.map(signal => [signal.name, signal]));
  const roots = signals.filter(signal => signal.multiplexing?.type === 'multiplexer');
  const conditions = new Map(signals.flatMap(signal => signal.activeWhen ? [[signal, compileFrameCondition(signal.activeWhen, byName)] as const] : []));
  const constraintsBySignal = new Map<ManualSignalDefinition, ReadonlyMap<string, readonly MultiplexerRange[]>>();
  function selector(signal: ManualSignalDefinition): ManualSignalDefinition | undefined {
    const mux = signal.multiplexing;
    if (mux?.type !== 'conditional') return undefined;
    const target = mux.selectorId === undefined ? roots.length === 1 ? roots[0] : undefined : byId.get(mux.selectorId);
    return target && isMultiplexer(target) ? target : undefined;
  }
  function constraints(signal: ManualSignalDefinition): ReadonlyMap<string, readonly MultiplexerRange[]> {
    const saved = constraintsBySignal.get(signal);
    if (saved) return saved;
    const result = new Map<string, readonly MultiplexerRange[]>();
    let child = signal;
    for (let parent = selector(child); parent && !result.has(parent.id); parent = selector(child)) {
      const mux = child.multiplexing;
      if (mux?.type === 'conditional') result.set(parent.id, mux.ranges);
      child = parent;
    }
    constraintsBySignal.set(signal, result);
    return result;
  }
  const unresolved = new Map<ManualSignalDefinition, number>();
  const dependents = new Map<ManualSignalDefinition, ManualSignalDefinition[]>();
  const ready: ManualSignalDefinition[] = [];
  for (const signal of signals) {
    const dependencies = new Set(conditions.get(signal)?.dependencies);
    const parent = selector(signal);
    if (parent) dependencies.add(parent);
    unresolved.set(signal, dependencies.size);
    if (!dependencies.size) ready.push(signal);
    for (const dependency of dependencies) {
      const uses = dependents.get(dependency) ?? [];
      uses.push(signal);
      dependents.set(dependency, uses);
    }
  }
  for (let index = 0; index < ready.length; index++) {
    for (const signal of dependents.get(ready[index]) ?? []) {
      const remaining = unresolved.get(signal)! - 1;
      unresolved.set(signal, remaining);
      if (remaining === 0) ready.push(signal);
    }
  }
  return { selector, condition: (signal: ManualSignalDefinition) => conditions.get(signal),
    hasCycle: (signal: ManualSignalDefinition) => (unresolved.get(signal) ?? 0) > 0, constraints };
}

const plans = new WeakMap<ManualFrameDefinition, ReturnType<typeof activationModel> | null>();
export function hasAdvancedActivation(frame: ManualFrameDefinition): boolean {
  return frame.signals.some(signal => signal.activeWhen || (signal.multiplexing?.type === 'conditional' &&
    (signal.multiplexing.selectorId !== undefined || signal.multiplexing.isMultiplexer)));
}

export function frameActivation(frame: ManualFrameDefinition, data: Uint8Array): ((signal: ManualSignalDefinition) => boolean) | undefined {
  if (!frame.multiplexing) return undefined;
  let model = plans.get(frame);
  if (model === undefined) {
    model = hasAdvancedActivation(frame) ? activationModel(frame.signals) : null;
    plans.set(frame, model);
  }
  if (!model) return undefined;
  const activation = model;
  const status = new Map<ManualSignalDefinition, boolean>();
  const rawSelectors = new Map<ManualSignalDefinition, number | undefined>();
  const readings = new Map<ManualSignalDefinition, Value | undefined>();
  function raw(signal: ManualSignalDefinition): number | undefined {
    if (!rawSelectors.has(signal)) {
      let value: number | undefined;
      try { value = Number(extractBits(data, signal.byteOffset, signal.bitOffset, signal.lengthBits, signal.byteOrder, 'unsigned')); } catch { /* short frame */ }
      rawSelectors.set(signal, value);
    }
    return rawSelectors.get(signal);
  }
  function read(signal: ManualSignalDefinition): Value | undefined {
    if (!readings.has(signal)) {
      let value: Value | undefined;
      if (active(signal)) try {
        const bits = extractRaw(data, signal.byteOffset, signal.bitOffset, signal.lengthBits, signal.byteOrder, signal.signedness);
        const number = signal.signedness === 'float' ? floatFromBits(BigInt(bits), signal.lengthBits) * signal.conversion.lsb + signal.conversion.offset
          : isMultiplexer(signal) ? Number(bits) : Number.isSafeInteger(Number(bits)) ? convertScaleOffset(bits, signal.conversion) : NaN;
        if (Number.isFinite(number)) value = { number, text: signal.signedness === 'float' ? undefined : valueLabelFor(signal.valueLabels, bits) };
      } catch { /* short frame */ }
      readings.set(signal, value);
    }
    return readings.get(signal);
  }
  function active(signal: ManualSignalDefinition): boolean {
    const previous = status.get(signal);
    if (previous !== undefined) return previous;
    status.set(signal, false);
    if (activation.hasCycle(signal)) return false;
    const mux = signal.multiplexing;
    if (mux?.type === 'conditional') {
      const parent = activation.selector(signal);
      const value = parent && active(parent) ? raw(parent) : undefined;
      if (value === undefined || !mux.ranges.some(range => value >= range.from && value <= range.to)) return false;
    }
    if (signal.activeWhen && activation.condition(signal)?.test(read) !== true) return false;
    status.set(signal, true);
    return true;
  }
  return active;
}

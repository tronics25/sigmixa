import { compareTruth, operandValue, truthOf, type ConditionFrame, type Truth } from './conditionEngine';
import { compareOperands, conditionFrames, frameKeyOf, matchNames, namesOfFrames, receivedKeys, signalFrameKey, walkCondition, type ConditionFrameName, type ConditionNode, type ConditionOperand, type ConditionSignalName, type ResolvedCondition, type SignalOperand } from './conditionExpression';

type CompareNode = Extract<ConditionNode, { kind: 'compare' }>;

/** Whether a condition can be true, and can be false, for some row or reception. */
export interface Possible { readonly yes: boolean; readonly no: boolean }
export const ANY: Possible = { yes: true, no: true };
export const NEITHER: Possible = { yes: false, no: false };
export const constant = (truth: Truth): Possible => ({ yes: truth === 1, no: truth === -1 });

export function possible(node: ConditionNode, leaf: (node: ConditionNode) => Possible): Possible {
  switch (node.kind) {
    case 'and': { const items = node.items.map((item) => possible(item, leaf)); return { yes: items.every((item) => item.yes), no: items.some((item) => item.no) }; }
    case 'or': { const items = node.items.map((item) => possible(item, leaf)); return { yes: items.some((item) => item.yes), no: items.every((item) => item.no) }; }
    case 'not': { const item = possible(node.item, leaf); return { yes: item.no, no: item.yes }; }
    case 'hold': { const item = possible(node.item, leaf); return { yes: item.yes, no: item.yes || item.no }; }
    // The right side may say anything.
    case 'while': return { yes: possible(node.left, leaf).yes, no: true };
    default: return leaf(node);
  }
}

/** What a condition says of Frames themselves, whatever is received in them: their names, tags and nodes. */
export class FrameFacts {
  private readonly frames: ReadonlyMap<string, ConditionFrameName>;
  /** The key of a received frame. */
  readonly keyOf: ReturnType<typeof receivedKeys>;
  /** The Frames (and groups) each element names, by itself or by a Signal of it. */
  private readonly named = new Map<SignalOperand, ReadonlySet<string>>(); private readonly having = new Map<SignalOperand, ReadonlySet<string>>();
  private readonly classes = new Map<CompareNode, { readonly of: 'tags' | 'nodes'; readonly found: ReadonlySet<string> }>();

  constructor(node: ConditionNode, resolved: ResolvedCondition, names: readonly ConditionSignalName[]) {
    this.frames = conditionFrames(names); this.keyOf = receivedKeys(names);
    walkCondition(node, (item) => {
      if (item.kind === 'present') {
        this.named.set(item.signal, new Set((resolved.frames.get(item.signal) ?? []).map((frame) => frame.key)));
        this.having.set(item.signal, new Set((resolved.signals.get(item.signal) ?? []).map(signalFrameKey)));
      } else if (item.kind === 'compare') {
        const operands = [item.left, item.right]; const field = operands.find((operand) => operand.kind === 'field' && (operand.field === 'tag' || operand.field === 'node'));
        const text = operands.find((operand) => operand.kind === 'string');
        if (field?.kind === 'field' && text?.kind === 'string') { const of = field.field === 'tag' ? 'tags' : 'nodes'; this.classes.set(item, { of, found: matchNames(text.value, namesOfFrames(this.frames, of)) }); }
      }
    });
  }

  names(operand: SignalOperand, key: string): boolean { return this.named.get(operand)?.has(key) ?? false; }
  has(operand: SignalOperand, key: string): boolean { return this.having.get(operand)?.has(key) ?? false; }
  /** `tag == "X"`, `node != "X"` of a received Frame (one without a definition has none); undefined for other comparisons. */
  classTruth(node: CompareNode, key: string): Truth | undefined {
    const wanted = this.classes.get(node); if (!wanted) return undefined;
    const any = this.frames.get(key)?.tags?.[wanted.of].some((name) => wanted.found.has(name)) ?? false;
    return truthOf(node.operator === '!=' ? !any : any);
  }
  isClass(node: CompareNode): boolean { return this.classes.has(node); }
}

/** Whether a received frame is one the `ch` and `dir` options of an element ask for. */
export function fitsReception(operand: SignalOperand, frame: Pick<ConditionFrame, 'channel' | 'direction'> | undefined): boolean {
  const { channel, direction } = operand.options ?? {};
  return (channel === undefined || frame?.channel === channel) && (direction === undefined || frame?.direction === direction);
}
export function asksReception(operand: SignalOperand): boolean { return operand.options?.channel !== undefined || operand.options?.direction !== undefined; }

const NO_VALUES: ReadonlyMap<ConditionOperand, number> = new Map();
/** A filter (`isFilter`) for a reception: `keys`: its frame's key, and its Signal's group when it has one. */
export function filterTruth(node: ConditionNode, facts: FrameFacts, frame: ConditionFrame | undefined, keys: readonly string[], key = frame && facts.keyOf(frame)): Truth {
  switch (node.kind) {
    case 'and': return Math.min(...node.items.map((item) => filterTruth(item, facts, frame, keys, key))) as Truth;
    case 'or': return Math.max(...node.items.map((item) => filterTruth(item, facts, frame, keys, key))) as Truth;
    case 'not': return -filterTruth(node.item, facts, frame, keys, key) as Truth;
    case 'frames': return truthOf(frame !== undefined);
    case 'present': return truthOf(fitsReception(node.signal, frame) && keys.some((key) => facts.names(node.signal, key) || facts.has(node.signal, key)));
    case 'compare': return facts.isClass(node) ? key !== undefined ? facts.classTruth(node, key)! : 0
      : compareTruth(operandValue(node.left, NO_VALUES, (signal) => ({ text: signal.name }), frame, () => Number.NaN), node.operator, operandValue(node.right, NO_VALUES, (signal) => ({ text: signal.name }), frame, () => Number.NaN));
    default: return 0;
  }
}

/** What a filter can say of a Signal's receptions, known only its Frame: `ch` and `dir` differ by reception. */
export function filterPossible(node: ConditionNode, facts: FrameFacts, signal: ConditionSignalName): Possible {
  const { frameRef } = signal; if (!frameRef) return ANY;
  const frame: ConditionFrame = { canId: frameRef.canId, extended: frameRef.extended, channel: 0, direction: 'Rx', dlcCode: 0, data: new Uint8Array(0), timestamp: 0 }; const keys = [frameKeyOf(frameRef)];
  return possible(node, (item) => {
    if (item.kind === 'present' && asksReception(item.signal)) return facts.names(item.signal, keys[0]) || facts.has(item.signal, keys[0]) ? ANY : constant(-1);
    if (item.kind === 'compare' && compareOperands(item).some((operand) => operand.kind === 'field' && (operand.field === 'ch' || operand.field === 'dir'))) return ANY;
    return constant(filterTruth(item, facts, frame, keys, keys[0]));
  });
}

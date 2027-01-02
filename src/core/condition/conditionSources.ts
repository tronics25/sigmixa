import { FrameFacts, filterPossible, filterTruth, fitsReception } from './conditionFilter';
import { compareOperands, conditionFrames, conditionParts, conditionSignals, distinctFrame, isFilter, joinedByAnd, matchElement, resolveConditionSignals, signalFrameKey, writtenName, type ConditionError, type ConditionNode, type ConditionSignalName, type ElementOptions, type FrameRoute, type ResolvedCondition, type SignalOperand } from './conditionExpression';
import { j1939SourceAddress, sourceAddressText } from '../frame/j1939';
import { formatCanId } from '../frame/canId';

/** Where the values of a name come from: a Frame as received with one CAN ID on one channel in one direction, or a group of measured values. */
export interface SignalSource {
  readonly key: string; readonly frameKey: string; readonly route?: FrameRoute;
  /** One of the name's Signals there, one with values if there is any (`absent`: none has). */
  readonly signal: ConditionSignalName;
}

const sourceKey = (frameKey: string, route: FrameRoute | undefined) => route ? `${frameKey}/${route.channel}${route.direction}` : frameKey;
/** The receptions of a Frame that fit the filters around an element and its own `ch` and `dir`; one without a route when those are not known. */
function routesOf(operand: SignalOperand, signal: Pick<ConditionSignalName, 'frameRef'>, frameKey: string, filters: readonly ConditionNode[], facts: FrameFacts, names: readonly ConditionSignalName[]): readonly (FrameRoute | undefined)[] {
  const { frameRef } = signal; if (!frameRef) return [undefined];
  const routes = conditionFrames(names).get(frameKey)?.frameRef?.routes;
  if (!routes?.length) return filters.every((filter) => filterPossible(filter, facts, signal as ConditionSignalName).yes) ? [undefined] : [];
  return routes.filter((route) => {
    const frame = { canId: frameRef.canId, extended: frameRef.extended, channel: route.channel, direction: route.direction, dlcCode: 0, data: NO_DATA, timestamp: 0 };
    return fitsReception(operand, frame) && filters.every((filter) => filterTruth(filter, facts, frame, frameKey) === 1);
  });
}
const NO_DATA = new Uint8Array(0);

/** Where the values an operand reads come from. */
export function sourcesOf(operand: SignalOperand, signals: readonly ConditionSignalName[], filters: readonly ConditionNode[], facts: FrameFacts, names: readonly ConditionSignalName[]): readonly SignalSource[] {
  const byFrame = new Map<string, ConditionSignalName>();
  for (const signal of signals) { const key = signalFrameKey(signal); const known = byFrame.get(key); if (!known || (known.absent && !signal.absent)) byFrame.set(key, signal); }
  return [...byFrame].flatMap(([frameKey, signal]) => routesOf(operand, signal, frameKey, filters, facts, names).map((route) => ({ key: sourceKey(frameKey, route), frameKey, route, signal })));
}

/** A name in a condition: a Signal whose value is read, or what chooses rows (`rows`: of which sources; undefined: any). */
type Part =
  | { readonly operand: SignalOperand; readonly filters: readonly ConditionNode[]; readonly label: string; readonly sources: readonly SignalSource[]; readonly all: string; readonly received: ReadonlySet<string> }
  | { readonly operand?: undefined; readonly label: string; readonly rows?: ReadonlySet<string> };
type ValuePart = Extract<Part, { readonly operand: SignalOperand }>;

/**
 * Why it is not clear which value a condition reads. A name may stand for several sources (Frames, source addresses,
 * channels, directions) as long as it is judged by itself, or with Signals that always come from the same source as it.
 * Joined to anything else it has to be of one source: `[Speed] > 50 and [Gear] == 2` with two Frames that have a Speed
 * does not say whose is meant at a row of Gear. What is joined: the sides of `and`, the two sides of a comparison, all
 * in a `for`, and a start and an end condition (`nodes`); the sides of an `or` are judged one by one. `texts`: as they
 * were written, for the message.
 */
export function sourceProblem(nodes: readonly ConditionNode[], names: readonly ConditionSignalName[], texts?: readonly string[]): ConditionError | undefined {
  let found: { readonly part: ValuePart; readonly beside: Part; readonly facts: FrameFacts } | undefined;
  const all: { readonly parts: readonly Part[]; readonly facts: FrameFacts }[] = [];
  const need = (part: Part, beside: Part, facts: FrameFacts) => {
    if (!part.operand || part.received.size < 2 || (found && found.part.operand.start <= part.operand.start)) return;
    if (beside.operand ? part.all === beside.all : beside.rows && [...beside.rows].every((key) => part.received.has(key))) return;
    found = { part, beside, facts };
  };
  const join = (groups: readonly (readonly Part[])[], factsOf: (group: number) => FrameFacts) => {
    groups.forEach((group, at) => { for (let other = 0; other < at; other++) for (const a of groups[other]) for (const b of group) { need(a, b, factsOf(other)); need(b, a, factsOf(at)); } });
  };
  for (const [at, node] of nodes.entries()) {
    const resolved = resolveConditionSignals(node, names); if ('error' in resolved) return resolved.error;
    const facts = new FrameFacts(node, resolved, names);
    all.push({ facts, parts: partsOf(node, texts?.[at], resolved, facts, names, (groups) => join(groups, () => facts)) });
  }
  if (!found) join(all.map(({ parts }) => parts), (group) => all[group].facts);
  return found && oneSourceError(found.part, found.beside, found.facts, names);
}

/** The names of a condition; `join` is given those that are judged together. */
function partsOf(root: ConditionNode, text: string | undefined, resolved: ResolvedCondition, facts: FrameFacts, names: readonly ConditionSignalName[], join: (groups: readonly (readonly Part[])[]) => void): readonly Part[] {
  const labelOf = ({ frame, name, start, end }: SignalOperand) => text?.slice(start, end) ?? (frame !== undefined ? `[${frame}].[${name}]` : `[${name}]`);
  const value = (operand: SignalOperand, filters: readonly ConditionNode[]): readonly Part[] => {
    const signals = resolved.signals.get(operand); if (!signals) return []; // Rx / Tx beside `dir`
    const sources = sourcesOf(operand, signals, filters, facts, names);
    return [{ operand, filters, label: labelOf(operand), sources, all: sources.map(({ key }) => key).sort().join('\n'), received: new Set(sources.filter(({ signal }) => !signal.absent).map(({ key }) => key)) }];
  };
  const rows = (operand: SignalOperand, filters: readonly ConditionNode[]): Part => {
    const keys = sourcesOf(operand, (resolved.signals.get(operand) ?? []).filter((signal) => !signal.absent), filters, facts, names).map(({ key }) => key);
    for (const frame of resolved.frames.get(operand) ?? []) for (const route of routesOf(operand, frame, frame.key, filters, facts, names)) keys.push(sourceKey(frame.key, route));
    return { label: labelOf(operand), rows: new Set(keys) };
  };
  /** `wanted` false: its opposite is asked for; `held`: what a `for` around it asks for (undefined: it is in none). */
  const visit = (node: ConditionNode, wanted: boolean, filters: readonly ConditionNode[], held: boolean | undefined): readonly Part[] => {
    if (isFilter(node)) return [];
    switch (node.kind) {
      case 'and': case 'or': {
        const parts = node.kind === 'and' ? joinedByAnd(node) : conditionParts(node); const around = node.kind === 'and' ? [...filters, ...parts.filter(isFilter)] : filters;
        const groups = parts.map((part) => visit(part, wanted, around, held));
        if ((node.kind === 'and') === wanted || held !== undefined) join(groups);
        return groups.flat();
      }
      case 'not': return visit(node.item, !wanted, filters, held);
      case 'hold': return visit(node.item, true, filters, held ?? wanted);
      case 'compare': { const groups = compareOperands(node).map((operand) => operand.kind === 'signal' ? value(operand, filters) : []); join(groups); return groups.flat(); }
      case 'changes': return value(node.signal, filters);
      // The opposite of a name chooses no rows, but that of a `for` shows the rows of every name in it.
      case 'present': return wanted || held === false ? [rows(node.signal, filters)] : [];
      case 'frames': return wanted && held !== false ? [{ label: 'frames' }] : [];
      case 'state': return wanted && held !== false && node.state === 'bus' ? [{ label: 'bus events' }] : [];
      default: return [];
    }
  };
  return visit(root, true, [], undefined);
}

/** At most this many ways to write a name are listed. */
const LISTED = 3;
function oneSourceError(part: ValuePart, beside: Part, facts: FrameFacts, names: readonly ConditionSignalName[]): ConditionError {
  const sources = part.sources.filter(({ signal }) => !signal.absent); const count = sources.length;
  const written = sources.slice(0, LISTED).flatMap((source) => writtenSource(source, part, facts, names) ?? []); const more = count > LISTED;
  const other = beside.label === part.label ? '' : beside.label;
  return {
    message: `${part.label} comes from ${count} sources${other ? `, so with ${other} it is not clear which one is meant` : ', so it is not clear which one is meant'}.${written.length ? ` Write one: ${written.join(', ')}${more ? `, … (${count})` : ''}` : ''}`,
    japanese: `${part.label} は受信元が ${count} 個あるため、${other ? `${other} と組み合わせると` : ''}どれを使うか決まりません。${written.length ? `どれか 1 つを書いてください: ${written.join('、')}${more ? ` など（全 ${count} 個）` : ''}` : ''}`,
    start: part.operand.start, end: part.operand.end,
  };
}

/** The shortest way to write a Signal so that it is of one source alone. */
function writtenSource({ key, route, signal }: SignalSource, { operand, filters }: ValuePart, facts: FrameFacts, names: readonly ConditionSignalName[]): string | undefined {
  const { frame, frameRef, name } = signal; if (frame === undefined) return undefined;
  const id = frameRef && { canId: frameRef.canId, extended: frameRef.extended };
  const frames: (readonly [text: string, options: ElementOptions])[] = [['', {}]];
  if (id?.extended) { const source = j1939SourceAddress(id.canId); frames.push([`sa:${sourceAddressText(source)}`, { source }]); }
  if (id) frames.push([`id:${id.extended ? id.canId.toString(16).toUpperCase().padStart(8, '0') : formatCanId(id.canId, false)}`, { id }]);
  const routes: (readonly [text: string, options: ElementOptions])[] = [['', {}]];
  if (route) { const { channel, direction } = route; const dir = `dir:${direction.toLowerCase()}`; routes.push([`ch:${channel}`, { channel }], [dir, { direction }], [`ch:${channel}, ${dir}`, { channel, direction }]); }
  for (const [ofRoute, receptions] of routes) for (const [ofFrame, identity] of frames) {
    const text = [ofFrame, ofRoute].filter(Boolean).join(', '); const options = text ? { ...identity, ...receptions } : undefined;
    const tried: SignalOperand = { ...operand, frame, name, options };
    const sources = sourcesOf(tried, matchElement(tried, names).signals, filters, facts, names).filter((source) => !source.signal.absent);
    if (sources.length === 1 && sources[0].key === key) return `[${text ? `${frame.replace(/\]/g, ']]')}(${text})` : writtenName(frame)}].[${writtenName(name)}]`;
  }
  const byId = distinctFrame(signal, names.filter((item) => item.name === name)); return byId && `[${writtenName(byId)}].[${writtenName(name)}]`;
}

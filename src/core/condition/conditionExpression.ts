/**
 * The condition language shared by the RAW Log, the Table and Visualize's condition search, e.g.
 * `[EngineData].[EngSpeed] > 3000 and [Gear] == "D" for 3s`.
 *
 * - Signals: `[Frame].[Signal]` or `[Signal]`, or the same without brackets. A name several frames have stands for all of
 *   them (see conditionCombinations.ts).
 * - In RAW and Table, a bracketed Signal alone tests whether the row carries it.
 * - Frame fields (RAW Log rows): `id`, `ch`, `dir`, `dlc`, `data[n]` (byte n), `time`.
 * - `time` is compared with a time read by how it is written (see `timestampOfTimeLiteral`): `10:00:00.123` is the
 *   wall-clock time, a number from 1e9 on Unix seconds, any other number seconds from the measurement start.
 * - Compare: `>` `>=` `<` `<=` `==` (`=`) `!=`; `&` masks bits (`data[0] & 0x80`); `changes` (the value changed).
 * - Combine: `and` `or` `not` `( )` (also `&&` `||` `!`); `for 3s` (also `ms`) means "has held for at least that long".
 *
 * Parsing gives every token with its place, so the input box can colour it and let a part be picked again.
 */

import { CLOCK_LITERAL_SOURCE } from '../time/timeLiteral';

export type ConditionTokenKind = 'signal' | 'field' | 'number' | 'string' | 'operator' | 'keyword' | 'paren' | 'duration' | 'time' | 'unknown';
export interface ConditionToken { readonly kind: ConditionTokenKind; readonly text: string; readonly start: number; readonly end: number }
export interface ConditionError { readonly message: string; readonly japanese: string; readonly start: number; readonly end: number }

export type CompareOperator = '>' | '>=' | '<' | '<=' | '==' | '!=';
export type FrameField = 'id' | 'ch' | 'dir' | 'dlc' | 'time';
/** `bracketed`: written in brackets (`[Rx]`), so always a Signal, never a direction name. */
export interface SignalOperand { readonly kind: 'signal'; readonly frame?: string; readonly name: string; readonly bracketed?: true; readonly start: number; readonly end: number }
export type ConditionOperand =
  | SignalOperand
  | { readonly kind: 'number'; readonly value: number; readonly text?: string; readonly start?: number; readonly end?: number }
  /** A wall-clock time (`10:00:00.123`), compared with `time` only. */
  | { readonly kind: 'time'; readonly text: string; readonly start: number; readonly end: number }
  | { readonly kind: 'string'; readonly value: string }
  | { readonly kind: 'field'; readonly field: FrameField }
  | { readonly kind: 'data'; readonly index: number }
  | { readonly kind: 'mask'; readonly value: ConditionOperand; readonly mask: ConditionOperand };
export type ConditionNode =
  | { readonly kind: 'compare'; readonly left: ConditionOperand; readonly operator: CompareOperator; readonly right: ConditionOperand }
  | { readonly kind: 'changes'; readonly signal: SignalOperand }
  | { readonly kind: 'present'; readonly signal: SignalOperand }
  | { readonly kind: 'and' | 'or'; readonly items: readonly ConditionNode[] }
  | { readonly kind: 'not'; readonly item: ConditionNode }
  | { readonly kind: 'hold'; readonly item: ConditionNode; readonly seconds: number };

export interface ParsedCondition { readonly tokens: readonly ConditionToken[]; readonly node?: ConditionNode; readonly error?: ConditionError }

/** Longer inputs are refused rather than read (a pasted log line, not a condition). */
export const CONDITION_MAX_LENGTH = 2000;
const MAX_DEPTH = 64;
const CLOCK_TOKEN = new RegExp(`^${CLOCK_LITERAL_SOURCE}(?![\\w.:])`);
const KEYWORDS = new Set(['and', 'or', 'not', 'for', 'changes']);
const FIELDS = new Set<FrameField>(['id', 'ch', 'dir', 'dlc', 'time']);

const fail = (message: string, japanese: string, start: number, end: number): ConditionError => ({ message, japanese, start, end });

/** Splits the text into tokens; never throws. An unreadable part becomes an `unknown` token and an error. */
export function tokenizeCondition(text: string): { readonly tokens: ConditionToken[]; readonly error?: ConditionError } {
  const tokens: ConditionToken[] = []; let error: ConditionError | undefined;
  const push = (kind: ConditionTokenKind, start: number, end: number) => tokens.push({ kind, text: text.slice(start, end), start, end });
  let at = 0;
  while (at < text.length) {
    const char = text[at];
    if (/\s/.test(char)) { at++; continue; }
    const start = at;
    if (char === '[') {
      // `[Frame].[Signal]` or `[Signal]`: one signal token. A name may hold anything but `]`.
      const close = text.indexOf(']', at + 1);
      if (close < 0) { push('unknown', start, text.length); error ??= fail('Missing "]".', '「]」がありません', start, text.length); break; }
      at = close + 1;
      if (text[at] === '.' && text[at + 1] === '[') {
        const second = text.indexOf(']', at + 2);
        if (second < 0) { push('unknown', start, text.length); error ??= fail('Missing "]".', '「]」がありません', start, text.length); break; }
        at = second + 1;
      }
      push('signal', start, at); continue;
    }
    if (char === '"' || char === '\'' || char === String.fromCharCode(96)) {
      const close = text.indexOf(char, at + 1);
      if (close < 0) { push('unknown', start, text.length); error ??= fail('Missing closing quote.', '閉じる引用符がありません', start, text.length); break; }
      at = close + 1; push('string', start, at); continue;
    }
    const clock = /[0-9]/.test(char) ? CLOCK_TOKEN.exec(text.slice(at)) : null;
    if (clock) { at += clock[0].length; push('time', start, at); continue; }
    if (/[0-9]/.test(char) || (char === '.' && /[0-9]/.test(text[at + 1] ?? '')) || (char === '-' && /[0-9.]/.test(text[at + 1] ?? '') && expectsOperand(tokens))) {
      const match = /^-?(?:0x[0-9a-f]+|(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(ms|s)?(?![\w.])/i.exec(text.slice(at));
      if (!match) { const word = /^[^\s()]+/.exec(text.slice(at))![0]; push('unknown', start, at + word.length); error ??= fail(`Not a number: ${word}`, `数値として読めません: ${word}`, start, at + word.length); at += word.length; continue; }
      at += match[0].length; push(match[1] ? 'duration' : 'number', start, at); continue;
    }
    const two = text.slice(at, at + 2);
    if (['>=', '<=', '==', '!=', '&&', '||'].includes(two)) { at += 2; push(two === '&&' || two === '||' ? 'keyword' : 'operator', start, at); continue; }
    if ('<>=&'.includes(char)) { at++; push('operator', start, at); continue; }
    if (char === '!') { at++; push('keyword', start, at); continue; }
    if (char === '(' || char === ')') { at++; push('paren', start, at); continue; }
    const word = /^[A-Za-z_À-￿][\wÀ-￿]*(?:\.[A-Za-z_À-￿][\wÀ-￿]*)?(?:\[\d+\])?/.exec(text.slice(at));
    if (word) {
      at += word[0].length; const lower = word[0].toLowerCase();
      push(KEYWORDS.has(lower) ? 'keyword' : FIELDS.has(lower as FrameField) || /^data\[\d+\]$/.test(lower) ? 'field' : 'signal', start, at); continue;
    }
    at++; push('unknown', start, at); error ??= fail(`Unexpected "${char}".`, `「${char}」は使えません`, start, at);
  }
  return { tokens, error };
}

function expectsOperand(tokens: readonly ConditionToken[]): boolean {
  const last = tokens[tokens.length - 1];
  return !last || last.kind === 'operator' || last.kind === 'keyword' || (last.kind === 'paren' && last.text === '(');
}

/** Reads a condition. An empty text gives neither a node nor an error. */
export function parseCondition(text: string, options: { readonly signalPresence?: boolean } = {}): ParsedCondition {
  if (text.length > CONDITION_MAX_LENGTH) return { tokens: [], error: fail(`The condition is longer than ${CONDITION_MAX_LENGTH} characters.`, `条件が ${CONDITION_MAX_LENGTH} 文字を超えています`, 0, text.length) };
  const { tokens, error } = tokenizeCondition(text);
  if (error) return { tokens, error };
  if (!tokens.length) return { tokens };
  let at = 0; let depth = 0;
  const peek = () => tokens[at];
  const word = (token: ConditionToken | undefined) => token?.text.toLowerCase();
  const end = text.length;
  const errorAt = (token: ConditionToken | undefined, message: string, japanese: string): never => { throw fail(message, japanese, token?.start ?? end, token?.end ?? end); };
  const isAnd = (token?: ConditionToken) => token?.kind === 'keyword' && (word(token) === 'and' || token.text === '&&');
  const isOr = (token?: ConditionToken) => token?.kind === 'keyword' && (word(token) === 'or' || token.text === '||');
  const isNot = (token?: ConditionToken) => token?.kind === 'keyword' && (word(token) === 'not' || token.text === '!');

  const expression = (): ConditionNode => {
    if (++depth > MAX_DEPTH) errorAt(peek(), 'The condition is nested too deeply.', '条件の入れ子が深すぎます');
    let node = orExpression();
    if (peek()?.kind === 'keyword' && word(peek()) === 'for') {
      const forToken = tokens[at++]; const duration = peek();
      if (duration?.kind !== 'duration' && duration?.kind !== 'number') errorAt(duration ?? forToken, 'Write a time after "for", e.g. for 3s.', '「for」の後に時間を書いてください（例 for 3s）');
      at++; const seconds = durationSeconds(duration!.text);
      if (!(seconds >= 0) || !Number.isFinite(seconds)) errorAt(duration, 'The time must be zero or more.', '時間は 0 以上にしてください');
      node = { kind: 'hold', item: node, seconds };
    }
    depth--; return node;
  };
  const orExpression = (): ConditionNode => {
    const items = [andExpression()];
    while (isOr(peek())) { at++; items.push(andExpression()); }
    return items.length === 1 ? items[0] : { kind: 'or', items };
  };
  const andExpression = (): ConditionNode => {
    const items = [notExpression()];
    while (isAnd(peek())) { at++; items.push(notExpression()); }
    return items.length === 1 ? items[0] : { kind: 'and', items };
  };
  const notExpression = (): ConditionNode => {
    if (isNot(peek())) { at++; if (++depth > MAX_DEPTH) errorAt(peek(), 'The condition is nested too deeply.', '条件の入れ子が深すぎます'); const item = notExpression(); depth--; return { kind: 'not', item }; }
    return primary();
  };
  const primary = (): ConditionNode => {
    const token = peek();
    if (!token) errorAt(undefined, 'The condition ends too early.', '条件が途中で終わっています');
    if (token!.kind === 'paren' && token!.text === '(') {
      at++; const node = expression();
      if (peek()?.kind !== 'paren' || peek()!.text !== ')') errorAt(peek(), 'Missing ")".', '「)」がありません');
      at++; return node;
    }
    const left = operand();
    const next = peek();
    if (next?.kind === 'keyword' && word(next) === 'changes') {
      at++; if (left.kind !== 'signal') errorAt(next, '"changes" needs a Signal before it.', '「changes」の前にはシグナルを書いてください');
      return { kind: 'changes', signal: left as SignalOperand };
    }
    if (options.signalPresence && left.kind === 'signal' && left.bracketed
      && (!next || isAnd(next) || isOr(next) || word(next) === 'for' || (next.kind === 'paren' && next.text === ')'))) {
      return { kind: 'present', signal: left };
    }
    if (next?.kind !== 'operator' || next.text === '&') errorAt(next, next ? `Expected a comparison (> >= < <= == !=) before "${next.text}".` : 'Add a comparison, e.g. > 100.', next ? `「${next.text}」の前に比較（> >= < <= == !=）が必要です` : '比較を書いてください（例 > 100）');
    at++; const operator = (next!.text === '=' ? '==' : next!.text) as CompareOperator;
    const right = operand();
    const clockAt = left.kind === 'time' ? left : right.kind === 'time' ? right : undefined;
    const other = clockAt === left ? right : left;
    if (clockAt && !(other.kind === 'field' && other.field === 'time')) throw fail(`${clockAt.text}: a clock time is compared with time only.`, `${clockAt.text}: 時刻は time とだけ比べられます`, clockAt.start, clockAt.end);
    return { kind: 'compare', left, operator, right };
  };
  const operand = (): ConditionOperand => {
    const value = term();
    if (peek()?.kind === 'operator' && peek()!.text === '&') { at++; return { kind: 'mask', value, mask: term() }; }
    return value;
  };
  const term = (): ConditionOperand => {
    const token = peek();
    if (!token) errorAt(undefined, 'The condition ends too early.', '条件が途中で終わっています');
    at++;
    switch (token!.kind) {
      case 'number': return { kind: 'number', value: Number(token!.text.toLowerCase().startsWith('-0x') ? -parseInt(token!.text.slice(3), 16) : token!.text), text: token!.text, start: token!.start, end: token!.end };
      case 'time': return { kind: 'time', text: token!.text, start: token!.start, end: token!.end };
      case 'string': return { kind: 'string', value: token!.text.slice(1, -1) };
      case 'signal': return signalOperand(token!);
      case 'field': {
        const lower = token!.text.toLowerCase(); const data = /^data\[(\d+)\]$/.exec(lower);
        return data ? { kind: 'data', index: Number(data[1]) } : { kind: 'field', field: lower as FrameField };
      }
      default: return errorAt(token, `Expected a Signal or a value, not "${token!.text}".`, `「${token!.text}」の位置にはシグナルか値を書いてください`);
    }
  };

  try {
    const node = expression();
    if (at < tokens.length) errorAt(tokens[at], `Unexpected "${tokens[at].text}". Join conditions with and / or.`, `「${tokens[at].text}」は読めません。条件は and / or でつないでください`);
    return { tokens, node };
  } catch (caught) {
    if (caught && typeof caught === 'object' && 'japanese' in caught) return { tokens, error: caught as ConditionError };
    throw caught;
  }
}

function signalOperand(token: ConditionToken): SignalOperand {
  const text = token.text;
  if (text.startsWith('[')) {
    const close = text.indexOf(']');
    const first = text.slice(1, close).trim();
    if (close + 1 < text.length) return { kind: 'signal', frame: first, name: text.slice(close + 3, -1).trim(), bracketed: true, start: token.start, end: token.end };
    return { kind: 'signal', name: first, bracketed: true, start: token.start, end: token.end };
  }
  const dot = text.indexOf('.');
  return dot > 0 ? { kind: 'signal', frame: text.slice(0, dot), name: text.slice(dot + 1), start: token.start, end: token.end } : { kind: 'signal', name: text, start: token.start, end: token.end };
}

function durationSeconds(text: string): number {
  const lower = text.toLowerCase();
  if (lower.endsWith('ms')) return Number(lower.slice(0, -2)) / 1000;
  if (lower.endsWith('s')) return Number(lower.slice(0, -1));
  return Number(lower);
}

/** Every Signal the condition reads, in order of appearance. */
export function conditionSignals(node: ConditionNode | undefined, includePresence = true): SignalOperand[] {
  const result: SignalOperand[] = [];
  const operand = (item: ConditionOperand) => { if (item.kind === 'signal') result.push(item); else if (item.kind === 'mask') { operand(item.value); operand(item.mask); } };
  const visit = (item: ConditionNode | undefined) => {
    if (!item) return;
    if (item.kind === 'compare') { operand(item.left); operand(item.right); }
    else if (item.kind === 'changes') result.push(item.signal);
    else if (item.kind === 'present') { if (includePresence) result.push(item.signal); }
    else if ('items' in item) item.items.forEach(visit);
    else visit(item.item);
  };
  visit(node); return result;
}

export function conditionUsesSignalPresence(node: ConditionNode): boolean {
  if (node.kind === 'present') return true;
  if ('items' in node) return node.items.some(conditionUsesSignalPresence);
  return (node.kind === 'hold' || node.kind === 'not') && conditionUsesSignalPresence(node.item);
}

/** True when the condition reads frame fields or tests whether a frame carries a Signal. */
export function conditionUsesFrameFields(node: ConditionNode | undefined, includeTime = true): boolean {
  const operand = (item: ConditionOperand): boolean => (item.kind === 'field' && (includeTime || item.field !== 'time'))
    || item.kind === 'data' || (item.kind === 'mask' && (operand(item.value) || operand(item.mask)));
  const visit = (item: ConditionNode | undefined): boolean => {
    if (!item) return false;
    if (item.kind === 'compare') return operand(item.left) || operand(item.right);
    if (item.kind === 'present') return true;
    if (item.kind === 'changes') return false;
    if ('items' in item) return item.items.some(visit);
    return visit(item.item);
  };
  return visit(node);
}

/** A Signal a condition can name: its own name, and what its frame (or group) can be called. */
export interface ConditionSignalName {
  readonly id: string; readonly name: string; readonly unit?: string; readonly hasValueLabels?: boolean;
  /** The Frame's name, the MF4 channel group or the Plugin group. */
  readonly frame?: string;
  /** Other ways to write the frame (its CAN ID), the one to offer first. */
  readonly frameIds?: readonly string[];
  /** The frame it is received in; absent for a Signal of a group. */
  readonly frameRef?: { readonly canId: number; readonly extended: boolean };
  /** Defined in a received frame, but without values in this log: it only tells which frames its name belongs to. */
  readonly absent?: true;
}

/** What tells frames apart (`e:217056256`): Signals with the same key come in the same frame. */
export function frameKeyOf(frame: { readonly canId: number; readonly extended?: boolean }): string { return `${frame.extended ? 'e' : 's'}:${frame.canId}`; }
/** The frame, or else the group, a Signal belongs to. */
export function signalFrameKey(name: ConditionSignalName): string {
  return name.frameRef ? frameKeyOf(name.frameRef) : name.frame !== undefined ? `group:${name.frame}` : `signal:${name.id}`;
}

/**
 * Whether what is written before the Signal's name stands for its frame. Every way to name a frame is decided here:
 * another kind of element is added to this test.
 */
export function namesFrame(name: ConditionSignalName, written: string, equal: (a: string, b: string) => boolean = (a, b) => a === b): boolean {
  return (name.frame !== undefined && equal(name.frame, written)) || (name.frameIds?.some((id) => equal(id, written)) ?? false);
}

const sameIgnoringCase = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Every Signal a written name stands for: exact spelling first, then ignoring case. */
export function matchSignals(operand: Pick<SignalOperand, 'frame' | 'name'>, names: readonly ConditionSignalName[]): readonly ConditionSignalName[] {
  const pick = (equal: (a: string, b: string) => boolean) => names.filter((item) => equal(item.name, operand.name) && (operand.frame === undefined || namesFrame(item, operand.frame, equal)));
  const measured = (found: readonly ConditionSignalName[]) => found.some((item) => !item.absent) ? found : undefined;
  return measured(pick((a, b) => a === b)) ?? measured(pick(sameIgnoringCase)) ?? [];
}

/** The Signals a reference alone (`[Frame].[Signal]`) stands for that have values; none when it is no reference. */
export function referencedSignals(text: string, names: readonly ConditionSignalName[]): readonly ConditionSignalName[] {
  const { tokens, error } = tokenizeCondition(text);
  return error || tokens.length !== 1 || tokens[0].kind !== 'signal' ? [] : matchSignals(signalOperand(tokens[0]), names).filter((item) => !item.absent);
}

/**
 * The shortest way to write a Signal's frame that tells it from the others of `among` (the Signals of its name): the
 * frame's name, else its CAN ID.
 */
export function distinctFrame(name: ConditionSignalName, among: readonly ConditionSignalName[]): string | undefined {
  const ways = [...(name.frame === undefined ? [] : [name.frame]), ...(name.frameIds ?? [])];
  return ways.find((frame) => { const found = matchSignals({ frame, name: name.name }, among); return found.length > 0 && found.every((item) => item.id === name.id); }) ?? name.frameIds?.[0] ?? name.frame;
}

/** The Signals each operand of a condition stands for. */
export type ResolvedSignals = ReadonlyMap<SignalOperand, readonly ConditionSignalName[]>;

/** Resolves every Signal of a parsed condition; the first one the log does not have is returned as the error. */
export function resolveConditionSignals(node: ConditionNode, names: readonly ConditionSignalName[]): { readonly signals: ResolvedSignals } | { readonly error: ConditionError } {
  const signals = new Map<SignalOperand, readonly ConditionSignalName[]>();
  const directions = directionNames(node);
  for (const operand of conditionSignals(node)) {
    // `dir == Tx`: beside `dir`, bare Rx and Tx are always direction names, also in a log with Signals of those names, so a
    // part means the same alone and joined to others (C191); `[Tx]` is a Signal. Elsewhere they are names of the log's
    // Signals, or direction names when it has none.
    if (directions.has(operand)) continue;
    if (!operand.bracketed && operand.frame === undefined && /^(rx|tx)$/i.test(operand.name) && !names.some((item) => item.name.toLowerCase() === operand.name.toLowerCase())) continue;
    const found = matchSignals(operand, names);
    if (!found.length) {
      const label = operand.frame !== undefined ? `[${operand.frame}].[${operand.name}]` : `[${operand.name}]`;
      return { error: fail(`${label}: not in this log`, `${label}: このログにはありません`, operand.start, operand.end) };
    }
    signals.set(operand, found);
  }
  return { signals };
}

/** The bare `Rx` and `Tx` compared with `dir` (`dir == Rx`, `Tx != dir`): direction names, never Signals. */
function directionNames(node: ConditionNode): ReadonlySet<SignalOperand> {
  const result = new Set<SignalOperand>();
  const bare = (item: ConditionOperand): item is SignalOperand => item.kind === 'signal' && !item.bracketed && item.frame === undefined && /^(rx|tx)$/i.test(item.name);
  const isDir = (item: ConditionOperand) => item.kind === 'field' && item.field === 'dir';
  const visit = (item: ConditionNode) => {
    if (item.kind === 'compare') { if (isDir(item.left) && bare(item.right)) result.add(item.right); if (isDir(item.right) && bare(item.left)) result.add(item.left); }
    else if ('items' in item) item.items.forEach(visit);
    else if (item.kind === 'hold' || item.kind === 'not') visit(item.item);
  };
  visit(node); return result;
}

/** How a Signal is written in a condition: `[Frame].[Signal]`, or `[Signal]` when no frame is known. */
export function signalReference(name: Pick<ConditionSignalName, 'frame' | 'name'>): string {
  const clean = (text: string) => text.replace(/\]/g, '');
  return name.frame ? `[${clean(name.frame)}].[${clean(name.name)}]` : `[${clean(name.name)}]`;
}

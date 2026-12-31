/**
 * The condition language shared by the RAW Log, the Table and Visualize's condition search, e.g.
 * `[EngineData].[EngSpeed] > 3000 while [Gear] == "D" for 3s`.
 *
 *     expr = cond [ "while" cond ] ;          cond = or [ "for" duration ] ;
 *     or = and { "or" and } ;                 and = not { "and" not } ;            not = "not" not | primary ;
 *     primary = "(" expr ")" | "frames" | element | comparison | text | regex | state word ;
 *     comparison = value op value | element "changes" ;    value = unary [ "&" unary ] ;
 *     element = identifier [ "." identifier ] ;            identifier = "[" name [ "(" options ")" ] "]" ;
 *
 * - Elements: `[X]` is every Frame and every Signal named X, `[Frame].[Signal]` a Signal of a Frame; brackets may be left
 *   out of a plain name. `*` stands for any characters, `]]` for a `]`. Options narrow an element: see `ElementOptions`.
 * - Fields: `id`, `ch`, `dir`, `dlc`, `data[n]` (byte n), `time`, and the Frame's `tag` and `node`.
 * - `time` is compared with a time read by how it is written (see `timestampOfTimeLiteral`): `10:00:00.123` is the
 *   wall-clock time, a number from 1e9 on Unix seconds, any other number seconds from the measurement start.
 * - Compare: `>` `>=` `<` `<=` `==` (`=`) `!=`; `&` masks bits (`data[0] & 0x80`); `changes` (the value changed).
 * - Combine: `and` `or` `not` `( )` (also `&&` `||` `!`); `for 3s` (also `ms`) means "has held for at least that long".
 * - `A while B`: A judged by the row itself, B by the values last received up to it.
 *
 * Parsing gives every token with its place, so the input box can colour it and let a part be picked again.
 */

import { CLOCK_LITERAL_SOURCE } from '../time/timeLiteral';
import { FRAME_KINDS, type FrameKind } from '../frame/frameKinds';
import type { FrameTags } from '../frame/frameTags';
import { isOfPgn, j1939SourceAddress } from '../frame/j1939';

export type ConditionTokenKind = 'signal' | 'field' | 'number' | 'string' | 'operator' | 'keyword' | 'paren' | 'duration' | 'time' | 'unknown';
export interface ConditionToken { readonly kind: ConditionTokenKind; readonly text: string; readonly start: number; readonly end: number }
export interface ConditionError { readonly message: string; readonly japanese: string; readonly start: number; readonly end: number }

export type CompareOperator = '>' | '>=' | '<' | '<=' | '==' | '!=';
export type FrameField = 'id' | 'ch' | 'dir' | 'dlc' | 'time' | 'tag' | 'node';
/** What the options in an element's last ( ) ask for; all of them apply. */
export interface ElementOptions {
  /** `frame` / `signal`: the name is read only as that. */
  readonly only?: 'frame' | 'signal';
  /** `standard`, `extended`, `pgn`: how the Frame definition is identified. */
  readonly idKind?: FrameKind;
  readonly id?: { readonly canId: number; readonly extended: boolean };
  readonly pgn?: number; readonly source?: number;
  readonly channel?: number; readonly direction?: 'Rx' | 'Tx';
  /** The Frame has every one of them. */
  readonly tags?: readonly string[];
  readonly node?: string;
}
/** `bracketed`: written in brackets (`[Rx]`), so always a Signal, never a direction name. `options` are of the Frame side. */
export interface SignalOperand { readonly kind: 'signal'; readonly frame?: string; readonly name: string; readonly options?: ElementOptions; readonly bracketed?: true; readonly start: number; readonly end: number }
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
  /** An element alone: the row is of that Frame, or carries that Signal. */
  | { readonly kind: 'present'; readonly signal: SignalOperand }
  /** Every received frame. */
  | { readonly kind: 'frames' }
  /** A keyword, as the RAW Log searches it. */
  | { readonly kind: 'text'; readonly value: string; readonly regex: boolean }
  /** `decoded`, `e2e errors`, `bus events`. */
  | { readonly kind: 'state'; readonly state: 'decoded' | 'e2e' | 'bus' }
  | { readonly kind: 'and' | 'or'; readonly items: readonly ConditionNode[] }
  | { readonly kind: 'not'; readonly item: ConditionNode }
  | { readonly kind: 'hold'; readonly item: ConditionNode; readonly seconds: number }
  | { readonly kind: 'while'; readonly left: ConditionNode; readonly right: ConditionNode };

export interface ParsedCondition { readonly tokens: readonly ConditionToken[]; readonly node?: ConditionNode; readonly error?: ConditionError }
export interface ParseOptions {
  /** An element, a text or a state word may stand alone (row conditions). */
  readonly signalPresence?: boolean;
  /** A Frame definition's own condition (ACTIVE WHEN): names are its Signals as they are, without options or the row words. */
  readonly definition?: boolean;
}

/** Longer inputs are refused rather than read (a pasted log line, not a condition). */
export const CONDITION_MAX_LENGTH = 2000;
const MAX_DEPTH = 64;
const CLOCK_TOKEN = new RegExp(`^${CLOCK_LITERAL_SOURCE}(?![\\w.:])`);
const KEYWORDS = new Set(['and', 'or', 'not', 'for', 'changes', 'while']);
const FIELDS = new Set<string>(['id', 'ch', 'dir', 'dlc', 'time', 'tag', 'node']);
/** Words a Frame definition's own condition keeps as Signal names. */
const ROW_WORDS = new Set(['while', 'tag', 'node', 'frames']);
const BARE_WORD = '[A-Za-z_\u00c0-\uffff][\\w\u00c0-\uffff]*';
const WORD = new RegExp(`^${BARE_WORD}(?:\\.${BARE_WORD})?(?:\\[\\d+\\])?`);
const LAST_WORD = new RegExp(`^\\.${BARE_WORD}`);

const fail = (message: string, japanese: string, start: number, end: number): ConditionError => ({ message, japanese, start, end });

/** Where the `[ ]` opened at `at` ends (after its `]`; `]]` is a `]` of the name), or -1. */
export function bracketEnd(text: string, at: number): number {
  for (let close = text.indexOf(']', at + 1); close >= 0; close = text.indexOf(']', close + 2)) if (text[close + 1] !== ']') return close + 1;
  return -1;
}

/** Splits the text into tokens; never throws. An unreadable part becomes an `unknown` token and an error. */
export function tokenizeCondition(text: string, options: Pick<ParseOptions, 'definition'> = {}): { readonly tokens: ConditionToken[]; readonly error?: ConditionError } {
  const tokens: ConditionToken[] = []; let error: ConditionError | undefined;
  const push = (kind: ConditionTokenKind, start: number, end: number) => tokens.push({ kind, text: text.slice(start, end), start, end });
  let at = 0;
  while (at < text.length) {
    const char = text[at];
    if (/\s/.test(char)) { at++; continue; }
    const start = at;
    const word = char === '[' ? null : WORD.exec(text.slice(at));
    if (char === '[' || word && !word[0].includes('.') && !word[0].endsWith(']') && text.startsWith('.[', at + word[0].length)) {
      // `[Frame].[Signal]` or `[Signal]`: one signal token. A name may hold anything (a `]` is written `]]`).
      at = word ? at + word[0].length : bracketEnd(text, at);
      if (at > 0 && text[at] === '.' && text[at + 1] === '[') at = bracketEnd(text, at + 1);
      else if (at > 0 && text[at] === '.') at += LAST_WORD.exec(text.slice(at))?.[0].length ?? 0;
      if (at < 0) { push('unknown', start, text.length); error ??= fail('Missing "]".', '「]」がありません', start, text.length); break; }
      push('signal', start, at); continue;
    }
    if (char === '"' || char === '\'' || char === String.fromCharCode(96)) {
      const escaped = char === '"' ? /^"(?:[^"\\]|\\.)*"/.exec(text.slice(at)) : null;
      const close = escaped ? at + escaped[0].length - 1 : text.indexOf(char, at + 1);
      if (close < 0) { push('unknown', start, text.length); error ??= fail('Missing closing quote.', '閉じる引用符がありません', start, text.length); break; }
      at = close + 1; push('string', start, at); continue;
    }
    const regex = char === '/' && !options.definition && expectsOperand(tokens) ? /^\/(?:[^/\\]|\\.)+\//.exec(text.slice(at)) : null;
    if (regex) { at += regex[0].length; push('string', start, at); continue; }
    const clock = /[0-9]/.test(char) ? CLOCK_TOKEN.exec(text.slice(at)) : null;
    if (clock) { at += clock[0].length; push('time', start, at); continue; }
    if (/[0-9]/.test(char) || (char === '.' && /[0-9]/.test(text[at + 1] ?? '')) || (char === '-' && /[0-9.]/.test(text[at + 1] ?? '') && expectsOperand(tokens))) {
      const match = /^-?(?:0x[0-9a-f]+|(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(ms|s)?(?![\w.])/i.exec(text.slice(at));
      if (!match) { const part = /^[^\s()]+/.exec(text.slice(at))![0]; push('unknown', start, at + part.length); error ??= fail(`Not a number: ${part}`, `数値として読めません: ${part}`, start, at + part.length); at += part.length; continue; }
      at += match[0].length; push(match[1] ? 'duration' : 'number', start, at); continue;
    }
    const two = text.slice(at, at + 2);
    if (['>=', '<=', '==', '!=', '&&', '||'].includes(two)) { at += 2; push(two === '&&' || two === '||' ? 'keyword' : 'operator', start, at); continue; }
    if ('<>=&'.includes(char)) { at++; push('operator', start, at); continue; }
    if (char === '!') { at++; push('keyword', start, at); continue; }
    if (char === '(' || char === ')') { at++; push('paren', start, at); continue; }
    if (word) {
      at += word[0].length; const lower = word[0].toLowerCase(); const name = options.definition && ROW_WORDS.has(lower);
      push(name ? 'signal' : KEYWORDS.has(lower) ? 'keyword' : FIELDS.has(lower) || /^data\[\d+\]$/.test(lower) ? 'field' : 'signal', start, at); continue;
    }
    at++; push('unknown', start, at); error ??= fail(`Unexpected "${char}".`, `「${char}」は使えません`, start, at);
  }
  return { tokens, error };
}

function expectsOperand(tokens: readonly ConditionToken[]): boolean {
  const last = tokens[tokens.length - 1];
  return !last || last.kind === 'operator' || (last.kind === 'keyword' && !/^changes$/i.test(last.text)) || (last.kind === 'paren' && last.text === '(');
}

/** Where each node of a parsed condition is written. */
const spans = new WeakMap<ConditionNode, { readonly start: number; readonly end: number }>();
export function conditionSpan(node: ConditionNode): { readonly start: number; readonly end: number } { return spans.get(node) ?? { start: 0, end: 0 }; }

/** Reads a condition. An empty text gives neither a node nor an error. */
export function parseCondition(text: string, options: ParseOptions = {}): ParsedCondition {
  if (text.length > CONDITION_MAX_LENGTH) return { tokens: [], error: fail(`The condition is longer than ${CONDITION_MAX_LENGTH} characters.`, `条件が ${CONDITION_MAX_LENGTH} 文字を超えています`, 0, text.length) };
  const { tokens, error } = tokenizeCondition(text, options);
  if (error) return { tokens, error };
  if (!tokens.length) return { tokens };
  let at = 0; let depth = 0;
  const peek = () => tokens[at];
  const word = (token: ConditionToken | undefined) => token?.text.toLowerCase();
  const end = text.length;
  const errorAt = (token: Pick<ConditionToken, 'start' | 'end'> | undefined, message: string, japanese: string): never => { throw fail(message, japanese, token?.start ?? end, token?.end ?? end); };
  const isAnd = (token?: ConditionToken) => token?.kind === 'keyword' && (word(token) === 'and' || token.text === '&&');
  const isOr = (token?: ConditionToken) => token?.kind === 'keyword' && (word(token) === 'or' || token.text === '||');
  const isNot = (token?: ConditionToken) => token?.kind === 'keyword' && (word(token) === 'not' || token.text === '!');
  const isWhile = (token?: ConditionToken) => token?.kind === 'keyword' && word(token) === 'while';
  /** Whether what was just read stands alone: nothing compares it. */
  const standsAlone = () => { const next = peek(); return !next || isAnd(next) || isOr(next) || isWhile(next) || word(next) === 'for' || (next.kind === 'paren' && next.text === ')'); };
  const spanned = <T extends ConditionNode>(node: T, from: number): T => { spans.set(node, { start: from, end: tokens[at - 1].end }); return node; };
  const startOf = () => peek()?.start ?? end;

  const expression = (): ConditionNode => {
    if (++depth > MAX_DEPTH) errorAt(peek(), 'The condition is nested too deeply.', '条件の入れ子が深すぎます');
    const from = startOf();
    if (isWhile(peek())) {
      const rest = text.slice(peek().end).trim();
      errorAt(peek(), `Nothing to show before "while". Write: frames while ${rest || '…'}`, `「while」の前に、表示する行の条件がありません。例: frames while ${rest || '…'}`);
    }
    let node = condition();
    if (isWhile(peek())) {
      at++; const right = condition();
      if (isWhile(peek())) errorAt(peek(), 'Write "while" once; use ( ) for another.', '「while」は1つだけ書けます。もう1つ使うときは ( ) で分けてください');
      const problem = momentProblem(right, text, 'while'); if (problem) throw problem;
      node = spanned({ kind: 'while', left: node, right }, from);
    }
    depth--; return node;
  };
  const condition = (): ConditionNode => {
    const from = startOf(); let node = orExpression();
    if (peek()?.kind === 'keyword' && word(peek()) === 'for') {
      const forToken = tokens[at++]; const duration = peek();
      if (duration?.kind !== 'duration' && duration?.kind !== 'number') errorAt(duration ?? forToken, 'Write a time after "for", e.g. for 3s.', '「for」の後に時間を書いてください（例 for 3s）');
      at++; const seconds = durationSeconds(duration!.text);
      if (!(seconds >= 0) || !Number.isFinite(seconds)) errorAt(duration, 'The time must be zero or more.', '時間は 0 以上にしてください');
      if (containsWhile(node)) errorAt(forToken, '"for" cannot be put on ( … while … ). Put it on one side of "while".', '( … while … ) に「for」は付けられません。「while」のどちらかの側に付けてください');
      const lacking = withoutValue(node);
      if (lacking) errorAt(conditionSpan(lacking), `"for" needs a value condition${node.kind === 'or' ? ' on every side of "or"' : ''}, e.g. [Speed] > 50 for 3s.`, `「for」には値の条件が必要です${node.kind === 'or' ? '（or のどちら側にも）' : ''}。例: [Speed] > 50 for 3s`);
      node = spanned({ kind: 'hold', item: node, seconds }, from);
    }
    return node;
  };
  const orExpression = (): ConditionNode => {
    const from = startOf(); const items = [andExpression()];
    while (isOr(peek())) { at++; items.push(andExpression()); }
    return items.length === 1 ? items[0] : spanned({ kind: 'or', items }, from);
  };
  const andExpression = (): ConditionNode => {
    const from = startOf(); const items = [notExpression()];
    while (isAnd(peek())) { at++; items.push(notExpression()); }
    return items.length === 1 ? items[0] : spanned({ kind: 'and', items }, from);
  };
  const notExpression = (): ConditionNode => {
    if (isNot(peek())) { const from = startOf(); at++; if (++depth > MAX_DEPTH) errorAt(peek(), 'The condition is nested too deeply.', '条件の入れ子が深すぎます'); const item = notExpression(); depth--; return spanned({ kind: 'not', item }, from); }
    return primary();
  };
  const primary = (): ConditionNode => {
    const token = peek(); const from = startOf();
    if (!token) errorAt(undefined, 'The condition ends too early.', '条件が途中で終わっています');
    if (token!.kind === 'paren' && token!.text === '(') {
      at++; const node = expression();
      if (peek()?.kind !== 'paren' || peek()!.text !== ')') errorAt(peek(), 'Missing ")".', '「)」がありません');
      at++; return node;
    }
    if (isWhile(token)) {
      const before = tokens[at - 1]; const name = before?.text ?? '';
      errorAt(before, `Remove "${name}": "while" already joins both sides.`, `「${name}」は不要です。「while」だけで左右をつなぎます`);
    }
    if (!options.definition) { const alone = wordOrText(); if (alone) return spanned(alone, from); }
    const left = operand();
    const next = peek();
    if (next?.kind === 'keyword' && word(next) === 'changes') {
      at++; if (left.kind !== 'signal') errorAt(next, '"changes" needs a Signal before it.', '「changes」の前にはシグナルを書いてください');
      return spanned({ kind: 'changes', signal: left as SignalOperand }, from);
    }
    if (options.signalPresence && left.kind === 'signal' && standsAlone()) return spanned({ kind: 'present', signal: left }, from);
    if (next?.kind !== 'operator' || next.text === '&') errorAt(next, next ? `Expected a comparison (> >= < <= == !=) before "${next.text}".` : 'Add a comparison, e.g. > 100.', next ? `「${next.text}」の前に比較（> >= < <= == !=）が必要です` : '比較を書いてください（例 > 100）');
    at++; const operator = (next!.text === '=' ? '==' : next!.text) as CompareOperator;
    const rightToken = peek(); const right = operand();
    const clockAt = left.kind === 'time' ? left : right.kind === 'time' ? right : undefined;
    const other = clockAt === left ? right : left;
    if (clockAt && !(other.kind === 'field' && other.field === 'time')) throw fail(`${clockAt.text}: a clock time is compared with time only.`, `${clockAt.text}: 時刻は time とだけ比べられます`, clockAt.start, clockAt.end);
    checkText(left, operator, right, { left: token!, operator: next!, right: rightToken! });
    return spanned({ kind: 'compare', left, operator, right }, from);
  };
  /** `tag` and `node` are texts, and texts have no order. */
  const checkText = (left: ConditionOperand, operator: CompareOperator, right: ConditionOperand, at: { readonly left: ConditionToken; readonly operator: ConditionToken; readonly right: ConditionToken }) => {
    if (options.definition) return;
    const name = (item: ConditionOperand) => item.kind === 'field' && (item.field === 'tag' || item.field === 'node') ? item.field : undefined;
    const field = name(left) ?? name(right); const equality = operator === '==' || operator === '!=';
    if (field) {
      const [own, value, valueAt] = name(left) ? [at.left, right, at.right] : [at.right, left, at.left];
      const asSignal = name(left) ? `[${own.text}] ${operator} ${valueAt.text}` : `${valueAt.text} ${operator} [${own.text}]`;
      if (!equality) errorAt(at.operator, `${field} is compared with == or != only. For a Signal named "${own.text}", write ${asSignal}`, `${field} は == と != でだけ比べられます。「${own.text}」という名前のシグナルは ${asSignal} と書いてください`);
      if (value.kind !== 'string') errorAt(valueAt, `Write the ${field} in quotes, e.g. ${field} == "${valueAt.text.replace(/^\[|\]$/g, '')}".`, `${field} の名前は引用符で囲んでください（例 ${field} == "${valueAt.text.replace(/^\[|\]$/g, '')}"）`);
    }
    if (!equality && (left.kind === 'string' || right.kind === 'string')) errorAt(at.operator, 'A text has no order: compare it with == or !=.', '文字には大小がありません。== か != で比べてください');
  };
  /** `frames`, a state word, a text or a regular expression standing alone. */
  const wordOrText = (): ConditionNode | undefined => {
    const token = peek()!; const next = tokens[at + 1]; const lower = word(token)!;
    if (token.kind === 'signal' && lower === 'frames') {
      at++;
      if (!standsAlone()) errorAt(token, 'frames stands for every received frame. For a Signal of that name, write [frames].', 'frames は受信したすべてのフレームを表します。その名前のシグナルは [frames] と書いてください');
      return { kind: 'frames' };
    }
    if (!options.signalPresence) return undefined;
    if (token.kind === 'string' && next?.kind !== 'operator') {
      at++; if (!standsAlone()) return errorAt(peek(), `Unexpected "${peek()!.text}". Join conditions with and / or.`, `「${peek()!.text}」は読めません。条件は and / or でつないでください`);
      const regex = token.text.startsWith('/'); const value = token.text.slice(1, -1);
      if (regex) try { void new RegExp(value, 'i'); } catch { errorAt(token, 'Invalid Regular Expression', '正規表現が不正です'); }
      return { kind: 'text', value: token.text.startsWith('"') ? value.replace(/\\(.)/g, '$1') : value, regex };
    }
    if (token.kind !== 'signal' || token.text.startsWith('[')) return undefined;
    const pair = next?.kind === 'signal' ? word(next) : undefined;
    const state = lower === 'e2e' && /^errors?$/.test(pair ?? '') ? 'e2e' : lower === 'bus' && /^events?$/.test(pair ?? '') ? 'bus' : undefined;
    if (state) { at += 2; if (standsAlone()) return { kind: 'state', state }; at -= 2; }
    if (lower === 'decoded') { at++; if (standsAlone()) return { kind: 'state', state: 'decoded' }; at--; }
    return undefined;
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
      case 'string': {
        if (token!.text.startsWith('/')) errorAt(token, 'A regular expression stands alone; it is not compared.', '正規表現は単独で書きます。比較には使えません');
        const value = token!.text.slice(1, -1); return { kind: 'string', value: token!.text.startsWith('"') ? value.replace(/\\"/g, '"') : value };
      }
      case 'signal': return signalOperand(token!, options.definition);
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

/** An element as written. Throws a ConditionError for options that cannot be read. */
function signalOperand(token: ConditionToken, definition = false): SignalOperand {
  const { text, start, end } = token; const parts: { readonly text: string; readonly bracketed: boolean }[] = [];
  if (!text.includes('[')) { const dot = text.indexOf('.'); parts.push(...(dot > 0 ? [text.slice(0, dot), text.slice(dot + 1)] : [text]).map((name) => ({ text: name, bracketed: false }))); }
  else for (let at = 0; at < text.length; at++) {
    const close = text[at] === '[' ? bracketEnd(text, at) : -1;
    if (close > 0) { parts.push({ text: text.slice(at + 1, close - 1).replace(/\]\]/g, ']').trim(), bracketed: true }); at = close; }
    else { const name = /^[^.]*(?:\[\d+\])?/.exec(text.slice(at))![0]; parts.push({ text: name, bracketed: false }); at += name.length; }
  }
  const bracketed = parts.some((part) => part.bracketed) ? { bracketed: true as const } : {};
  const read = parts.map((part) => part.bracketed && !definition ? readIdentifier(part.text, token) : { name: part.text });
  if (read.length === 1) { const [{ name, options }] = read; return { kind: 'signal', name, ...(options ? { options } : {}), ...bracketed, start, end }; }
  const [frame, signal] = read;
  if (signal.options && Object.keys(signal.options).some((key) => key !== 'only') || signal.options?.only === 'frame') {
    const written = parts[1].text.slice(signal.name.length).trim();
    throw fail(`Options go on the Frame: [${frame.name}${written}].[${signal.name}]`, `絞り込みはフレーム側に書いてください: [${frame.name}${written}].[${signal.name}]`, start, end);
  }
  if (frame.options?.only === 'signal') throw fail(`[${parts[0].text}] stands for a Frame here: remove "signal".`, `[${parts[0].text}] はここではフレームです。「signal」を外してください`, start, end);
  return { kind: 'signal', frame: frame.name, name: signal.name, ...(frame.options ? { options: frame.options } : {}), ...bracketed, start, end };
}

const OPTION_WORDS = ['frame', 'signal', ...FRAME_KINDS] as const;
const OPTION_KEYS = ['id', 'pgn', 'sa', 'ch', 'dir', 'tag', 'node'] as const;
export const ELEMENT_OPTIONS_TEXT = 'standard, extended, pgn, id:100, pgn:F004, sa:00, ch:1, dir:rx, tag:…, node:…, frame, signal';

/** The name and options of what is inside [ ]. The last ( ) holds options only when everything in it is one. */
function readIdentifier(text: string, token: ConditionToken): { readonly name: string; readonly options?: ElementOptions } {
  const at = lastGroup(text); if (at < 0) return { name: text };
  const inside = text.slice(at + 1, -1); const name = text.slice(0, at).trimEnd();
  const parts = splitOptions(inside).map((part) => {
    const lower = part.toLowerCase(); const single = OPTION_WORDS.find((item) => item === lower); if (single) return { key: single, value: undefined, text: part };
    const pair = /^([a-z]+)\s*:\s*(.*)$/is.exec(part); const key = pair && OPTION_KEYS.find((item) => item === pair[1].toLowerCase());
    return key ? { key, value: pair![2].trim(), text: part } : undefined;
  });
  if (inside.trim() && parts.some((part) => !part)) return { name: text };
  const refuse = (message: string, japanese: string): never => { throw fail(message, japanese, token.start, token.end); };
  const only = parts.length === 1 ? parts[0] : undefined;
  if (!name) {
    const field = only && (only.key === 'tag' || only.key === 'node') && only.value ? [` or ${only.key} == "${only.value}"`, `、または ${only.key} == "${only.value}"`] : ['', ''];
    refuse(`Write a name before the options: [*(${inside.trim()})]${field[0]}`, `絞り込みの前に名前が必要です: [*(${inside.trim()})]${field[1]}`);
  }
  if (!inside.trim()) return { name };
  const options: { -readonly [K in keyof ElementOptions]: ElementOptions[K] } = {}; const tags: string[] = []; const seen = new Set<string>();
  for (const part of parts as { readonly key: typeof OPTION_WORDS[number] | typeof OPTION_KEYS[number]; readonly value?: string; readonly text: string }[]) {
    const { key, value = '' } = part;
    const kind = key === 'frame' || key === 'signal' ? 'frame / signal' : part.value === undefined ? FRAME_KINDS.join(' / ') : key;
    if (kind !== 'tag') {
      if (seen.has(kind)) {
        const rest = parts.filter((item) => item !== part).map((item) => item!.text).join(', '); const other = parts.filter((item) => item === part || !(item!.key === key)).map((item) => item!.text).join(', ');
        refuse(`Write ${kind} once. For either, use "or": [${name}(${rest})] or [${name}(${other})]`, `${kind} は1つだけ書けます。どちらかにするときは or でつないでください: [${name}(${rest})] or [${name}(${other})]`);
      }
      seen.add(kind);
    }
    const bad = (example: string) => refuse(`${part.text}: write it as ${example}.`, `${part.text}: ${example} のように書いてください`);
    if (kind === 'frame / signal') options.only = key as 'frame' | 'signal';
    else if (part.value === undefined) options.idKind = key as FrameKind;
    else if (key === 'id') options.id = hexCanId(value) ?? bad('id:100, id:100x (extended)');
    else if (key === 'pgn' || key === 'sa') {
      const number = /^(?:0x)?([0-9a-f]+)$/i.exec(value); const read = number ? parseInt(number[1], 16) : Number.NaN;
      if (!(read <= (key === 'pgn' ? 0x3ffff : 0xff))) bad(key === 'pgn' ? 'pgn:F004' : 'sa:0B');
      if (key === 'pgn') options.pgn = read; else options.source = read;
    } else if (key === 'ch') { if (!/^\d{1,10}$/.test(value)) bad('ch:1'); options.channel = Number(value); }
    else if (key === 'dir') { if (!/^(rx|tx)$/i.test(value)) bad('dir:rx, dir:tx'); options.direction = value.toLowerCase() === 'rx' ? 'Rx' : 'Tx'; }
    else if (!value) bad(`${key}:…`);
    else if (key === 'tag') tags.push(value); else options.node = value;
  }
  if (tags.length) options.tags = tags;
  return { name, options };
}

/** Where the ( ) that ends the text opens, by its nesting; -1 without one. */
function lastGroup(text: string): number {
  if (!text.endsWith(')')) return -1;
  let depth = 0;
  for (let at = text.length - 1; at >= 0; at--) { if (text[at] === ')') depth++; else if (text[at] === '(' && --depth === 0) return at; }
  return -1;
}
/** The options in a ( ), split at its own commas. */
function splitOptions(text: string): string[] {
  const parts: string[] = []; let depth = 0; let from = 0;
  for (let at = 0; at < text.length; at++) { if (text[at] === '(') depth++; else if (text[at] === ')') depth--; else if (text[at] === ',' && depth === 0) { parts.push(text.slice(from, at).trim()); from = at + 1; } }
  return [...parts, text.slice(from).trim()];
}

/** A CAN ID written in hexadecimal: `100` standard, `100x` or above 7FF extended, `0x` before it optional. */
function hexCanId(text: string): { readonly canId: number; readonly extended: boolean } | undefined {
  const match = /^0x$/i.test(text) ? null : /^(?:0x)?([0-9a-f]{1,16})(x?)$/i.exec(text); if (!match) return undefined;
  const canId = parseInt(match[1], 16);
  return canId <= 0x1fffffff ? { canId, extended: match[2] !== '' || canId > 0x7ff } : undefined;
}

function durationSeconds(text: string): number {
  const lower = text.toLowerCase();
  if (lower.endsWith('ms')) return Number(lower.slice(0, -2)) / 1000;
  if (lower.endsWith('s')) return Number(lower.slice(0, -1));
  return Number(lower);
}

/** The conditions a condition is made of, one level down. */
export function conditionParts(node: ConditionNode): readonly ConditionNode[] {
  return node.kind === 'and' || node.kind === 'or' ? node.items : node.kind === 'not' || node.kind === 'hold' ? [node.item] : node.kind === 'while' ? [node.left, node.right] : [];
}
/** Calls `visit` for the condition and everything in it. */
export function walkCondition(node: ConditionNode, visit: (node: ConditionNode) => void): void { visit(node); for (const part of conditionParts(node)) walkCondition(part, visit); }
export function containsWhile(node: ConditionNode): boolean { return node.kind === 'while' || conditionParts(node).some(containsWhile); }

/** The operands of a comparison, those of its masks included. */
export function compareOperands(node: Extract<ConditionNode, { kind: 'compare' }>): readonly ConditionOperand[] {
  const flat = (item: ConditionOperand): readonly ConditionOperand[] => item.kind === 'mask' ? [...flat(item.value), ...flat(item.mask)] : [item];
  return [...flat(node.left), ...flat(node.right)];
}
const SELECTING_FIELDS = new Set<FrameField>(['id', 'ch', 'dir', 'tag', 'node']);
/** A comparison that only says which frames are meant (`ch == 1`, `tag == "X"`), as opposed to one of values. */
export function isFilterComparison(node: Extract<ConditionNode, { kind: 'compare' }>): boolean {
  const directions = directionNames(node); const operands = compareOperands(node);
  return operands.some((item) => item.kind === 'field' && SELECTING_FIELDS.has(item.field))
    && operands.every((item) => item.kind === 'number' || item.kind === 'string' || (item.kind === 'field' && SELECTING_FIELDS.has(item.field)) || (item.kind === 'signal' && directions.has(item)));
}
/** What a condition judges by: which frames (a filter), or values. */
export function isFilter(node: ConditionNode): boolean {
  if (node.kind === 'compare') return isFilterComparison(node);
  if (node.kind === 'changes' || node.kind === 'hold' || node.kind === 'while') return false;
  return conditionParts(node).every(isFilter);
}
/** The parts of nested `and`s as one list: `a and (b and c)`. */
export function joinedByAnd(node: ConditionNode): readonly ConditionNode[] { return node.kind === 'and' ? node.items.flatMap(joinedByAnd) : [node]; }
/**
 * Whose values each Signal operand of a condition at a point in time reads: the filters joined to it by `and`, all of
 * which a reception must fit.
 */
export function operandFilters(node: ConditionNode): ReadonlyMap<SignalOperand, readonly ConditionNode[]> {
  const result = new Map<SignalOperand, readonly ConditionNode[]>();
  const visit = (item: ConditionNode, scope: readonly ConditionNode[]): void => {
    if (isFilter(item)) return;
    const parts = item.kind === 'and' ? joinedByAnd(item) : conditionParts(item);
    if (parts.length) { const filters = item.kind === 'and' ? parts.filter(isFilter) : []; for (const part of parts) visit(part, filters.length ? [...scope, ...filters] : scope); }
    else for (const operand of conditionSignals(item)) result.set(operand, scope);
  };
  visit(node, []); return result;
}
/** The part that keeps a condition from being one of values (every side of an `or` needs a value condition); undefined when it is one. */
function withoutValue(node: ConditionNode): ConditionNode | undefined {
  if (node.kind === 'compare') return isFilterComparison(node) ? node : undefined;
  if (node.kind === 'changes' || node.kind === 'hold') return undefined;
  if (node.kind === 'not') return withoutValue(node.item);
  if (node.kind === 'or') return node.items.map(withoutValue).find(Boolean);
  if (node.kind === 'and') return node.items.some((item) => !withoutValue(item)) ? undefined : node;
  return node;
}

/**
 * Why a condition cannot be judged at a point in time (the right side of `while`, Visualize's search); undefined when it
 * can. It needs a value condition, on every side of an `or` that is no filter; what only a row has cannot be read there.
 */
export function momentProblem(node: ConditionNode, text: string, place: 'while' | 'search'): ConditionError | undefined {
  const written = (item: ConditionNode) => { const { start, end } = conditionSpan(item); return { start, end, text: text.slice(start, end) }; };
  let problem: ConditionError | undefined;
  walkCondition(node, (item) => {
    if (problem) return;
    const at = written(item);
    if (item.kind === 'while') {
      const right = written(item.right).text;
      problem = place === 'search' ? fail(`"while" chooses rows. Here, write only the condition: ${right}`, `「while」は行を選ぶ書き方です。ここでは条件だけを書いてください: ${right}`, at.start, at.end)
        : fail('The right side of "while" cannot hold another "while".', '「while」の右側に別の「while」は書けません', at.start, at.end);
    } else if (item.kind === 'text' || item.kind === 'state') problem = place === 'search'
      ? fail(`${at.text}: for RAW Log rows only`, `${at.text}: RAW ログでだけ使えます`, at.start, at.end)
      : fail(`${at.text}: write it on the left of "while"`, `${at.text}: 「while」の左側に書いてください`, at.start, at.end);
    else if (item.kind === 'compare') {
      const operands = compareOperands(item); const row = operands.find((operand) => operand.kind === 'data' || (operand.kind === 'field' && operand.field === 'dlc'));
      if (row) {
        const name = row.kind === 'data' ? `data[${row.index}]` : 'dlc';
        problem = place === 'search' ? fail(`${name}: for the rows of the RAW Log and the Table`, `${name}: RAW ログとテーブルの行でだけ使えます`, at.start, at.end)
          : fail(`${name} is read from the row itself: write it on the left, … and ${at.text} while …`, `${name} は行そのものの値です。左側に書いてください: … and ${at.text} while …`, at.start, at.end);
      } else if (!isFilterComparison(item) && operands.some((operand) => operand.kind === 'field' && operand.field !== 'time')) problem = fail(`${at.text}: compare it with a fixed value here`, `${at.text}: ここでは決まった値と比べてください`, at.start, at.end);
    }
  });
  if (problem) return problem;
  const lacking = (item: ConditionNode): ConditionNode | undefined => {
    if (isFilter(item)) return item;
    if (item.kind === 'or') return item.items.map(lacking).find(Boolean);
    // Beside a value condition, whole filters are fine; an `or` of both kinds is not.
    if (item.kind === 'and') return item.items.filter((part) => !isFilter(part)).map(lacking).find(Boolean);
    return item.kind === 'not' || item.kind === 'hold' ? lacking(item.item) : undefined;
  };
  const found = lacking(node); if (!found) return undefined;
  const at = written(found);
  if (place === 'search') return fail(`${at.text}: add a condition on a value, e.g. [Speed] > 50${found === node ? '' : ' (every side of "or" needs one)'}`, `${at.text}: 値の条件が必要です（例 [Speed] > 50）${found === node ? '' : '。or のどちら側にも必要です'}`, at.start, at.end);
  return found === node ? fail(`The right side of "while" needs a value condition, e.g. [Gear] == 2. To narrow the rows, use "and": … and ${at.text}`, `「while」の右側には値の条件が必要です（例 [Gear] == 2）。行を絞るだけなら and を使ってください: … and ${at.text}`, at.start, at.end)
    : fail(`${at.text}: on the right side of "while", every side of "or" needs a value condition, e.g. [Gear] == 2`, `${at.text}: 「while」の右側では、or のどちら側にも値の条件が必要です（例 [Gear] == 2）`, at.start, at.end);
}

/** Every Signal the condition reads, in order of appearance. */
export function conditionSignals(node: ConditionNode | undefined, includePresence = true): SignalOperand[] {
  const result: SignalOperand[] = [];
  if (node) walkCondition(node, (item) => {
    if (item.kind === 'compare') for (const operand of compareOperands(item)) { if (operand.kind === 'signal') result.push(operand); }
    else if (item.kind === 'changes' || (item.kind === 'present' && includePresence)) result.push(item.signal);
  });
  return result;
}

/** The received frames of one definition: of a CAN ID or, where it is another Frame (or none) depending on the channel, of the CAN ID on these channels. */
export interface ReceivedFrames { readonly canId: number; readonly extended: boolean; readonly channels?: readonly number[] }

/** A Signal a condition can name: its own name, and what its frame (or group) can be called. */
export interface ConditionSignalName {
  readonly id: string; readonly name: string; readonly unit?: string; readonly hasValueLabels?: boolean;
  /** The Frame's name, the MF4 channel group or the Plugin group. */
  readonly frame?: string;
  /** Other ways to write the frame (its CAN ID), the one to offer first. */
  readonly frameIds?: readonly string[];
  /** The frame it is received in; absent for a Signal of a group. */
  readonly frameRef?: ReceivedFrames;
  /** Defined in a received frame, but without values in this log: it only tells which frames its name belongs to. */
  readonly absent?: true;
  /** The entry stands for a received Frame itself (without a name of its own, and `absent`): what classifies it. */
  readonly frameTags?: FrameTags;
}

/** A Frame (or group) a condition can name. */
export interface ConditionFrameName {
  readonly key: string; readonly frame?: string; readonly frameIds?: readonly string[];
  readonly frameRef?: ReceivedFrames;
  readonly tags?: FrameTags;
}

const canKeyOf = (frame: { readonly canId: number; readonly extended?: boolean }) => `${frame.extended ? 'e' : 's'}:${frame.canId}`;
/** What tells frames apart (`e:217056256`, on some channels `s:256@1,3`): Signals with the same key come in the same frame. */
export function frameKeyOf(frame: Pick<ReceivedFrames, 'canId' | 'channels'> & { readonly extended?: boolean }): string { return frame.channels ? `${canKeyOf(frame)}@${frame.channels.join(',')}` : canKeyOf(frame); }
/** The key (`frameKeyOf`) of a received frame, by its channel where that decides which Frame a CAN ID is. */
export function receivedKeys(names: readonly ConditionSignalName[]): (frame: { readonly canId: number; readonly extended?: boolean; readonly channel?: number }) => string {
  const split = new Map<string, Map<number, string>>();
  for (const { frameRef } of names) if (frameRef?.channels) {
    const id = canKeyOf(frameRef); let channels = split.get(id); if (!channels) { channels = new Map(); split.set(id, channels); }
    for (const channel of frameRef.channels) channels.set(channel, frameKeyOf(frameRef));
  }
  if (!split.size) return canKeyOf;
  // On a channel that gives the CAN ID no Frame, it is none of the named ones.
  return (frame) => { const id = canKeyOf(frame); const channels = split.get(id); return channels ? channels.get(frame.channel ?? -1) ?? `${id}@${frame.channel ?? ''}` : id; };
}
/** The frame, or else the group, a Signal belongs to. */
export function signalFrameKey(name: ConditionSignalName): string {
  return name.frameRef ? frameKeyOf(name.frameRef) : name.frame !== undefined ? `group:${name.frame}` : `signal:${name.id}`;
}

const framesOf = new WeakMap<readonly ConditionSignalName[], ReadonlyMap<string, ConditionFrameName>>();
/** The Frames and groups of a log's names, by key (`signalFrameKey`). */
export function conditionFrames(names: readonly ConditionSignalName[]): ReadonlyMap<string, ConditionFrameName> {
  let made = framesOf.get(names) as Map<string, ConditionFrameName> | undefined; if (made) return made;
  made = new Map();
  for (const name of names) {
    if (!name.frameRef && name.frame === undefined) continue;
    const key = signalFrameKey(name); if (made.has(key) && !name.frameTags) continue;
    made.set(key, { key, frame: name.frame, frameIds: name.frameIds, frameRef: name.frameRef, tags: name.frameTags });
  }
  framesOf.set(names, made); return made;
}

type NameTest = (name: string) => boolean;
const lower = (text: string) => text.toLowerCase();
/** A written name, case ignored, `*` standing for any characters. */
export function namePattern(written: string): NameTest {
  if (!written.includes('*')) { const wanted = lower(written); return (name) => lower(name) === wanted; }
  const pattern = new RegExp(`^${written.split(/\*+/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'is');
  return (name) => pattern.test(name);
}
/** The names of `all` a written one stands for: the one spelled exactly alone, else by `namePattern`. */
export function matchNames(written: string, all: Iterable<string>): ReadonlySet<string> {
  const list = new Set(all); return list.has(written) ? new Set([written]) : new Set([...list].filter(namePattern(written)));
}

/** How a written name fits a Frame: spelled exactly (its name, or its CAN ID as it is offered), or loosely (case, `*`, its CAN ID or PGN in hexadecimal). */
function frameTests(written: string, options: ElementOptions | undefined): { readonly exact: (frame: ConditionFrameName) => boolean; readonly loose: (frame: ConditionFrameName) => boolean } {
  const fits = namePattern(written);
  // With options only the name itself is looked at: `id:` and `pgn:` are options of their own.
  const id = options ? undefined : hexCanId(written); const pgn = options || !/^(?:0x)?[0-9a-f]{1,5}$/i.test(written) ? undefined : parseInt(written.replace(/^0x/i, ''), 16);
  return {
    exact: (frame) => frame.frame === written || (!options && (frame.frameIds?.includes(written) ?? false)),
    loose: (frame) => (frame.frame !== undefined && fits(frame.frame)) || (!options && !written.includes('*') && (frame.frameIds?.some(fits) ?? false))
      || (frame.frameRef !== undefined && ((id !== undefined && frame.frameRef.canId === id.canId && frame.frameRef.extended === id.extended)
        || (pgn !== undefined && frame.tags?.kind === 'pgn' && isOfPgn(frame.frameRef.canId, pgn)))),
  };
}

/** Whether a Frame is what the options of an element ask for, those of each received frame (`ch`, `dir`) left out. */
function fitsOptions(frame: ConditionFrameName | undefined, options: ElementOptions, frames: ReadonlyMap<string, ConditionFrameName>): boolean {
  const { idKind, id, pgn, source, tags, node } = options; const ref = frame?.frameRef;
  if (idKind === undefined && id === undefined && pgn === undefined && source === undefined && tags === undefined && node === undefined) return true;
  if (!ref) return false;
  if (idKind !== undefined && (frame!.tags?.kind ?? (ref.extended ? 'extended' : 'standard')) !== idKind) return false;
  if (id !== undefined && (ref.canId !== id.canId || ref.extended !== id.extended)) return false;
  if (pgn !== undefined && (!ref.extended || !isOfPgn(ref.canId, pgn))) return false;
  if (source !== undefined && (!ref.extended || j1939SourceAddress(ref.canId) !== source)) return false;
  const has = (written: string, of: 'tags' | 'nodes') => { const found = matchNames(written, namesOfFrames(frames, of)); return frame!.tags?.[of].some((name) => found.has(name)) ?? false; };
  return (tags ?? []).every((tag) => has(tag, 'tags')) && (node === undefined || has(node, 'nodes'));
}
const classNames = new WeakMap<ReadonlyMap<string, ConditionFrameName>, Partial<Record<'tags' | 'nodes', ReadonlySet<string>>>>();
/** Every tag, or every node, of a log's Frames. */
export function namesOfFrames(frames: ReadonlyMap<string, ConditionFrameName>, of: 'tags' | 'nodes'): ReadonlySet<string> {
  let made = classNames.get(frames); if (!made) { made = {}; classNames.set(frames, made); }
  return made[of] ??= new Set([...frames.values()].flatMap((frame) => frame.tags?.[of] ?? []));
}

/** What an element stands for: Signals (`absent` ones included beside those with values), and, for `[X]` alone, Frames. */
export interface MatchedElement { readonly signals: readonly ConditionSignalName[]; readonly frames: readonly ConditionFrameName[] }
const NOTHING: MatchedElement = { signals: [], frames: [] };

/**
 * Everything a written element stands for. A name spelled exactly comes alone, else every name that fits it. `of`:
 * whether only Signals are wanted (a value is read) or also the Frames of the name.
 */
export function matchElement(operand: Pick<SignalOperand, 'frame' | 'name' | 'options'>, names: readonly ConditionSignalName[], of: 'signals' | 'any' = 'signals'): MatchedElement {
  const { frame, name, options } = operand; const all = conditionFrames(names);
  const narrowed = ({ signals, frames }: MatchedElement): MatchedElement => !options ? { signals, frames }
    : { signals: signals.filter((item) => fitsOptions(all.get(signalFrameKey(item)), options, all)), frames: frames.filter((item) => fitsOptions(item, options, all)) };
  const measured = (signals: readonly ConditionSignalName[]) => signals.some((item) => !item.absent) ? signals : [];
  const looseName = namePattern(name); const nameTests: readonly NameTest[] = [(item) => item === name, looseName];
  if (frame !== undefined) {
    const { exact, loose } = frameTests(frame, options);
    for (const test of nameTests) for (const fits of [exact, loose]) {
      const keys = new Set([...all.values()].filter(fits).map((item) => item.key));
      const signals = measured(names.filter((item) => !item.frameTags && test(item.name) && keys.has(signalFrameKey(item))));
      if (signals.length) return narrowed({ signals, frames: [] });
    }
    return NOTHING;
  }
  const { exact, loose } = frameTests(name, options);
  for (const [test, fits] of [[nameTests[0], exact], [looseName, loose]] as const) {
    const signals = options?.only === 'frame' ? [] : measured(names.filter((item) => !item.frameTags && test(item.name)));
    const frames = of === 'signals' || options?.only === 'signal' ? [] : [...all.values()].filter(fits);
    if (signals.length || frames.length) return narrowed({ signals, frames });
  }
  return NOTHING;
}

/** Every Signal a written name stands for: exact spelling first, then ignoring case. */
export function matchSignals(operand: Pick<SignalOperand, 'frame' | 'name' | 'options'>, names: readonly ConditionSignalName[]): readonly ConditionSignalName[] {
  return matchElement(operand, names).signals;
}

/** What a reference alone (`[Frame].[Signal]`, `[Frame]`) stands for, without Signals that have no values; nothing when the text is no reference. */
export function referencedElement(text: string, names: readonly ConditionSignalName[]): MatchedElement {
  const { tokens, node } = parseCondition(text, { signalPresence: true });
  if (tokens.length !== 1 || node?.kind !== 'present') return NOTHING;
  const { signals, frames } = matchElement(node.signal, names, 'any'); return { signals: signals.filter((item) => !item.absent), frames };
}
/** The Signals a reference alone stands for that have values. */
export function referencedSignals(text: string, names: readonly ConditionSignalName[]): readonly ConditionSignalName[] { return referencedElement(text, names).signals; }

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
/** `frames`: the Frames each element that stands alone names. */
export interface ResolvedCondition { readonly signals: ResolvedSignals; readonly frames: ReadonlyMap<SignalOperand, readonly ConditionFrameName[]> }

/** Resolves every element of a parsed condition; the first one the log does not have is returned as the error. */
export function resolveConditionSignals(node: ConditionNode, names: readonly ConditionSignalName[]): ResolvedCondition | { readonly error: ConditionError } {
  const signals = new Map<SignalOperand, readonly ConditionSignalName[]>(); const frames = new Map<SignalOperand, readonly ConditionFrameName[]>();
  const directions = directionNames(node); const alone = new Set<SignalOperand>();
  walkCondition(node, (item) => { if (item.kind === 'present') alone.add(item.signal); });
  for (const operand of conditionSignals(node)) {
    // `dir == Tx`: beside `dir`, bare Rx and Tx are always direction names, also in a log with Signals of those names, so a
    // part means the same alone and joined to others (C191); `[Tx]` is a Signal. Elsewhere they are names of the log's
    // Signals, or direction names when it has none.
    if (directions.has(operand)) continue;
    if (!alone.has(operand) && !operand.bracketed && operand.frame === undefined && /^(rx|tx)$/i.test(operand.name) && !names.some((item) => item.name.toLowerCase() === operand.name.toLowerCase())) continue;
    const found = matchElement(operand, names, alone.has(operand) ? 'any' : 'signals');
    if (!found.signals.length && !found.frames.length) return { error: unknownElement(operand, names, !alone.has(operand)) };
    signals.set(operand, found.signals); if (found.frames.length) frames.set(operand, found.frames);
  }
  return { signals, frames };
}

/** Why an element stands for nothing in the log, with what was probably meant. */
function unknownElement(operand: SignalOperand, names: readonly ConditionSignalName[], value: boolean): ConditionError {
  const { frame, name, options, start, end } = operand; const frames = conditionFrames(names);
  const label = frame !== undefined ? `[${frame}].[${name}]` : `[${name}]`;
  if (frame === undefined && value && matchElement(operand, names, 'any').frames.length) return fail(`${label} is a Frame, which has no value. Write a Signal of it: [${name}].[…]`, `${label} はフレームなので値がありません。シグナルを書いてください: [${name}].[…]`, start, end);
  // `[EEC1(extend)]`: nothing has that whole name, but something has the name before the ( ).
  for (const [part, of] of [[frame ?? name, 'any'], ...(frame !== undefined ? [[name, 'signals'] as const] : [])] as const) {
    const at = options && part === (frame ?? name) ? -1 : lastGroup(part); const base = at > 0 ? part.slice(0, at).trimEnd() : '';
    if (!base) continue;
    const found = matchElement({ name: base }, names, of);
    if (found.signals.length || found.frames.length) return fail(`${part.slice(at)}: not an option of [${base}]. Options: ${ELEMENT_OPTIONS_TEXT}`, `${part.slice(at)}: [${base}] の絞り込みとして読めません。使えるもの: ${ELEMENT_OPTIONS_TEXT}`, start, end);
  }
  if (frame === undefined && !options) for (const [of, field, japanese] of [['tags', 'tag', 'タグ'], ['nodes', 'node', 'ノード']] as const) {
    if (matchNames(name, namesOfFrames(frames, of)).size) return fail(`${label} is a ${field}. Write: ${field} == "${name}"`, `${label} は${japanese}の名前です。${field} == "${name}" と書いてください`, start, end);
  }
  if (options && matchElement({ frame, name }, names, value ? 'signals' : 'any') !== NOTHING) return fail(`${label}: none in this log fits the options in ( )`, `${label}: ( ) の絞り込みに合うものはこのログにありません`, start, end);
  return fail(`${label}: not in this log`, `${label}: このログにはありません`, start, end);
}

/** The bare `Rx` and `Tx` compared with `dir` (`dir == Rx`, `Tx != dir`): direction names, never Signals. */
function directionNames(node: ConditionNode): ReadonlySet<SignalOperand> {
  const result = new Set<SignalOperand>();
  const bare = (item: ConditionOperand): item is SignalOperand => item.kind === 'signal' && !item.bracketed && item.frame === undefined && /^(rx|tx)$/i.test(item.name);
  const isDir = (item: ConditionOperand) => item.kind === 'field' && item.field === 'dir';
  walkCondition(node, (item) => {
    if (item.kind === 'compare') { if (isDir(item.left) && bare(item.right)) result.add(item.right); if (isDir(item.right) && bare(item.left)) result.add(item.left); }
  });
  return result;
}

/** A name as it is written inside [ ]: a `]` doubled, and `()` after a name whose own last ( ) would be read as options. */
export function writtenName(name: string): string {
  let literal = name;
  try { if (readIdentifier(name, { kind: 'signal', text: name, start: 0, end: 0 }).name !== name) literal = `${name}()`; } catch { literal = `${name}()`; }
  return literal.replace(/\]/g, ']]');
}
/** How a Signal is written in a condition: `[Frame].[Signal]`, or `[Signal]` when no frame is known. */
export function signalReference(name: Pick<ConditionSignalName, 'frame' | 'name'>): string {
  return name.frame ? `[${writtenName(name.frame)}].[${writtenName(name.name)}]` : `[${writtenName(name.name)}]`;
}

import { bracketEnd, parseCondition, referencedElement, type ConditionSignalName } from '../../core/condition/conditionExpression';
import { CONDITION_OPERATORS, sharedName, signalWritings } from './conditionCompletion';
import type { ConditionInput } from './conditionInput';
import { t } from './i18n';

type ConditionJoiner = 'and' | 'or';
type JoinedConditionPart = { readonly text: string; readonly joiner?: ConditionJoiner };
type ConditionHold = { readonly value: string; readonly unit: 's' | 'ms' };

const WHILE = /while(?![\w\u00c0-\uffff.])/iy;

/** A top-level term, with its preceding operator and its location in the input. */
export interface ConditionPart extends JoinedConditionPart {
  readonly start: number;
  readonly end: number;
}

/**
 * Separates the terms outside brackets, quotes, RAW regex keywords, and parentheses. A text with a `while` of its own is
 * one part (`whole`): its terms belong to one side or the other, and none may be taken out.
 */
export function splitConditionParts(text: string): { readonly parts: readonly ConditionPart[]; readonly or: boolean; readonly complete: boolean; readonly whole?: true } {
  const parts: ConditionPart[] = [];
  let joiner: ConditionJoiner | undefined;
  let or = false; let complete = true; let depth = 0; let from = 0; let index = 0;
  const separator = /\s+(and|or)\s+|\s*(&&|\|\|)\s*/iy;
  const push = (end: number) => {
    const raw = text.slice(from, end); const lead = raw.length - raw.trimStart().length; const body = raw.trim();
    if (body) parts.push({ text: body, start: from + lead, end: from + lead + body.length, ...(joiner ? { joiner } : {}) });
    else if (joiner || end < text.length) complete = false;
  };
  while (index < text.length) {
    const char = text[index];
    if (char === '[') { const close = bracketEnd(text, index); index = close < 0 ? text.length : close; continue; }
    if (char === '"' || char === "'") {
      let at = index + 1;
      while (at < text.length && text[at] !== char) at += char === '"' && text[at] === '\\' ? 2 : 1;
      index = at + 1; continue;
    }
    if (char === '/' && !text.slice(from, index).trim()) {
      let at = index + 1;
      while (at < text.length && text[at] !== '/') at += text[at] === '\\' ? 2 : 1;
      index = at + 1; continue;
    }
    if (char === '(') { depth++; index++; continue; }
    if (char === ')') { depth = Math.max(0, depth - 1); index++; continue; }
    if (depth === 0 && (char === 'w' || char === 'W') && !/[\w\u00c0-\uffff.]/.test(text[index - 1] ?? '')) {
      WHILE.lastIndex = index;
      if (WHILE.test(text)) { const body = text.trim(); const start = text.length - text.trimStart().length; return { parts: [{ text: body, start, end: start + body.length }], or: false, complete: true, whole: true }; }
    }
    if (depth === 0 && (/\s/.test(char) || char === '&' || char === '|')) {
      separator.lastIndex = index;
      const match = separator.exec(text);
      if (match) {
        push(index);
        const word = (match[1] ?? match[2]).toLowerCase();
        joiner = word === 'or' || word === '||' ? 'or' : 'and';
        or ||= joiner === 'or';
        index += match[0].length; from = index; continue;
      }
    }
    index++;
  }
  push(text.length);
  return { parts, or, complete };
}

/** The outermost trailing `for` applies to the entire expression, including its `or` branches. */
export function splitConditionHold(text: string): { readonly body: string; readonly hold?: ConditionHold } {
  const match = /^(.*\S)\s+for\s+((?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(ms|s)?\s*$/is.exec(text);
  if (!match) return { body: text.trim() };
  return { body: match[1].trim(), hold: { value: match[2], unit: match[3]?.toLowerCase() === 'ms' ? 'ms' : 's' } };
}

/** A Signal row with a comparison, changes, or a bare name when the view supports presence. */
export function parseSignalPart(text: string, signalPresence = false): { readonly signal: string; readonly operator: string; readonly value: string } | undefined {
  const match = /^(\[(?:[^\]]|\]\])*\](?:\.\[(?:[^\]]|\]\])*\])?)\s*(?:(>=|<=|==|!=|>|<)\s*([\s\S]*)|(changes))?$/i.exec(text.trim());
  if (!match || (!signalPresence && !match[2] && !match[4])) return undefined;
  const value = match[3]?.trim() ?? '';
  const quoted = /^(?:"[^"]*"|'[^']*')$/.test(value);
  if (match[2] && !quoted && /\s(and|or|for|changes|while)\s|[()&|]/i.test(` ${value} `)) return undefined;
  // Options and `*` are edited in the box: the form has no fields for them.
  if (/[(*]/.test(match[1])) { const { node } = parseCondition(match[1], { signalPresence: true }); if (node?.kind !== 'present' || node.signal.options || /\*/.test(match[1])) return undefined; }
  return { signal: match[1], operator: match[4] ? 'changes' : match[2] ?? '', value };
}

function joinConditionParts(parts: readonly JoinedConditionPart[]): string {
  return parts.map((part, index) => index === 0 ? part.text : ` ${part.joiner ?? 'and'} ${part.text}`).join('');
}

/** The RAW filter fields apply to the entire Signal expression. */
export function joinConditionForm(leading: readonly string[], middle: readonly JoinedConditionPart[], trailing: readonly string[], hold?: ConditionHold): string {
  let signals = joinConditionParts(middle);
  if (signals && hold) signals = `${signals} for ${hold.value}${hold.unit}`;
  if (signals && (leading.length || trailing.length) && (hold || middle.some((part, index) => index > 0 && part.joiner === 'or'))) signals = `(${signals})`;
  return [...leading, ...(signals ? [signals] : []), ...trailing].join(' and ');
}

/** What a screen keeps in the form above and below the Signal rows (the RAW Log's direction, channel, time, keyword). */
export interface ConditionFormOwner {
  /** Grid cells (label, control, …) above and below the Signal rows. */
  readonly before?: readonly HTMLElement[];
  readonly after?: readonly HTMLElement[];
  /** Whether a part is the screen's own; `only`: it is the whole text. With `apply`, the screen's controls take it. */
  claim(part: string, only: boolean, apply: boolean): boolean;
  /** Before a text is read: its controls empty again. */
  reset(): void;
  /** Whether its controls can show these parts (all joined by `and`); when not, the text is edited in the box. */
  fits?(parts: readonly string[]): boolean;
  /** Its parts as text: before the Signal rows, and after them. */
  leading(): readonly string[];
  trailing(onlyPart: boolean): readonly string[];
  /** The text needs to be edited in the box. */
  setDisabled(disabled: boolean): void;
}

type Row = ({ kind: 'signal'; signal: string; operator: string; value: string } | { kind: 'other'; text: string }) & { joiner?: ConditionJoiner };

function conditionRow(part: ConditionPart, signalPresence: boolean): Row {
  const signal = parseSignalPart(part.text, signalPresence);
  return signal ? { kind: 'signal', ...signal, joiner: part.joiner } : { kind: 'other', text: part.text, joiner: part.joiner };
}

/** Unwraps a group only when the whole group can be represented by Signal rows. */
function groupedSignalRows(text: string, signalPresence: boolean): { readonly rows: Row[]; readonly hold?: ConditionHold } | undefined {
  if (!text.startsWith('(') || !text.endsWith(')')) return undefined;
  const { body, hold } = splitConditionHold(text.slice(1, -1));
  const inner = splitConditionParts(body);
  if (!inner.complete || (!inner.or && !hold)) return undefined;
  const rows = inner.parts.map((part) => conditionRow(part, signalPresence));
  return rows.length && rows.every((row) => row.kind === 'signal') ? { rows, hold } : undefined;
}

/** Styles of the form under a condition box; added once per page. */
export const CONDITION_FORM_STYLES = `.condition-form{position:fixed;z-index:35;box-sizing:border-box;padding:var(--sm-space-md) var(--sm-space-lg);border:1px solid var(--vscode-editorSuggestWidget-border,var(--vscode-panel-border));border-top:0;border-radius:0 0 var(--sm-radius-menu) var(--sm-radius-menu);background:var(--vscode-editorSuggestWidget-background,var(--vscode-editor-background,Canvas));box-shadow:0 6px 14px #0006;font-size:var(--sm-font-small)}
.condition-form-grid{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:var(--sm-space-sm) var(--sm-space-lg);align-items:center}.condition-form-grid .condition-form-label{color:var(--vscode-descriptionForeground);white-space:nowrap}
.condition-form-rows{display:contents}.condition-form-line{display:flex;flex-wrap:wrap;gap:var(--sm-space-sm);align-items:center;min-width:0}.condition-form-line select,.condition-form-line input{height:var(--sm-control-height,26px);font-size:var(--sm-font-small)}
.condition-form-line .condition-form-signal{min-width:0;max-width:260px}.condition-form-line .condition-form-value{width:90px}.condition-form-line .condition-form-seconds{width:70px}
.condition-form-other{font-family:var(--vscode-editor-font-family);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:420px}.condition-form-joiner{color:var(--vscode-descriptionForeground)}
.condition-form-remove{min-width:22px;padding:0 var(--sm-space-xs);border:0;background:transparent;color:var(--vscode-descriptionForeground)}.condition-form-notice{color:var(--vscode-descriptionForeground)}
.condition-form.disabled .condition-form-grid{opacity:.5;pointer-events:none}.condition-form.inline{position:static;border-top:1px solid var(--vscode-editorSuggestWidget-border,var(--vscode-panel-border));border-radius:var(--sm-radius-menu);box-shadow:none;margin-top:var(--sm-space-2xs)}`;

/**
 * The form that opens under a condition box while it has focus: Signal rows (Signal, comparison, value), how long the
 * whole condition must last (`for`), and what the screen adds (`owner`). Box and form edit one text: typing in the box
 * fills the form again, and a change in the form writes the text again.
 */
export class ConditionForm {
  readonly element: HTMLElement;
  private readonly rowGrid: HTMLElement;
  private readonly seconds: HTMLInputElement;
  private readonly notice: HTMLElement;
  private rows: Row[] = [];
  private hold: ConditionHold | undefined;
  private draftHold: ConditionHold | undefined;
  private uneditableOr = false;
  /** The screen's controls cannot show the text (`fits`): it is edited in the box, the form waits. */
  private locked = false;

  constructor(private readonly box: ConditionInput, private readonly names: () => readonly ConditionSignalName[], private readonly changed: () => void, private readonly options: { readonly owner?: ConditionFormOwner; readonly inline?: boolean } = {}) {
    const element = document.createElement('div'); element.className = 'condition-form'; element.hidden = true; element.setAttribute('role', 'group');
    element.setAttribute('aria-label', t('Condition form', '条件のフォーム'));
    const grid = document.createElement('div'); grid.className = 'condition-form-grid';
    this.rowGrid = document.createElement('div'); this.rowGrid.className = 'condition-form-rows';
    // Signal rows may be rebuilt while the log loads. Keep the duration input mounted while it is being edited.
    const label = document.createElement('span'); label.className = 'condition-form-label'; label.textContent = t('Minimum duration', '継続時間');
    const duration = document.createElement('div'); duration.className = 'condition-form-line';
    const seconds = this.seconds = document.createElement('input');
    seconds.type = 'number'; seconds.min = '0'; seconds.step = 'any'; seconds.className = 'condition-form-seconds';
    seconds.setAttribute('aria-label', t('Minimum duration (s)', '継続時間（s）'));
    seconds.addEventListener('input', () => {
      const value = seconds.value.trim(); const number = Number(value);
      if (seconds.readOnly || !seconds.validity.valid || !Number.isFinite(number)) return;
      const hold: ConditionHold | undefined = number > 0 ? { value, unit: 's' } : undefined;
      if (!this.rows.length) { this.draftHold = hold; return; }
      this.hold = hold; this.write(false);
    });
    duration.append(seconds, document.createTextNode('s'));
    grid.append(...(options.owner?.before ?? []), this.rowGrid, label, duration, ...(options.owner?.after ?? []));
    this.notice = document.createElement('div'); this.notice.className = 'condition-form-notice'; this.notice.hidden = true; this.notice.textContent = t('Editing in the condition', '式で編集中');
    element.append(this.notice, grid); this.element = element;
    // Inline (a side panel): in the flow under the box, so it covers none of the panel's other controls.
    if (options.inline) { element.classList.add('inline'); const anchor = box.input.closest<HTMLElement>('.search-box') ?? box.input; anchor.after(element); } else document.body.appendChild(element);
    const input = box.input;
    input.addEventListener('focus', () => this.open());
    input.addEventListener('pointerdown', () => { if (document.activeElement === input) this.open(); });
    input.addEventListener('input', () => { this.draftHold = undefined; this.read(); });
    for (const target of [input, element]) {
      target.addEventListener('keydown', (event: Event) => { const key = event as KeyboardEvent; if (key.key === 'Escape' && !key.isComposing && !key.defaultPrevented) { event.preventDefault(); this.close(); if (target === element) input.focus(); } });
      target.addEventListener('focusout', () => window.setTimeout(() => { const active = document.activeElement; if (active !== input && !element.contains(active)) this.close(); }));
    }
    // Dismiss suggestions on a form press, including when the form background keeps focus in the search box.
    element.addEventListener('pointerdown', (event) => {
      this.box.close();
      if (!(event.target as HTMLElement).closest('input,select,button,textarea')) event.preventDefault();
    });
    window.addEventListener('resize', () => { if (!element.hidden && !options.inline) this.place(); });
    this.read();
  }

  get isOpen(): boolean { return !this.element.hidden; }

  open(): void { if (!this.element.hidden) return; this.read(); this.element.hidden = false; if (!this.options.inline) this.place(); }
  close(): void { this.element.hidden = true; this.draftHold = undefined; }
  /** Its box moved (a find bar slid into place): the form goes under it again. */
  reposition(): void { if (!this.element.hidden && !this.options.inline) this.place(); }

  /** The Signals changed: the form's choices again. */
  refresh(): void { this.render(); }

  /** The box's text again as the form (call after the text was set from outside). */
  read(): void {
    const owner = this.options.owner; owner?.reset();
    const text = this.box.value.trim();
    const signalPresence = this.box.allowsSignalPresence;
    const outer = splitConditionHold(text);
    const body = splitConditionParts(outer.body);
    // A typed RAW hold across frame fields must stay intact. The form's hold applies to Signal rows.
    const signalHold = body.complete && body.parts.length > 0 && body.parts.every((part) => parseSignalPart(part.text, signalPresence));
    this.hold = !owner || signalHold ? outer.hold : undefined;
    const { parts, or, complete, whole } = outer.hold && !this.hold ? splitConditionParts(text) : body;
    this.rows = [];
    const rows = parts.map((part) => conditionRow(part, signalPresence));
    this.uneditableOr = whole ? !owner?.claim(text, true, false) : or && (!complete || rows.some((row) => row.kind !== 'signal'));
    this.locked = !or && owner?.fits?.(parts.map((part) => part.text)) === false;
    if (!this.uneditableOr && !this.locked) {
      if (or) this.rows = rows;
      else {
        const own = parts.filter((part) => !owner?.claim(part.text, parts.length === 1, true));
        const group = own.length === 1 ? groupedSignalRows(own[0].text, signalPresence) : undefined;
        // A group can carry its own duration only when there is no separate outer duration.
        this.rows = group && !(group.hold && this.hold) ? group.rows : own.map((part) => conditionRow(part, signalPresence));
        if (group && !this.hold) this.hold = group.hold;
      }
    }
    owner?.setDisabled(this.uneditableOr || this.locked);
    this.render();
  }

  /** Clears the Signal rows and the rows the form cannot show, and writes the text again. */
  clearConditions(): void {
    const owner = this.options.owner;
    if (this.locked && owner) { this.removeParts((part, only) => !owner.claim(part, only, false)); return; }
    this.rows = []; this.hold = undefined; this.draftHold = undefined; this.write();
    this.read();
  }

  /** Takes the parts `remove` picks out of the box's text (`only`: the part is the whole text), and reads it again. */
  removeParts(remove: (part: string, only: boolean) => boolean): void {
    const { parts } = splitConditionParts(this.box.value.trim());
    this.box.value = joinConditionParts(parts.filter((part) => !remove(part.text, parts.length === 1)));
    this.read(); this.changed();
  }

  /** Writes the box's text from the form (`layout`: rows were added or removed, so the form is made again). */
  write(layout = true): void {
    const owner = this.options.owner;
    const middle = this.rows.map((row) => {
      if (row.kind === 'other') return row;
      const { signal, operator, value, joiner } = row;
      const text = operator ? `${signal} ${operator} ${operator === 'changes' ? '' : value}`.trimEnd() : signal;
      return { text, joiner };
    });
    const leading = owner?.leading() ?? [];
    const trailing = owner?.trailing(leading.length + middle.length === 0) ?? [];
    this.box.value = joinConditionForm(leading, middle, trailing, this.hold);
    if (layout) this.render(); this.changed();
  }

  private place(): void {
    const anchor = this.box.input.closest<HTMLElement>('.search-box') ?? this.box.input; const rect = anchor.getBoundingClientRect();
    const width = Math.min(Math.max(rect.width, 360), 760, window.innerWidth - 8);
    this.element.style.width = `${width}px`; this.element.style.left = `${Math.max(4, Math.min(rect.left, window.innerWidth - width - 4))}px`; this.element.style.top = `${rect.bottom}px`;
  }

  private render(): void {
    const waits = this.uneditableOr || this.locked; this.element.classList.toggle('disabled', waits); this.notice.hidden = !waits;
    const grid = this.rowGrid; grid.replaceChildren();
    const names = this.names();
    const label = (text: string) => { const span = document.createElement('span'); span.className = 'condition-form-label'; span.textContent = text; return span; };
    const line = () => { const div = document.createElement('div'); div.className = 'condition-form-line'; return div; };
    const signalPresence = this.box.allowsSignalPresence;
    const canChooseJoiners = this.rows.every((row) => row.kind === 'signal');
    this.rows.forEach((row, index) => {
      grid.appendChild(label(index === 0 ? t('Signal', 'シグナル') : ''));
      const div = line(); grid.appendChild(div);
      if (index > 0 && canChooseJoiners) {
        const joiner = this.joinerSelect(row.joiner);
        joiner.addEventListener('change', () => { row.joiner = joiner.value === 'or' ? 'or' : 'and'; this.write(false); });
        div.appendChild(joiner);
      } else if (index > 0) {
        const joiner = document.createElement('span'); joiner.className = 'condition-form-joiner'; joiner.textContent = row.joiner ?? 'and'; div.appendChild(joiner);
      }
      if (row.kind === 'other') {
        const code = document.createElement('code'); code.className = 'condition-form-other'; code.textContent = row.text; code.title = row.text; div.appendChild(code);
      } else {
        const signal = this.signalSelect(names, row.signal); signal.addEventListener('change', () => { row.signal = signal.value; this.write(false); });
        const operator = document.createElement('select'); operator.className = 'condition-form-operator'; operator.setAttribute('aria-label', t('Comparison', '比較'));
        if (signalPresence) operator.add(new Option(t('Present', '含む'), '', false, row.operator === ''));
        for (const choice of CONDITION_OPERATORS) operator.add(new Option(choice.label, choice.insert, false, choice.insert === row.operator));
        const value = document.createElement('input'); value.className = 'condition-form-value'; value.type = 'text'; value.value = row.value; value.hidden = !row.operator || row.operator === 'changes'; value.setAttribute('aria-label', t('Value', '値')); value.spellcheck = false;
        operator.addEventListener('change', () => {
          const wasHidden = value.hidden;
          row.operator = operator.value; value.hidden = !row.operator || row.operator === 'changes'; this.write(false);
          if (wasHidden && !value.hidden) value.focus();
        });
        value.addEventListener('input', () => { row.value = value.value.trim(); this.write(false); });
        div.append(signal, operator, value);
      }
      const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'condition-form-remove'; remove.textContent = '✕';
      remove.title = t('Remove', '削除'); remove.setAttribute('aria-label', t('Remove', '削除'));
      remove.addEventListener('click', () => {
        const next = this.rows[index + 1];
        if (row.joiner === 'or' && next) next.joiner = 'or';
        this.rows.splice(index, 1);
        if (!this.rows.length) this.hold = undefined;
        this.write(); this.box.input.focus();
      });
      div.appendChild(remove);
    });
    grid.appendChild(label(this.rows.length ? '' : t('Signal', 'シグナル')));
    const add = line(); grid.appendChild(add);
    const nextJoiner = this.rows.length && canChooseJoiners ? this.joinerSelect() : undefined;
    if (nextJoiner) { nextJoiner.classList.add('condition-form-add-joiner'); add.appendChild(nextJoiner); }
    const pick = this.signalSelect(names, ''); pick.classList.add('condition-form-add');
    pick.addEventListener('change', () => {
      if (!pick.value) return;
      this.rows.push({ kind: 'signal', signal: pick.value, operator: signalPresence ? '' : '>', value: '', joiner: nextJoiner?.value === 'or' ? 'or' : 'and' });
      if (this.draftHold) { this.hold = this.draftHold; this.draftHold = undefined; }
      this.write();
      const selector = signalPresence ? '.condition-form-operator' : '.condition-form-value';
      Array.from(grid.querySelectorAll<HTMLElement>(selector)).at(-1)?.focus();
    });
    add.appendChild(pick);
    this.seconds.readOnly = waits || Boolean(this.options.owner && !canChooseJoiners && !this.hold);
    if (this.seconds !== document.activeElement) {
      const hold = this.hold ?? this.draftHold;
      this.seconds.value = hold ? String(hold.unit === 'ms' ? Number(hold.value) / 1000 : Number(hold.value)) : '';
    }
  }

  private joinerSelect(current: ConditionJoiner = 'and'): HTMLSelectElement {
    const select = document.createElement('select'); select.className = 'condition-form-joiner';
    select.setAttribute('aria-label', t('Join conditions', '条件のつなぎ方'));
    select.add(new Option('and', 'and', false, current === 'and'));
    select.add(new Option('or', 'or', false, current === 'or'));
    return select;
  }

  private signalSelect(names: readonly ConditionSignalName[], current: string): HTMLSelectElement {
    const select = document.createElement('select'); select.className = 'condition-form-signal'; select.setAttribute('aria-label', t('Signal', 'シグナル'));
    if (!current) select.add(new Option(t('Choose a Signal', 'シグナルを選ぶ'), '', true, true));
    const groups = new Map<string, HTMLOptGroupElement>(); let found = false;
    const { own, shared } = signalWritings(names); const listed = new Set<object>();
    // What is written now stands for the option of the same Signals, however it is written.
    const { signals: written, frames } = current ? referencedElement(current, names) : { signals: [], frames: [] };
    const isWritten = (signals: readonly ConditionSignalName[]) => signals.length === written.length && signals.every((item) => written.includes(item));
    const add = (name: string, insert: string, heading: string, selected: boolean) => {
      let group = groups.get(heading); if (!group) { group = document.createElement('optgroup'); group.label = heading || t('Signals', 'シグナル'); groups.set(heading, group); select.appendChild(group); }
      group.appendChild(new Option(name, selected ? current : insert, false, selected)); if (selected) found = true;
    };
    for (const name of names) {
      if (name.absent) continue;
      const all = shared.get(name);
      if (all && !listed.has(all)) { listed.add(all); add(name.name, all.insert, all.frames, !found && isWritten(all.signals)); }
      const writing = own.get(name)!; add(name.name, writing.insert, writing.frame ?? '', !found && isWritten([name]));
    }
    // Some of a name's frames (a Frame name two CAN IDs share, beside a third frame): no choice of the list.
    if (written.length && !found) { const some = sharedName(written, own, current); add(written[0].name, current, some.frames, true); }
    if (current && !found) select.insertBefore(new Option(frames.length ? current : `${current} ⚠`, current, true, true), select.firstChild);
    return select;
  }
}

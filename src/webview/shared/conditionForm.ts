import type { ConditionSignalName } from '../../core/condition/conditionExpression';
import { CONDITION_OPERATORS, signalInserts } from './conditionCompletion';
import type { ConditionInput } from './conditionInput';
import { t } from './i18n';

/** One part of a condition joined by `and` at its top level, and where it is in the text. */
export interface ConditionPart { readonly text: string; readonly start: number; readonly end: number }

/**
 * The parts a condition's top-level `and` joins (inside brackets, quotes, `/…/` and parentheses nothing splits), and
 * whether an `or` joins parts at the top level (then the parts are not separate conditions).
 */
export function splitConditionParts(text: string): { readonly parts: readonly ConditionPart[]; readonly or: boolean } {
  const parts: ConditionPart[] = []; let or = false; let depth = 0; let from = 0; let index = 0;
  const push = (end: number) => {
    const raw = text.slice(from, end); const lead = raw.length - raw.trimStart().length; const body = raw.trim();
    if (body) parts.push({ text: body, start: from + lead, end: from + lead + body.length });
  };
  while (index < text.length) {
    const char = text[index];
    if (char === '[') { const close = text.indexOf(']', index + 1); index = close < 0 ? text.length : close + 1; continue; }
    if (char === '"') { let at = index + 1; while (at < text.length && text[at] !== '"') at += text[at] === '\\' ? 2 : 1; index = at + 1; continue; }
    // A `/…/` keyword: where a part starts (only spaces before it in the part).
    if (char === '/' && !text.slice(from, index).trim()) { const close = text.indexOf('/', index + 1); index = close < 0 ? text.length : close + 1; continue; }
    if (char === '(') { depth++; index++; continue; }
    if (char === ')') { depth = Math.max(0, depth - 1); index++; continue; }
    if (depth === 0) {
      const joiner = /^\s+(and|or)\s+|^\s*(&&|\|\|)\s*/i.exec(text.slice(index));
      if (joiner && (index === 0 || /\s/.test(joiner[0][0]) || joiner[2])) {
        const word = (joiner[1] ?? joiner[2]).toLowerCase();
        if (word === 'or' || word === '||') or = true;
        push(index); index += joiner[0].length; from = index; continue;
      }
    }
    index++;
  }
  push(text.length);
  return { parts, or };
}

/** A `for` at the end of a whole condition: the condition before it, and how long it must last (`3s`, `500ms`). */
export function splitConditionHold(text: string): { readonly body: string; readonly hold?: { readonly value: string; readonly unit: 's' | 'ms' } } {
  const match = /^(.*\S)\s+for\s+(\d+(?:\.\d+)?)\s*(ms|s)?\s*$/is.exec(text);
  if (!match || splitConditionParts(match[1]).or) return { body: text.trim() };
  return { body: match[1].trim(), hold: { value: match[2], unit: match[3]?.toLowerCase() === 'ms' ? 'ms' : 's' } };
}

/** `[Signal] > 10`, `[Frame].[Signal] == "D"`, `[Signal] changes`: one Signal compared with one value. */
export function parseSignalPart(text: string): { readonly signal: string; readonly operator: string; readonly value: string } | undefined {
  const match = /^(\[[^\]]*\](?:\.\[[^\]]*\])?)\s*(?:(>=|<=|==|!=|>|<)\s*(\S.*)|(changes))$/i.exec(text.trim());
  if (!match) return undefined;
  const value = match[3]?.trim() ?? '';
  if (match[2] && /\s(and|or|for)\s|[()]/i.test(` ${value} `)) return undefined;
  return { signal: match[1], operator: match[4] ? 'changes' : match[2], value };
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
  /** Whether its controls can show these parts (all joined by `and`); when not, the text is edited in the box, as with `or`. */
  fits?(parts: readonly string[]): boolean;
  /** Its parts as text: before the Signal rows, and after them. */
  leading(): readonly string[];
  trailing(onlyPart: boolean): readonly string[];
  /** An `or` joins the parts: its controls cannot show them. */
  setDisabled(disabled: boolean): void;
}

type Row = { kind: 'signal'; signal: string; operator: string; value: string } | { kind: 'other'; text: string };

/** Styles of the form under a condition box; added once per page. */
export const CONDITION_FORM_STYLES = `.condition-form{position:fixed;z-index:35;box-sizing:border-box;padding:var(--sm-space-md) var(--sm-space-lg);border:1px solid var(--vscode-editorSuggestWidget-border,var(--vscode-panel-border));border-top:0;border-radius:0 0 var(--sm-radius-menu) var(--sm-radius-menu);background:var(--vscode-editorSuggestWidget-background,var(--vscode-editor-background,Canvas));box-shadow:0 6px 14px #0006;font-size:var(--sm-font-small)}
.condition-form-grid{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:var(--sm-space-sm) var(--sm-space-lg);align-items:center}.condition-form-grid>.condition-form-label{color:var(--vscode-descriptionForeground);white-space:nowrap}
.condition-form-line{display:flex;flex-wrap:wrap;gap:var(--sm-space-sm);align-items:center;min-width:0}.condition-form-line select,.condition-form-line input{height:var(--sm-control-height,26px);font-size:var(--sm-font-small)}
.condition-form-line .condition-form-signal{min-width:0;max-width:260px}.condition-form-line .condition-form-value{width:90px}.condition-form-line .condition-form-seconds{width:70px}
.condition-form-other{font-family:var(--vscode-editor-font-family);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:420px}.condition-form-joiner{color:var(--vscode-descriptionForeground)}
.condition-form-remove{min-width:22px;padding:0 var(--sm-space-xs);border:0;background:transparent;color:var(--vscode-descriptionForeground)}.condition-form-notice{color:var(--vscode-descriptionForeground)}
.condition-form.disabled .condition-form-grid{opacity:.5;pointer-events:none}.condition-form.inline{position:static;border-top:1px solid var(--vscode-editorSuggestWidget-border,var(--vscode-panel-border));border-radius:var(--sm-radius-menu);box-shadow:none;margin-top:var(--sm-space-2xs)}`;

/**
 * The form that opens under a condition box while it has focus: Signal rows (Signal, comparison, value), how long the
 * whole condition must last (`for`), and what the screen adds (`owner`). Box and form edit one text: typing in the box
 * fills the form again, a change in the form writes the text again. A condition an `or` joins is edited in the box only.
 */
export class ConditionForm {
  readonly element: HTMLElement;
  private readonly grid: HTMLElement;
  private readonly notice: HTMLElement;
  private rows: Row[] = [];
  private hold: { value: string; unit: 's' | 'ms' } | undefined;
  private or = false;
  /** The screen's controls cannot show the text (`fits`): it is edited in the box, the form waits. */
  private locked = false;

  constructor(private readonly box: ConditionInput, private readonly names: () => readonly ConditionSignalName[], private readonly changed: () => void, private readonly options: { readonly hold?: boolean; readonly owner?: ConditionFormOwner; readonly inline?: boolean } = {}) {
    const element = document.createElement('div'); element.className = 'condition-form'; element.hidden = true; element.setAttribute('role', 'group');
    element.setAttribute('aria-label', t('Condition form', '条件のフォーム'));
    this.grid = document.createElement('div'); this.grid.className = 'condition-form-grid';
    this.notice = document.createElement('div'); this.notice.className = 'condition-form-notice'; this.notice.hidden = true; this.notice.textContent = t('Editing in the condition', '式で編集中');
    element.append(this.notice, this.grid); this.element = element;
    // Inline (a side panel): in the flow under the box, so it covers none of the panel's other controls.
    if (options.inline) { element.classList.add('inline'); const anchor = box.input.closest<HTMLElement>('.search-box') ?? box.input; anchor.after(element); } else document.body.appendChild(element);
    const input = box.input;
    input.addEventListener('focus', () => this.open());
    input.addEventListener('pointerdown', () => { if (document.activeElement === input) this.open(); });
    input.addEventListener('input', () => this.read());
    for (const target of [input, element]) {
      target.addEventListener('keydown', (event) => { if ((event as KeyboardEvent).key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); this.close(); if (target === element) input.focus(); } });
      target.addEventListener('focusout', () => window.setTimeout(() => { const active = document.activeElement; if (active !== input && !element.contains(active)) this.close(); }));
    }
    // A press on the form's own background keeps the focus where it is (the form stays open).
    element.addEventListener('pointerdown', (event) => { if (!(event.target as HTMLElement).closest('input,select,button,textarea')) event.preventDefault(); });
    window.addEventListener('resize', () => { if (!element.hidden && !options.inline) this.place(); });
    this.read();
  }

  get isOpen(): boolean { return !this.element.hidden; }

  open(): void { if (!this.element.hidden) return; this.read(); this.element.hidden = false; if (!this.options.inline) this.place(); }
  close(): void { this.element.hidden = true; }

  /** The Signals changed: the form's choices again. */
  refresh(): void { this.render(); }

  /** The box's text again as the form (call after the text was set from outside). */
  read(): void {
    const owner = this.options.owner; owner?.reset();
    let text = this.box.value.trim(); this.hold = undefined;
    if (this.options.hold) { const split = splitConditionHold(text); text = split.body; this.hold = split.hold ? { ...split.hold } : undefined; }
    const { parts, or } = splitConditionParts(text); this.or = or; this.rows = [];
    this.locked = !or && owner?.fits?.(parts.map((part) => part.text)) === false;
    if (!or && !this.locked) for (const part of parts) {
      if (owner?.claim(part.text, parts.length === 1, true)) continue;
      const signal = parseSignalPart(part.text);
      this.rows.push(signal ? { kind: 'signal', ...signal } : { kind: 'other', text: part.text });
    }
    owner?.setDisabled(or || this.locked);
    this.render();
  }

  /** The conditions of the Signal rows (and the rows the form cannot show), without the screen's own parts. */
  conditionText(): string {
    const text = this.box.value.trim();
    if (this.or) return text;
    const owner = this.options.owner;
    const body = this.options.hold ? splitConditionHold(text).body : text;
    const { parts } = splitConditionParts(body);
    const own = owner ? parts.filter((part) => !owner.claim(part.text, parts.length === 1, false)) : parts;
    const joined = own.map((part) => part.text).join(' and ');
    return joined && this.options.hold && this.hold ? `${joined} for ${this.hold.value}${this.hold.unit}` : joined;
  }

  /** Clears the Signal rows and the rows the form cannot show, and writes the text again. */
  clearConditions(): void {
    const owner = this.options.owner;
    if (this.locked && owner) { this.removeParts((part, only) => !owner.claim(part, only, false)); return; }
    this.rows = []; this.hold = undefined; this.write();
  }

  /** Takes the parts `remove` picks out of the box's text (`only`: the part is the whole text), and reads it again. */
  removeParts(remove: (part: string, only: boolean) => boolean): void {
    const { parts } = splitConditionParts(this.box.value.trim());
    this.box.value = parts.filter((part) => !remove(part.text, parts.length === 1)).map((part) => part.text).join(' and ');
    this.read(); this.changed();
  }

  /** Writes the box's text from the form (`layout`: rows were added or removed, so the form is made again). */
  write(layout = true): void {
    const owner = this.options.owner;
    const middle = this.rows.map((row) => row.kind === 'other' ? row.text : row.operator === 'changes' ? `${row.signal} changes` : `${row.signal} ${row.operator} ${row.value}`.trimEnd());
    const leading = owner?.leading() ?? [];
    const trailing = owner?.trailing(leading.length + middle.length === 0) ?? [];
    let text = [...leading, ...middle, ...trailing].join(' and ');
    if (this.options.hold && this.hold && this.hold.value && text) text = `${text} for ${this.hold.value}${this.hold.unit}`;
    this.box.value = text; if (layout) this.render(); this.changed();
  }

  private place(): void {
    const anchor = this.box.input.closest<HTMLElement>('.search-box') ?? this.box.input; const rect = anchor.getBoundingClientRect();
    const width = Math.min(Math.max(rect.width, 360), 760, window.innerWidth - 8);
    this.element.style.width = `${width}px`; this.element.style.left = `${Math.max(4, Math.min(rect.left, window.innerWidth - width - 4))}px`; this.element.style.top = `${rect.bottom}px`;
  }

  private render(): void {
    const waits = this.or || this.locked; this.element.classList.toggle('disabled', waits); this.notice.hidden = !waits;
    const owner = this.options.owner; const grid = this.grid; grid.replaceChildren(...(owner?.before ?? []));
    const names = this.names().filter((name) => !name.alias); const inserts = signalInserts(this.names());
    const label = (text: string) => { const span = document.createElement('span'); span.className = 'condition-form-label'; span.textContent = text; return span; };
    const line = () => { const div = document.createElement('div'); div.className = 'condition-form-line'; return div; };
    this.rows.forEach((row, index) => {
      grid.appendChild(label(index === 0 ? t('Signal', 'シグナル') : ''));
      const div = line(); grid.appendChild(div);
      if (index > 0) { const joiner = document.createElement('span'); joiner.className = 'condition-form-joiner'; joiner.textContent = 'and'; div.appendChild(joiner); }
      if (row.kind === 'other') {
        const code = document.createElement('code'); code.className = 'condition-form-other'; code.textContent = row.text; code.title = row.text; div.appendChild(code);
      } else {
        const signal = this.signalSelect(names, inserts, row.signal); signal.addEventListener('change', () => { row.signal = signal.value; this.write(false); });
        const operator = document.createElement('select'); operator.className = 'condition-form-operator'; operator.setAttribute('aria-label', t('Comparison', '比較'));
        for (const choice of CONDITION_OPERATORS) operator.add(new Option(choice.label, choice.insert, false, choice.insert === row.operator));
        const value = document.createElement('input'); value.className = 'condition-form-value'; value.type = 'text'; value.value = row.value; value.hidden = row.operator === 'changes'; value.setAttribute('aria-label', t('Value', '値')); value.spellcheck = false;
        operator.addEventListener('change', () => { row.operator = operator.value; value.hidden = row.operator === 'changes'; this.write(false); });
        value.addEventListener('input', () => { row.value = value.value.trim(); this.write(false); });
        div.append(signal, operator, value);
      }
      const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'condition-form-remove'; remove.textContent = '✕';
      remove.title = t('Remove', '削除'); remove.setAttribute('aria-label', t('Remove', '削除'));
      remove.addEventListener('click', () => { this.rows.splice(index, 1); this.write(); this.box.input.focus(); });
      div.appendChild(remove);
    });
    grid.appendChild(label(this.rows.length ? '' : t('Signal', 'シグナル')));
    const add = line(); grid.appendChild(add);
    if (this.rows.length) { const joiner = document.createElement('span'); joiner.className = 'condition-form-joiner'; joiner.textContent = 'and'; add.appendChild(joiner); }
    const pick = this.signalSelect(names, inserts, ''); pick.classList.add('condition-form-add');
    pick.addEventListener('change', () => { if (!pick.value) return; this.rows.push({ kind: 'signal', signal: pick.value, operator: '>', value: '' }); this.write(); this.grid.querySelectorAll<HTMLInputElement>('.condition-form-value')[this.rows.length - 1]?.focus(); });
    add.appendChild(pick);
    if (this.options.hold) {
      grid.appendChild(label(t('Lasting', '継続時間')));
      const div = line(); grid.appendChild(div);
      const seconds = document.createElement('input'); seconds.type = 'number'; seconds.min = '0'; seconds.step = 'any'; seconds.className = 'condition-form-seconds'; seconds.setAttribute('aria-label', t('Seconds the condition lasts at least', '条件が続く秒数'));
      seconds.value = this.hold ? String(this.hold.unit === 'ms' ? Number(this.hold.value) / 1000 : Number(this.hold.value)) : '';
      seconds.addEventListener('input', () => { const value = seconds.value.trim(); this.hold = value && Number(value) > 0 ? { value: String(Number(value)), unit: 's' } : undefined; this.write(false); });
      div.append(seconds, document.createTextNode(t('s or longer', 's 以上')));
    }
    grid.append(...(owner?.after ?? []));
  }

  private signalSelect(names: readonly ConditionSignalName[], inserts: ReadonlyMap<ConditionSignalName, string>, current: string): HTMLSelectElement {
    const select = document.createElement('select'); select.className = 'condition-form-signal'; select.setAttribute('aria-label', t('Signal', 'シグナル'));
    if (!current) select.add(new Option(t('Choose a Signal', 'シグナルを選ぶ'), '', true, true));
    const groups = new Map<string, HTMLOptGroupElement>(); let found = false;
    const lower = current.toLowerCase();
    for (const name of names) {
      const insert = inserts.get(name)!; const frame = name.frame ?? '';
      let group = groups.get(frame); if (!group) { group = document.createElement('optgroup'); group.label = frame || t('Signals', 'シグナル'); groups.set(frame, group); select.appendChild(group); }
      const matches = Boolean(current) && (insert.toLowerCase() === lower || `[${frame}].[${name.name}]`.toLowerCase() === lower);
      if (matches) found = true;
      group.appendChild(new Option(name.name, matches ? current : insert, false, matches));
    }
    if (current && !found) select.insertBefore(new Option(`${current} ⚠`, current, true, true), select.firstChild);
    return select;
  }
}

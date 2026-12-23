import { conditionCombinations } from '../../core/condition/conditionCombinations';
import { parseCondition, type ConditionError, type ConditionSignalName } from '../../core/condition/conditionExpression';
import { conditionChoices, type ConditionChoiceExtras, type ConditionChoices } from './conditionCompletion';
import { t } from './i18n';
import { conditionTimeError } from '../../core/condition/conditionTime';
import type { TimeReference } from '../../core/time/timeFormat';
import { timeReference } from './timeDisplay';

/** Styles of the condition box (coloured parts, the choice list); added once per page. */
export const CONDITION_INPUT_STYLES = `.condition-field{position:relative;display:flex;flex:1;min-width:0;align-items:center}.condition-field>input{position:relative;z-index:1;flex:1;min-width:0;font-family:var(--vscode-editor-font-family);font-size:var(--sm-font-small)}
.condition-field.coloured>input{color:transparent;caret-color:var(--vscode-input-foreground)}.condition-field.coloured>input::selection{color:transparent;background:var(--vscode-editor-selectionBackground)}
.condition-mirror{position:absolute;inset:0;z-index:0;display:none;align-items:center;box-sizing:border-box;overflow:hidden;white-space:pre;pointer-events:none;font-family:var(--vscode-editor-font-family);font-size:var(--sm-font-small);color:var(--vscode-input-foreground)}.condition-field.coloured>.condition-mirror{display:flex}.condition-mirror-text{flex:none;white-space:pre}
.condition-mirror .c-signal{color:var(--vscode-symbolIcon-variableForeground,#9cdcfe)}.condition-mirror .c-operator,.condition-mirror .c-keyword{color:var(--vscode-symbolIcon-keywordForeground,#c586c0)}.condition-mirror .c-number,.condition-mirror .c-duration,.condition-mirror .c-time{color:var(--vscode-symbolIcon-numberForeground,#b5cea8)}.condition-mirror .c-string{color:var(--vscode-symbolIcon-stringForeground,#ce9178)}.condition-mirror .c-field{color:var(--vscode-symbolIcon-fieldForeground,#4ec9b0)}.condition-mirror .c-error{text-decoration:wavy underline var(--vscode-editorError-foreground,#f14c4c)}
.condition-choices{position:fixed;z-index:40;max-height:260px;min-width:220px;max-width:420px;overflow:auto;padding:var(--sm-space-2xs) 0;border:1px solid var(--vscode-editorSuggestWidget-border,var(--vscode-panel-border));border-radius:var(--sm-radius-menu);background:var(--vscode-editorSuggestWidget-background,var(--vscode-editor-background));box-shadow:0 3px 12px #0006;font-size:var(--sm-font-small)}
.condition-choice{display:flex;gap:var(--sm-space-md);align-items:baseline;padding:var(--sm-space-2xs) var(--sm-space-md);cursor:pointer;white-space:nowrap}.condition-choice.active{background:var(--vscode-editorSuggestWidget-selectedBackground,var(--vscode-list-activeSelectionBackground));color:var(--vscode-editorSuggestWidget-selectedForeground,var(--vscode-list-activeSelectionForeground))}.condition-choice small{color:var(--vscode-descriptionForeground);overflow:hidden;text-overflow:ellipsis}
.condition-error{color:var(--vscode-errorForeground);font-size:var(--sm-font-small)}`;

/**
 * The first problem of a condition over these names, in the screen's language; undefined when it is fine or empty. A time
 * compared with `time` is read on the log's clock (`timeReference`, by default the screen's): a clock time or Unix
 * seconds in a log without a measurement start is a problem.
 */
export function conditionProblem(text: string, names: readonly ConditionSignalName[], options: { readonly frameFields?: boolean | 'direction'; readonly signalPresence?: boolean; readonly timeReference?: TimeReference } = {}): (ConditionError & { readonly text: string }) | undefined {
  const parsed = parseCondition(text, { signalPresence: options.signalPresence ?? options.frameFields !== false });
  const shown = (error: ConditionError) => ({ ...error, text: t(error.message, error.japanese) });
  if (parsed.error) return shown(parsed.error);
  if (!parsed.node) return undefined;
  const combined = conditionCombinations([parsed.node], names);
  if ('error' in combined) return shown(combined.error);
  const timeError = conditionTimeError(parsed.node, 'timeReference' in options ? options.timeReference : timeReference());
  if (timeError) return shown(timeError);
  if (options.frameFields === false || options.frameFields === 'direction') {
    const field = parsed.tokens.find((token) => token.kind === 'field' && token.text.toLowerCase() !== 'time'
      && !(options.frameFields === 'direction' && token.text.toLowerCase() === 'dir'));
    if (field) return shown({ message: `${field.text}: frame fields are for RAW Log rows`, japanese: `${field.text}: フレームの項目は RAW ログでだけ使えます`, start: field.start, end: field.end });
  }
  return undefined;
}

/** The problem two valid conditions read together have (a start and an end condition: too many combinations of frames). */
export function conditionPairProblem(first: string, second: string, names: readonly ConditionSignalName[]): string | undefined {
  const nodes = [first, second].flatMap((text) => parseCondition(text).node ?? []);
  const combined = conditionCombinations(nodes, names);
  return 'error' in combined ? t(combined.error.message, combined.error.japanese) : undefined;
}

/**
 * One condition box: an <input> whose parts are coloured, with choices while typing and when a part is clicked
 * (that part is replaced by the choice). Typing and picking edit the same text.
 */
export class ConditionInput {
  private readonly field: HTMLElement;
  private readonly mirror: HTMLElement;
  /** The coloured text inside the mirror, moved by as much as the input has scrolled. */
  private readonly text: HTMLElement;
  private list?: HTMLElement;
  private choices?: ConditionChoices; private active = 0;
  private enabled = true;
  problem: (ConditionError & { readonly text: string }) | undefined;

  /**
   * `extras`: frame fields and their values offered while typing; `problemOf`: how the screen checks its text (the RAW
   * Log's box also holds a keyword and its form's parts), instead of as one condition.
   */
  constructor(readonly input: HTMLInputElement, private readonly names: () => readonly ConditionSignalName[], private readonly changed: () => void, private readonly options: { readonly frameFields?: boolean | 'direction'; readonly signalPresence?: boolean; readonly extras?: ConditionChoiceExtras; readonly problemOf?: (text: string) => (ConditionError & { readonly text: string }) | undefined } = {}) {
    const field = document.createElement('span'); field.className = 'condition-field coloured';
    input.parentElement!.insertBefore(field, input); this.mirror = document.createElement('span'); this.mirror.className = 'condition-mirror'; this.mirror.setAttribute('aria-hidden', 'true');
    this.text = document.createElement('span'); this.text.className = 'condition-mirror-text'; this.mirror.appendChild(this.text);
    field.append(this.mirror, input); this.field = field;
    input.spellcheck = false; input.autocomplete = 'off'; input.setAttribute('role', 'combobox'); input.setAttribute('aria-autocomplete', 'list'); input.setAttribute('aria-expanded', 'false');
    input.addEventListener('input', () => { this.refresh(); if (this.enabled) this.offer(false); this.changed(); });
    // A long condition scrolls inside the input; the mirror (overflow hidden) cannot scroll as far, so its text moves.
    for (const type of ['scroll', 'keyup', 'select', 'pointerup', 'focus']) input.addEventListener(type, () => this.follow());
    // After the click has placed the caret; not when typing has already begun (its own choices are shown then).
    input.addEventListener('click', () => { const clicked = input.value; if (this.enabled) window.setTimeout(() => { if (input.value === clicked) this.offer(true); }); });
    input.addEventListener('keydown', (event) => this.key(event));
    input.addEventListener('blur', () => window.setTimeout(() => { if (document.activeElement !== input) this.close(); }, 120));
    this.refresh();
  }

  /** Off: a plain text box (the RAW Log's keyword search uses the same input). */
  setEnabled(enabled: boolean): void { this.enabled = enabled; this.field.classList.toggle('coloured', enabled); if (!enabled) this.close(); this.refresh(); }

  get allowsSignalPresence(): boolean { return this.options.signalPresence ?? this.options.frameFields !== false; }

  get value(): string { return this.input.value; }
  set value(text: string) { this.input.value = text; this.refresh(); }

  /** Colours the parts again and checks the condition (call when the Signals change). */
  refresh(): void {
    const text = this.input.value;
    this.problem = this.enabled && text.trim() ? (this.options.problemOf ? this.options.problemOf(text) : conditionProblem(text, this.names(), this.options)) : undefined;
    this.input.setAttribute('aria-invalid', String(Boolean(this.problem)));
    if (!this.enabled) { this.text.textContent = ''; return; }
    this.align();
    const parsed = parseCondition(text); const fragment = document.createDocumentFragment(); let at = 0;
    const piece = (from: number, to: number, kind?: string) => {
      if (to <= from) return;
      const errorFrom = this.problem ? Math.max(from, this.problem.start) : to; const errorTo = this.problem ? Math.min(to, Math.max(this.problem.end, this.problem.start + 1)) : from;
      const add = (a: number, b: number, error: boolean) => { if (b <= a) return; const span = document.createElement('span'); if (kind) span.className = `c-${kind}`; if (error) span.classList.add('c-error'); span.textContent = text.slice(a, b); fragment.appendChild(span); };
      if (errorFrom < errorTo) { add(from, errorFrom, false); add(errorFrom, errorTo, true); add(errorTo, to, false); } else add(from, to, false);
    };
    for (const token of parsed.tokens) { piece(at, token.start); piece(token.start, token.end, token.kind); at = token.end; }
    piece(at, text.length);
    this.text.replaceChildren(fragment); this.follow();
  }

  /**
   * The coloured text lies exactly over the input's own (transparent) text, so the caret falls between the letters
   * seen: the same font and the same space before the text as the input has, whatever styles the screen gives it.
   */
  private align(): void {
    const style = getComputedStyle(this.input); const mirror = this.mirror.style;
    mirror.font = style.font; mirror.letterSpacing = style.letterSpacing; mirror.wordSpacing = style.wordSpacing; mirror.fontKerning = style.fontKerning;
    mirror.paddingLeft = `${parseFloat(style.paddingLeft) + parseFloat(style.borderLeftWidth)}px`;
    mirror.paddingRight = `${parseFloat(style.paddingRight) + parseFloat(style.borderRightWidth)}px`;
    mirror.paddingTop = '0'; mirror.paddingBottom = '0';
  }

  private follow(): void { this.text.style.transform = this.input.scrollLeft ? `translateX(${-this.input.scrollLeft}px)` : ''; }

  private offer(picked: boolean): void {
    const caret = this.input.selectionStart ?? this.input.value.length;
    if (picked && this.input.selectionEnd !== this.input.selectionStart) { this.close(); return; }
    // A click offers choices only on a part (to change it); a click elsewhere leaves the form under the box in view.
    if (picked && !parseCondition(this.input.value).tokens.some((token) => caret >= token.start && caret <= token.end && token.kind !== 'paren')) { this.close(); return; }
    const choices = conditionChoices(this.input.value, caret, this.names(), picked, this.options.extras);
    if (!choices?.items.length) { this.close(); return; }
    this.choices = choices; this.active = 0; this.render();
  }

  private render(): void {
    const choices = this.choices!; const list = this.list ?? document.createElement('div');
    list.className = 'condition-choices'; list.setAttribute('role', 'listbox'); list.id ||= `condition-choices-${Math.random().toString(36).slice(2)}`;
    list.replaceChildren(...choices.items.map((item, index) => {
      const row = document.createElement('div'); row.className = `condition-choice${index === this.active ? ' active' : ''}`; row.setAttribute('role', 'option'); row.setAttribute('aria-selected', String(index === this.active));
      const label = document.createElement('span'); label.textContent = item.label; row.appendChild(label);
      if (item.detail) { const detail = document.createElement('small'); detail.textContent = item.detail; row.appendChild(detail); }
      row.addEventListener('pointerdown', (event) => { event.preventDefault(); this.choose(index); });
      return row;
    }));
    if (!this.list) { document.body.appendChild(list); this.list = list; }
    const rect = this.input.getBoundingClientRect();
    list.style.left = `${Math.max(4, Math.min(rect.left, window.innerWidth - 230))}px`; list.style.top = `${rect.bottom + 2}px`;
    this.input.setAttribute('aria-expanded', 'true'); this.input.setAttribute('aria-controls', list.id);
    list.children[this.active]?.scrollIntoView({ block: 'nearest' });
  }

  private choose(index: number): void {
    const choices = this.choices; const item = choices?.items[index]; if (!choices || !item) return;
    const text = this.input.value; const before = text.slice(0, choices.from); const after = text.slice(choices.to);
    const lead = before && !/[\s([]$/.test(before) ? ' ' : '';
    const tail = after.replace(/^\s+/, ''); const gap = /^[)\]]/.test(tail) ? '' : ' ';
    this.input.value = `${before}${lead}${item.insert}${gap}${tail}`;
    const caret = before.length + lead.length + item.insert.length + gap.length;
    this.input.setSelectionRange(caret, caret); this.close();
    // As if typed: the box colours and checks itself, the screen filters, and what comes next is offered (after a
    // Signal its comparisons, as a form would ask for them next).
    this.input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  private key(event: KeyboardEvent): void {
    if (event.isComposing) return;
    if (!this.list || !this.choices) { if (event.key === 'ArrowDown' && this.enabled) { this.offer(false); if (this.list) event.preventDefault(); } return; }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); const count = this.choices.items.length; this.active = (this.active + (event.key === 'ArrowDown' ? 1 : count - 1)) % count; this.render(); }
    else if (event.key === 'Enter' || event.key === 'Tab') { event.preventDefault(); event.stopPropagation(); this.choose(this.active); }
    else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); this.close(); }
  }

  close(): void { this.list?.remove(); this.list = undefined; this.choices = undefined; this.input.setAttribute('aria-expanded', 'false'); }

  /** The label a screen shows for a condition (chips, errors). */
  static label(text: string): string { return `${t('Condition', '条件')}: ${text}`; }
}

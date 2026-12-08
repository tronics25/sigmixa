import { matchChoice, parseCopiedCells } from '../../core/manual/tablePaste';
import { t } from '../shared/i18n';

export const DEFINITION_NAME_MIN_WIDTH = 160;

export function isTableComposition(event: Pick<KeyboardEvent, 'isComposing' | 'keyCode'>): boolean {
  return event.isComposing || event.keyCode === 229;
}

export function readDefinitionTablePaste(text: string): string[][] | undefined {
  if (text.length > 1_048_576) return undefined;
  const rows = parseCopiedCells(text);
  return rows.length <= 4096 ? rows : undefined;
}

export function definitionPasteLimitMessage(): string {
  return t('Paste up to 4096 rows and 1,048,576 characters at a time.', '一度に貼り付けできるのは4096行、1,048,576文字までです。');
}

/**
 * Enter past the last row of a definition table: the add button adds a row, unless the table is full (the Frame has no
 * free bits); then focus goes to the button, so a row is added only on purpose, by pressing or clicking it.
 */
export function appendOrStop(add: HTMLButtonElement | null | undefined): void {
  if (!add || add.disabled) return;
  if (isTableFull(add)) add.focus({ preventScroll: true }); else add.click();
}
/** A full table marks its add button; the button still adds when pressed. */
export function isTableFull(add: Pick<HTMLElement, 'classList'>): boolean {
  return add.classList.contains('is-full');
}
/** Esc puts back the value a cell had when it was entered; with nothing to put back it is left to the page (closing a panel). */
export function restoresOnEscape(initial: string | undefined, current: string): initial is string {
  return initial !== undefined && initial !== current;
}

/** Puts a text into a cell the way typing or choosing would: a choice by its value or label, a checkbox by true/false.
 * False when it cannot take it. Shared by every definition table's paste and ⌘D. */
export function setCellValue(field: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | undefined, text: string): boolean {
  if (!field || field.disabled) return false;
  if (field instanceof HTMLSelectElement) {
    const value = matchChoice(text, Array.from(field.options).filter((option) => !option.disabled).map((option) => ({ value: option.value, label: option.textContent ?? '' }))); if (value === undefined) return false;
    if (field.value !== value) { field.value = value; field.dispatchEvent(new Event('change', { bubbles: true })); } return true;
  }
  if (field.readOnly) return false;
  if (field instanceof HTMLInputElement && field.type === 'checkbox') {
    const on = /^(true|1|yes|on|✓|✔|○)$/i.test(text.trim()); const off = /^(false|0|no|off|×|)$/i.test(text.trim()); if (!on && !off) return false;
    if (field.checked !== on) field.click(); return true;
  }
  if (field instanceof HTMLInputElement && field.type === 'number' && text.trim() !== '' && !Number.isFinite(Number(text.trim()))) return false;
  if (field.value !== text) { field.value = text; field.dispatchEvent(new Event('input', { bubbles: true })); field.dispatchEvent(new Event('change', { bubbles: true })); }
  return true;
}

/** What a paste could not place, said under the table. */
export function pasteNotice(refused: number, rowsLeft: number): string {
  return [
    refused ? t(`${refused} value(s) could not be pasted.`, `${refused}件は貼り付けできませんでした。`) : '',
    rowsLeft ? t(`${rowsLeft} row(s) were not added: the Frame has no free bits.`, `空きビットがないため、${rowsLeft}行は追加していません。`) : '',
  ].filter(Boolean).join(' ');
}

interface TableNavigation {
  rows(): readonly HTMLElement[];
  controls(cell: HTMLElement): readonly HTMLElement[];
  move(from: HTMLElement, to: HTMLElement): void;
  append?(from: HTMLElement, column: number): void;
}

/** The table supplies its own row renderer and decides how an edit is committed before focus moves. */
export function navigateDefinitionTable(event: KeyboardEvent, row: HTMLElement, table: TableNavigation): void {
  if (event.defaultPrevented || isTableComposition(event) || event.ctrlKey || event.metaKey || event.altKey) return;
  const control = event.target;
  if (!(control instanceof HTMLElement)) return;
  const cells = Array.from(row.children) as HTMLElement[];
  const column = cells.findIndex(cell => cell.contains(control));
  if (column === -1 || !table.controls(cells[column]).includes(control)) return;
  const rows = table.rows().filter(item => !item.hidden);
  const index = rows.indexOf(row);
  if (index < 0) return;
  const backward = event.shiftKey || event.key === 'ArrowUp' || event.key === 'ArrowLeft';
  const step = backward ? -1 : 1;

  if (event.key === 'Tab') {
    const fields = (item: HTMLElement) => Array.from(item.children).flatMap(cell => [...table.controls(cell as HTMLElement)]);
    const current = fields(row);
    let next: HTMLElement | undefined = current[current.indexOf(control) + step];
    for (let other = index + step; !next && other >= 0 && other < rows.length; other += step) {
      const adjacent = fields(rows[other]);
      next = backward ? adjacent.at(-1) : adjacent[0];
    }
    if (next) { event.preventDefault(); table.move(control, next); }
    return;
  }

  if (control instanceof HTMLSelectElement && !event.shiftKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
    let next = control.selectedIndex + step;
    while (control.options[next]?.disabled) next += step;
    event.preventDefault();
    if (control.options[next]) {
      control.selectedIndex = next;
      control.dispatchEvent(new Event('input', { bubbles: true }));
      control.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return;
  }

  const text = control instanceof HTMLTextAreaElement || (control instanceof HTMLInputElement && control.type !== 'checkbox');
  const preview = control.matches('[data-cell-preview]');
  const editable = text || control instanceof HTMLSelectElement || control.closest('.choice-group') !== null;
  const enter = event.key === 'Enter';
  if ((enter && editable) || ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && !event.shiftKey && (editable || preview))) {
    event.preventDefault();
    for (let next = index + step; next >= 0 && next < rows.length; next += step) {
      const cell = rows[next].children[column] as HTMLElement | undefined;
      const controls = cell ? table.controls(cell) : [];
      const target = controls.find(item => item.getAttribute('aria-pressed') === 'true') ?? controls[0];
      if (target) { table.move(control, target); return; }
    }
    if (enter && !backward && index === rows.length - 1) table.append?.(control, column);
    return;
  }

  if (event.shiftKey || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') || (!text && !preview)) return;
  if (text) {
    // Numeric inputs have no text selection API. Leave their editing shortcuts to the browser.
    const start = control.selectionStart, end = control.selectionEnd;
    const edge = backward ? 0 : control.value.length;
    if (start === null || end === null || ((start !== 0 || end !== control.value.length) && (start !== edge || end !== edge))) return;
  }
  for (let next = column + step; next >= 0 && next < cells.length; next += step) {
    const target = table.controls(cells[next])[0];
    if (target) { event.preventDefault(); table.move(control, target); return; }
  }
}

/** ⌘Z/Ctrl+Z undoes; ⇧⌘Z/Ctrl+Shift+Z and Ctrl+Y redo, as in the Signals list. */
export function historyKey(event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>): 'undo' | 'redo' | undefined {
  if (!(event.metaKey || event.ctrlKey) || event.altKey) return undefined;
  const key = event.key.toLowerCase();
  if (key === 'z') return event.shiftKey ? 'redo' : 'undo';
  return key === 'y' && !event.shiftKey && !event.metaKey ? 'redo' : undefined;
}
/**
 * A text box keeps ⌘Z for its own text (VS Code runs it) while it holds typing of its own: typed since it was entered and
 * not yet back to the text it had then. Otherwise ⌘Z is the definition's: a paste, an added or deleted row, a choice.
 */
export function textKeepsUndo(typed: boolean, entered: string, current: string): boolean {
  return typed && entered !== current;
}
/** Every definition page binds undo and redo this way; step(redo) does the page's step. */
export function bindDefinitionHistory(step: (redo: boolean) => void): void {
  let typed: EventTarget | null = null; let entered = '';
  const isText = (target: EventTarget | null): target is HTMLInputElement | HTMLTextAreaElement =>
    (target instanceof HTMLInputElement && !['checkbox', 'radio', 'button'].includes(target.type)) || target instanceof HTMLTextAreaElement;
  document.addEventListener('focusin', event => { typed = null; entered = isText(event.target) ? event.target.value : ''; });
  // Only the person's own typing (a trusted input event) counts; a paste spread over cells or ⌘D is a definition step.
  document.addEventListener('input', event => { if (event.isTrusted && event instanceof InputEvent) typed = event.target; }, true);
  window.addEventListener('keydown', event => {
    const key = historyKey(event); if (!key) return;
    const target = event.target;
    if (isText(target) && textKeepsUndo(typed === target, entered, target.value)) return;
    event.preventDefault(); event.stopPropagation();
    step(key === 'redo');
  });
}

/** Edits made while rows are pasted are one undo step: the first starts it, the rest join it. */
const oneStep = { depth: 0, started: false };
export async function asOneStep(run: () => void | Promise<void>): Promise<void> {
  if (!oneStep.depth++) oneStep.started = false;
  try { await run(); } finally { oneStep.depth--; }
}
/** Whether an edit made now joins the step before it, as part of one paste. */
export function joinsOneStep(): boolean {
  if (!oneStep.depth) return false;
  const joined = oneStep.started; oneStep.started = true; return joined;
}

/** A free name for a pasted row: the text itself, or else the first of text_2, text_3… that is free. */
export function freeName(text: string, taken: (name: string) => boolean): string {
  const name = text.trim();
  if (!name || !taken(name)) return name;
  let n = 2; while (taken(`${name}_${n}`)) n++;
  return `${name}_${n}`;
}

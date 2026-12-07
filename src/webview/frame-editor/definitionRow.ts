import type { DbcAttributes } from '../../core/dbc/database';
import type { CommonRowEdit, LabelPage } from '../../extension/frame-editor/labelProtocol';
import { el } from './valueLabelGrid';

export interface DefinitionRow {
  cells: (HTMLElement | string)[];
  detail(host: HTMLElement): void;
  pasteChoices?(text: string): void;
  refresh?(): void;
  valid?(): boolean;
  /** The object's attributes, edited in the sheet's attribute columns. */
  attributes?: { get(): DbcAttributes | undefined; set(next: DbcAttributes | undefined): void };
  /** What keeps the row from being saved; with mark, the cell to correct is outlined and titled with it. */
  problem?(mark: boolean): string | undefined;
  edit(): CommonRowEdit;
  saved(page: LabelPage, submitted: CommonRowEdit): void;
  sharedDefault?(page: LabelPage, previous: CommonRowEdit): void;
}
export function textCell(label: string, value: string, readonly = false): HTMLInputElement {
  const input = el('input'); input.value = value; input.readOnly = readonly;
  input.setAttribute('aria-label', label);
  return input;
}
export function numberCell(label: string, value?: number, required = false): HTMLInputElement {
  const input = textCell(label, String(value ?? ''));
  input.type = 'number'; input.step = 'any'; input.required = required;
  return input;
}
export function choiceCell(label: string, choices: readonly (readonly [string, string])[], value: string): HTMLSelectElement {
  const select = el('select');
  select.setAttribute('aria-label', label);
  for (const [key, name] of choices) select.add(new Option(name, key));
  select.value = value;
  return select;
}

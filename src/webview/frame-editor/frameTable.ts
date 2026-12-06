import { editableTable, focusTableInput, DEFINITION_CONTROL_STYLES, type TableInput } from '../shared/editableTable';
import { bindDefinitionTableCopy } from './definitionTableCopy';
import { DEFINITION_NAME_MIN_WIDTH, definitionPasteLimitMessage, isTableComposition, navigateDefinitionTable, readDefinitionTablePaste } from './definitionTableInteraction';

export { addRowButton, deleteRowButton, focusTableInput } from '../shared/editableTable';
export type { TableInput } from '../shared/editableTable';

export { DEFINITION_NAME_MIN_WIDTH } from './definitionTableInteraction';

export function definitionTableHeading(title: string): HTMLElement {
  const header = document.createElement('header');
  header.className = 'section-heading';
  const label = document.createElement('h2');
  label.textContent = title;
  header.append(label);
  return header;
}

export const FRAME_TABLE_STYLES = DEFINITION_CONTROL_STYLES + `
.section-heading{display:flex;align-items:center;flex-wrap:wrap;gap:var(--sm-space-md);min-height:var(--sm-control-height)}
.section-heading>h2{margin:0 auto 0 0;font-size:var(--sm-font-section);font-weight:var(--sm-weight-semibold);line-height:20px}
.definition-page .section-heading{margin:var(--sm-space-xl) 0 var(--sm-space-sm)}
.frame-editable-table .definition-name-column{min-width:${DEFINITION_NAME_MIN_WIDTH}px}
.frame-editable-table tbody>tr:focus-within::after{content:none}
.frame-editable-table tbody>tr>td{position:relative}
.frame-editable-table tbody>tr:focus-within>td::after{content:"";position:absolute;inset:0;z-index:1;pointer-events:none;background:var(--table-active-wash);box-shadow:inset 0 1px var(--table-active-edge),inset 0 -1px var(--table-active-edge)}
:is(.frame-editable-table td,.signal-row>.cell,.derived-row>.cell).copy-selected{background:var(--table-selected);outline:1px solid var(--table-active-edge);outline-offset:-1px}
`;

type Paste = (row: number, column: number, cells: readonly (readonly string[])[]) => void;
type Editing = { paste: Paste; restore(input: TableInput): void } & (
  { addLabel: string; append(column: number): void } | { addLabel?: never; append?: never }
);

/** F01 owns the behaviour of DBC cells. The shared table owns rendering and ordinary cell navigation. */
export function frameTable(labels: readonly string[], numeric: readonly number[], editing: Editing | 'readonly',
  fill?: number | {remaining: number}) {
  const {appendAddRow, ...sheet} = editableTable(labels, numeric, fill);
  const {body, table} = sheet;
  table.classList.add('frame-editable-table');
  const name = labels.indexOf('NAME');
  if (name >= 0) table.querySelector('colgroup')!.children[name].classList.add('definition-name-column');
  bindDefinitionTableCopy(body, 'tr', 'td:not(.actions):not(.add-row-cell)', cell => {
    const control = cell.querySelector<TableInput | HTMLButtonElement>('input:not([type=checkbox],[hidden]), select:not([hidden]), textarea:not([hidden]), button[data-cell-preview]:not([hidden])');
    if (control instanceof HTMLSelectElement) return control.selectedOptions[0]?.text ?? '';
    if (control) return control.value;
    return cell.querySelector<HTMLElement>('[data-copy-value]')?.dataset.copyValue ?? cell.innerText;
  });
  const addButton = editing !== 'readonly' && editing.append
    ? appendAddRow(editing.addLabel, () => editing.append(0)) : undefined;
  if (editing !== 'readonly') {
    const selector = ':is(input:not([type=checkbox]),select,textarea,button[data-cell-preview]):not(:disabled,[hidden],[data-cell-editor])';
    const isCell = (target: EventTarget | null): target is TableInput | HTMLButtonElement =>
      target instanceof HTMLElement && target.matches(selector) && !target.closest('[hidden]') && target.closest('tbody') === body;
    const controls = (cell: HTMLElement) => Array.from(cell.querySelectorAll<HTMLElement>(selector)).filter(isCell);
    const initial = new WeakMap<HTMLElement, string>();
    body.addEventListener('focusin', event => {
      if (isCell(event.target)) initial.set(event.target, event.target.value);
    });
    body.addEventListener('keydown', event => {
      const input = event.target;
      if (event.defaultPrevented || !isCell(input)) return;
      if (isTableComposition(event)) { event.stopPropagation(); return; }
      const row = input.closest('tr')!;
      const column = input.closest('td')!.cellIndex;
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'd') {
        event.preventDefault(); event.stopPropagation();
        let index = row.sectionRowIndex - 1;
        while (body.rows[index]?.hidden) index--;
        const above = body.rows[index];
        const cell = above?.cells[column];
        const source = cell && controls(cell)[0];
        if (source && isCell(source)) editing.paste(row.sectionRowIndex, column, [[source.value]]);
        return;
      }
      if (event.key === 'Escape' && !event.ctrlKey && !event.metaKey && !event.altKey && !(input instanceof HTMLButtonElement)) {
        event.preventDefault(); event.stopPropagation();
        input.value = initial.get(input) ?? input.value;
        focusTableInput(input); editing.restore(input); return;
      }
      navigateDefinitionTable(event, row, {
        rows: () => Array.from(body.rows), controls,
        move: (_from, target) => { if (isCell(target)) focusTableInput(target); },
        append: (_from, index) => editing.append?.(index),
      });
      if (event.defaultPrevented) event.stopPropagation();
    });
    body.addEventListener('paste', event => {
      const input = event.target;
      if (event.defaultPrevented || !isCell(input)) return;
      event.stopPropagation();
      const cells = readDefinitionTablePaste(event.clipboardData?.getData('text/plain') ?? '');
      if (!cells) { event.preventDefault(); sheet.status.textContent = definitionPasteLimitMessage(); return; }
      if (!cells.length || (cells.length === 1 && cells[0].length === 1 && !(input instanceof HTMLButtonElement))) return;
      event.preventDefault();
      editing.paste(input.closest('tr')!.sectionRowIndex, input.closest('td')!.cellIndex, cells);
    });
  }
  return {...sheet, addButton};
}

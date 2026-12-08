import { editableTable, focusTableInput, DEFINITION_CONTROL_STYLES, type TableInput } from '../shared/editableTable';
import { bindDefinitionTableCopy } from './definitionTableCopy';
import { DEFINITION_NAME_MIN_WIDTH, appendOrStop, definitionPasteLimitMessage, isTableComposition, isTableFull, navigateDefinitionTable, pasteNotice, readDefinitionTablePaste, restoresOnEscape, setCellValue } from './definitionTableInteraction';
import { pasteBlock } from '../../core/manual/tablePaste';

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
.definition-table-scroll>.paste-note{margin:var(--sm-space-sm) 0 0;color:var(--vscode-errorForeground)}
.definition-table-scroll>.paste-note[hidden]{display:none}
:is(.frame-editable-table td,.signal-row>.cell,.derived-row>.cell).copy-selected{background:var(--table-selected);outline:1px solid var(--table-active-edge);outline-offset:-1px}
`;

type Paste = (row: number, column: number, cells: readonly (readonly string[])[]) => void;
/**
 * paste: a table that keeps its rows as data of its own (redrawn on each change) pastes itself; any other table takes
 * pastes and ⌘D cell by cell as the Signals do. set: the table's own rule for one cell — false refuses the text,
 * true means it was put in, undefined leaves the cell to be typed into as usual.
 */
type Editing = { paste?: Paste; set?(control: TableInput | HTMLButtonElement | undefined, text: string, row: HTMLTableRowElement, column: number): boolean | undefined;
  restore(input: TableInput): void } & (
  { addLabel: string; append(column: number): void } | { addLabel?: never; append?: never }
);

/**
 * F01 owns the behaviour of DBC cells. The shared table owns rendering and the keyboard, as in the frame editor's Signals:
 * Enter/Shift+Enter and ↑/↓ move within a column, Tab/Shift+Tab along the row (row buttons included) and on to the next
 * row, Esc puts back a changed value, ⌘D/Ctrl+D copies the cell above. Enter past the last row adds a row through the add
 * button, which focuses itself instead when the table is full (class is-full, drawn red) and still adds when pressed;
 * the added row's first cell is entered. (Only tables that insert rows between rows tint a new row, so it is not lost:
 * the Signals list. These tables add at the end only.)
 */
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
  /** A table that pastes itself shows what it could not place in the same line under the table. */
  let showPasteNote: (text: string) => void = () => {};
  if (editing !== 'readonly') {
    const selector = ':is(input:not([type=checkbox]),select,textarea,button):not(:disabled,[hidden],[data-cell-editor])';
    // Row buttons (delete) take part in Tab as in the Signals list; buttons kept out of it have tabIndex -1.
    const isCell = (target: EventTarget | null): target is TableInput | HTMLButtonElement =>
      target instanceof HTMLElement && target.matches(selector) && target.tabIndex >= 0 && !target.closest('[hidden]') && target.closest('tbody') === body;
    const isValue = (target: EventTarget | null): target is TableInput | HTMLButtonElement =>
      isCell(target) && (!(target instanceof HTMLButtonElement) || target.matches('[data-cell-preview]'));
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
        const source = cell && controls(cell).find(isValue);
        if (source && isValue(input)) pasteInto(row.sectionRowIndex, column, [[source.value]]);
        return;
      }
      if (event.key === 'Escape' && !event.ctrlKey && !event.metaKey && !event.altKey && !(input instanceof HTMLButtonElement)) {
        const before = initial.get(input);
        if (!restoresOnEscape(before, input.value)) return;
        event.preventDefault(); event.stopPropagation();
        input.value = before;
        focusTableInput(input); editing.restore(input); return;
      }
      navigateDefinitionTable(event, row, {
        rows: () => Array.from(body.rows), controls,
        move: (_from, target) => { if (isCell(target)) focusTableInput(target); },
        append: () => appendOrStop(addButton),
      });
      if (event.defaultPrevented) event.stopPropagation();
    });
    body.addEventListener('paste', event => {
      const input = event.target;
      if (event.defaultPrevented || !isValue(input)) return;
      event.stopPropagation();
      const cells = readDefinitionTablePaste(event.clipboardData?.getData('text/plain') ?? '');
      if (!cells) { event.preventDefault(); sheet.status.textContent = definitionPasteLimitMessage(); return; }
      if (!cells.length || (cells.length === 1 && cells[0].length === 1 && !(input instanceof HTMLButtonElement))) return;
      event.preventDefault();
      pasteInto(input.closest('tr')!.sectionRowIndex, input.closest('td')!.cellIndex, cells);
    });
    // What a paste could not place, in a line of its own under the table as under the Signals: it stays until the next
    // paste or until the table is drawn again, and the table's own messages never overwrite it.
    const pasteNote = document.createElement('p');
    pasteNote.className = 'paste-note'; pasteNote.setAttribute('role', 'status'); pasteNote.hidden = true;
    sheet.viewport.append(pasteNote);
    showPasteNote = text => { pasteNote.textContent = text; pasteNote.hidden = !text; };
    const valueCells = (row: HTMLTableRowElement | undefined) => !row ? [] : Array.from(row.cells).filter(cell => controls(cell).some(isValue));
    /** Cells from a spreadsheet (or ⌘D) from the cell at row, column across and down, as the Signals take them. */
    function pasteInto(start: number, column: number, cells: readonly (readonly string[])[]): void {
      if (editing === 'readonly') return;
      if (editing.paste) { editing.paste(start, column, cells); return; }
      const result = pasteBlock<HTMLTableRowElement>({
        rows: () => Array.from(body.rows),
        add: () => {
          if (!addButton || addButton.disabled || isTableFull(addButton)) return undefined;
          const count = body.rows.length; addButton.click();
          return body.rows.length > count ? body.rows[body.rows.length - 1] : undefined;
        },
        set: (row, index, text) => {
          // Columns count the cells that hold a value, as the Signals count fields: buttons and counts are passed over.
          const cell = valueCells(row)[index];
          if (!cell) return undefined;
          const control = controls(cell).find(isValue);
          const own = editing.set?.(control, text, row, cell.cellIndex);
          if (own !== undefined) return own;
          if (!control || control instanceof HTMLButtonElement) return false;
          const before = control.value;
          if (!setCellValue(control, text)) return false;
          if (!control.checkValidity()) { setCellValue(control, before); return false; }
          return true;
        },
      }, start, valueCells(body.rows[start]).indexOf(body.rows[start]?.cells[column]), cells);
      showPasteNote(pasteNotice(result.refused, result.rowsLeft));
      const first = body.rows[start]?.cells[column];
      const target = first && controls(first).find(isValue);
      if (target) focusTableInput(target);
    }
  }
  return {...sheet, addButton, showPasteNote: (text: string) => showPasteNote(text)};
}

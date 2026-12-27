import { keepHeaderInView, STICKY_HEADER_STYLES } from '../shared/stickyHeader';
import { editableTable, focusTableInput, DEFINITION_CONTROL_STYLES, type TableInput } from '../shared/editableTable';
import { bindDefinitionTableCopy } from './definitionTableCopy';
import { DEFINITION_NAME_MIN_WIDTH, appendOrStop, asOneStep, definitionPasteLimitMessage, isTableComposition, isTableFull, navigateDefinitionTable, pasteNotice, readDefinitionTablePaste, restoresOnEscape, setCellValue } from './definitionTableInteraction';
import { fitText } from '../shared/growingText';
import { pasteBlock } from '../../core/manual/tablePaste';
import { bindDefinitionRowMenu, type DefinitionRowActions } from './definitionRowMenu';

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

export const FRAME_TABLE_STYLES = DEFINITION_CONTROL_STYLES + STICKY_HEADER_STYLES + `
.section-heading{display:flex;align-items:center;flex-wrap:wrap;gap:var(--sm-space-md);min-height:var(--sm-control-height)}
.section-heading>h2{margin:0 auto 0 0;font-size:var(--sm-font-section);font-weight:var(--sm-weight-semibold);line-height:20px}
.definition-page .section-heading{margin:var(--sm-space-xl) 0 var(--sm-space-sm)}
.frame-editable-table .definition-name-column{min-width:${DEFINITION_NAME_MIN_WIDTH}px}
.frame-editable-table tbody>tr:focus-within::after{content:none}
.frame-editable-table tbody>tr>td{position:relative}
.frame-editable-table tbody>tr:focus-within>td::after{content:"";position:absolute;inset:0;z-index:1;pointer-events:none;background:var(--table-active-wash);box-shadow:inset 0 1px var(--table-active-edge),inset 0 -1px var(--table-active-edge)}
.frame-editable-table tbody>tr.is-new>td{background:color-mix(in srgb,var(--vscode-charts-green) 14%,transparent)}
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
  restore(input: TableInput): void;
  /** The row menu's insert, duplicate and table commands; delete is the row's delete button unless given. */
  rows?(row: HTMLTableRowElement): DefinitionRowActions;
  /** The text a cell of a pasted new row takes: a name or address already used becomes a free one, as a duplicate's does. */
  free?(row: HTMLTableRowElement, column: number, text: string): string;
  /** A table that keeps its rows as data of its own puts pasted rows in below `row` itself. */
  pasteRows?(row: HTMLTableRowElement, cells: readonly (readonly string[])[]): void } & (
  { addLabel: string; append(column: number): void } | { addLabel?: never; append?: never }
);

/**
 * F01 owns the behaviour of DBC cells. The shared table owns rendering and the keyboard, as in the frame editor's Signals:
 * Enter/Shift+Enter and ↑/↓ move within a column, Tab/Shift+Tab along the row (row buttons included) and on to the next
 * row, Esc puts back a changed value, ⌘D/Ctrl+D copies the cell above. Enter past the last row adds a row through the add
 * button, which focuses itself instead when the table is full (class is-full, drawn red) and still adds when pressed;
 * the added row's first cell is entered. A row added, inserted or duplicated is tinted, so it is not lost among the others,
 * as in the Signals list. Every row has the shared right-click menu (definitionRowMenu).
 */
export function frameTable(labels: readonly string[], numeric: readonly number[], editing: Editing | 'readonly',
  fill?: number | {remaining: number}) {
  const {appendAddRow, ...sheet} = editableTable(labels, numeric, fill);
  const {body, table} = sheet;
  table.classList.add('frame-editable-table');
  keepHeaderInView(table.tHead!, sheet.viewport);
  const name = labels.indexOf('NAME');
  if (name >= 0) table.querySelector('colgroup')!.children[name].classList.add('definition-name-column');
  const copyValue = (cell: HTMLElement) => {
    const control = cell.querySelector<TableInput | HTMLButtonElement>('input:not([type=checkbox],[hidden]), select:not([hidden]), textarea:not([hidden]), button[data-cell-preview]:not([hidden])');
    if (control instanceof HTMLSelectElement) return control.selectedOptions[0]?.text ?? '';
    if (control) return control.value;
    return cell.querySelector<HTMLElement>('[data-copy-value]')?.dataset.copyValue ?? cell.innerText;
  };
  bindDefinitionTableCopy(body, 'tr', 'td:not(.actions):not(.add-row-cell)', copyValue);
  /** The row a command added, tinted until another is added (or the table is drawn again). */
  const markNew = (...rows: HTMLTableRowElement[]) => { body.querySelectorAll('tr.is-new').forEach(item => item.classList.remove('is-new')); rows.forEach(row => row.classList.add('is-new')); };
  const adding = (command: () => void) => () => {
    const before = new Set(Array.from(body.rows)); command();
    const added = Array.from(body.rows).find(row => !before.has(row));
    if (added) markNew(added);
  };
  const addButton = editing !== 'readonly' && editing.append
    ? appendAddRow(editing.addLabel, adding(() => editing.append(0))) : undefined;
  let pasteRows: ((row: HTMLTableRowElement, cells: readonly (readonly string[])[]) => void) | undefined;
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
        input.value = before; if (input instanceof HTMLTextAreaElement) fitText(input);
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
    /**
     * The row menu's paste: the copied rows go in as new rows below `row`, as inserting does, and their cells are pasted
     * into them. A copied name or address that is taken becomes a free one, so only a value that does not fit is refused.
     */
    pasteRows = (row, cells) => {
      if (editing.pasteRows) { editing.pasteRows(row, cells); return; }
      void asOneStep(() => {
        const added: HTMLTableRowElement[] = []; let refused = 0, rowsLeft = 0;
        for (let r = 0; r < cells.length; r++) {
          const after = added.at(-1) ?? row;
          const before = new Set(Array.from(body.rows));
          const insert = editing.rows?.(after).insertBelow;
          if (insert) insert.run();
          else if (addButton && !addButton.disabled && !isTableFull(addButton)) addButton.click();
          const fresh = Array.from(body.rows).find(item => !before.has(item));
          if (!fresh) { rowsLeft = cells.length - r; break; }
          if (fresh.previousElementSibling !== after) body.insertBefore(fresh, after.nextSibling);
          added.push(fresh);
          const columns = valueCells(fresh);
          const texts = cells[r].map((text, c) => columns[c] && editing.free ? editing.free(fresh, columns[c].cellIndex, text) : text);
          refused += pasteCells(fresh.sectionRowIndex, columns[0]?.cellIndex ?? 0, [texts]).refused;
        }
        if (added.length) markNew(...added);
        showPasteNote(pasteNotice(refused, rowsLeft));
        const first = added[0] && valueCells(added[0])[0];
        const target = first && controls(first).find(isValue);
        if (target) focusTableInput(target);
      });
    };
    /** Cells from a spreadsheet (or ⌘D) from the cell at row, column across and down, as the Signals take them. */
    function pasteInto(start: number, column: number, cells: readonly (readonly string[])[]): void {
      if (editing === 'readonly') return;
      if (editing.paste) { editing.paste(start, column, cells); return; }
      const result = pasteCells(start, column, cells);
      showPasteNote(pasteNotice(result.refused, result.rowsLeft));
      const first = body.rows[start]?.cells[column];
      const target = first && controls(first).find(isValue);
      if (target) focusTableInput(target);
    }
    function pasteCells(start: number, column: number, cells: readonly (readonly string[])[]): { refused: number; rowsLeft: number } {
      return pasteBlock<HTMLTableRowElement>({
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
          const own = (editing as Editing).set?.(control, text, row, cell.cellIndex);
          if (own !== undefined) return own;
          if (!control || control instanceof HTMLButtonElement) return false;
          const before = control.value;
          if (!setCellValue(control, text)) return false;
          if (!control.checkValidity()) { setCellValue(control, before); return false; }
          return true;
        },
      }, start, valueCells(body.rows[start]).indexOf(body.rows[start]?.cells[column]), cells);
    }
  }
  const valueCellsOf = (row: HTMLTableRowElement) => Array.from(row.cells).filter(cell => !cell.classList.contains('actions'));
  bindDefinitionRowMenu(body, target => { const row = target.closest('tr'); return row?.parentElement === body ? row : undefined; }, {
    rows: () => Array.from(body.rows),
    actions(row) {
      if (editing === 'readonly') return {};
      const own = editing.rows?.(row as HTMLTableRowElement) ?? {};
      const wrap = (command: DefinitionRowActions['insertAbove']) => command && { ...command, run: adding(() => command.run()) };
      const button = row.querySelector<HTMLButtonElement>('td.actions button.danger');
      return { ...own, insertAbove: wrap(own.insertAbove), insertBelow: wrap(own.insertBelow), duplicate: wrap(own.duplicate),
        remove: own.remove ?? (button && !button.disabled ? { run: () => button.click() } : undefined) };
    },
    values: row => valueCellsOf(row as HTMLTableRowElement).map(copyValue),
    paste: pasteRows && ((row, cells) => pasteRows!(row as HTMLTableRowElement, cells)),
    note: text => showPasteNote(text),
    scroller: sheet.viewport,
  });
  return {...sheet, addButton, markNew, showPasteNote: (text: string) => showPasteNote(text)};
}

import { definitionPasteCells } from '../../core/manual/tablePaste';
import { t } from './i18n';
import { iconButton, ICON_BUTTON_STYLES } from './iconButton';
import { CONTEXT_MENU_STYLES } from './contextMenuStyles';
import { COMPONENT_STYLES } from './designTokens';
import { autoFitColumns } from './columnSizing';
import { bindColumnHover, bindDefinitionHeading } from './tableBehavior';
import { EDITABLE_TABLE_STYLES, measureTableText } from './dataTableStyle';

export const DEFINITION_CONTROL_STYLES = COMPONENT_STYLES + ICON_BUTTON_STYLES + EDITABLE_TABLE_STYLES + CONTEXT_MENU_STYLES;

export function addRowButton(label: string, action: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'add-row-button';
  button.textContent = label;
  button.addEventListener('click', action);
  return button;
}

/** Shared by definition editors, including lookup points and RAW value labels. An empty heading denotes row actions. */
export function editableTable(labels: readonly string[], numeric: readonly number[], fill?: number | { remaining: number }) {
  const fillRemaining = typeof fill === 'object';
  const fillColumn = fillRemaining ? fill.remaining : fill;
  const table = document.createElement('table');
  table.className = 'data-table definition-subtable';
  const head = table.createTHead().insertRow();
  labels.forEach((label, index) => {
    const cell = document.createElement('th');
    cell.scope = 'col'; cell.textContent = label;
    cell.className = !label ? 'actions' : numeric.includes(index) ? 'table-number' : '';
    if (!label) cell.setAttribute('aria-label', t('Actions', '操作'));
    head.append(cell);
  });
  const body = table.createTBody();
  const widths: number[] = labels.map(label => label ? 56 : 32);
  const cols = document.createElement('colgroup');
  for (const _label of labels) cols.append(document.createElement('col'));
  table.prepend(cols);
  const pending = new Set<number>();
  const measured = new Map<string, number>();
  let scheduled = false;
  let editingColumn: number | undefined;
  function setWidth(index: number, width: number): void {
    widths[index] = Math.max(32, fillRemaining ? width : Math.min(640, width));
    (cols.children[index] as HTMLElement).style.width = index === fillColumn ? '' : widths[index] + 'px';
    const total = widths.reduce((a, b) => a + b, 0) + 'px';
    // A remaining-space column needs only its heading until the viewport supplies more space.
    // A responsive table can subtract a hidden column from this minimum using its CSS variable.
    table.style.minWidth = fillRemaining
      ? 'calc(2px + ' + widths.map((w,i) => 'var(--min-column-' + i + ', ' + w + 'px)').join(' + ') + ')'
      : total;
    table.style.setProperty('--fitted-table-width', total);
  }
  function fit(index: number): void {
    if (!labels[index]) { setWidth(index, 32); return; }
    const value = (row: HTMLTableRowElement): string => {
      const cell = row.cells[index];
      const control = cell?.querySelector<TableInput>('input,textarea,select');
      if (control instanceof HTMLSelectElement) return control.selectedOptions[0]?.text ?? '';
      return control?.value ?? cell?.textContent ?? '';
    };
    if (fillRemaining) {
      const inlineInsets = (style: CSSStyleDeclaration) => parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
        + parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth);
      const headerStyle = getComputedStyle(head.cells[index]);
      let needed = measureTableText(labels[index], headerStyle) + inlineInsets(headerStyle);
      const cell = body.rows[0]?.cells[index];
      if (index !== fillColumn && cell) {
        const control = cell.querySelector<HTMLElement>('input,button,span') ?? cell;
        const style = getComputedStyle(control);
        const insets = inlineInsets(getComputedStyle(cell)) + (control === cell ? 0 : inlineInsets(style));
        for (const row of Array.from(body.rows)) {
          needed = Math.max(needed, measureTableText(value(row), style) + insets);
        }
      }
      setWidth(index, Math.ceil(needed) + 2);
      return;
    }
    const column = { id: 'width', label: labels[index], minWidth: 56, maxWidth: 640, value };
    const rows = Array.from(body.rows);
    const measure = (text: string): number => {
      let width = measured.get(text);
      if (width === undefined) {
        width = text.split(/\r?\n/).reduce((max, line) => Math.max(max, measureTableText(line)), 0);
        measured.set(text, width);
      }
      return width;
    };
    // Leave room for the native dropdown arrow and the optional default-value toggle.
    const toggle = rows.some(row => row.cells[index]?.querySelector('input[type=checkbox]'));
    let needed = autoFitColumns([column], rows, measure, 32 + (toggle ? 20 : 0)).width;
    const select = rows.map(row => row.cells[index]?.querySelector('select')).find(control => control);
    if (select) {
      // The host draws the native arrow in addition to CSS padding. Measure its actual footprint
      // in this document, including the current font, zoom and translated option text.
      const probe = select.cloneNode(false) as HTMLSelectElement;
      probe.removeAttribute('id'); probe.tabIndex = -1;
      probe.style.cssText = 'position:absolute;visibility:hidden;width:max-content;max-width:none';
      const displayed = new Set(rows.map(row => row.cells[index]?.querySelector('select')?.selectedOptions[0]?.text ?? ''));
      displayed.forEach(text => probe.add(new Option(text)));
      select.after(probe);
      const cell = getComputedStyle(select.closest('td')!);
      const chrome = parseFloat(cell.paddingLeft) + parseFloat(cell.paddingRight) + (toggle ? 20 : 0);
      needed = Math.max(needed, Math.ceil(probe.getBoundingClientRect().width + chrome + 2));
      probe.remove();
    }
    setWidth(index, index === editingColumn ? Math.max(widths[index], needed) : needed);
  }
  function schedule(index?: number): void {
    if (index === undefined) labels.forEach((_, i) => pending.add(i)); else pending.add(index);
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      if (table.isConnected) pending.forEach(fit);
      pending.clear(); measured.clear();
    });
  }
  const viewport = document.createElement('div');
  viewport.className = 'table-scroll definition-table-scroll';
  viewport.dataset.scrollbarGutter = '';
  viewport.append(table);
  for (const [index, label] of labels.entries()) {
    if (!label) continue;
    const flexible = fillRemaining && index === fillColumn;
    bindDefinitionHeading(head.cells[index], viewport, { label, width: () => widths[index],
      setWidth: width => setWidth(index, width), fit: () => flexible ? schedule() : fit(index),
    }, !flexible);
  }
  bindColumnHover(viewport, element => {
    const cell = element.closest<HTMLTableCellElement>('td,th');
    return cell?.closest('table') === table && !cell.closest('tfoot') && labels[cell.cellIndex]
      ? String(cell.cellIndex) : undefined;
  }, index => [head.cells[Number(index)]]);
  let selectedRow: HTMLTableRowElement | undefined;
  let selectionChanged: ((row: HTMLTableRowElement | undefined) => void) | undefined;
  function selectRow(row?: HTMLTableRowElement): void {
    if (row === selectedRow) return;
    selectedRow?.removeAttribute('aria-selected');
    selectedRow = row;
    row?.setAttribute('aria-selected','true');
    selectionChanged?.(row);
  }
  function selectAt(event: Event): void {
    const row = (event.target as Element).closest('tr');
    if (row?.parentElement === body) selectRow(row);
  }
  body.addEventListener('click', selectAt);
  body.addEventListener('focusin', selectAt);
  body.addEventListener('mouseover', event => {
    const control = event.target;
    if (control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement) control.title = control.value;
  });
  function fitChanged(event: Event): void { schedule((event.target as HTMLElement).closest('td')?.cellIndex); }
  body.addEventListener('focusin', event => { editingColumn = (event.target as HTMLElement).closest('td')?.cellIndex; });
  body.addEventListener('focusout', event => { editingColumn = undefined; fitChanged(event); });
  body.addEventListener('input', fitChanged); body.addEventListener('change', fitChanged);
  body.addEventListener('paste', () => schedule());
  schedule();
  function appendRow(...contents: (string | HTMLElement)[]): HTMLTableRowElement {
    const row = body.insertRow();
    contents.forEach((content, index) => {
      const cell = row.insertCell();
      cell.className = !labels[index] ? 'actions' : numeric.includes(index) ? 'table-number' : 'table-name';
      cell.append(content);
    });
    schedule(); return row;
  }
  function appendAddRow(label: string, action: () => void): HTMLButtonElement {
    const cell = table.createTFoot().insertRow().insertCell();
    cell.colSpan = labels.length; cell.className = 'add-row-cell';
    const button = addRowButton(label, action);
    cell.append(button);
    return button;
  }
  const status = document.createElement('div');
  status.setAttribute('role', 'status');
  viewport.append(status);
  return { table, viewport, body, status, appendRow, appendAddRow, fitColumns: schedule, selectRow,
    onSelectionChanged(callback: (row: HTMLTableRowElement | undefined) => void) { selectionChanged = callback; },
  };
}

export function deleteRowButton(label: string, action: () => void): HTMLButtonElement {
  const button = iconButton(document.createElement('button'), 'trash', label);
  button.type = 'button'; button.classList.add('danger'); button.onclick = action;
  return button;
}

export type TableInput = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
type TableCellControl = TableInput | HTMLButtonElement;
export function focusTableInput(input: TableCellControl): void {
  input.focus(); if (input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement) input.select();
}
// Composite cells expose their preview button to table navigation and own their inline editor.
const controlSelector = ':is(input:not([type=checkbox]),textarea,select,button[data-cell-preview]):not(:disabled,[hidden],[data-cell-editor])';
interface CellActions {
  append(column: number): void;
  paste(row: number, column: number, cells: readonly (readonly string[])[]): void;
  restore(input: TableInput): void;
  error(message: string): void;
}

/** Keep operations in this table, including when it is inside a derived Signal row. */
export function bindEditableCells(body: HTMLTableSectionElement, actions: CellActions): void {
  const isCell = (node: EventTarget | null): node is TableCellControl =>
    node instanceof HTMLElement && node.matches(controlSelector) && node.closest('tbody') === body;
  function adjacentRow(index: number, step: number): number {
    let next = index + step;
    while (body.rows[next]?.hidden) next += step;
    return next;
  }
  let initial = '';
  body.addEventListener('focusin', event => { if (isCell(event.target)) initial = event.target.value; });
  body.addEventListener('keydown', event => {
    const input = event.target;
    if (event.defaultPrevented || !isCell(input)) return;
    if (event.isComposing || event.keyCode === 229) { event.stopPropagation(); return; }
    const row = input.closest('tr')!.sectionRowIndex, column = input.closest('td')!.cellIndex;
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'd') {
      event.preventDefault(); event.stopPropagation();
      const above = body.rows[adjacentRow(row, -1)]?.cells[column]?.querySelector<TableCellControl>(controlSelector);
      if (above) actions.paste(row, column, [[above.value]]);
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    let r = row, c = column;
    switch (event.key) {
      case 'Escape':
        if (input instanceof HTMLButtonElement) return;
        event.preventDefault(); event.stopPropagation(); input.value = initial; focusTableInput(input); actions.restore(input); return;
      case 'Enter':
        if (input instanceof HTMLButtonElement) return;
        r = adjacentRow(row, event.shiftKey ? -1 : 1); break;
      case 'ArrowUp': case 'ArrowDown':
        if (event.shiftKey) return;
        r = adjacentRow(row, event.key === 'ArrowUp' ? -1 : 1); break;
      case 'ArrowLeft': case 'ArrowRight': {
        const forward = event.key === 'ArrowRight', edge = forward ? input.value.length : 0;
        if (input instanceof HTMLSelectElement || input instanceof HTMLButtonElement) { if (event.shiftKey) return; c += forward ? 1 : -1; break; }
        const all = input.selectionStart === 0 && input.selectionEnd === input.value.length;
        if (event.shiftKey || (input.selectionStart !== null && !all && (input.selectionStart !== edge || input.selectionEnd !== edge))) return;
        c += forward ? 1 : -1; break;
      }
      case 'Tab': {
        const fields = Array.from(body.querySelectorAll<TableCellControl>(controlSelector))
          .filter(control => control.closest('tbody') === body && !control.closest('[hidden]'));
        const next = fields[fields.indexOf(input) + (event.shiftKey ? -1 : 1)];
        if (next) { event.preventDefault(); focusTableInput(next); }
        event.stopPropagation(); return;
      }
      default: return;
    }
    event.stopPropagation();
    if (event.key === 'Enter' && r === body.rows.length) {
      event.preventDefault(); actions.append(c); return;
    }
    let target = body.rows[r]?.cells[c]?.querySelector<TableCellControl>(controlSelector);
    if (event.key.startsWith('Arrow')) {
      while (!target && body.rows[r]?.cells[c]) {
        if (r !== row) r = adjacentRow(r, r > row ? 1 : -1);
        else c += c > column ? 1 : -1;
        target = body.rows[r]?.cells[c]?.querySelector<TableCellControl>(controlSelector);
      }
    }
    if (target) { event.preventDefault(); focusTableInput(target); }
  });
  body.addEventListener('paste', event => {
    const input = event.target;
    if (event.defaultPrevented || !isCell(input)) return;
    event.stopPropagation();
    const text = event.clipboardData?.getData('text/plain') ?? '';
    const cells = definitionPasteCells(text);
    if (!cells) {
      event.preventDefault();
      actions.error(t('Paste up to 4096 rows and 1,048,576 characters at a time.', '一度に貼り付けできるのは4096行、1,048,576文字までです。')); return;
    }
    if (!cells.length) return;
    if (cells.length === 1 && cells[0].length === 1 && !(input instanceof HTMLButtonElement)) return;
    event.preventDefault(); actions.paste(input.closest('tr')!.sectionRowIndex, input.closest('td')!.cellIndex, cells);
  });
}

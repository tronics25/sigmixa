import { showActionMenu } from '../shared/contextMenu';
import type { ViewContextAction } from '../shared/viewContextAction';
import { t } from '../shared/i18n';
import { definitionPasteLimitMessage, readDefinitionTablePaste } from './definitionTableInteraction';

/** One command of a row; warning: it goes past the table's limit (a Frame without free bits), shown red, and still runs. */
export interface RowCommand { run(): void; warning?: string }
/** What a row of a definition table does from its menu. A command left out is shown greyed: it does not apply here. */
export interface DefinitionRowActions {
  readonly insertAbove?: RowCommand;
  readonly insertBelow?: RowCommand;
  readonly duplicate?: RowCommand;
  readonly remove?: RowCommand;
  /** The table's own commands, after the shared ones (Value Tables: the Signals using the table). */
  readonly extras?: readonly ViewContextAction[];
}
export interface DefinitionRowMenu {
  /** The table's rows, top to bottom. */
  rows(): readonly HTMLElement[];
  actions(row: HTMLElement): DefinitionRowActions;
  /** The row's values as they are copied, one per value cell, as a range copy takes them. */
  values(row: HTMLElement): readonly string[];
  /** Pastes cells from the row's first value cell, as ⌘V there does; left out for a table that is only read. */
  paste?(row: HTMLElement, cells: readonly (readonly string[])[]): void;
  /** Says under the table why a paste was not taken. */
  note(text: string): void;
  scroller?: HTMLElement;
}

type ClipboardRequest = { readonly type: 'clipboard'; readonly text?: string };
let post: ((message: ClipboardRequest) => void) | undefined;
const reads: ((text: string) => void)[] = [];
/**
 * The menu copies and pastes through VS Code's clipboard (the extension reads and writes it), as the page's
 * own ⌘C / ⌘V reach the same clipboard. Each page connects once with its way of posting to the extension.
 */
export function connectRowClipboard(postMessage: (message: ClipboardRequest) => void): void {
  post = postMessage;
  window.addEventListener('message', (event: MessageEvent<{ type?: string; text?: string }>) => {
    if (event.data?.type === 'clipboardText') reads.shift()?.(event.data.text ?? '');
  });
}
function readClipboard(): Promise<string> {
  return new Promise(resolve => { if (!post) { resolve(''); return; } reads.push(resolve); post({ type: 'clipboard' }); });
}

/** Rows as a spreadsheet takes them, as a range copy writes them: cells by tabs, rows by lines, quoted when needed. */
export function rowsText(rows: readonly (readonly string[])[]): string {
  const quote = (text: string) => /["\t\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
  return rows.map(row => row.map(quote).join('\t')).join('\n');
}

/** The rows a copy takes: those of the selected cell range when it includes the row, else the row alone. */
export function copiedRows<Row>(rows: readonly Row[], selected: (row: Row) => boolean, row: Row): Row[] {
  const range = rows.filter(selected);
  return range.includes(row) ? range : [row];
}

/** The commands every definition table's row menu shows, in this order, whatever applies at the moment. */
export function rowMenuItems(actions: DefinitionRowActions, copy: () => void, paste: (() => void) | undefined): (ViewContextAction | null)[] {
  const item = (label: string, icon: string, command: RowCommand | undefined): ViewContextAction =>
    ({ label, icon, enabled: !!command, run: () => command?.run(), ...(command?.warning ? { warning: command.warning } : {}) });
  return [
    item(t('Insert Row Above', '上に行を挿入'), 'arrow-up', actions.insertAbove),
    item(t('Insert Row Below', '下に行を挿入'), 'arrow-down', actions.insertBelow),
    item(t('Duplicate Row', '行を複製'), 'files', actions.duplicate),
    null,
    item(t('Copy Rows', '行をコピー'), 'copy', { run: copy }),
    item(t('Paste Rows', '行を貼り付け'), 'clippy', paste && { run: paste }),
    null,
    item(t('Delete Row', '行を削除'), 'trash', actions.remove),
    ...(actions.extras?.length ? [null, ...actions.extras] : []),
  ];
}

/**
 * The right-click menu of a definition table's rows, the same in every table (the browser's cut/copy/paste menu is not
 * shown on them). It also opens with the menu key or Shift+F10 on the row of the focused cell.
 */
export function bindDefinitionRowMenu(host: HTMLElement, rowOf: (target: Element) => HTMLElement | undefined, menu: DefinitionRowMenu): void {
  function open(row: HTMLElement, x: number, y: number, returnFocus: HTMLElement): void {
    const copy = () => {
      const rows = copiedRows(menu.rows(), item => !!item.querySelector('.copy-selected'), row);
      post?.({ type: 'clipboard', text: rowsText(rows.map(item => menu.values(item))) });
    };
    const paste = menu.paste && (() => void readClipboard().then(text => {
      if (!row.isConnected) return;
      const cells = readDefinitionTablePaste(text);
      if (!cells) { menu.note(definitionPasteLimitMessage()); return; }
      if (cells.length) menu.paste!(row, cells);
    }));
    showActionMenu(rowMenuItems(menu.actions(row), copy, paste), t('Row', '行'), x, y, returnFocus, menu.scroller ? { scroller: menu.scroller } : {});
  }
  const focusOf = (row: HTMLElement) => row.contains(document.activeElement) ? document.activeElement as HTMLElement : row;
  host.addEventListener('contextmenu', event => {
    const row = event.target instanceof Element ? rowOf(event.target) : undefined;
    if (!row) return;
    event.preventDefault(); event.stopPropagation();
    open(row, event.clientX, event.clientY, focusOf(row));
  });
  host.addEventListener('keydown', event => {
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
    const row = event.target instanceof Element ? rowOf(event.target) : undefined;
    if (!row) return;
    event.preventDefault(); event.stopPropagation();
    const box = (event.target as HTMLElement).getBoundingClientRect();
    open(row, box.left, box.bottom, focusOf(row));
  });
}

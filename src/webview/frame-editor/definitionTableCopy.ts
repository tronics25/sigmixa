/** Copy the focused cell, selected text, or the rectangle between a click and a Shift-click.
 * Keep the selection in its own table, including lookup tables inside a derived Signal cell. */
export function bindDefinitionTableCopy(host: HTMLElement, rowSelector: string, cellSelector: string,
  valueOf: (cell: HTMLElement) => string): void {
  let anchor: HTMLElement | undefined;
  let range: HTMLElement[][] = [];
  function cellOf(target: EventTarget | null): HTMLElement | undefined {
    if (!(target instanceof Element) || target.closest('.definition-subtable') !== host.closest('.definition-subtable')) return;
    const cell = target.closest<HTMLElement>(cellSelector);
    const row = cell?.parentElement;
    return row?.matches(rowSelector) && row.parentElement === host ? cell! : undefined;
  }
  function clear(): void {
    for (const row of range) for (const cell of row) cell.classList.remove('copy-selected');
    range = [];
  }
  function selectRectangle(start: HTMLElement, end: HTMLElement): void {
    clear();
    const rows = Array.from(host.children).filter(row => row.matches(rowSelector) && !row.hasAttribute('hidden'));
    const a = rows.indexOf(start.parentElement!), b = rows.indexOf(end.parentElement!);
    if (a < 0 || b < 0) return;
    const column = (cell: HTMLElement) => Array.from(cell.parentElement!.children).indexOf(cell);
    const x = column(start), y = column(end);
    for (const row of rows.slice(Math.min(a,b), Math.max(a,b) + 1)) {
      const cells = Array.from(row.children).slice(Math.min(x,y), Math.max(x,y) + 1)
        .filter((cell): cell is HTMLElement => cell instanceof HTMLElement && cell.matches(cellSelector) && cell.getClientRects().length > 0);
      for (const cell of cells) cell.classList.add('copy-selected');
      if (cells.length) range.push(cells);
    }
  }
  host.addEventListener('focusin', event => {
    const cell = cellOf(event.target);
    if (cell) { clear(); anchor = cell; }
  });
  host.addEventListener('mousedown', event => {
    const cell = cellOf(event.target);
    if (!cell || event.button !== 0) return;
    if (event.shiftKey && anchor?.isConnected && anchor !== cell) {
      event.preventDefault(); selectRectangle(anchor, cell);
      return;
    }
    clear(); anchor = cell;
    if (!(event.target as Element).closest('input,textarea,select,button,summary,a')) {
      cell.tabIndex = -1; cell.focus({preventScroll:true});
    }
  });
  host.addEventListener('click', event => {
    if (event.shiftKey && range.length && cellOf(event.target)) {
      event.preventDefault(); event.stopPropagation();
    }
  }, true);
  host.addEventListener('copy', event => {
    const cell = cellOf(event.target);
    if (!cell || !event.clipboardData || event.defaultPrevented) return;
    const input = event.target;
    if (range.some(row => row.some(item => !item.isConnected || !item.getClientRects().length))) clear();
    if (!range.length && (input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement) &&
      input.selectionStart !== input.selectionEnd) return;
    if (!range.length && document.getSelection()?.toString()) return;
    const quote = (text: string) => /["\t\r\n]/.test(text) ? '"' + text.replace(/"/g,'""') + '"' : text;
    const text = range.length ? range.map(row => row.map(c => quote(valueOf(c))).join('\t')).join('\n') : valueOf(cell);
    event.clipboardData.setData('text/plain', text);
    event.preventDefault(); event.stopPropagation();
  });
}

import { DATA_TABLE_ROW_HEIGHT, measureTableText } from '../shared/dataTableStyle';
import { iconButton } from '../shared/iconButton';
import type { SignalDefinition } from '../../core/signal/signal';
import type { LogViewState, SignalTableRowDto, ToExtensionMessage, ToWebviewMessage } from '../../extension/editors/rawLogProtocol';
import { autoFitColumns, fitColumnsToView, type SizingColumn } from '../shared/columnSizing';
import { SignalSelector } from '../shared/signalSelector';
import { computeScaledVirtualRange, scaledScroll } from '../shared/virtualization';
import { emphasizeSignal } from '../shared/signalEmphasis';
import { bindColumnHover, bindHeadingMenu, bindResizeKeyboard, blurTableFocus, fitColumnAction, widthToFit } from '../shared/tableBehavior';
import { closeActionMenu, showActionMenu } from '../shared/contextMenu';
import { t } from '../shared/i18n';
import { ConditionInput } from '../shared/conditionInput';
import { ConditionForm } from '../shared/conditionForm';
import { FindBar } from '../shared/findBar';
import { tableFindCells } from '../shared/findTargets';
import { labeledIconButton } from '../shared/iconButton';
import type { ConditionSignalName } from '../../core/condition/conditionExpression';
import { chosenTimeMode, onTimeDisplayChange, timeCellText, timeColumnHeading, timeColumnTitle, timeCopyText, timeFormatActions } from '../shared/timeDisplay';
import { addSelectionRange, removeSelectionIndex, selectionContains, selectionCount, type SelectionRange } from '../raw/selectionRanges';

const ROW_HEIGHT = DATA_TABLE_ROW_HEIGHT;
const PAGE_SIZE = 240;

export class SignalTableView {
  private readonly selected: Set<string>;
  private readonly columnOrder: string[];
  private readonly widths: Record<string, number>;
  private readonly definitions = new Map<string, SignalDefinition>();
  private readonly selector: SignalSelector;
  private readonly rows = new Map<number, SignalTableRowDto>();
  private total = 0;
  private counter = 100_000;
  private latestPageRequest = 0;
  private latestSampleRequest = 0;
  private autoFitTargets: ReadonlySet<string> | undefined;
  private readonly fittedWidths: Set<string>;
  private catalogRequested = false;
  private latestCatalogRequest = 0;
  private visible = false;
  private readonly grid: HTMLElement;
  /** Made once the grid exists; the header can be built before. */
  private columnHover?: { refresh(): void };
  /** The column the Signal list emphasizes, if any. */
  private listHighlight?: string;
  private readonly header: HTMLElement;
  private readonly sizer: HTMLElement;
  private readonly rowWindow: HTMLElement;
  private readonly exportButton: HTMLButtonElement;
  private readonly status: HTMLElement;
  private readonly selectionStatus: HTMLElement;
  private readonly empty: HTMLElement;
  private readonly pane: HTMLElement;
  private readonly separator: HTMLElement;
  private readonly contextMenu: HTMLElement;
  private readonly analysisCancel: HTMLButtonElement;
  private paneWidth: number;
  private paneCollapsed: boolean;
  private pagePending = false;
  private parsing = false;
  private analysisProgress: { processed: number; total: number } | undefined;
  private selectionRanges: SelectionRange[] = [];
  private rowsGeneration = -1;
  private selectionAnchor: number | undefined;
  private focusedIndex: number | undefined;
  private copyFeedbackTimer: number | undefined;
  private rowDrag: { anchor: number; base: SelectionRange[]; startX: number; startY: number; clientY: number; moved: boolean; frame?: number } | undefined;
  private ignoreRowClick = false;

  constructor(
    private readonly host: HTMLElement,
    findHost: HTMLElement,
    initial: LogViewState | undefined,
    private readonly post: (message: ToExtensionMessage) => void,
    private readonly save: (partial: Partial<LogViewState>) => void
  ) {
    this.selected = new Set(initial?.tableSelectedIds ?? []);
    this.columnOrder = [...(initial?.tableColumnOrder ?? initial?.tableSelectedIds ?? [])];
    this.widths = { time: 118 };
    onTimeDisplayChange(() => { this.buildHeader(); this.draw(); });
    this.fittedWidths = new Set();
    this.paneWidth = Math.max(180, Math.min(440, initial?.tablePaneWidth ?? 250)); this.paneCollapsed = initial?.tablePaneCollapsed ?? false;
    host.innerHTML = `<div class="signal-layout"><aside class="signal-pane table-pane"><div class="table-selector"></div></aside><div class="pane-separator table-pane-separator"></div><section class="signal-main"><div class="view-toolbar"><button class="table-pane-toggle">${t('Signals', 'シグナル')}</button><button class="table-clip" disabled>✂ ${t('Create Clip from selection', '選択範囲からクリップ作成')}</button><button class="table-export">${t('Export CSV…', 'CSVへ出力…')}</button><span class="spacer"></span><span class="table-selection-status status selection-status" hidden></span><span class="table-status muted">${t('Select Signals', 'シグナルを選択')}</span><button class="table-analysis-cancel" hidden>${t('Cancel analysis', '解析を中止')}</button></div><div class="table-condition"><div class="search-box table-condition-box"><input class="table-condition-input" type="search" placeholder="${t('Condition', '条件')}" aria-label="${t('Show rows matching a condition, e.g. [Frame].[Signal] > 10', '条件に合う行だけを表示（例 [Frame].[Signal] > 10）')}"></div><span class="condition-error" hidden></span><button class="table-find-open find-open" type="button">${t('Find', '検索')}</button></div><div class="signal-grid" data-scrollbar="editor" role="table" aria-multiselectable="true" tabindex="0"><div class="signal-grid-header" role="row"></div><div class="signal-grid-sizer"><div class="signal-grid-window"></div></div><div class="table-empty raw-empty" hidden><span></span></div></div></section></div><div class="context-menu table-context-menu" hidden></div>`;
    this.grid = host.querySelector('.signal-grid')!; this.header = host.querySelector('.signal-grid-header')!; this.sizer = host.querySelector('.signal-grid-sizer')!; this.rowWindow = host.querySelector('.signal-grid-window')!;
    this.conditionInput = new ConditionInput(host.querySelector<HTMLInputElement>('.table-condition-input')!, () => this.conditionNames ?? [], () => this.conditionChanged(), { frameFields: 'direction', signalPresence: true });
    this.conditionForm = new ConditionForm(this.conditionInput, () => this.conditionNames ?? [], () => this.conditionChanged());
    // The find bar: the same condition box and form as the filter's, searching in the rows it shows.
    this.findBar = new FindBar(findHost, {
      placeholder: t('Condition', '条件'), changed: () => this.scheduleFind(), go: (direction) => this.goFind(direction), closed: () => this.closeFind(), visible: () => this.visible,
      form: { element: (): HTMLElement => this.findForm.element, reposition: () => this.findForm.reposition(), close: () => this.findForm.close() },
    });
    this.findInput = new ConditionInput(this.findBar.input, () => this.conditionNames ?? [], () => { /* the bar's own listener searches again */ }, { frameFields: 'direction', signalPresence: true });
    this.findForm = new ConditionForm(this.findInput, () => this.conditionNames ?? [], () => this.scheduleFind());
    this.findForm.element.id = 'table-find-form';
    labeledIconButton(host.querySelector<HTMLButtonElement>('.table-find-open')!, 'search', t('Find', '検索')).addEventListener('click', () => this.openFind());
    this.exportButton = host.querySelector('.table-export')!; this.status = host.querySelector('.table-status')!; this.selectionStatus = host.querySelector('.table-selection-status')!; this.empty = host.querySelector('.table-empty')!; this.pane = host.querySelector('.table-pane')!; this.separator = host.querySelector('.table-pane-separator')!; this.contextMenu = host.querySelector('.table-context-menu')!; this.analysisCancel = host.querySelector('.table-analysis-cancel')!;
    this.selector = new SignalSelector({ host: host.querySelector('.table-selector')!, selected: this.selected, grouping: initial?.tableSignalGrouping, onGroupingChange: () => this.persist(), onSelectionChange: () => this.selectionChanged(), onHighlightChange: (id) => this.highlightColumn(id) });
    this.grid.addEventListener('scroll', () => requestAnimationFrame(() => this.draw()));
    // The column under the pointer is emphasized as in the RAW log and the Trace, the time column included. Using the
    // grid ends an emphasis the Signal list made, so only one column is ever emphasized.
    const endListHighlight = () => { if (this.listHighlight !== undefined) { this.highlightColumn(undefined); this.columnHover?.refresh(); } };
    for (const type of ['mouseover', 'mouseleave'] as const) this.grid.addEventListener(type, endListHighlight);
    this.grid.addEventListener('scroll', endListHighlight, true);
    this.columnHover = bindColumnHover(this.grid, (element) => element.closest<HTMLElement>('[data-column-id]')?.dataset.columnId, (column) => this.columnElements(column));
    window.addEventListener('resize', () => { if (this.visible) { this.applyWidths(); this.draw(); } });
    host.querySelector('.table-clip')!.addEventListener('click', () => { const range = this.selectionRanges[0]; if (this.selectionRanges.length === 1 && range.end > range.start && !this.parsing && !this.analysisProgress) this.post({ type: 'createTableClip', startRow: range.start, endRow: range.end, generation: this.rowsGeneration, signalIds: [...this.selected] }); });
    iconButton(this.exportButton, 'export', t('Export CSV', 'CSVへ出力'));
    iconButton(host.querySelector<HTMLButtonElement>('.table-clip')!, 'new-file', t('Create Clip from selection', '選択範囲からクリップ作成'));
    this.exportButton.addEventListener('click', () => this.post({ type: 'exportSignalCsv', condition: this.sentCondition ?? this.conditionInput.value.trim(), selectedIds: this.shownIds(), timeDisplay: chosenTimeMode() }));
    host.querySelector('.table-pane-toggle')!.addEventListener('click', () => { this.paneCollapsed = !this.paneCollapsed; this.applyPane(); this.persist(); });
    this.analysisCancel.addEventListener('click', () => this.post({ type: 'cancelAnalysis' }));
    this.separator.addEventListener('mousedown', (event) => this.startPaneResize(event));
    document.addEventListener('click', () => { this.contextMenu.hidden = true; });
    document.addEventListener('copy', (event) => this.copyEvent(event));
    document.addEventListener('keydown', (event) => this.keyDown(event));
    this.applyPane(); this.syncColumnOrder(); this.updatePresentation();
    this.updateActions();
  }

  show(): void { this.visible = true; this.findBar.setViewVisible(true); if (!this.conditionNames) this.post({ type: 'conditionNamesRequest' }); if (!this.catalogRequested) { this.catalogRequested = true; this.latestCatalogRequest = ++this.counter; this.post({ type: 'signalCatalogRequest', requestId: this.latestCatalogRequest, view: 'table' }); } this.applyPane(); this.revealFindRow(); this.draw(); }
  hide(): void { this.visible = false; this.findBar.setViewVisible(false); this.contextMenu.hidden = true; closeActionMenu(); }

  private readonly conditionInput: ConditionInput;
  private readonly conditionForm: ConditionForm;
  private readonly findBar: FindBar;
  private readonly findInput: ConditionInput;
  private readonly findForm: ConditionForm;
  /** The find bar's condition while it is open and valid (undefined: nothing is searched or marked). */
  private findText: string | undefined;
  /** The cells its matches mark. */
  private findCells: { readonly ids: ReadonlySet<string>; readonly time: boolean } | undefined;
  /** The match gone to last: selected, and marked more strongly. */
  private findRow: number | undefined;
  private pendingFindRow: number | undefined;
  private latestFindRequest = 0;
  /** A move that found nothing yet. */
  private findPending: { readonly direction: 'first' | 'next' | 'previous'; readonly from?: number } | undefined;
  /** Moves pressed while one was still on its way: each goes on from where the one before it lands, so none is lost. */
  private findQueued: ('next' | 'previous')[] = [];
  private findTimer: number | undefined;
  private conditionNames: readonly ConditionSignalName[] | undefined;
  private conditionTimer: number | undefined;
  /** Every row's count while a condition hides some. */
  private unfiltered: number | undefined;
  private sentCondition: string | undefined = '';
  /** The condition was typed or the Signals changed: the Table shows only matching rows (an invalid one shows none and says why). */
  private conditionChanged(): void {
    window.clearTimeout(this.conditionTimer);
    this.conditionTimer = window.setTimeout(() => {
      const text = this.conditionInput.value.trim();
      if (text && !this.conditionNames) return;
      this.conditionInput.refresh(); const problem = text ? this.conditionInput.problem : undefined;
      const error = this.host.querySelector<HTMLElement>('.condition-error')!; error.hidden = !problem; error.textContent = problem?.text ?? '';
      const box = this.host.querySelector<HTMLElement>('.table-condition-box')!; box.classList.toggle('invalid', Boolean(problem)); box.classList.toggle('filtered', Boolean(text));
      if (text === this.sentCondition) return;
      this.sentCondition = text; this.post({ type: 'signalTableCondition', condition: text });
      this.rows.clear(); this.rowWindow.replaceChildren(); this.total = 0; this.clearSelection(); this.pagePending = this.shownIds().length > 0; this.requestPage(true);
      // The search looks in the rows the new condition shows, from the top.
      if (this.findText) { this.findRow = undefined; this.pendingFindRow = undefined; this.requestFind('first', 0); }
    }, 180);
  }

  handle(message: ToWebviewMessage): void {
    if (message.type === 'conditionNames') { this.conditionNames = message.names; this.conditionForm.refresh(); this.conditionChanged(); this.findInput.refresh(); this.findForm.refresh(); if (this.findBar.isOpen && this.findBar.text) this.applyFind(true); return; }
    if (message.type === 'findResult') { if (message.view === 'table') this.takeFindResult(message); return; }
    if (message.type === 'signalCatalog' && message.requestId === this.latestCatalogRequest) {
      this.definitions.clear(); for (const definition of message.definitions) this.definitions.set(definition.id, definition);
      this.syncColumnOrder(); this.selector.setCatalog(message.definitions, message.groups, message); this.buildHeader(); this.updateActions(); this.pagePending = this.shownIds().length > 0; this.requestPage(true); this.requestMissingWidths(); this.updatePresentation();
    } else if (message.type === 'signalTablePage' && message.requestId === this.latestPageRequest) {
      if (this.rowsGeneration !== message.generation) { this.rows.clear(); this.clearSelection(); } this.rowsGeneration = message.generation; this.pagePending = false; this.total = message.total; this.unfiltered = message.unfiltered; for (let index = 0; index < message.rows.length; index++) this.rows.set(message.offset + index, message.rows[index]);
      this.pruneRows(); this.revealFindRow(); this.draw();
    } else if (message.type === 'signalTableSample' && message.requestId === this.latestSampleRequest) {
      const columns = this.sizingColumns(); const fitted = autoFitColumns(columns, message.rows, measureText);
      if (this.autoFitTargets) for (const id of this.autoFitTargets) { if (fitted[id] !== undefined) { this.widths[id] = fitted[id]; this.fittedWidths.add(id); } }
      else { Object.assign(this.widths, fitted); for (const id of Object.keys(fitted)) this.fittedWidths.add(id); }
      this.autoFitTargets = undefined; this.persistWidths(); this.applyWidths();
    } else if (message.type === 'definitionsChanged') {
      this.resetFind();
      this.conditionNames = undefined; this.sentCondition = undefined;
      this.catalogRequested = false; this.selector.expectCatalog(); this.rows.clear(); this.rowWindow.replaceChildren(); this.total = 0; this.pagePending = this.shownIds().length > 0; this.clearSelection(); if (this.visible) this.show();
    } else if (message.type === 'progress') {
      this.parsing = true; if (this.visible && this.shownIds().length) this.requestPage(true, this.topRowIndex()); this.updatePresentation(); this.refreshFind();
    } else if (message.type === 'parseComplete') {
      this.parsing = false; if (this.visible && this.shownIds().length) this.requestPage(true, this.topRowIndex()); this.updatePresentation(); this.refreshFind();
    } else if (message.type === 'analysisProgress') {
      this.analysisProgress = { processed: message.processed, total: message.total }; this.analysisCancel.hidden = false; this.updatePresentation();
    } else if (message.type === 'analysisComplete') {
      this.analysisProgress = undefined; this.analysisCancel.hidden = true; if (this.visible && this.shownIds().length) this.requestPage(true, this.topRowIndex()); else this.updatePresentation(); this.refreshFind();
    } else if (message.type === 'signalTableRowsCopied') {
      this.showCopyFeedback(message.count);
    }
  }

  private selectionChanged(): void {
    this.syncColumnOrder(); this.rows.clear(); this.rowWindow.replaceChildren(); this.total = 0; this.pagePending = this.shownIds().length > 0; this.grid.scrollTop = 0; this.clearSelection(); this.buildHeader(); this.draw(); this.requestPage(true); this.requestMissingWidths();
    this.updateActions(); this.persist();
    // Other rows: searched again from the top.
    if (this.findText) { this.findRow = undefined; this.pendingFindRow = undefined; this.findCells = tableFindCells(this.findText, this.conditionNames ?? [], this.shownIds()); this.requestFind('first', 0); }
  }

  /** Opens the find bar (⌘F, 検索). */
  openFind(): void { this.findBar.open(); }

  private scheduleFind(): void { window.clearTimeout(this.findTimer); this.findTimer = window.setTimeout(() => this.applyFind(), 180); }

  /** Reads the find bar's text again (`force`: also when it is as before) and searches. */
  private applyFind(force = false): void {
    window.clearTimeout(this.findTimer); this.findTimer = undefined;
    if (!this.findBar.isOpen) return;
    const text = this.findBar.text;
    if (!text) { this.findBar.setProblem(undefined); this.resetFind(); return; }
    if (!this.conditionNames) return;
    this.findInput.refresh(); const problem = this.findInput.problem?.text;
    this.findBar.setProblem(problem);
    if (problem) { this.resetFind(); return; }
    const same = text === this.findText; this.findText = text; this.findCells = tableFindCells(text, this.conditionNames, this.shownIds());
    if (same && !force) return;
    this.findRow = undefined; this.pendingFindRow = undefined; this.findBar.setCount({ total: 0, complete: false });
    this.latestPageRequest = ++this.counter;
    this.clearFindMarks();
    this.draw();
    this.requestFind('first', this.focusedIndex ?? this.topRowIndex());
  }

  private clearFindMarks(): void {
    for (const [index, row] of this.rows) if (row.found !== undefined) this.rows.set(index, { ...row, found: undefined });
  }

  private resetFind(): void {
    if (this.findText) this.post({ type: 'findClose', view: 'table' });
    this.findText = undefined; this.findCells = undefined; this.findRow = undefined; this.pendingFindRow = undefined; this.findPending = undefined; this.findQueued = []; this.latestFindRequest = ++this.counter;
    this.findBar.setCount(undefined); this.draw();
  }

  private closeFind(): void {
    window.clearTimeout(this.findTimer); this.findTimer = undefined; this.resetFind();
    (this.rowWindow.querySelector<HTMLElement>(`.signal-grid-row[data-row-index="${this.focusedIndex}"]`) ?? this.grid).focus({ preventScroll: true });
  }

  private requestFind(direction: 'first' | 'next' | 'previous' | 'count', from?: number): void {
    if (!this.findText) return;
    const selectedIds = this.shownIds();
    if (!selectedIds.length) {
      this.latestFindRequest = ++this.counter; this.findPending = undefined;
      this.post({ type: 'findClose', view: 'table' });
      this.findBar.setCount({ total: 0, complete: true }); return;
    }
    if (direction === 'first') this.findQueued = [];
    if (direction !== 'count') this.findPending = { direction, from };
    this.latestFindRequest = ++this.counter;
    this.post({ type: 'findRequest', requestId: this.latestFindRequest, view: 'table', text: this.findText, selectedIds, from, direction });
  }

  private goFind(direction: 'next' | 'previous'): void {
    const typing = this.findTimer !== undefined;
    if (typing) {
      const before = this.findText; this.applyFind();
      if (direction === 'next' && before !== this.findText) return;
    }
    // A move still on its way: this one starts where it lands.
    if (!typing && this.findPending && this.findPending.direction !== 'first') { this.findQueued.push(direction); return; }
    this.requestFind(direction, this.pendingFindRow ?? this.focusedIndex ?? this.findRow);
  }

  /** The rows changed (read or analysed further): the count again. */
  private refreshFind(): void { if (!this.findText) return; if (this.findPending) this.requestFind(this.findPending.direction, this.findPending.from); else this.requestFind('count', this.pendingFindRow ?? this.findRow); }

  private takeFindResult(result: Extract<ToWebviewMessage, { type: 'findResult' }>): void {
    if (result.requestId !== this.latestFindRequest || !this.findText) return;
    let index = result.index;
    if (result.row !== undefined) { this.findPending = undefined; this.pendingFindRow = result.row; }
    else if (this.findPending) { index = undefined; if (result.complete) { this.findPending = undefined; this.findQueued = []; } }
    this.findBar.setCount({ total: result.total, complete: result.complete, index });
    const queued = result.row !== undefined ? this.findQueued.shift() : undefined;
    if (queued) { this.requestFind(queued, result.row); return; }
    // Pages fetched while the search was running lacked match flags. Refresh them on demand.
    const start = this.pendingFindRow ?? this.topRowIndex();
    const offset = Math.floor(start / PAGE_SIZE) * PAGE_SIZE;
    for (const [row, value] of this.rows) if (value.found === undefined && (row < offset || row >= offset + PAGE_SIZE * 2)) this.rows.delete(row);
    this.requestPage(true, start);
  }

  private revealFindRow(): void {
    if (!this.visible || this.pendingFindRow === undefined || this.pendingFindRow >= this.total) return;
    const row = this.pendingFindRow; this.pendingFindRow = undefined; this.goToFindRow(row);
  }

  /** The match gone to is the only row selected, scrolled to the middle when it is off screen. */
  private goToFindRow(row: number): void {
    this.findRow = row; this.selectionRanges = [{ start: row, end: row }]; this.selectionAnchor = row; this.focusedIndex = row;
    const map = this.scrollMap(); const height = this.viewportHeight(); const top = map.contentOffset(this.grid.scrollTop);
    const rowTop = row * ROW_HEIGHT;
    if (rowTop < top || rowTop + ROW_HEIGHT > top + height) this.grid.scrollTop = Math.max(0, Math.round(map.scrollTopFor(Math.max(0, rowTop - (height - ROW_HEIGHT) / 2))));
  }

  /** The selected Signals the Table can show (those shown checked), in column order. */
  private shownIds(): string[] { const shown = new Set(this.selector.shownSelection()); return this.columnOrder.filter((id) => shown.has(id)); }
  private updateActions(): void { this.exportButton.disabled = this.shownIds().length === 0; }

  private columns(): readonly { id: string; definition?: SignalDefinition }[] {
    return [{ id: 'time' }, ...this.columnOrder.map((id) => ({ id, definition: this.definitions.get(id) })).filter((item): item is { id: string; definition: SignalDefinition } => this.selected.has(item.id) && Boolean(item.definition))];
  }

  private syncColumnOrder(): void { const seen = new Set<string>(); const next: string[] = []; for (const id of [...this.columnOrder, ...this.selected]) if (this.selected.has(id) && !seen.has(id)) { seen.add(id); next.push(id); } this.columnOrder.splice(0, this.columnOrder.length, ...next); }

  private sizingColumns(): readonly SizingColumn<SignalTableRowDto>[] {
    return this.columns().map((column) => column.id === 'time'
      ? { id: 'time', label: timeColumnHeading(), minWidth: 96, maxWidth: 180, value: (row) => timeCellText(row.timestamp) }
      : { id: column.id, label: `${column.definition!.name}${column.definition!.unit ? ` (${column.definition!.unit})` : ''}`, minWidth: 90, maxWidth: 320, flex: 1, value: (row) => row.values[column.id] === undefined ? '' : `${formatNumber(row.values[column.id])}${row.valueLabels?.[column.id] ? ` (${row.valueLabels[column.id]})` : ''}` });
  }


  /** A column's heading, and its Signal in the list. */
  private columnElements(id: string): HTMLElement[] {
    return Array.from(this.host.querySelectorAll<HTMLElement>('.signal-head,.selector-signal')).filter((element) => element.dataset.columnId === id || element.dataset.signalId === id);
  }

  /** Emphasizes a column from the Signal list (the grid's own hover is `columnHover`). */
  private highlightColumn(id: string | undefined): void {
    this.listHighlight = id;
    this.host.querySelectorAll<HTMLElement>('.signal-head,.selector-signal').forEach((element) => {
      emphasizeSignal(element, !!id && (element.dataset.columnId === id || element.dataset.signalId === id), 'var(--vscode-focusBorder)', element.classList.contains('signal-head'));
    });
  }

  private buildHeader(): void {
    this.header.replaceChildren(); this.header.style.gridTemplateColumns = this.template(); this.header.style.width = `${this.totalWidth()}px`;
    for (const column of this.columns()) {
      const cell = document.createElement('div'); cell.className = `signal-head${column.id === 'time' ? ' sticky-time' : ''}`; cell.setAttribute('role', 'columnheader'); cell.dataset.columnId = column.id;
      if (column.id === 'time') { cell.textContent = timeColumnHeading(); cell.title = `${timeColumnTitle()}\n${t('Right-click to change the time format', '右クリックで時刻の表示形式を変更')}`;  }
      else {
        const name = document.createElement('span'); name.textContent = column.definition!.name; name.className = 'signal-column-drag'; name.dataset.fitContent = 'true'; name.draggable = true;
        name.addEventListener('dragstart', (event) => { event.dataTransfer?.setData('text/plain', column.id); if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'; cell.classList.add('dragging'); });
        name.addEventListener('dragend', () => { this.header.querySelectorAll('.dragging,.drag-target').forEach((item) => item.classList.remove('dragging', 'drag-target')); });
        const unit = document.createElement('small'); unit.textContent = column.definition!.unit ?? ''; cell.append(name, unit);
        cell.addEventListener('dragover', (event) => { event.preventDefault(); if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'; cell.classList.add('drag-target'); });
        cell.addEventListener('dragleave', () => cell.classList.remove('drag-target'));
        cell.addEventListener('drop', (event) => { event.preventDefault(); cell.classList.remove('drag-target'); const source = event.dataTransfer?.getData('text/plain'); if (source) this.moveColumn(source, column.id, event.clientX > cell.getBoundingClientRect().left + cell.clientWidth / 2); });
      }
      const handle = document.createElement('span'); handle.className = 'resize'; handle.addEventListener('mousedown', (event) => this.startResize(event, column.id)); handle.addEventListener('dblclick', () => this.requestSample(new Set([column.id])));
      bindResizeKeyboard(handle, { label: column.id === 'time' ? timeColumnHeading() : column.definition!.name, width: () => this.displayWidths()[column.id], setWidth: (width) => this.setColumnWidth(column.id, width), fit: () => this.requestSample(new Set([column.id])) });
      const label = column.id === 'time' ? timeColumnHeading() : column.definition!.name;
      bindHeadingMenu(cell, label, () => [fitColumnAction(() => this.requestSample(new Set([column.id]))), null, ...(column.id === 'time'
        ? timeFormatActions((mode) => this.save({ timeDisplay: mode }))
        : [{ label: t('Remove column', '列を外す'), icon: 'close', run: () => { this.selected.delete(column.id); this.selector.render(); this.selectionChanged(); } }])], this.grid);
      cell.appendChild(handle); this.header.appendChild(cell);
    }
    this.applyWidths();
    // The emphasis follows the new header cells.
    this.columnHover?.refresh();
  }

  private draw(): void {
    if (!this.visible) return;
    this.grid.setAttribute('aria-rowcount', String(this.total)); this.grid.setAttribute('aria-colcount', String(this.columns().length)); this.updatePresentation();
    const range = computeScaledVirtualRange(this.total, this.grid.scrollTop, this.viewportHeight(), ROW_HEIGHT);
    this.sizer.style.height = `${range.scrollHeight}px`; this.sizer.style.width = `${this.totalWidth()}px`;
    this.rowWindow.style.transform = `translateY(${range.windowTop}px)`; this.rowWindow.style.width = `${this.totalWidth()}px`; this.rowWindow.replaceChildren();
    const columns = this.columns();
    for (let index = range.start; index < range.end; index++) {
      const data = this.rows.get(index); const selected = selectionContains(this.selectionRanges, index); const found = Boolean(this.findText && data?.found); const row = document.createElement('div'); row.className = `signal-grid-row${selected ? ' selected' : ''}${found ? ` find-match${index === this.findRow ? ' find-current' : ''}` : ''}`; row.style.gridTemplateColumns = this.template(); row.dataset.rowIndex = String(index); row.setAttribute('role', 'row'); row.setAttribute('aria-selected', String(selected)); row.tabIndex = this.focusedIndex === index ? 0 : -1;
      columns.forEach((column) => {
        const cell = document.createElement('div');
        cell.className = `signal-cell${column.id === 'time' ? ' sticky-time' : ''}`;
        const value = !data ? t('Loading…', '読み込み中…') : column.id === 'time' ? timeCellText(data.timestamp) : data.values[column.id] === undefined ? '—' : formatNumber(data.values[column.id]);
        const display = `${value}${data?.valueLabels?.[column.id] ? ` (${data.valueLabels[column.id]})` : ''}`;
        const unit = column.definition?.unit ? ` ${column.definition.unit}` : '';
        cell.textContent = display;
        cell.title = column.definition ? `${column.definition.name}: ${display}${unit}` : value;
        const change = column.definition && data?.changes?.[column.id];
        if (change) {
          cell.classList.add(`signal-change-${change.kind}`);
          if (change.kind === 'numeric') {
            cell.style.setProperty('--signal-change-strength', `${5 + 27 * Math.sqrt(Math.max(0, Math.min(1, change.magnitude)))}%`);
            cell.title += `\n${t('Change', '変化量')}: ${change.delta > 0 ? '+' : ''}${formatNumber(change.delta)}${unit}`;
          } else if (change.kind === 'state') {
            cell.title += `\n${t('Previous state', '直前の状態')}: ${change.previousLabel}`;
          } else {
            cell.title += `\n${t('First measurement after missing or invalid data', '欠損・無効値からの復帰')}`;
          }
        }
        if (found && (column.id === 'time' ? this.findCells?.time : this.findCells?.ids.has(column.id) && data?.values[column.id] !== undefined)) cell.classList.add('find-hit');
        cell.dataset.columnId = column.id; cell.setAttribute('role', 'cell'); row.appendChild(cell);
      });
      if (found && !row.querySelector('.find-hit')) row.firstElementChild?.classList.add('find-hit');
      if (data) {
        row.addEventListener('mousedown', (event) => this.beginRowDrag(index, event));
        row.addEventListener('click', (event) => { if (this.ignoreRowClick) { event.preventDefault(); return; } this.selectRow(index, event); row.focus({ preventScroll: true }); });
        row.addEventListener('contextmenu', (event) => { event.preventDefault(); if (!selectionContains(this.selectionRanges, index)) { this.selectionRanges = [{ start: index, end: index }]; this.selectionAnchor = index; this.focusedIndex = index; this.refreshSelectionStyles(); } this.showContextMenu(event.clientX, event.clientY); });
      }
      if (data) row.dataset.loaded = 'true';
      this.rowWindow.appendChild(row);
    }
    this.fitVisibleColumns();
    this.requestPage(false, range.start, range.end);
  }
  /** No column cuts off its header or the loaded values on screen; overflowing columns widen. */
  private fitVisibleColumns(): void {
    const visible = this.displayWidths(); let changed = false;
    for (const column of this.columns()) {
      const selector = `[data-column-id="${CSS.escape(column.id)}"]`;
      const cells = [...Array.from(this.header.querySelectorAll<HTMLElement>(`.signal-head${selector}`)), ...Array.from(this.rowWindow.querySelectorAll<HTMLElement>(`.signal-grid-row[data-loaded] .signal-cell${selector}`))];
      const width = widthToFit(cells, visible[column.id]);
      if (width !== undefined) { this.widths[column.id] = width; this.fittedWidths.add(column.id); changed = true; }
    }
    if (changed) { this.applyWidths(); this.sizer.style.width = `${this.totalWidth()}px`; this.rowWindow.style.width = `${this.totalWidth()}px`; }
  }

  private requestPage(force = false, start = 0, end = PAGE_SIZE): void {
    if (!this.shownIds().length) { this.latestPageRequest = 0; this.rows.clear(); this.total = 0; this.pagePending = false; this.updatePresentation(); return; }
    const offset = Math.max(0, Math.floor(start / PAGE_SIZE) * PAGE_SIZE);
    if (!force && this.rows.has(start) && this.rows.has(Math.min(Math.max(0, end - 1), this.total - 1))) return;
    if (force && this.total === 0) { this.pagePending = true; this.updatePresentation(); }
    this.latestPageRequest = ++this.counter; this.post({ type: 'signalTablePageRequest', requestId: this.latestPageRequest, selectedIds: this.shownIds(), offset, limit: PAGE_SIZE * 2, ...(this.findText ? { find: this.findText } : {}) });
  }

  private updatePresentation(): void {
    (this.host.querySelector('.table-clip') as HTMLButtonElement).disabled = this.parsing || !!this.analysisProgress || this.selectionRanges.length !== 1 || selectionCount(this.selectionRanges) < 2;
    const count = selectionCount(this.selectionRanges); this.selectionStatus.hidden = count === 0;
    if (count) this.selectionStatus.textContent = `${count.toLocaleString()} ${t(count === 1 ? 'row selected' : 'rows selected', '行選択')}`;
    if (!this.shownIds().length) this.status.textContent = t('Select Signals', 'シグナルを選択');
    else if (this.analysisProgress) { const percent = this.analysisProgress.total ? Math.floor(this.analysisProgress.processed / this.analysisProgress.total * 100) : 100; this.status.textContent = `${t('Analyzing', '解析中')} ${percent}%`; }
    else if (this.parsing) this.status.textContent = `${this.total.toLocaleString()} ${t('event rows', 'イベント行')} · ${t('importing', '読込中')}`;
    else if (this.pagePending && this.total === 0) this.status.textContent = t('Loading events…', 'イベントを読み込み中…');
    else this.status.textContent = this.unfiltered !== undefined ? `${this.total.toLocaleString()} / ${this.unfiltered.toLocaleString()} ${t('event rows', 'イベント行')}` : `${this.total.toLocaleString()} ${t('event rows', 'イベント行')}`;
    const text = this.empty.querySelector('span')!;
    if (!this.shownIds().length) text.textContent = t('Select one or more Signals to build the event table.', 'シグナルを選択するとイベントテーブルを表示します。');
    else if (this.analysisProgress) text.textContent = t('Analyzing Signal events…', 'シグナルイベントを解析しています…');
    else if (this.parsing || (this.pagePending && this.total === 0)) text.textContent = t('Loading Signal events…', 'シグナルイベントを読み込んでいます…');
    else text.textContent = t('No events were found for the selected Signals.', '選択したシグナルのイベントはありません。');
    this.empty.hidden = this.total > 0;
  }

  private clearSelection(): void { this.selectionRanges = []; this.selectionAnchor = undefined; this.focusedIndex = undefined; this.updatePresentation(); }

  private refreshSelectionStyles(): void {
    this.rowWindow.querySelectorAll<HTMLElement>('.signal-grid-row[data-row-index]').forEach((row) => { const selected = selectionContains(this.selectionRanges, Number(row.dataset.rowIndex)); row.classList.toggle('selected', selected); row.setAttribute('aria-selected', String(selected)); });
    this.updatePresentation();
  }

  private selectRow(index: number, event: MouseEvent): void {
    if (event.shiftKey && this.selectionAnchor !== undefined) {
      if (!event.metaKey && !event.ctrlKey) this.selectionRanges = [];
      this.selectionRanges = addSelectionRange(this.selectionRanges, this.selectionAnchor, index);
    } else if (event.metaKey || event.ctrlKey) {
      this.selectionRanges = selectionContains(this.selectionRanges, index) ? removeSelectionIndex(this.selectionRanges, index) : addSelectionRange(this.selectionRanges, index); this.selectionAnchor = index;
    } else { this.selectionRanges = [{ start: index, end: index }]; this.selectionAnchor = index; }
    this.focusedIndex = index; this.refreshSelectionStyles();
  }

  private viewportHeight(): number { return this.grid.clientHeight - this.header.clientHeight; }
  private scrollMap() { return scaledScroll(this.total, ROW_HEIGHT, this.viewportHeight()); }
  private topRowIndex(): number { return Math.floor(this.scrollMap().contentOffset(this.grid.scrollTop) / ROW_HEIGHT); }
  /** Scroll by unscaled content pixels; a compressed scroll range still moves at least one scroll pixel. */
  private scrollContentBy(delta: number): void {
    const map = this.scrollMap(); const current = this.grid.scrollTop; let next = map.scrollTopFor(map.contentOffset(current) + delta);
    if (Math.abs(next - current) < 1) next = current + Math.sign(delta);
    this.grid.scrollTop = next;
  }

  private rowIndexAt(clientY: number): number { const bounds = this.grid.getBoundingClientRect(); return Math.max(0, Math.min(this.total - 1, Math.floor((this.scrollMap().contentOffset(this.grid.scrollTop) + clientY - bounds.top - this.header.offsetHeight) / ROW_HEIGHT))); }

  private updateRowDrag(): void {
    if (!this.rowDrag?.moved || this.total < 1) return; const index = this.rowIndexAt(this.rowDrag.clientY);
    this.selectionRanges = addSelectionRange(this.rowDrag.base, this.rowDrag.anchor, index); this.focusedIndex = index; this.refreshSelectionStyles();
  }

  private continueRowDrag(): void {
    if (!this.rowDrag?.moved) return; const bounds = this.grid.getBoundingClientRect(); const top = bounds.top + this.header.offsetHeight;
    const overflow = this.rowDrag.clientY < top ? this.rowDrag.clientY - top : this.rowDrag.clientY > bounds.bottom ? this.rowDrag.clientY - bounds.bottom : 0;
    if (overflow) { this.scrollContentBy(Math.sign(overflow) * Math.min(20, Math.max(4, Math.abs(overflow) * .35))); this.updateRowDrag(); }
    this.rowDrag.frame = requestAnimationFrame(() => this.continueRowDrag());
  }

  private beginRowDrag(index: number, event: MouseEvent): void {
    if (event.button !== 0) return; const anchor = event.shiftKey && this.selectionAnchor !== undefined ? this.selectionAnchor : index; const base = event.metaKey || event.ctrlKey ? [...this.selectionRanges] : [];
    this.rowDrag = { anchor, base, startX: event.clientX, startY: event.clientY, clientY: event.clientY, moved: false };
    const move = (next: MouseEvent) => {
      if (!this.rowDrag) return; this.rowDrag.clientY = next.clientY;
      if (!this.rowDrag.moved && Math.hypot(next.clientX - this.rowDrag.startX, next.clientY - this.rowDrag.startY) < 4) return;
      next.preventDefault(); if (!this.rowDrag.moved) { this.rowDrag.moved = true; this.selectionAnchor = anchor; this.grid.classList.add('drag-selecting'); this.rowDrag.frame = requestAnimationFrame(() => this.continueRowDrag()); } this.updateRowDrag();
    };
    const up = () => {
      const completed = this.rowDrag; if (completed?.frame !== undefined) cancelAnimationFrame(completed.frame); this.rowDrag = undefined; this.grid.classList.remove('drag-selecting'); window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up);
      if (completed?.moved) { this.ignoreRowClick = true; window.setTimeout(() => { this.ignoreRowClick = false; }, 0); this.rowWindow.querySelector<HTMLElement>(`.signal-grid-row[data-row-index="${this.focusedIndex}"]`)?.focus({ preventScroll: true }); }
    };
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
  }

  private selectedInOrder(): readonly SignalTableRowDto[] | undefined {
    if (selectionCount(this.selectionRanges) > this.rows.size) return undefined; const result: SignalTableRowDto[] = [];
    for (const range of this.selectionRanges) for (let index = range.start; index <= range.end; index++) { const row = this.rows.get(index); if (!row) return undefined; result.push(row); } return result;
  }

  private rowValues(row: SignalTableRowDto): readonly string[] { return [timeCopyText(row.timestamp), ...this.shownIds().map((id) => row.values[id] === undefined ? '' : formatNumber(row.values[id]))]; }
  private selectedRowsAsText(rows: readonly SignalTableRowDto[]): string { return `${rows.map((row) => this.rowValues(row).map(cleanCell).join('\t')).join('\r\n')}\r\n`; }
  private selectedRowsAsHtml(rows: readonly SignalTableRowDto[]): string { const table = document.createElement('table'); const body = document.createElement('tbody'); table.appendChild(body); for (const row of rows) { const tr = document.createElement('tr'); for (const value of this.rowValues(row)) { const td = document.createElement('td'); td.textContent = value; tr.appendChild(td); } body.appendChild(tr); } return table.outerHTML; }
  private requestSelectedRows(action: 'copy' | 'open'): void { if (this.selectionRanges.length) this.post({ type: 'signalTableRowsRequest', action, ranges: this.selectionRanges, selectedIds: this.shownIds(), timeDisplay: chosenTimeMode() }); }
  private copySelectedRows(): void { if (this.selectionRanges.length && !document.execCommand('copy')) this.requestSelectedRows('copy'); }

  private copyEvent(event: ClipboardEvent): void {
    const active = document.activeElement as HTMLElement | null; const editing = active?.matches('input,select,textarea,[contenteditable=true]') ?? false;
    if (!this.visible || !this.selectionRanges.length || editing || !event.clipboardData || event.defaultPrevented) return; event.preventDefault(); const selected = this.selectedInOrder();
    if (selected) { event.clipboardData.setData('text/plain', this.selectedRowsAsText(selected)); event.clipboardData.setData('text/html', this.selectedRowsAsHtml(selected)); this.showCopyFeedback(selected.length); } else this.requestSelectedRows('copy');
  }

  private showCopyFeedback(count: number): void { window.clearTimeout(this.copyFeedbackTimer); this.selectionStatus.hidden = false; this.selectionStatus.textContent = `${count.toLocaleString()} ${t(count === 1 ? 'row copied' : 'rows copied', '行コピーしました')}`; this.copyFeedbackTimer = window.setTimeout(() => this.updatePresentation(), 1400); }

  private showContextMenu(x: number, y: number): void {
    const count = selectionCount(this.selectionRanges);
    const rowElement = this.rowWindow.querySelector<HTMLElement>(`.signal-grid-row[data-row-index="${this.focusedIndex}"]`) ?? this.grid;
    showActionMenu([
      { label: count === 1 ? t('Copy Row', '行をコピー') : t(`Copy ${count} Rows`, `${count}行をコピー`), icon: 'copy', run: () => this.copySelectedRows() },
      { label: count === 1 ? t('Open Row in Text Editor', '行をテキストエディタで開く') : t(`Open ${count} Rows in Text Editor`, `${count}行をテキストエディタで開く`), icon: 'go-to-file', run: () => this.requestSelectedRows('open') },
    ], t('Table row actions', 'テーブルの行の操作'), x, y, rowElement, { scroller: this.grid });
  }


  private keyDown(event: KeyboardEvent): void {
    if (!this.visible) return; const target = event.target as HTMLElement | null; const editing = target?.matches('input,select,textarea,[contenteditable=true]') ?? false;
    if (event.key === 'Escape' && !this.contextMenu.hidden) { event.preventDefault(); this.contextMenu.hidden = true; this.rowWindow.querySelector<HTMLElement>(`.signal-grid-row[data-row-index="${this.focusedIndex}"]`)?.focus(); }
    else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'c' && this.selectionRanges.length && !editing) { event.preventDefault(); this.copySelectedRows(); }
    else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a' && (this.focusedIndex !== undefined || target === this.grid) && !editing) { event.preventDefault(); this.selectionRanges = this.total ? [{ start: 0, end: this.total - 1 }] : []; this.selectionAnchor = 0; this.focusedIndex = this.total ? 0 : undefined; this.refreshSelectionStyles(); }
    else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && (this.focusedIndex !== undefined || target === this.grid) && !editing) { event.preventDefault(); const start = this.focusedIndex ?? (event.key === 'ArrowDown' ? -1 : this.total); this.moveRowFocus(start + (event.key === 'ArrowDown' ? 1 : -1), event.shiftKey); }
    else if (event.shiftKey && event.key === 'F10' && this.focusedIndex !== undefined && !editing) { const row = this.rowWindow.querySelector<HTMLElement>(`.signal-grid-row[data-row-index="${this.focusedIndex}"]`); if (row) { event.preventDefault(); const bounds = row.getBoundingClientRect(); this.showContextMenu(bounds.left + 24, bounds.top + ROW_HEIGHT); } }
    else if (event.key === 'Escape' && !editing) { if (this.selectionRanges.length) { event.preventDefault(); this.clearSelection(); this.refreshSelectionStyles(); } blurTableFocus('.signal-grid, .signal-grid-row'); }
  }

  private moveRowFocus(nextIndex: number, extend: boolean): void {
    if (this.total < 1) return; const next = Math.max(0, Math.min(this.total - 1, nextIndex));
    if (extend) { if (this.selectionAnchor === undefined) this.selectionAnchor = this.focusedIndex ?? next; this.selectionRanges = [{ start: Math.min(this.selectionAnchor, next), end: Math.max(this.selectionAnchor, next) }]; }
    else { this.selectionRanges = [{ start: next, end: next }]; this.selectionAnchor = next; }
    this.focusedIndex = next; const map = this.scrollMap(); const top = map.contentOffset(this.grid.scrollTop); const bottom = top + this.viewportHeight(); const rowTop = next * ROW_HEIGHT; const rowBottom = rowTop + ROW_HEIGHT;
    if (rowTop < top) this.grid.scrollTop = Math.floor(map.scrollTopFor(rowTop)); else if (rowBottom > bottom) this.grid.scrollTop = Math.ceil(map.scrollTopFor(rowBottom - this.viewportHeight()));
    this.requestPage(false, next, next + PAGE_SIZE); this.draw(); requestAnimationFrame(() => this.rowWindow.querySelector<HTMLElement>(`.signal-grid-row[data-row-index="${next}"]`)?.focus({ preventScroll: true }));
  }

  private moveColumn(source: string, target: string, after: boolean): void {
    if (source === target || !this.selected.has(source) || !this.selected.has(target)) return; const next = this.columnOrder.filter((id) => id !== source); const targetIndex = next.indexOf(target); next.splice(targetIndex + (after ? 1 : 0), 0, source); this.columnOrder.splice(0, this.columnOrder.length, ...next); this.buildHeader(); this.draw(); this.persist();
  }

  private applyPane(): void { const toggle = this.host.querySelector('.table-pane-toggle')!; toggle.setAttribute('aria-expanded', String(!this.paneCollapsed)); toggle.setAttribute('title', this.paneCollapsed ? t('Show Signal selection', 'シグナル選択を表示') : t('Hide Signal selection', 'シグナル選択を隠す')); iconButton(toggle as HTMLButtonElement, this.paneCollapsed ? 'layout-sidebar-left-off' : 'layout-sidebar-left', toggle.getAttribute('title')!); this.pane.hidden = this.paneCollapsed; this.separator.hidden = this.paneCollapsed; this.pane.style.width = `${this.paneWidth}px`; this.pane.style.flex = `0 0 ${this.paneWidth}px`; requestAnimationFrame(() => { if (this.visible) { this.applyWidths(); this.draw(); } }); }
  private startPaneResize(event: MouseEvent): void { event.preventDefault(); const start = event.clientX; const initial = this.paneWidth; const move = (next: MouseEvent) => { this.paneWidth = Math.max(180, Math.min(440, initial + next.clientX - start)); this.applyPane(); }; const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); this.persist(); }; window.addEventListener('mousemove', move); window.addEventListener('mouseup', up); }

  private requestSample(targets?: ReadonlySet<string>): void { if (!this.shownIds().length) return; this.autoFitTargets = targets; this.latestSampleRequest = ++this.counter; this.post({ type: 'signalTableSampleRequest', requestId: this.latestSampleRequest, selectedIds: this.shownIds() }); }
  private requestMissingWidths(): void { const missing = new Set(this.columns().map((column) => column.id).filter((id) => !this.fittedWidths.has(id))); if (missing.size) this.requestSample(missing); }
  private displayWidths(): Readonly<Record<string, number>> { return fitColumnsToView(this.sizingColumns(), this.widths, this.grid.clientWidth); }
  private template(): string { const visible = this.displayWidths(); return this.columns().map((column) => `${Math.round(visible[column.id])}px`).join(' '); }
  private totalWidth(): number { const visible = this.displayWidths(); return this.columns().reduce((sum, column) => sum + visible[column.id], 0); }
  private applyWidths(): void { const value = this.template(); const width = `${this.totalWidth()}px`; this.header.style.gridTemplateColumns = value; this.header.style.width = width; this.sizer.style.width = width; this.rowWindow.style.width = width; this.rowWindow.querySelectorAll<HTMLElement>('.signal-grid-row').forEach((row) => row.style.gridTemplateColumns = value); }
  private startResize(event: MouseEvent, id: string): void { event.preventDefault(); const start = event.clientX; const displayed = this.displayWidths(); Object.assign(this.widths, displayed); const initial = displayed[id]; const column = this.sizingColumns().find((item) => item.id === id)!; const move = (next: MouseEvent) => { this.widths[id] = Math.max(column.minWidth, Math.min(column.maxWidth, initial + next.clientX - start)); this.applyWidths(); }; const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); for (const visible of this.columns()) this.fittedWidths.add(visible.id); this.persistWidths(); }; window.addEventListener('mousemove', move); window.addEventListener('mouseup', up); }
  private persist(): void { this.save({ tableSignalGrouping: this.selector.groupingMode, tableSelectedIds: [...this.selected], tableColumnOrder: [...this.columnOrder], tablePaneWidth: this.paneWidth, tablePaneCollapsed: this.paneCollapsed }); }
  private persistWidths(): void { this.persist(); }
  private setColumnWidth(id: string, width: number): void {
    const column = this.sizingColumns().find((item) => item.id === id); if (!column) return;
    Object.assign(this.widths, this.displayWidths()); this.widths[id] = Math.max(column.minWidth, Math.min(column.maxWidth, width)); this.fittedWidths.add(id);
    this.applyWidths(); this.draw(); this.persistWidths();
  }
  private pruneRows(): void { if (this.rows.size <= PAGE_SIZE * 6) return; const center = this.topRowIndex(); for (const index of this.rows.keys()) if (Math.abs(index - center) > PAGE_SIZE * 3) this.rows.delete(index); }
}

function formatNumber(value: number, digits = 9): string { if (!Number.isFinite(value)) return '—'; if (Number.isInteger(value)) return String(value); return Number(value.toPrecision(digits)).toString(); }
function cleanCell(value: string): string { return value.replace(/[\t\r\n]+/g, ' '); }
function measureText(text: string): number { return measureTableText(text); }

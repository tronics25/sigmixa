import type { ConditionSignalName } from '../../core/condition/conditionExpression';
import type { ToExtensionMessage, ToWebviewMessage } from '../../extension/editors/rawLogProtocol';
import { ConditionInput, conditionPairProblem } from '../shared/conditionInput';
import { ConditionForm } from '../shared/conditionForm';
import { iconButton } from '../shared/iconButton';
import { t } from '../shared/i18n';
import { onTimeDisplayChange, timeMode, timeReference } from '../shared/timeDisplay';
import { conditionGraphMarkers, conditionResultLabels } from './conditionResults';
import type { TimelineController } from '../shared/timelineController';

export const CONDITION_SEARCH_STYLES = `.visualize-condition{flex:0 0 360px;width:360px;max-width:48%;min-width:260px;overflow:auto;border-left:1px solid var(--vscode-panel-border);background:var(--vscode-sideBar-background,var(--vscode-editor-background));font-size:var(--sm-font-small)}.visualize-condition[hidden]{display:none}
.visualize-condition>header{display:flex;align-items:center;justify-content:space-between;padding:var(--sm-space-lg);border-bottom:1px solid var(--vscode-panel-border)}.visualize-condition>header strong{font-size:var(--sm-font-heading)}
.condition-section{display:flex;flex-direction:column;gap:var(--sm-space-sm);padding:var(--sm-space-md) var(--sm-space-lg);border-bottom:1px solid var(--vscode-panel-border)}.condition-section>label,.condition-line{display:flex;align-items:center;gap:var(--sm-space-sm);flex-wrap:wrap}.condition-section>label{font-weight:var(--sm-weight-semibold)}
.condition-section .search-box{display:flex;min-width:0}.condition-section .search-box .condition-field>input{border:0;outline:0;background:transparent;padding:var(--sm-space-xs) var(--sm-space-sm)}.condition-section .condition-mirror{padding:var(--sm-space-xs) var(--sm-space-sm)}
.condition-seconds{width:56px;text-align:right}.condition-line .spacer{flex:1}.condition-status{color:var(--vscode-descriptionForeground)}.condition-status.error{color:var(--vscode-errorForeground)}
.condition-results{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}.condition-results th,.condition-results td{height:22px;padding:0 var(--sm-space-sm);border-bottom:1px solid var(--vscode-panel-border);white-space:nowrap;text-align:left}.condition-results td.number,.condition-results th.number{text-align:right}.condition-results td.condition-frame{max-width:140px;overflow:hidden;text-overflow:ellipsis}
.condition-results tbody tr{cursor:pointer}.condition-results tbody tr:hover{background:var(--vscode-list-hoverBackground)}.condition-results tbody tr.selected{background:var(--vscode-list-activeSelectionBackground);color:var(--vscode-list-activeSelectionForeground)}
.condition-actions{display:flex;justify-content:flex-end;gap:var(--sm-space-sm)}`;

/** Rows shown at once; the rest come as the list is scrolled to its end. */
const SHOWN_STEP = 500;

/**
 * Visualize's condition search: a start condition, an optional end condition ("within N s" of the start), margins;
 * the intervals found are listed, marked on every graph, picked to become the selected range, and made into Clips.
 */
export class ConditionSearchPanel {
  private readonly startInput: ConditionInput;
  private readonly endInput: ConditionInput;
  private readonly within: HTMLInputElement;
  private readonly margin: HTMLInputElement;
  private readonly searchButton: HTMLButtonElement;
  private readonly status: HTMLElement;
  private readonly body: HTMLTableSectionElement;
  private readonly results: HTMLElement;
  private readonly markerNote: HTMLElement;
  private names: readonly ConditionSignalName[] | undefined;
  private readonly forms: readonly ConditionForm[];
  private requestId = 0; private running = false;
  private hits: readonly { readonly start: number; readonly end: number; readonly frame?: string }[] = [];
  private selected: number | undefined;
  private shown = 0;

  constructor(private readonly panel: HTMLElement, private readonly timeline: TimelineController, private readonly post: (message: ToExtensionMessage) => void, private readonly closed: () => void) {
    panel.innerHTML = `<header><strong>${t('Condition search', '条件検索')}</strong><button class="condition-close" type="button"></button></header>
<div class="condition-section"><label for="condition-start">${t('Start condition', '始点の条件')}</label><div class="search-box"><input id="condition-start" type="text" aria-label="${t('Start condition', '始点の条件')}"></div><span class="condition-error condition-start-error" hidden></span></div>
<div class="condition-section"><label for="condition-end">${t('End condition', '終点の条件')} <span class="condition-line" style="font-weight:normal">${t('within', '始点から')} <input class="condition-seconds condition-within" type="number" min="0" step="any" aria-label="${t('Seconds the end may come after the start', '始点から終点までの秒数の上限')}"> ${t('s of the start', '秒以内')}</span></label><div class="search-box"><input id="condition-end" type="text" aria-label="${t('End condition', '終点の条件')}"></div><span class="condition-error condition-end-error" hidden></span></div>
<div class="condition-section"><div class="condition-line">${t('Margin', '前後の余白')} <input class="condition-seconds condition-margin" type="number" min="0" step="any" value="1" aria-label="${t('Margin before and after, in seconds', '前後の余白（秒）')}"> ${t('s', '秒')}<span class="spacer"></span><button class="condition-run primary" type="button">${t('Search', '検索')}</button></div></div>
<div class="condition-section condition-result-section"><div class="condition-status" aria-live="polite"></div><div class="condition-status condition-marker-note" hidden></div><div class="condition-result-list" hidden><table class="condition-results"><thead><tr><th>#</th><th class="number">Start</th><th class="number">End</th><th class="number">Duration</th><th class="condition-frame" hidden>Frame</th></tr></thead><tbody></tbody></table><div class="condition-actions"><button class="condition-clip-one" type="button" disabled>${t('Selected to Clip', '選択をクリップに')}</button><button class="condition-clip-all" type="button">${t('All to Clips', 'すべてクリップに')}</button></div></div></div>`;
    iconButton(panel.querySelector<HTMLButtonElement>('.condition-close')!, 'close', t('Close condition search', '条件検索を閉じる')).addEventListener('click', () => this.close());
    const names = () => this.names ?? [];
    this.startInput = new ConditionInput(panel.querySelector<HTMLInputElement>('#condition-start')!, names, () => this.inputChanged(), { frameFields: false });
    this.endInput = new ConditionInput(panel.querySelector<HTMLInputElement>('#condition-end')!, names, () => this.inputChanged(), { frameFields: false });
    // Under each box while it has focus: its Signal rows and how long the condition lasts.
    this.forms = [new ConditionForm(this.startInput, names, () => this.inputChanged(), { inline: true }), new ConditionForm(this.endInput, names, () => this.inputChanged(), { inline: true })];
    this.within = panel.querySelector<HTMLInputElement>('.condition-within')!; this.margin = panel.querySelector<HTMLInputElement>('.condition-margin')!;
    this.searchButton = panel.querySelector<HTMLButtonElement>('.condition-run')!; this.status = panel.querySelector<HTMLElement>('.condition-status')!;
    this.body = panel.querySelector<HTMLTableSectionElement>('.condition-results tbody')!; this.results = panel.querySelector<HTMLElement>('.condition-result-list')!;
    this.markerNote = panel.querySelector<HTMLElement>('.condition-marker-note')!;
    let markerFrame: number | undefined;
    this.timeline.subscribeViewRange((_range, source) => {
      if (source === 'condition-search' || markerFrame !== undefined || !this.hits.length) return;
      markerFrame = requestAnimationFrame(() => { markerFrame = undefined; if (this.hits.length) this.markGraphs(); });
    });
    onTimeDisplayChange(() => this.updateResultTimes());
    this.searchButton.addEventListener('click', () => this.running ? this.cancel() : this.search());
    for (const input of [this.startInput.input, this.endInput.input, this.within, this.margin]) input.addEventListener('keydown', (event) => { if (event.key === 'Enter' && !event.defaultPrevented && input.getAttribute('aria-expanded') !== 'true') { event.preventDefault(); this.search(); } });
    this.within.addEventListener('input', () => this.inputChanged()); this.margin.addEventListener('input', () => this.inputChanged());
    this.body.addEventListener('click', (event) => { const row = (event.target as HTMLElement).closest<HTMLElement>('tr[data-index]'); if (row) this.pick(Number(row.dataset.index)); });
    this.results.addEventListener('scroll', () => this.showMore(), { passive: true }); panel.addEventListener('scroll', () => this.showMore(), { passive: true });
    panel.querySelector('.condition-clip-one')!.addEventListener('click', () => { const hit = this.selected === undefined ? undefined : this.hits[this.selected]; if (hit && hit.end > hit.start) this.post({ type: 'createClip', startTimestamp: hit.start, endTimestamp: hit.end, signalIds: [] }); });
    panel.querySelector('.condition-clip-all')!.addEventListener('click', () => { if (this.hits.length) this.post({ type: 'createClips', ranges: this.hits.map(({ start, end }) => ({ start, end })) }); });
    this.updateActions(); this.validate();
  }

  get isOpen(): boolean { return !this.panel.hidden; }
  open(): void { this.panel.hidden = false; if (!this.names) this.post({ type: 'conditionNamesRequest' }); this.startInput.input.focus({ preventScroll: true }); }
  close(): void { if (this.panel.hidden) return; this.cancel(); this.panel.hidden = true; this.startInput.close(); this.endInput.close(); for (const form of this.forms) form.close(); this.closed(); }

  handle(message: ToWebviewMessage): boolean {
    if (message.type === 'conditionNames') { this.names = message.names; this.startInput.refresh(); this.endInput.refresh(); for (const form of this.forms) form.refresh(); this.validate(); return false; }
    if (message.type === 'definitionsChanged') { this.names = undefined; if (this.isOpen) this.post({ type: 'conditionNamesRequest' }); return false; }
    if (message.type === 'conditionSearchResult') {
      if (message.requestId !== this.requestId) return true;
      this.setRunning(false);
      if (!message.intervals) { this.status.textContent = ''; return true; }
      this.hits = message.intervals; this.selected = undefined; this.shown = 0; this.body.replaceChildren();
      // Whose values matched, when a name stands for several frames.
      this.panel.querySelector<HTMLElement>('th.condition-frame')!.hidden = !this.hits.some((hit) => hit.frame !== undefined);
      const seconds = ((message.elapsedMs ?? 0) / 1000).toFixed(2);
      this.status.classList.toggle('error', Boolean(message.truncated));
      this.status.textContent = message.truncated
        ? t(`The first ${this.hits.length.toLocaleString()} results (search stopped there)`, `先頭の ${this.hits.length.toLocaleString()} 件だけを表示しています（そこで検索を打ち切りました）`)
        : t(`${this.hits.length.toLocaleString()} results (${seconds} s)`, `結果 ${this.hits.length.toLocaleString()} 件（${seconds} 秒で検索）`);
      this.results.hidden = this.hits.length === 0; this.showMore(); this.updateActions(); this.markGraphs();
      return true;
    }
    return false;
  }

  /** Checks both conditions; the search button works only when they can be used. */
  private validate(): boolean {
    const start = this.startInput.value.trim(); const end = this.endInput.value.trim();
    const waiting = !this.names && Boolean(start || end);
    const startProblem = waiting ? undefined : start ? this.startInput.problem?.text : undefined;
    const endProblem = waiting || !end ? undefined : this.endInput.problem?.text ?? (start && !startProblem ? conditionPairProblem(start, end, this.names ?? []) : undefined);
    this.showError('.condition-start-error', startProblem); this.showError('.condition-end-error', endProblem);
    const within = this.within.value.trim(); const margin = this.margin.value.trim();
    const numbersValid = (!within || Number(within) >= 0) && (!margin || Number(margin) >= 0);
    this.within.setAttribute('aria-invalid', String(Boolean(within) && !(Number(within) >= 0))); this.margin.setAttribute('aria-invalid', String(Boolean(margin) && !(Number(margin) >= 0)));
    const usable = Boolean(start) && !waiting && !startProblem && !endProblem && numbersValid;
    if (!this.running) this.searchButton.disabled = !usable;
    return usable;
  }

  private showError(selector: string, text: string | undefined): void { const element = this.panel.querySelector<HTMLElement>(selector)!; element.hidden = !text; element.textContent = text ?? ''; }

  private search(): void {
    if (this.running || !this.validate()) return;
    const within = this.within.value.trim(); const end = this.endInput.value.trim();
    this.clear();
    this.requestId++; this.setRunning(true); this.status.classList.remove('error'); this.status.textContent = t('Searching…', '検索中…');
    this.post({ type: 'conditionSearch', requestId: this.requestId, start: this.startInput.value.trim(), ...(end ? { end } : {}), ...(within ? { within: Number(within) } : {}), margin: Number(this.margin.value.trim() || 0) });
  }

  private inputChanged(): void {
    if (this.running || this.status.textContent) {
      this.clear();
      this.status.textContent = t('Conditions changed. Search again.', '条件を変更しました。もう一度検索してください。');
    }
    this.validate();
  }

  private cancel(): void { if (!this.running) return; this.requestId++; this.post({ type: 'conditionSearchCancel' }); this.setRunning(false); this.status.textContent = ''; }

  private setRunning(running: boolean): void {
    this.running = running; this.searchButton.textContent = running ? t('Stop', '中止') : t('Search', '検索');
    this.searchButton.disabled = false; if (!running) this.validate();
  }

  private showMore(): void {
    if (this.shown >= this.hits.length) return;
    const list = this.panel; if (this.shown > 0 && list.scrollTop + list.clientHeight < list.scrollHeight - 200) return;
    const fragment = document.createDocumentFragment(); const until = Math.min(this.hits.length, this.shown + SHOWN_STEP);
    for (let index = this.shown; index < until; index++) {
      const hit = this.hits[index]; const row = document.createElement('tr'); row.dataset.index = String(index); row.tabIndex = -1;
      row.insertCell().textContent = String(index + 1);
      for (const label of conditionResultLabels(hit, timeMode(), timeReference())) {
        const cell = row.insertCell(); cell.textContent = label; cell.className = 'number';
      }
      if (hit.frame !== undefined) { const cell = row.insertCell(); cell.textContent = cell.title = hit.frame; cell.className = 'condition-frame'; }
      fragment.appendChild(row);
    }
    this.body.appendChild(fragment); this.shown = until;
  }

  private updateResultTimes(): void {
    for (const row of Array.from(this.body.rows)) {
      const hit = this.hits[Number(row.dataset.index)];
      if (hit) conditionResultLabels(hit, timeMode(), timeReference()).forEach((label, index) => { row.cells[index + 1].textContent = label; });
    }
  }

  /** A result becomes the selected range, and the graphs scroll to it when it is out of view. */
  private pick(index: number): void {
    const hit = this.hits[index]; if (!hit) return;
    this.selected = index;
    for (const row of Array.from(this.body.children) as HTMLElement[]) row.classList.toggle('selected', Number(row.dataset.index) === index);
    this.timeline.setRange({ start: hit.start, end: hit.end }, 'condition-search');
    const view = this.timeline.viewRange;
    if (view && (hit.start < view.start || hit.end > view.end)) {
      const width = Math.max(view.end - view.start, (hit.end - hit.start) * 1.5); const middle = (hit.start + hit.end) / 2;
      this.timeline.setViewRange({ start: middle - width / 2, end: middle + width / 2 }, 'condition-search');
    }
    this.updateActions(); this.markGraphs();
  }

  private updateActions(): void {
    const hit = this.selected === undefined ? undefined : this.hits[this.selected];
    (this.panel.querySelector('.condition-clip-one') as HTMLButtonElement).disabled = !hit || !(hit.end > hit.start);
    (this.panel.querySelector('.condition-clip-all') as HTMLButtonElement).disabled = !this.hits.some((item) => item.end > item.start);
  }

  private markGraphs(): void {
    const { markers, visible } = conditionGraphMarkers(this.hits, this.timeline.viewRange, this.selected);
    this.timeline.setSearchHits(markers);
    this.markerNote.hidden = markers.length === visible;
    if (!this.markerNote.hidden) {
      const shown = markers.length.toLocaleString(); const total = visible.toLocaleString();
      this.markerNote.textContent = t(`Showing ${shown} of ${total} graph markers. Zoom in to see more.`, `グラフには ${total} 件中 ${shown} 件のマーカーを表示しています。拡大すると残りも確認できます。`);
    }
  }

  /** Invalidates results and any pending response when the log or search changes. */
  clear(): void {
    this.cancel();
    const picked = this.selected === undefined ? undefined : this.hits[this.selected];
    const range = this.timeline.range;
    if (picked && range?.start === picked.start && range.end === picked.end) this.timeline.setRange(undefined, 'condition-search');
    this.hits = []; this.selected = undefined; this.shown = 0;
    this.body.replaceChildren(); this.results.hidden = true; this.status.textContent = ''; this.status.classList.remove('error');
    this.updateActions(); this.markGraphs();
  }
}

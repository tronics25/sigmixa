import { limitDefaultContextMenu } from '../shared/contextMenu';
import { FRAME_TABLE_STYLES, definitionTableHeading } from './frameTable';
import { definitionShell, COMMON_LAYOUT_STYLES } from './commonList';
import type { CommonRowEdit, CommonSaveResult, LabelMessage, LabelPage } from '../../extension/frame-editor/labelProtocol';
import { installOverlayScrollbars } from '../shared/overlayScrollbars';
import { DESIGN_TOKENS } from '../shared/designTokens';
import { BREADCRUMB_STYLES } from '../shared/breadcrumb';
import { t } from '../shared/i18n';
import { networkTable } from './networkTable';
import { nodeTable } from './nodeTable';
import { valueTableBrowser } from './valueTableBrowser';
import { button, el } from './valueLabelGrid';
import { bindDefinitionHistory } from './definitionTableInteraction';
import { connectRowClipboard } from './definitionRowMenu';
import { TypingSteps } from '../../core/manual/editHistory';

declare function acquireVsCodeApi(): { postMessage(message: LabelMessage): void };
const api = acquireVsCodeApi();
connectRowClipboard(message => api.postMessage(message));
limitDefaultContextMenu();
const app = document.querySelector<HTMLElement>('#app')!;

document.head.insertAdjacentHTML('beforeend', `<style>${DESIGN_TOKENS}${FRAME_TABLE_STYLES}${BREADCRUMB_STYLES}*{box-sizing:border-box}body{padding:0}main{min-width:0}fieldset{border:0;padding:0;margin:0;min-width:0}${COMMON_LAYOUT_STYLES}</style>`);
installOverlayScrollbars(document);
let page: LabelPage;
let dirty = false;
let composing = false;
let revision = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let pending: { revision: number; saved(page: LabelPage, name: string, undone?: boolean): void; rejected?(): void } | undefined;
/** Undo: typing on in one text box is one step with the save before it; any other edit starts one. */
const typingSteps = new TypingSteps();
let startsStep = false;
/** An undo or redo asked for while a save was on its way, done once it is answered. */
let queuedStep: boolean | undefined;
let save: (force: boolean) => void = () => {};
let showProblem: (error?: string) => void = () => {};
let destination: (() => void) | undefined;
let scroller: HTMLElement | undefined;
/** The page is drawn again once nothing waits to be saved: a changed protocol shows or hides the nodes' SA column. */
let rerender = false;

function schedule(): void {
  clearTimeout(timer);
  timer = setTimeout(() => save(false), 150);
}
function leave(open: () => void): void {
  if (!dirty && !pending) { open(); return; }
  destination = open;
  save(true);
}
/** One section of the page in a card: its heading, then its fields or table. */
function card(title: string, ...content: HTMLElement[]): HTMLElement {
  const section = el('section'); section.className = 'common-card';
  section.append(definitionTableHeading(title), ...content);
  return section;
}

function render(retainScroll = false): void {
  const scrollTop = retainScroll ? scroller?.scrollTop ?? 0 : 0;
  const shell = definitionShell(page, () => leave(() => api.postMessage({ type: 'openWorkspace' })));
  shell.host.classList.add('common-page'); shell.main.classList.add('definition-page');
  app.replaceChildren(shell.host);
  scroller = shell.main;
  const status = el('div'); status.setAttribute('role', 'status');
  const discard = button(t('Discard unsaved edits', '未保存の変更を破棄'), () => {
    if (pending) return;
    clearTimeout(timer); destination = undefined; dirty = false; render(true);
  });
  const feedback = el('div'); feedback.className = 'common-feedback'; feedback.hidden = true; feedback.append(status, discard);
  showProblem = error => {
    feedback.hidden = !error; status.textContent = error ?? ''; discard.hidden = !error || !dirty;
  };
  function changed(): void {
    const source = document.activeElement;
    if (!typingSteps.joins(source, source instanceof HTMLInputElement || source instanceof HTMLTextAreaElement, performance.now())) startsStep = true;
    dirty = true; revision++; destination = undefined; showProblem();
    if (!composing) schedule();
  }
  const changeIdentity = (request: Extract<LabelMessage, { type: 'changeIdentity' }>, trigger: HTMLElement, then?: () => void) => leave(() => {
    pending = { revision, rejected: () => {
      // A refused rename shows the saved name again; the reason follows below the page.
      if (request.action === 'rename' && trigger instanceof HTMLInputElement) trigger.value = request.target.name;
      if (trigger.isConnected) trigger.focus({ preventScroll: true });
    }, saved: () => { render(true); then?.(); } };
    api.postMessage(request);
  });
  const networks = networkTable(page, { changed, openFrame: use => leave(() => api.postMessage({ type: 'openTableUse', frameId: use.frameId, groupId: use.groupId })) });
  const shownJ1939 = !!page.usesJ1939;
  const nodes = nodeTable(page, shownJ1939, { changed, changeIdentity,
    openFrame: use => leave(() => api.postMessage({ type: 'openTableUse', frameId: use.frameId, groupId: use.groupId })) });
  const tables = valueTableBrowser(page, changed, (frameId, use) => leave(() => api.postMessage({ type: 'openTableUse', frameId, signalId: use.signalId, groupId: use.groupId })));
  const tags = () => shell.tags.replaceChildren(...[...networks.summary(), page.nodes.length + ' Nodes', page.tables.length + ' Value Tables']
    .map(text => { const tag = el('span', text); tag.className = 'common-tag'; return tag; }));
  tags(); networks.records.addEventListener('change', tags);
  const container = el('div'); container.className = 'common-container';
  container.append(card('NETWORKS', networks.records), card('NODES', nodes.records), card('VALUE TABLES', tables.records), feedback);
  shell.main.append(container);
  shell.main.scrollTop = scrollTop;

  const valid = () => networks.valid() && nodes.valid() && tables.valid();
  const problem = () => networks.problem() ?? nodes.problem();
  const editing = () => networks.editing() || nodes.editing() || tables.editingNewKey();
  save = force => {
    clearTimeout(timer);
    if (!dirty || pending || composing || (!force && editing())) return;
    if (!valid() || shell.main.querySelector(':invalid')) {
      destination = undefined;
      showProblem(problem() ?? t('Unsaved edits. Check the highlighted fields.', '未保存の変更があります。入力値を確認してください。')); return;
    }
    const parts: { edits: readonly CommonRowEdit[]; saved(next: LabelPage): void; rejected?(): void }[] =
      [networks.prepare(), nodes.prepare(), tables.prepare()];
    const edits: CommonRowEdit[] = parts.flatMap(part => part.edits);
    if (!edits.length) { dirty = false; return; }
    pending = { revision, rejected: () => parts.forEach(part => part.rejected?.()), saved(next) {
      parts.forEach(part => part.saved(next));
      shell.update(next); tags();
      if (!!next.usesJ1939 !== shownJ1939) rerender = true;
    } };
    api.postMessage({ type: 'saveCommonRows', edits, selected: '', join: !startsStep });
    startsStep = false;
  };
  shell.host.addEventListener('compositionstart', () => { composing = true; clearTimeout(timer); });
  shell.host.addEventListener('compositionend', () => { composing = false; if (dirty) schedule(); });
  shell.host.addEventListener('focusout', () => { if (dirty && !composing) schedule(); });
}

/**
 * ⌘Z / ⇧⌘Z as in the Frame editor. Edits not saved yet are the last step: undo drops them. Saved steps are put back by
 * the extension, which keeps them, and the page is drawn again.
 */
function stepHistory(redo: boolean): void {
  if (!page || composing) return;
  if (pending) { queuedStep = redo; return; }
  if (dirty) {
    if (redo) return;
    clearTimeout(timer); destination = undefined; dirty = false; typingSteps.clear(); render(true); return;
  }
  typingSteps.clear();
  pending = { revision, saved: (_page, _name, undone) => { if (undone) render(true); } };
  api.postMessage({ type: 'stepHistory', redo });
}
bindDefinitionHistory(stepHistory);

/** The definitions are about to be written out: what is still unsaved is saved now, and answered once that is done or refused. */
let flushing = false;
function flush(refused = false): void {
  if (!refused) save(true);
  if (pending) return;
  flushing = false; api.postMessage({ type: 'flushed' });
}

window.addEventListener('message', (event: MessageEvent<LabelPage | CommonSaveResult | { type: 'clipboardText' } | { type: 'flush' }>) => {
  if (event.data.type === 'clipboardText') return;
  if (event.data.type === 'flush') { flushing = true; flush(); return; }
  received(event.data);
  if (flushing) flush(event.data.type === 'commonSaved' && !event.data.ok);
  if (queuedStep !== undefined && !pending) { const redo = queuedStep; queuedStep = undefined; stepHistory(redo); }
});
function received(next: LabelPage | CommonSaveResult): void {
  if (next.type === 'commonSaved') {
    const sent = pending;
    if (!sent) return;
    pending = undefined; page = next.page;
    if (next.ok) {
      sent.saved(page, next.name, next.undone);
      dirty = revision !== sent.revision;
    } else {
      sent.rejected?.();
      destination = undefined;
      showProblem(next.error || t('Changes could not be saved.', '変更を保存できませんでした。'));
      if (revision === sent.revision) return;
    }
    if (dirty) { if (destination) save(true); else schedule(); return; }
    if (next.ok) showProblem();
    const open = destination; destination = undefined;
    if (rerender) { rerender = false; if (!open) render(true); }
    open?.(); return;
  }
  const first = !page;
  page = next;
  if (!dirty && !pending) render(!first);
}
document.addEventListener('visibilitychange', () => { if (document.hidden) save(true); });
window.addEventListener('beforeunload', () => save(true));
api.postMessage({ type: 'ready' });

import { FRAME_TABLE_STYLES, definitionTableHeading } from './frameTable';
import { categories, definitionShell, COMMON_LAYOUT_STYLES } from './commonList';
import type { CommonListState, CommonSection, CommonSaveResult, LabelMessage, LabelPage } from '../../extension/frame-editor/labelProtocol';
import { installOverlayScrollbars } from '../shared/overlayScrollbars';
import { DESIGN_TOKENS } from '../shared/designTokens';
import { BREADCRUMB_STYLES } from '../shared/breadcrumb';
import { t } from '../shared/i18n';
import { networkFields } from './networkFields';
import { commonSheet, sheetTitles } from './commonSheet';
import { valueTableBrowser } from './valueTableBrowser';
import { definitionKey } from './attributeDefinitionFields';
import { button, el } from './valueLabelGrid';

declare function acquireVsCodeApi(): { postMessage(message: LabelMessage): void };
const api = acquireVsCodeApi();
const app = document.querySelector<HTMLElement>('#app')!;

document.head.insertAdjacentHTML('beforeend', `<style>${DESIGN_TOKENS}${FRAME_TABLE_STYLES}${BREADCRUMB_STYLES}*{box-sizing:border-box}body{padding:0}main{min-width:0}fieldset{border:0;padding:0;margin:0;min-width:0}${COMMON_LAYOUT_STYLES}</style>`);
installOverlayScrollbars(document);
let page: LabelPage;
const listState: CommonListState = {};
let section: CommonSection = 'network';
let key = '';
let dirty = false;
let composing = false;
let revision = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let pending: { revision: number; saved(page: LabelPage, name: string): void; rejected?(): void } | undefined;
let save: (force: boolean) => void = () => {};
let showProblem: (error?: string) => void = () => {};
let destination: (() => void) | undefined;

function schedule(): void {
  clearTimeout(timer);
  timer = setTimeout(() => save(false), 150);
}
function leave(open: () => void): void {
  if (!dirty && !pending) { open(); return; }
  destination = open;
  save(true);
}
const editor = el('fieldset');
editor.className = 'property-fields view-card';
const remembered = new Map<CommonSection, string>();
let currentRecords: HTMLElement | undefined;


function firstKey(target: CommonSection): string {
  switch (target) {
    case 'attributes': return page.attributeDefinitions.length ? definitionKey(page.attributeDefinitions[0]) : '';
    case 'tables': return page.tables[0]?.name ?? '';
    case 'environment': return page.environmentVariables[0]?.name ?? '';
    case 'nodes': return page.nodes[0]?.name ?? '';
    default: return '';
  }
}
function navigate(target: CommonSection, selection?: string): void {
  leave(() => openSection(target, selection));
}
function openSection(target: CommonSection, selection?: string): void {
  remembered.set(section, key);
  listState.section = target;
  listState.key = selection;
  if (target === 'tables' && selection !== undefined) listState.tableQuery = '';
  if (target === 'independent') { api.postMessage({ type: 'openSection', section: target, listState }); return; }
  const sameCategory = section === target;
  section = target;
  key = selection ?? remembered.get(target) ?? firstKey(target);
  render(sameCategory, selection !== undefined, selection === '');
}
function render(retainScroll = false, focusRow = false, add = false): void {
  const scrollTop = retainScroll ? currentRecords?.scrollTop ?? 0 : 0;
  const shell = definitionShell(page, listState, section, navigate, () => leave(() => api.postMessage({ type: 'openWorkspace' })));
  shell.main.dataset.section = section;
  const heading = definitionTableHeading(section === 'network' || section === 'independent' ? categories[section] : section === 'tables' ? 'VALUE TABLES' : sheetTitles[section]);
  const detail = el('div'); detail.className = 'common-detail';
  const properties = el('div'); properties.className = 'definition-page';
  editor.replaceChildren(properties); editor.disabled = false; detail.append(editor);
  shell.main.append(heading); app.replaceChildren(shell.host);
  let prepare: () => { message: LabelMessage; saved(page: LabelPage): void; rejected?(): void };
  let valid = () => true, editingKey = () => false;
  const status = el('div'); status.setAttribute('role','status');
  const discard = button(t('Discard unsaved edits', '未保存の変更を破棄'), () => {
    if (pending) return;
    clearTimeout(timer); destination = undefined; dirty = false; render(true);
  });
  const feedback = el('div'); feedback.hidden = true; feedback.append(status,discard);
  showProblem = error => {
    feedback.hidden = !error; status.textContent = error ?? ''; discard.hidden = !error || !dirty;
  };
  function changed(): void {
    dirty = true; revision++; destination = undefined; showProblem();
    if (!composing) schedule();
  }
  currentRecords = undefined;
  if (section !== 'network' && section !== 'independent') {
    const onSelect = (selection: string) => { key = selection; listState.key = selection; };
    const sheet = section === 'tables' ? valueTableBrowser(page, key, heading, listState, changed, onSelect, use => {
      if (use.frameId) leave(() => api.postMessage({type:'openTableUse',frameId:use.frameId!,signalId:use.signalId,groupId:use.groupId}));
      else navigate('independent',use.signalId);
    })
      : commonSheet(section, page, key, properties, t('+ Add ' + categories[section], '＋ ' + categories[section] + 'を追加'), changed, onSelect,
        (request, trigger) => leave(() => {
          editor.disabled = true;
          pending = { revision, rejected: () => {
            editor.disabled = false;
            if (trigger.isConnected) trigger.focus({ preventScroll: true });
          }, saved: (_page, name) => {
            key = request.action === 'rename' ? name : firstKey(section);
            listState.key = key;
            render(true, true);
          } };
          api.postMessage(request);
        }));
    currentRecords = sheet.records;
    if (section === 'tables') shell.main.append(sheet.records, feedback);
    else {
      const recordDetail = el('div'); recordDetail.className = 'common-record-detail';
      detail.dataset.scrollbarGutter = '';
      recordDetail.append(sheet.records, detail);
      shell.main.append(recordDetail);
    }
    sheet.records.scrollTop = scrollTop;
    sheet.records.querySelector('[aria-selected=true]')?.scrollIntoView({block:'nearest'});
    if (focusRow) sheet.focusSelected();
    if (add) sheet.addRow();
    valid = sheet.valid; editingKey = sheet.editingNewKey;
    prepare = () => {
      const batch: ReturnType<typeof sheet.prepare> & { rejected?(): void } = sheet.prepare();
      return {message:{type:'saveCommonRows', edits:batch.edits, selected:sheet.selectedKey()}, saved:batch.saved, rejected:batch.rejected};
    };
  } else {
    shell.main.append(detail);
    let baseline = page.network;
    const values = networkFields(properties,page,changed,() => navigate('attributes',''));
    prepare = () => ({message:{type:'saveNetwork',before:baseline,value:values()}, saved: next => { baseline = next.network; }});
  }
  if (section !== 'tables') editor.append(feedback);
  save = force => {
    clearTimeout(timer);
    if (!dirty || pending || composing || (!force && editingKey())) return;
    if (!valid() || editor.querySelector(':invalid')) {
      destination = undefined;
      showProblem(t('Unsaved edits. Check the highlighted fields.', '未保存の変更があります。入力値を確認してください。')); return;
    }
    const batch = prepare();
    pending = {revision, rejected:batch.rejected, saved(next) { batch.saved(next); shell.update(next); }};
    api.postMessage(batch.message);
  };
  shell.host.addEventListener('compositionstart', () => { composing = true; clearTimeout(timer); });
  shell.host.addEventListener('compositionend', () => { composing = false; if (dirty) schedule(); });
  shell.host.addEventListener('focusout', () => { if (dirty && !composing) schedule(); });

}

window.addEventListener('message', (event: MessageEvent<LabelPage | CommonSaveResult>) => {
  const next = event.data;
  if (next.type === 'commonSaved') {
    const sent = pending;
    if (!sent) return;
    pending = undefined; page = next.page;
    if (next.ok) {
      sent.saved(page, next.name);
      dirty = revision !== sent.revision;
    } else {
      sent.rejected?.();
      destination = undefined;
      showProblem(next.error ?? t('Changes could not be saved.', '変更を保存できませんでした。'));
      if (revision === sent.revision) return;
    }
    if (dirty) { if (destination) save(true); else schedule(); return; }
    showProblem();
    const open = destination; destination = undefined; open?.(); return;
  }
  const first = !page;
  page = next;
  if (first) {
    Object.assign(listState, next.listState);
    section = listState.section ?? (page.environmentVariables.length ? 'environment' : 'network');
    key = listState.key ?? firstKey(section);
  }
  if (!dirty && !pending) render(!first);
});
document.addEventListener('visibilitychange', () => { if (document.hidden) save(true); });
window.addEventListener('beforeunload', () => save(true));
api.postMessage({ type: 'ready' });

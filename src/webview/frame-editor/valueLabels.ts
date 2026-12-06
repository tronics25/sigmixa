import { FRAME_TABLE_STYLES, definitionTableHeading } from './frameTable';
import { categories, definitionShell, COMMON_LAYOUT_STYLES } from './commonList';
import type { AttributeDefined, CommonListState, CommonSection, CommonSaveResult, LabelMessage, LabelPage } from '../../extension/frame-editor/labelProtocol';
import type { DbcAttributeObjectType, DbcAttributeValue } from '../../core/dbc/database';
import { EditorSidePanel } from '../shared/editorSidePanel';
import { showActionMenu } from '../shared/contextMenu';
import { iconButton } from '../shared/iconButton';
import { withNewAttribute, type NewAttribute } from './propertyFields';
import { installOverlayScrollbars } from '../shared/overlayScrollbars';
import { DESIGN_TOKENS } from '../shared/designTokens';
import { BREADCRUMB_STYLES } from '../shared/breadcrumb';
import { t } from '../shared/i18n';
import { networkFields } from './networkFields';
import { commonSheet, sheetTitles } from './commonSheet';
import { valueTableBrowser } from './valueTableBrowser';
import { definitionKey, type AttributeValues } from './attributeDefinitionFields';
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
editor.className = 'property-fields';
/** Node and environment variable properties, on the right as in the Frame editor. Closing it lasts until a row is chosen. */
let panelClosed = false;
const remembered = new Map<CommonSection, string>();
let currentRecords: HTMLElement | undefined;


function firstKey(target: CommonSection): string {
  switch (target) {
    case 'network': return page.attributeDefinitions.length ? definitionKey(page.attributeDefinitions[0]) : '';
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
/** Defines the attribute typed in the "+ Add attribute" row, then sets the value typed with it on that object. */
function defineAttribute(objectType: DbcAttributeObjectType, attribute: NewAttribute): void {
  leave(() => {
    editor.disabled = true;
    pending = { revision, rejected: () => { editor.disabled = false; }, saved: (_page, name) => {
      editor.disabled = false;
      withNewAttribute(objectType, name, attribute.value, () => render(true));
    } };
    api.postMessage({ type: 'defineAttribute', objectType, name: attribute.name, valueType: attribute.valueType, values: attribute.values });
  });
}
function sameNetwork(a: LabelPage['network'], b: LabelPage['network']): boolean {
  const attributes = (n: LabelPage['network']) => JSON.stringify(Object.entries(n.attributes ?? {}).sort(([x], [y]) => x < y ? -1 : x > y ? 1 : 0));
  return (a.version ?? '') === (b.version ?? '') && (a.comment ?? '') === (b.comment ?? '') && attributes(a) === attributes(b);
}
function render(retainScroll = false, focusRow = false, add = false): void {
  const scrollTop = retainScroll ? currentRecords?.scrollTop ?? 0 : 0;
  const shell = definitionShell(page, listState, section, navigate, () => leave(() => api.postMessage({ type: 'openWorkspace' })));
  shell.main.dataset.section = section;
  const kind = section === 'network' ? 'attributes' : section === 'nodes' || section === 'environment' ? section : undefined;
  const heading = definitionTableHeading(section === 'tables' ? 'VALUE TABLES' : section === 'network' ? categories.network : sheetTitles[kind!]);
  const properties = el('div'); properties.className = 'definition-page';
  editor.replaceChildren(properties); editor.disabled = false;
  app.replaceChildren(shell.host);
  let prepare: () => { message: LabelMessage; saved(page: LabelPage): void; rejected?(): void };
  let valid = () => true, editingKey = () => false;
  let problem: () => string | undefined = () => undefined;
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
  const onSelect = (selection: string) => { key = selection; listState.key = selection; };
  const openUse = (frameId: string, signalId?: string) => leave(() => api.postMessage({ type: 'openTableUse', frameId, signalId }));
  if (section === 'tables') {
    shell.main.append(heading);
    const sheet = valueTableBrowser(page, key, heading, listState, changed, onSelect, use => {
      if (use.frameId) leave(() => api.postMessage({type:'openTableUse',frameId:use.frameId!,signalId:use.signalId,groupId:use.groupId}));
      else navigate('independent',use.signalId);
    });
    currentRecords = sheet.records;
    shell.main.append(sheet.records, feedback);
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
    // Nodes and environment variables: the table on the left, the selected row's properties on the right.
    // The DBC page: its overview and network attributes above, the attribute definitions below.
    const network = section === 'network';
    const panel = network ? undefined : el('aside');
    const column = el('div'); column.className = 'common-sheet-column';
    let sidePanel: EditorSidePanel | undefined;
    if (panel) {
      panel.className = 'common-properties'; panel.append(editor);
      shell.main.dataset.layout = 'split';
      shell.main.append(column, panel);
      sidePanel = new EditorSidePanel(panel, t('Properties', 'プロパティ'), t('Close properties', 'プロパティを閉じる'),
        t('Resize properties', 'プロパティの幅を変更'), () => { panelClosed = true; });
      if (panelClosed) sidePanel.close();
    } else shell.main.append(column);
    column.append(heading);
    let networkValues: (() => LabelPage['network']) | undefined;
    let baseline = page.network;
    // The network's attribute values, edited in the VALUE column of the attribute definitions.
    let networkAttributes = page.network.attributes;
    const values: AttributeValues = {
      network: name => networkAttributes?.[name],
      setNetwork(name, value, previousName) {
        const next: Record<string, DbcAttributeValue> = { ...networkAttributes };
        if (previousName !== undefined) delete next[previousName];
        if (value === undefined) delete next[name]; else next[name] = value;
        networkAttributes = Object.keys(next).length ? next : undefined;
        changed();
      },
      count: definition => page.attributeCounts?.[definition],
    };
    if (network) {
      const more = iconButton(button('', () => {
        const r = more.getBoundingClientRect();
        showActionMenu([
          { label: t('New environment variable…', '新しい環境変数…'), icon: 'symbol-variable', run: () => navigate('environment', '') },
          { label: t('New Independent Signal…', '新しい独立シグナル…'), icon: 'pulse', run: () => navigate('independent', '') },
        ], t('More actions', 'その他の操作'), r.left, r.bottom, more, { trigger: more });
      }), 'ellipsis', t('More actions', 'その他の操作'));
      more.setAttribute('aria-haspopup', 'menu');
      heading.append(more);
      const overview = networkFields(properties, page, changed);
      networkValues = () => ({ ...overview(), attributes: networkAttributes });
      column.append(editor, definitionTableHeading(sheetTitles.attributes));
    }
    const sheet = commonSheet(kind!, page, key, network ? undefined : properties,
      t('+ Add ' + (network ? 'attribute definition' : categories[section]), '＋ ' + (network ? '属性定義' : categories[section]) + 'を追加'), {
      changed, openUse,
      onSelect,
      defineAttribute,
      values: network ? values : undefined,
      changeIdentity: (request, trigger) => leave(() => {
        editor.disabled = true;
        pending = { revision, rejected: () => {
          editor.disabled = false;
          // A refused rename shows the saved name again; the reason follows below the table.
          if (request.action === 'rename' && trigger instanceof HTMLInputElement) trigger.value = request.target.name;
          if (trigger.isConnected) trigger.focus({ preventScroll: true });
        }, saved: (_page, name) => {
          key = request.action === 'rename' ? name : firstKey(section);
          listState.key = key;
          render(true, true);
        } };
        api.postMessage(request);
      }),
    });
    currentRecords = network ? shell.main : sheet.records;
    column.append(sheet.records);
    // Choosing a row shows its properties again after the panel was closed.
    const reopen = () => { if (sidePanel && !sidePanel.isOpen) { panelClosed = false; sidePanel.open(); } };
    sheet.records.addEventListener('click', reopen); sheet.records.addEventListener('focusin', reopen);
    column.append(feedback);
    currentRecords.scrollTop = scrollTop;
    sheet.records.querySelector('[aria-selected=true]')?.scrollIntoView({block:'nearest'});
    if (focusRow) sheet.focusSelected();
    if (add) sheet.addRow();
    valid = () => sheet.valid() && !sheet.records.querySelector('.attribute-value :invalid'); editingKey = sheet.editingNewKey; problem = sheet.problem;
    prepare = () => {
      const batch: ReturnType<typeof sheet.prepare> & { rejected?(): void } = sheet.prepare();
      const value = networkValues?.();
      const net = value && !sameNetwork(value, baseline) ? [{ type: 'saveNetwork' as const, before: baseline, value }] : [];
      return {message:{type:'saveCommonRows', edits:[...batch.edits, ...net], selected:sheet.selectedKey()},
        saved: next => { batch.saved(next); if (net.length) baseline = next.network; }, rejected:batch.rejected};
    };
  }
  save = force => {
    clearTimeout(timer);
    if (!dirty || pending || composing || (!force && editingKey())) return;
    if (!valid() || editor.querySelector(':invalid')) {
      destination = undefined;
      showProblem(problem() ?? t('Unsaved edits. Check the highlighted fields.', '未保存の変更があります。入力値を確認してください。')); return;
    }
    const batch = prepare();
    pending = {revision, rejected:batch.rejected, saved(next) { batch.saved(next); shell.update(next); }};
    api.postMessage(batch.message);
  };
  shell.host.addEventListener('compositionstart', () => { composing = true; clearTimeout(timer); });
  shell.host.addEventListener('compositionend', () => { composing = false; if (dirty) schedule(); });
  shell.host.addEventListener('focusout', () => { if (dirty && !composing) schedule(); });
}

window.addEventListener('message', (event: MessageEvent<LabelPage | CommonSaveResult | AttributeDefined>) => {
  const message = event.data;
  const next: LabelPage | CommonSaveResult = message.type === 'attributeDefined'
    ? { type: 'commonSaved', ok: !!message.name, name: message.name ?? '', error: message.error ?? '', page: message.page } : message;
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
    section = listState.section && listState.section in categories ? listState.section : 'network';
    key = listState.key ?? firstKey(section);
  }
  if (!dirty && !pending) render(!first);
});
document.addEventListener('visibilitychange', () => { if (document.hidden) save(true); });
window.addEventListener('beforeunload', () => save(true));
api.postMessage({ type: 'ready' });

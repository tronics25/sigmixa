import { FRAME_TABLE_STYLES, definitionTableHeading } from './frameTable';
import { categories, definitionShell, COMMON_LAYOUT_STYLES } from './commonList';
import type { CommonListState, CommonSection, CommonSaveResult, LabelMessage, LabelPage } from '../../extension/frame-editor/labelProtocol';
import type { DbcAttributeObjectType } from '../../core/dbc/database';
import { EditorSidePanel } from '../shared/editorSidePanel';
import { showActionMenu } from '../shared/contextMenu';
import { iconButton } from '../shared/iconButton';
import { installOverlayScrollbars } from '../shared/overlayScrollbars';
import { DESIGN_TOKENS } from '../shared/designTokens';
import { BREADCRUMB_STYLES } from '../shared/breadcrumb';
import { t } from '../shared/i18n';
import { networkFields } from './networkFields';
import { columnDefinitions, commonSheet, sheetTitles, type SheetKind } from './commonSheet';
import { definitionPanel, type DefinitionPanel } from './definitionPanel';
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
editor.className = 'property-fields';
/** Node and environment variable properties, on the right as in the Frame editor. Closing it lasts until a row is chosen. */
let panelClosed = false;
const remembered = new Map<CommonSection, string>();
let currentRecords: HTMLElement | undefined;
/** The attribute column whose definition the Properties panel shows, or the scope of a new one being typed there. */
let selectedDefinition: { readonly key: string } | { readonly scope: DbcAttributeObjectType } | undefined;
/** Focus to give after the next render. */
let focusAfter: 'definitionName' | undefined;
/** A saved definition changes its column, so the page is drawn again once nothing is waiting to be saved. */
let rerender = false;
/** Search results name an attribute column with this prefix before its key. */
export const DEFINITION_SELECTION = '@';


function firstKey(target: CommonSection): string {
  switch (target) {
    case 'network': return page.nodes[0]?.name ?? '';
    case 'tables': return page.tables[0]?.name ?? '';
    case 'environment': return page.environmentVariables[0]?.name ?? '';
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
  if (!sameCategory) selectedDefinition = undefined;
  if (selection?.startsWith(DEFINITION_SELECTION)) { selectedDefinition = { key: selection.slice(1) }; selection = undefined; }
  section = target;
  key = selection ?? remembered.get(target) ?? firstKey(target);
  render(sameCategory, selection !== undefined, selection === '');
}
/** Where focus is in a definitions table, to give it back after the page is drawn again. */
function focusPath(): (() => void) | undefined {
  const active = document.activeElement as HTMLElement | null;
  const head = active?.closest<HTMLElement>('th[data-definition]');
  if (head) { const key = head.dataset.definition!; return () => document.querySelector<HTMLElement>(`th[data-definition="${CSS.escape(key)}"]`)?.focus(); }
  const cell = active?.closest('td'), records = active?.closest('.common-records');
  if (!cell || !records) return undefined;
  const table = Array.from(document.querySelectorAll('.common-records')).indexOf(records), row = (cell.parentElement as HTMLTableRowElement).sectionRowIndex, column = cell.cellIndex;
  return () => {
    const target = document.querySelectorAll('.common-records')[table]?.querySelector('tbody')?.rows[row]?.cells[column];
    target?.querySelector<HTMLElement>('input,select,textarea,button')?.focus();
  };
}
function render(retainScroll = false, focusRow = false, add = false): void {
  const scrollTop = retainScroll ? currentRecords?.scrollTop ?? 0 : 0;
  const restoreFocus = retainScroll && !focusRow ? focusPath() : undefined;
  const shell = definitionShell(page, listState, section, navigate, () => leave(() => api.postMessage({ type: 'openWorkspace' })));
  shell.main.dataset.section = section;
  const heading = definitionTableHeading(section === 'tables' ? 'VALUE TABLES' : section === 'network' ? categories.network : sheetTitles.environment);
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
    // The DBC page holds the network and its nodes; the environment page its variables. Attributes are their columns,
    // and a column's definition is shown in the Properties panel on the right, as are an environment variable's own fields.
    const network = section === 'network';
    const kinds: SheetKind[] = network ? ['network', 'nodes'] : ['environment'];
    const panel = el('aside'); panel.className = 'common-properties'; panel.append(editor);
    const column = el('div'); column.className = 'common-sheet-column';
    shell.main.dataset.layout = 'split';
    shell.main.append(column, panel);
    const sidePanel = new EditorSidePanel(panel, t('Properties', 'プロパティ'), t('Close properties', 'プロパティを閉じる'),
      t('Resize properties', 'プロパティの幅を変更'), () => { panelClosed = true; });
    if (panelClosed) sidePanel.close();
    const reopen = () => { if (!sidePanel.isOpen) { panelClosed = false; sidePanel.open(); } };
    column.append(heading);
    let overview: (() => Pick<LabelPage['network'], 'version' | 'comment'>) | undefined;
    const overviewBox = el('div'); overviewBox.className = 'network-overview-box';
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
      overview = networkFields(overviewBox, page, () => sheets[0].touch());
      column.append(overviewBox);
    }
    const changeIdentity = (request: Extract<LabelMessage, { type: 'changeIdentity' }>, trigger: HTMLElement) => leave(() => {
      editor.disabled = true;
      pending = { revision, rejected: () => {
        editor.disabled = false;
        // A refused rename shows the saved name again; the reason follows below the table.
        if (request.action === 'rename' && trigger instanceof HTMLInputElement) trigger.value = request.target.name;
        if (trigger.isConnected) trigger.focus({ preventScroll: true });
      }, saved: (_page, name) => {
        if (request.target.kind === 'attribute') selectedDefinition = request.action === 'rename' ? { key: name } : undefined;
        else { key = request.action === 'rename' ? name : firstKey(section); listState.key = key; }
        render(true, request.target.kind !== 'attribute');
      } };
      api.postMessage(request);
    });
    const showDefinition = (next: typeof selectedDefinition, focus?: 'definitionName') => leave(() => {
      selectedDefinition = next; focusAfter = focus; reopen(); render(true);
    });
    const sheets = kinds.map(kind => {
      const sheet = commonSheet(kind, page, key, kind === 'environment' ? properties : undefined,
        kind === 'network' ? undefined : t('+ Add ' + (kind === 'nodes' ? 'node' : 'environment variable'), '＋ ' + (kind === 'nodes' ? 'ノード' : '環境変数') + 'を追加'), {
        changed, onSelect: kind === 'network' ? () => {} : onSelect, changeIdentity, overview,
        selectDefinition: def => showDefinition({ key: definitionKey(def) }),
        newDefinition: scope => showDefinition({ scope }, 'definitionName'),
        renameDefinition: def => showDefinition({ key: definitionKey(def) }, 'definitionName'),
      });
      // The environment page's own heading names its one table.
      if (network) column.append(definitionTableHeading(sheetTitles[kind]));
      column.append(sheet.records);
      return sheet;
    });
    // The definition of the chosen column, or a new one being typed; else the selected variable's fields.
    const shown = selectedDefinition;
    const scope = network ? '' : 'EV_';
    const definitions = network ? [...columnDefinitions(page, ''), ...columnDefinitions(page, 'BU_')] : columnDefinitions(page, 'EV_');
    const original = shown && 'key' in shown ? definitions.find(def => definitionKey(def) === shown.key) : undefined;
    let definition: DefinitionPanel | undefined;
    if (shown && ('scope' in shown || original)) {
      definition = definitionPanel(page.attributeDefinitions, original, original?.objectType ?? ('scope' in shown ? shown.scope : scope), {
        changed,
        rename: (target, replacement, input) => changeIdentity({ type: 'changeIdentity', action: 'rename', replacement,
          target: { kind: 'attribute', name: target.name, scope: target.objectType } }, input),
      });
      properties.replaceChildren(definition.host);
      sheets.forEach(sheet => sheet.highlight(original && definitionKey(original)));
      if (focusAfter === 'definitionName') definition.focusName();
    } else {
      selectedDefinition = undefined;
      if (network) properties.replaceChildren(el('p', t('Choose an attribute column heading to see and edit its definition. "+ Attribute" adds one.',
        '属性の列見出しを選ぶと、その定義を表示・編集できます。「＋ 属性」で追加します。')));
    }
    focusAfter = undefined;
    // Choosing an environment variable shows its fields again in place of a definition.
    if (!network) sheets[0].records.querySelector('tbody')?.addEventListener('focusin', () => {
      if (!definition) return;
      selectedDefinition = undefined; sheets[0].highlight(undefined); sheets[0].showActiveDetail(); reopen();
    });
    currentRecords = column;
    column.append(feedback);
    const shownProblem = showProblem;
    showProblem = error => { shownProblem(error); if (error && definition?.host.isConnected) definition.showError(error); };
    currentRecords.scrollTop = scrollTop;
    const main = sheets[sheets.length - 1];
    if (focusRow) main.focusSelected();
    if (add) main.addRow();
    const definitionEdits = () => definition?.edits() ?? [];
    valid = () => sheets.every(sheet => sheet.valid()) && (!definitionEdits().length || definition!.valid());
    editingKey = () => sheets.some(sheet => sheet.editingNewKey()) || !!definition?.editing();
    problem = () => (definitionEdits().length ? definition!.problem() : undefined) ?? sheets.map(sheet => sheet.problem()).find(Boolean);
    prepare = () => {
      const defined = definitionEdits(), at = definition?.revision();
      const batches = sheets.map(sheet => sheet.prepare());
      return {message:{type:'saveCommonRows', edits:[...defined, ...batches.flatMap(batch => batch.edits)], selected:main.selectedKey()},
        saved: next => {
          batches.forEach(batch => batch.saved(next));
          const edit = defined[0];
          if (edit?.type === 'saveDefinition') { definition!.saved(at!); selectedDefinition = { key: definitionKey(edit.value) }; rerender = true; }
        }};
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
    const open = destination; destination = undefined;
    if (rerender) { rerender = false; if (!open) render(true); }
    open?.(); return;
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

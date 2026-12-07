import type { CommonListState, CommonSection, LabelPage } from '../../extension/frame-editor/labelProtocol';
import { definitionPageTitle } from '../shared/breadcrumb';
import { setGlyph } from '../shared/glyph';
import { t } from '../shared/i18n';
import { definitionKey, scopeNames } from './attributeDefinitionFields';
import type { DbcAttributeObjectType } from '../../core/dbc/database';
import { button, el } from './valueLabelGrid';

export const categories: Record<CommonSection, string> = {
  network: t('Whole DBC', 'DBC 全体'), tables: t('Value tables', '値テーブル'),
  environment: t('Environment variables', '環境変数'), independent: t('Independent Signals', '独立シグナル'),
};
const icons: Record<CommonSection, string> = { network: 'globe', tables: 'symbol-enum',
  environment: 'symbol-variable', independent: 'pulse' };
/** Rarely used in log analysis: listed only when the DBC has some, or while one is being added. */
const optional: readonly CommonSection[] = ['environment', 'independent'];
type Entry = { name: string; key: string };
function entries(page: LabelPage): Record<CommonSection, Entry[]> {
  const named = (item: {name: string}) => ({ name: item.name, key: item.name });
  // An attribute is found as its column: the key names it after DEFINITION_SELECTION ('@').
  const columns = (...scopes: DbcAttributeObjectType[]) => page.attributeDefinitions.filter(item => scopes.includes(item.objectType))
    .map(item => ({ key: '@' + definitionKey(item), name: item.name + ' · ' + t(`${scopeNames[item.objectType]} attribute`, `${scopeNames[item.objectType]}の属性`) }));
  return {
    network: [...page.nodes.map(named), ...columns('', 'BU_')],
    tables: page.tables.map(named), environment: [...page.environmentVariables.map(named), ...columns('EV_')],
    independent: page.independentSignals.map(item => ({ key: item.id, name: item.name })),
  };
}

export function definitionShell(page: LabelPage, state: CommonListState, section: CommonSection,
  open: (target: CommonSection, key?: string) => void, openWorkspace: () => void) {
  const host = el('div'); host.className = 'common-shell';
  const title = t('Common Definitions', '共通定義');
  const head = el('header');
  head.append(definitionPageTitle([...(page.workspaceName ? [{ label: page.workspaceName, open: openWorkspace }] : []), { label: title }]));
  const search = el('input'); search.type = 'search'; search.value = state.query ?? '';
  search.placeholder = t('Filter definitions', '定義を絞り込み'); search.setAttribute('aria-label', search.placeholder);
  const matches = el('div'); matches.className = 'common-matches'; matches.hidden = true;
  const searchBox = el('div'); searchBox.className = 'common-search'; searchBox.append(search, matches); head.append(searchBox);
  const body = el('div'); body.className = 'common-layout';
  const nav = el('nav'); nav.className = 'definition-picker'; nav.setAttribute('aria-label', t('Categories', 'カテゴリ'));
  const main = el('section'); main.className = 'common-main'; body.append(nav, main); host.append(head, body);
  const counts = new Map<CommonSection, HTMLElement>();
  const items = new Map<CommonSection, HTMLButtonElement>();
  let index: ReturnType<typeof entries>;
  for (const id of Object.keys(categories) as CommonSection[]) {
    const item = button('', () => { state.query = ''; open(id); });
    item.setAttribute('aria-pressed', String(section === id)); item.setAttribute('aria-label', categories[id]);
    const glyph = el('span'); setGlyph(glyph, icons[id]); glyph.setAttribute('aria-hidden', 'true');
    const count = el('small'); counts.set(id, count); items.set(id, item);
    item.append(glyph, el('span', categories[id]), count); nav.append(item);
  }
  function searchResults(): void {
    const query = search.value.trim().toLocaleLowerCase();
    state.query = search.value;
    matches.replaceChildren(); matches.hidden = !query;
    if (!query) return;
    for (const id of counts.keys()) {
      const items = index[id].filter(entry => (categories[id] + ' ' + entry.name).toLocaleLowerCase().includes(query));
      if (!items.length) continue;
      matches.append(el('strong', categories[id]));
      for (const entry of items) matches.append(button(entry.name, () => { matches.hidden = true; open(id, entry.key); }));
    }
    if (!matches.childElementCount) matches.append(el('p', t('No matching definitions', '一致する定義はありません')));
  }
  search.oninput = searchResults; search.onfocus = searchResults;
  searchBox.onkeydown = event => {
    if (event.isComposing) return;
    if (event.key === 'Escape') { search.focus(); matches.hidden = true; }
    if (event.target === search && ['ArrowDown', 'Enter'].includes(event.key) && !matches.hidden) {
      const first = matches.querySelector('button');
      if (first) { event.preventDefault(); if (event.key === 'Enter') first.click(); else first.focus(); }
    }
  };
  searchBox.addEventListener('focusout', event => { if (!searchBox.contains(event.relatedTarget as Node | null)) matches.hidden = true; });
  function update(next: LabelPage): void {
    index = entries(next);
    // The DBC page is always one page: no count.
    counts.forEach((count, id) => { count.textContent = id === 'network' ? '' : String(index[id].length); });
    for (const id of optional) items.get(id)!.hidden = !index[id].length && section !== id;
    if (!matches.hidden) searchResults();
  }
  update(page);
  return { host, main, update, lock(value: boolean) {
    head.querySelectorAll('button,input').forEach(control => { (control as HTMLButtonElement).disabled = value; });
    nav.querySelectorAll('button').forEach(control => { control.disabled = value; });
  } };
}


export const COMMON_LAYOUT_STYLES = `
body:has(.common-shell){margin:0;padding:0;overflow:hidden;font-size:var(--sm-font-body)}

.common-shell{--common-search-width:15em;container-type:inline-size;height:100dvh;display:grid;grid-template-rows:auto minmax(0,1fr);min-width:0}
.common-shell>header{display:flex;align-items:center;justify-content:space-between;gap:var(--sm-space-md);padding:var(--sm-space-md) var(--sm-space-lg);border-bottom:1px solid var(--vscode-panel-border)}
.common-shell>header h1{overflow-wrap:anywhere}.common-search{position:relative;min-width:0;flex:0 1 var(--common-search-width)}.common-search input{width:100%;box-sizing:border-box}
.common-matches{position:absolute;right:0;top:100%;min-width:min(18em,90vw);max-height:48vh;overflow:auto;padding:var(--sm-space-sm);border:1px solid var(--vscode-panel-border);background:var(--vscode-editor-background);z-index:20}
.common-matches strong,.common-matches button{display:block;width:100%;text-align:start}
.common-layout{display:grid;grid-template-rows:minmax(0,1fr);grid-template-columns:clamp(6rem,21%,13rem) minmax(0,1fr);min-height:0}
.common-layout nav{overflow:auto;padding:var(--sm-space-sm) var(--sm-space-xs);background:var(--vscode-sideBar-background);border-right:1px solid var(--vscode-panel-border)}
.definition-picker button{display:flex;align-items:center;gap:var(--sm-space-sm);width:100%;min-height:var(--sm-control-height);padding:var(--sm-space-sm);text-align:start;border:0;border-left:2px solid transparent;background:transparent;overflow-wrap:anywhere}
.definition-picker button[hidden]{display:none}.definition-picker small{margin-left:auto}.definition-picker [aria-pressed=true]{background:var(--vscode-list-activeSelectionBackground);color:var(--vscode-list-activeSelectionForeground);border-color:var(--vscode-focusBorder)}
.common-main{display:flex;flex-direction:column;overflow:hidden;min-height:0;min-width:0;padding:var(--sm-space-md) var(--sm-space-lg);gap:var(--sm-space-sm)}
.common-main[data-layout=split]{flex-direction:row;padding:0;gap:0}
.common-sheet-column{display:flex;flex-direction:column;flex:1;min-width:0;min-height:0;gap:var(--sm-space-sm);padding:var(--sm-space-md) var(--sm-space-lg)}
.common-records{flex:0 1 auto;overflow:auto;min-height:3rem}.common-records>.definition-subtable{width:100%}
.common-properties{display:flex;flex-direction:column;min-height:0}.common-properties>fieldset{flex:1;overflow:auto;padding:0 var(--sm-space-md) var(--sm-space-md);margin:0;min-width:0}
.common-properties .definition-page>div>h2:first-child{margin-top:var(--sm-space-md)}
.common-properties .section-heading{margin:var(--sm-space-lg) 0 var(--sm-space-sm)}
.definition-link{display:inline;padding:0;margin:0;border:0;background:none;font:inherit;color:var(--vscode-textLink-foreground);cursor:pointer;text-align:start}
.definition-link:hover{text-decoration:underline;color:var(--vscode-textLink-activeForeground);background:none}
/* Names, comments and choices in the UI font; only number columns (table-number) keep the editor's monospace font. */
.common-main .definition-subtable td.table-name :is(input,textarea,select,button){font-family:var(--vscode-font-family)}
.common-records td textarea.value-text{width:100%;min-width:16em}
/* The DBC page holds two tables: its column scrolls as a whole, each table only sideways. */
.common-main[data-section=network] .common-sheet-column{overflow:auto}
.common-main[data-section=network] .common-records{overflow:auto hidden;flex:none}
.network-overview{max-width:60em}
.network-overview h3{margin:0 0 var(--sm-space-sm);font-size:var(--sm-font-body);font-weight:var(--sm-weight-semibold)}
.network-identity{display:grid;grid-template-columns:minmax(5em,12em) minmax(0,1fr);gap:var(--sm-space-md)}
.network-identity textarea{resize:vertical}
.network-overview label{margin:0 0 var(--sm-space-sm)}
.common-records td .attribute-value{white-space:nowrap}
.common-records th.attribute-column{cursor:pointer;white-space:nowrap}
.common-records th.attribute-column:hover{background:var(--vscode-list-hoverBackground)}
.common-records th.selected-column{background:var(--vscode-list-activeSelectionBackground,var(--table-selected,#cce4f7));color:var(--vscode-list-activeSelectionForeground,inherit)}
.common-records th.attribute-column:focus-visible{outline:1px solid var(--vscode-focusBorder);outline-offset:-1px}
.common-records th .add-column{border:0;background:transparent;color:var(--vscode-textLink-foreground);font:inherit;font-weight:var(--sm-weight-semibold);padding:0;cursor:pointer;white-space:nowrap}
.common-records th .add-column:hover{color:var(--vscode-textLink-activeForeground);text-decoration:underline;background:transparent}
.network-overview-box{flex:none;margin-bottom:var(--sm-space-md)}
.definition-form{display:flex;flex-direction:column;gap:var(--sm-space-sm);padding-top:var(--sm-space-md)}
.definition-form h2{margin:0;overflow-wrap:anywhere}
.definition-form .definition-scope{margin:0 0 var(--sm-space-sm);color:var(--vscode-descriptionForeground)}
.definition-form [hidden]{display:none}
.definition-form .field>span{display:block;margin-bottom:var(--sm-space-2xs)}
.definition-form :is(input,select,textarea){width:100%}
.definition-form [data-problem],.definition-form :has(>[data-problem]){outline:1px solid var(--vscode-inputValidation-errorBorder,var(--vscode-errorForeground,#e51400));background:var(--vscode-inputValidation-errorBackground,rgba(229,20,0,.1))}
.definition-form .definition-status{margin:0;color:var(--vscode-errorForeground,#e51400);white-space:normal}
.definition-form .definition-status:empty{display:none}
.common-records td:has([data-problem]){background:var(--vscode-inputValidation-errorBackground,rgba(229,20,0,.1));box-shadow:inset 0 0 0 1px var(--vscode-inputValidation-errorBorder,var(--vscode-errorForeground,#e51400))}
.common-records td .attribute-value :is(input,select){min-width:8em}
.common-main>#app{flex:1;min-height:0;overflow:clip}
.common-main #content{padding:0;min-height:0;overflow:auto}
.common-main #signal-details{position:static;height:100%}
.common-main[data-section=tables]{container:value-table-area / inline-size}
.common-main[data-section=tables]>header h2{margin-inline-end:0}
.common-main[data-section=tables]>header input{min-width:8em;flex:0 1 var(--common-search-width)}
.value-tables{flex:1;min-height:0;min-width:0;overflow:auto}
.value-table-index td{vertical-align:top}
.value-table-index td:nth-child(2){min-width:0}
:is(.value-table-index,.common-records,.definition-form) .value-preview{display:block;text-align:start;width:100%;height:var(--sm-control-height-compact);padding:0 var(--sm-space-xs);border:0;background:transparent;white-space:nowrap;text-overflow:ellipsis;overflow:hidden;cursor:text}
:is(.value-table-index,.common-records,.definition-form) .value-pair{margin-inline-end:var(--sm-space-md)}
:is(.value-table-index,.common-records,.definition-form) .value-preview small,.value-table-index small,.value-ref-count:disabled{color:var(--vscode-descriptionForeground)}
.definition-form textarea.value-text:not([hidden]),:is(.value-table-index,.common-records) td textarea.value-text:not([hidden]){white-space:pre-wrap;overflow-wrap:anywhere;max-height:calc(9 * var(--sm-control-height-compact));scrollbar-width:thin}
.value-table-index .name-match,.value-table-index mark{background:var(--vscode-editor-findMatchHighlightBackground,var(--table-selected));color:inherit}
.value-table-index .value-ref-count{border:0;background:transparent;color:inherit;font:inherit;padding:0 var(--sm-space-xs)}
.value-table-index .actions button{opacity:0}.value-table-index tr:is(:hover,:focus-within) .actions button{opacity:1}
:is(.value-table-index,.common-records) [role=status]{white-space:normal;color:var(--vscode-errorForeground)}
.common-records .value-text[hidden],.common-records .value-preview[hidden],.common-records td>div>[hidden]{display:none}
.value-table-index [hidden]{display:none!important}
.value-table-empty{text-align:center;padding:var(--sm-space-md)}
.definition-picker button>span{min-width:0}
@container value-table-area (max-width:640px){
.value-table-index :is(col,td,th):nth-child(3){display:none}
.value-table-index{--min-column-2:0px}
}
@media(max-width:600px){.common-layout nav .codicon,.common-records .secondary-column{display:none}.common-main{padding:var(--sm-space-xs)}.common-layout nav button{padding-inline:var(--sm-space-2xs)}}
`;

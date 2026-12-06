import type { CommonListState, CommonSection, LabelPage } from '../../extension/frame-editor/labelProtocol';
import { definitionPageTitle } from '../shared/breadcrumb';
import { setGlyph } from '../shared/glyph';
import { t } from '../shared/i18n';
import { definitionKey, scopeNames } from './attributeDefinitionFields';
import { button, el } from './valueLabelGrid';

export const categories = {
  network: t('Network', 'ネットワーク'), nodes: t('Nodes', 'ノード'), tables: t('Value tables', '値テーブル'),
  environment: t('Environment variables', '環境変数'), attributes: t('Attribute definitions', '属性定義'),
  independent: t('Independent Signals', '独立シグナル'),
};
const icons: Record<CommonSection, string> = { network: 'globe', nodes: 'circuit-board', tables: 'symbol-enum',
  environment: 'symbol-variable', attributes: 'settings-gear', independent: 'pulse' };
type Entry = { name: string; key: string };
function entries(page: LabelPage): Record<CommonSection, Entry[]> {
  const named = (item: {name: string}) => ({ name: item.name, key: item.name });
  return {
    network: [{ name: t('Network settings', 'ネットワーク設定'), key: 'network' }],
    nodes: page.nodes.map(named), tables: page.tables.map(named), environment: page.environmentVariables.map(named),
    attributes: page.attributeDefinitions.map(item => ({ key: definitionKey(item), name: item.name + ' · ' + scopeNames[item.objectType] })),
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
  let index: ReturnType<typeof entries>;
  for (const id of Object.keys(categories) as CommonSection[]) {
    const item = button('', () => { state.query = ''; open(id); });
    item.setAttribute('aria-pressed', String(section === id)); item.setAttribute('aria-label', categories[id]);
    const glyph = el('span'); setGlyph(glyph, icons[id]); glyph.setAttribute('aria-hidden', 'true');
    const count = el('small'); counts.set(id, count);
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
    counts.forEach((count, id) => { count.textContent = String(index[id].length); });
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
.definition-picker small{margin-left:auto}.definition-picker [aria-pressed=true]{background:var(--vscode-list-activeSelectionBackground);color:var(--vscode-list-activeSelectionForeground);border-color:var(--vscode-focusBorder)}
.common-main{display:flex;flex-direction:column;overflow:hidden;min-height:0;min-width:0;padding:var(--sm-space-md) var(--sm-space-lg);gap:var(--sm-space-sm)}
.common-record-detail{display:flex;flex-direction:column;flex:1;width:max-content;max-width:100%;min-height:0;min-width:0;gap:var(--sm-space-sm)}
.common-records{max-width:100%;flex:0 1 auto;max-height:50%;overflow:auto;min-height:3rem}.common-records>.definition-subtable{width:var(--fitted-table-width,auto)}.common-detail .definition-columns>*{min-width:0;overflow:auto}
.common-detail{flex:1;min-height:0;min-width:0;overflow:auto}.common-detail>fieldset{padding:var(--sm-space-md);min-width:0;margin:0}.common-detail h3{margin:0 0 var(--sm-space-md)}
.common-record-detail>.common-detail{contain:inline-size}
.common-detail-heading{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:var(--sm-space-sm);margin-bottom:var(--sm-space-sm)}
.common-detail-heading>div:first-child{display:flex;align-items:baseline;flex-wrap:wrap;min-width:0;column-gap:var(--sm-space-sm)}
.common-detail-heading h3{margin:0;min-width:0;overflow-wrap:anywhere}
.common-detail-heading small{color:var(--vscode-descriptionForeground)}
.common-detail-heading>.property-row[hidden]{display:none}
.common-range{display:grid;grid-template-columns:1fr 1fr;min-width:5em;gap:2px;color:var(--vscode-descriptionForeground);font-size:var(--sm-font-caption)}.common-range .common-track{position:relative;grid-column:span 2;height:4px;margin:5px 2px;background:var(--vscode-input-border,var(--vscode-panel-border));border-radius:var(--sm-radius-control)}
.common-track::after{content:'';position:absolute;left:var(--position);top:50%;transform:translate(-50%,-50%);height:11px;width:4px;background:var(--vscode-focusBorder);border-radius:2px}.common-track meter{position:absolute;inset:0;width:100%;opacity:0}
.common-main:has(.common-detail .enum-options[hidden]):has(.common-detail [role=status]:empty) .common-records{max-height:none}
.common-detail:has(.enum-options[hidden]):has([role=status]:empty){flex:0 0 auto}
.common-detail:has(.enum-options[hidden]):has([role=status]:empty):not(:has(.common-detail-heading>.property-row:not([hidden]))){display:none}
.common-enum{display:block;max-width:16em;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}.variable-preview{margin:var(--sm-space-sm) 0}.variable-preview strong{font-size:var(--sm-font-heading)}
.common-range span:last-child{text-align:end}
.common-main>#app{flex:1;min-height:0;overflow:clip}
.common-main #content{padding:0;min-height:0;overflow:auto}
.common-main #signal-details{position:static;height:100%}
.common-main[data-section=tables]{container:value-table-area / inline-size}
.common-main[data-section=tables]>header h2{margin-inline-end:0}
.common-main[data-section=tables]>header input{min-width:8em;flex:0 1 var(--common-search-width)}
.value-tables{flex:1;min-height:0;min-width:0;overflow:auto}
.value-table-index td{vertical-align:top}
.value-table-index td:nth-child(2){min-width:0}
.value-table-index .value-preview{display:block;text-align:start;width:100%;height:var(--sm-control-height-compact);padding:0 var(--sm-space-xs);border:0;background:transparent;white-space:nowrap;text-overflow:ellipsis;overflow:hidden;cursor:text}
.value-table-index .value-pair{margin-inline-end:var(--sm-space-md)}
.value-table-index small,.value-ref-count:disabled{color:var(--vscode-descriptionForeground)}
.value-table-index td textarea.value-text:not([hidden]){white-space:pre-wrap;overflow-wrap:anywhere;max-height:calc(9 * var(--sm-control-height-compact));scrollbar-width:thin}
.value-table-index .name-match,.value-table-index mark{background:var(--vscode-editor-findMatchHighlightBackground,var(--table-selected));color:inherit}
.value-table-index .value-ref-count{border:0;background:transparent;color:inherit;font:inherit;padding:0 var(--sm-space-xs)}
.value-table-index .actions button{opacity:0}.value-table-index tr:is(:hover,:focus-within) .actions button{opacity:1}
.value-table-index [role=status]{white-space:normal;color:var(--vscode-errorForeground)}
.value-table-index [hidden]{display:none!important}
.value-table-empty{text-align:center;padding:var(--sm-space-md)}
.definition-picker button>span{min-width:0}
@container value-table-area (max-width:640px){
.value-table-index :is(col,td,th):nth-child(3){display:none}
.value-table-index{--min-column-2:0px}
}
@media(max-width:600px){.common-layout nav .codicon,.common-records .secondary-column{display:none}.common-main{padding:var(--sm-space-xs)}.common-layout nav button{padding-inline:var(--sm-space-2xs)}}
`;

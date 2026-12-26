import type { CommonListState, CommonSection, LabelPage } from '../../extension/frame-editor/labelProtocol';
import { definitionPageTitle, type Crumb } from '../shared/breadcrumb';
import { t } from '../shared/i18n';
import { el } from './valueLabelGrid';

/**
 * The frame of a Common Definitions page: the title as breadcrumbs (workspace › Common Definitions › …) above the page.
 * Common Definitions is one page; independent Signals, opened from a value table's Signals, are a step below it.
 */
export function definitionShell(page: LabelPage, _state: CommonListState, section: CommonSection,
  open: (target: CommonSection, key?: string) => void, openWorkspace: () => void) {
  const host = el('div'); host.className = 'common-shell';
  const head = el('header');
  const title = t('Common Definitions', '共通定義');
  const crumbs = (next: LabelPage): Crumb[] => [
    ...(next.workspaceName ? [{ label: next.workspaceName, open: openWorkspace }] : []),
    ...(section === 'independent' ? [{ label: title, open: () => open('network') }, { label: t('Independent Signals', '独立シグナル') }] : [{ label: title }]),
  ];
  // The title row: breadcrumbs, then tags the page puts beside them.
  const row = el('div'); row.className = 'common-title-row';
  const tags = el('span'); tags.className = 'common-tags';
  row.append(definitionPageTitle(crumbs(page)), tags);
  head.append(row);
  const main = el('section'); main.className = 'common-main';
  host.append(head, main);
  return { host, main, tags, update(next: LabelPage): void { row.firstElementChild!.replaceWith(definitionPageTitle(crumbs(next))); }, lock(value: boolean) {
    head.querySelectorAll('button').forEach(control => { control.disabled = value; });
  } };
}

/**
 * The note a table shows while it has no rows, worded like the frame editor's: it sits where the rows would be,
 * above the add button, and goes away with the first row.
 */
export function emptyNote(table: HTMLTableElement, body: HTMLTableSectionElement, columns: number, text: string): void {
  const section = document.createElement('tbody'); section.className = 'common-empty';
  const cell = section.insertRow().insertCell(); cell.colSpan = columns;
  const note = el('p', text); note.className = 'muted'; cell.append(note);
  body.after(section);
  const update = () => { section.hidden = body.rows.length > 0; };
  new MutationObserver(update).observe(body, { childList: true }); update();
}

export const COMMON_LAYOUT_STYLES = `
body:has(.common-shell){margin:0;padding:0;overflow:hidden;font-size:var(--sm-font-body)}
.common-shell{container-type:inline-size;height:100dvh;display:grid;grid-template-rows:auto minmax(0,1fr);min-width:0}
.common-shell>header{padding:var(--sm-space-lg) var(--sm-space-lg) 0}
.common-shell>header h1{margin:0;overflow-wrap:anywhere}
.common-main{display:flex;flex-direction:column;overflow:auto;min-height:0;min-width:0;padding:var(--sm-space-md) var(--sm-space-lg) var(--sm-space-lg);gap:var(--sm-space-sm)}
.common-main>#app{flex:1;min-height:0;overflow:clip}
.common-main #content{padding:0;min-height:0;overflow:auto}
.common-main #signal-details{position:static;height:100%}
.common-main .definition-subtable td.table-name :is(input,textarea,select,button){font-family:var(--vscode-font-family)}
/* Common Definitions: a column of cards as wide as the editor. Columns have fixed widths, so typing never moves them. */
.common-page{--common-border:var(--vscode-panel-border,rgba(128,128,128,.35));--common-card:var(--vscode-sideBar-background,var(--vscode-editor-background))}
.common-page>header{padding:18px 22px 0}
.common-title-row{display:flex;align-items:center;flex-wrap:wrap;gap:8px}
.common-title-row>h1{margin:0}
.common-tags{display:inline-flex;flex-wrap:wrap;gap:6px}
.common-tags:empty{display:none}
.common-tag{display:inline-flex;align-items:center;padding:1px 8px;border-radius:var(--sm-radius-legacy-9);background:var(--vscode-badge-background,rgba(128,128,128,.2));color:var(--vscode-badge-foreground,inherit);font-size:var(--sm-font-caption);white-space:nowrap}
.common-page>header>.common-title-row{padding-bottom:10px;border-bottom:1px solid var(--common-border)}
.common-page>.common-main{padding:16px 22px 40px}
.common-container{width:100%;display:flex;flex-direction:column;gap:16px}
.common-card{display:flex;flex-direction:column;gap:12px;min-width:0;padding:14px 16px;background:var(--common-card);border:1px solid var(--common-border);border-radius:var(--sm-radius-card)}
.definition-page .common-card>.section-heading{margin:0;min-height:0}
.common-card .definition-table-scroll{flex:none;overflow:auto hidden;border:1px solid var(--common-border);border-radius:4px;background:var(--vscode-editor-background)}
/* Rows, cells and controls are the shared table's own; only the column widths below are this page's. */
.common-card .definition-subtable{width:100%!important;min-width:0!important}
.common-card .definition-subtable td textarea{resize:none}
/* Too many columns for a narrow editor: this table scrolls sideways instead of squeezing them. */
.common-card .network-table.definition-subtable{min-width:900px!important}
/* Wider than a narrow page: its add button stays in view while the table scrolls sideways. */
.network-table button.add-row-button{position:sticky;left:var(--sm-space-md);width:min(100%,calc(100vw - 110px))}
.network-table>colgroup>col:nth-child(1){width:180px!important}
.network-table>colgroup>col:nth-child(2){width:80px!important}
.network-table>colgroup>col:nth-child(3),.network-table>colgroup>col:nth-child(4){width:122px!important}
.network-table>colgroup>col:nth-child(5){width:134px!important}
.network-table>colgroup>col:nth-child(6){width:auto!important}
.network-table>colgroup>col:nth-child(7){width:76px!important}
.network-table>tbody>tr>td:nth-child(7),.network-table>thead>tr>th:nth-child(7){text-align:center}
.network-table>colgroup>col:nth-child(8){width:40px!important}
.node-table>colgroup>col:nth-child(1){width:180px!important}
.node-table[data-source-address]>colgroup>col:nth-child(2){width:130px!important}
.node-table>colgroup>col:nth-last-child(3){width:auto!important}
.node-table>colgroup>col:nth-last-child(2){width:76px!important}
.node-table>tbody>tr>td:nth-last-child(2),.node-table>thead>tr>th:nth-last-child(2){text-align:center}
.node-table>colgroup>col:last-child{width:40px!important}
.value-table-index>colgroup>col:nth-child(1){width:170px!important}
.value-table-index>colgroup>col:nth-child(2){width:auto!important}
.value-table-index>colgroup>col:nth-child(3){width:76px!important}
.value-table-index>colgroup>col:nth-child(4){width:40px!important}
.value-table-index>tbody>tr>td:nth-child(3),.value-table-index>thead>tr>th:nth-child(3){text-align:center}
.value-table-index .value-preview{display:flex!important;flex-wrap:wrap;gap:4px;align-items:center;width:100%;min-height:24px;height:auto!important;padding:2px 6px!important;border:1px solid transparent!important;border-radius:3px;background:transparent;white-space:normal!important;cursor:text}
.value-table-index .value-preview:hover{border-color:var(--common-border)!important;background:var(--vscode-input-background)}
.value-table-index .value-pair{font-size:var(--sm-font-caption);padding:1px 6px;border-radius:3px;background:var(--common-card);border:1px solid var(--common-border);white-space:nowrap;margin:0!important}
.common-card .value-table-index .value-pair>small{color:var(--vscode-textLink-foreground,#3794ff)!important;font-weight:var(--sm-weight-semibold);font-size:inherit}
.value-table-index .value-pair>small::after{content:":"}
:is(.value-table-index,.common-records) [role=status]{white-space:normal;color:var(--vscode-errorForeground)}
.value-table-index [hidden]{display:none!important}
.common-card .definition-subtable>tbody.common-empty>tr{height:auto}
.common-card tbody.common-empty td{padding:0}
.common-card tbody.common-empty p{margin:0;padding:8px;color:var(--vscode-descriptionForeground);font-size:var(--sm-font-small)}
.common-card tbody.common-empty[hidden]{display:none}
.common-feedback{position:sticky;bottom:0;padding:var(--sm-space-sm) 0;background:var(--vscode-editor-background);display:flex;align-items:center;gap:var(--sm-space-md);color:var(--vscode-errorForeground)}
.common-feedback[hidden]{display:none}
`;

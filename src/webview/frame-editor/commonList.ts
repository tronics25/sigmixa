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
  head.append(definitionPageTitle(crumbs(page)));
  const main = el('section'); main.className = 'common-main';
  host.append(head, main);
  return { host, main, update(next: LabelPage): void { head.replaceChildren(definitionPageTitle(crumbs(next))); }, lock(value: boolean) {
    head.querySelectorAll('button').forEach(control => { control.disabled = value; });
  } };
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
.common-card{flex:none;min-width:0;border:1px solid var(--vscode-panel-border,rgba(128,128,128,.35));border-radius:var(--sm-radius-card);padding:0 var(--sm-space-lg) var(--sm-space-md)}
.definition-page .common-card>.section-heading{margin:var(--sm-space-sm) 0}
.common-main.definition-page{gap:var(--sm-space-md)}
.network-fields{align-items:flex-start}
.network-fields>.field{flex:0 0 auto}
.network-fields>.network-comment{flex:1 1 20em;min-width:12em}
.network-fields textarea{width:100%;resize:vertical}
.common-records{flex:none;overflow:auto hidden}
.common-records>.definition-subtable{width:100%}
.common-main .definition-subtable td.table-name :is(input,textarea,select,button){font-family:var(--vscode-font-family)}
.common-records td textarea{width:100%}
.common-records td.table-number input{min-width:6ch}
.value-tables{flex:none;min-width:0;overflow:auto hidden}
.value-table-index td{vertical-align:top}
.value-table-index td:nth-child(2){min-width:0}
.value-table-index .value-preview{display:block;text-align:start;width:100%;height:var(--sm-control-height-compact);padding:0 var(--sm-space-xs);border:0;background:transparent;white-space:nowrap;text-overflow:ellipsis;overflow:hidden;cursor:text}
.value-table-index .value-pair{margin-inline-end:var(--sm-space-md)}
.value-table-index .value-preview small,.value-ref-count:disabled{color:var(--vscode-descriptionForeground)}
.value-table-index td textarea.value-text:not([hidden]){white-space:pre-wrap;overflow-wrap:anywhere;max-height:calc(9 * var(--sm-control-height-compact));scrollbar-width:thin}
.value-table-index .value-ref-count{border:0;background:transparent;color:inherit;font:inherit;padding:0 var(--sm-space-xs)}
.value-table-index .value-expand{border:0;background:transparent;color:inherit;padding:0 var(--sm-space-xs);cursor:pointer}
.value-table-index .actions button:not(.value-expand){opacity:0}.value-table-index tr:is(:hover,:focus-within) .actions button{opacity:1}
.value-table-index td.value-entries{padding:0 0 var(--sm-space-sm) var(--sm-space-xl)}
.value-table-index td.value-entries .frame-editable-table{max-width:32em}
:is(.value-table-index,.common-records) [role=status]{white-space:normal;color:var(--vscode-errorForeground)}
.value-table-index [hidden]{display:none!important}
.common-feedback{position:sticky;bottom:0;padding:var(--sm-space-sm) 0;background:var(--vscode-editor-background);display:flex;align-items:center;gap:var(--sm-space-md);color:var(--vscode-errorForeground)}
.common-feedback[hidden]{display:none}
`;

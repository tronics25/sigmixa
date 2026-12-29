/**
 * Rows as VS Code's tree draws them: 22 px high, the icon at 18 px and the name at 40 px. The chips stand to the
 * right of the name where both fit whole, and else on a line below: each row wraps by itself, so nothing is measured.
 */
export const FRAME_LIST_STYLES = `
html,body{height:100%}
body{padding:0;overflow:hidden;background:var(--vscode-sideBar-background,var(--vscode-editor-background));color:var(--vscode-sideBar-foreground,var(--vscode-foreground));font-size:var(--vscode-font-size,13px)}
#app{display:flex;flex-direction:column;height:100%}
[hidden]{display:none!important}
.visualize-context-menu{box-sizing:border-box;min-width:min(220px,calc(100vw - 8px))}
input.frame-search{flex:none;margin:var(--sm-space-2xs) 8px 0 18px}
.frame-search::-webkit-search-cancel-button{cursor:pointer}
.filter-toggle{flex:none;display:flex;justify-content:flex-end;padding:var(--sm-space-2xs) 8px;--sm-icon-button-size:18px}
.filter-toggle>button{width:22px;max-width:22px}
.filter-toggle>button[aria-expanded=true]{background:var(--vscode-toolbar-activeBackground,var(--vscode-toolbar-hoverBackground,color-mix(in srgb,currentColor 16%,transparent)))}
.filters{flex:0 1 auto;max-height:45vh;overflow:auto;padding:0 8px var(--sm-space-md) 18px;border-bottom:1px solid var(--vscode-panel-border)}
.filter-group+.filter-group{margin-top:var(--sm-space-md)}
.filter-title{margin-bottom:var(--sm-space-xs);font-size:var(--sm-font-caption);color:var(--vscode-descriptionForeground)}
.filter-group>.frame-tags{padding:1px;gap:var(--sm-space-sm)}
.filter-chip{cursor:pointer}
.filter-chip[aria-pressed=false]{background:transparent;color:var(--vscode-descriptionForeground);border-color:color-mix(in srgb,var(--vscode-foreground) 35%,transparent)}
.filter-chip[aria-pressed=false]:hover{color:var(--vscode-foreground);border-color:var(--vscode-foreground)}
.filter-chip[aria-pressed=true]{box-shadow:0 0 0 1px var(--vscode-textLink-foreground,#4daafc)}
.filter-chip:focus-visible{outline:1px solid var(--vscode-focusBorder);outline-offset:2px}
.kind-item{display:inline-flex;align-items:center;gap:var(--sm-space-xs);height:20px;color:inherit;font-size:var(--sm-font-small)}
button.kind-item{min-height:0;margin:0;padding:0 var(--sm-space-sm) 0 var(--sm-space-xs);border:1px solid transparent;border-radius:var(--sm-radius-control);background:transparent;cursor:pointer}
button.kind-item:hover{background:var(--vscode-toolbar-hoverBackground,color-mix(in srgb,currentColor 12%,transparent))}
button.kind-item[aria-pressed=true]{background:color-mix(in srgb,currentColor 16%,transparent);border-color:var(--vscode-textLink-foreground,#4daafc)}
button.kind-item:focus-visible{outline:1px solid var(--vscode-focusBorder);outline-offset:1px}
.filter-summary{flex:none;display:flex;align-items:flex-start;gap:var(--sm-space-md);padding:0 8px var(--sm-space-sm) 18px}
.filter-summary>.frame-tags{flex:1}
.filter-summary .frame-tag{padding:0 7px}
.filter-count{flex:none;line-height:16px;font-size:var(--sm-font-caption);color:var(--vscode-descriptionForeground)}
.frame-list:has(+.no-match:not([hidden])){flex:none;min-height:22px}
.no-match{margin:0;padding:var(--sm-space-md) 18px;color:var(--vscode-descriptionForeground)}
.frame-list{flex:1 1 0;min-height:44px;overflow:hidden auto;container-type:inline-size;outline:none;user-select:none;-webkit-user-select:none}
.frame-row{content-visibility:auto;contain-intrinsic-size:auto 22px;display:flex;flex-wrap:wrap;column-gap:var(--sm-space-md);box-sizing:border-box;min-height:22px;padding:0 8px 0 18px;cursor:pointer}
.frame-line{display:flex;flex:1 1 auto;max-width:100%;align-items:center;height:22px;min-width:0}
.frame-line>.codicon{flex:0 0 16px;margin-right:6px;font-size:16px}
.frame-line>.frame-kind-icon{margin-right:6px}
.frame-name{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:pre}
.frame-row>.frame-tags{flex:0 1 auto;justify-content:flex-end;max-width:calc(100% - 22px);margin-left:auto;padding:3px 0}
button.frame-delete{--icon-button-size:20px;visibility:hidden;color:inherit}
.frame-row:hover .frame-delete,.frame-list:focus .is-focused .frame-delete{visibility:visible}
.frame-row:hover{background:var(--vscode-list-hoverBackground);color:var(--vscode-list-hoverForeground,inherit);outline:1px dashed var(--vscode-contrastActiveBorder,transparent);outline-offset:-1px}
.frame-row[aria-selected=true]{background:var(--vscode-list-inactiveSelectionBackground);color:var(--vscode-list-inactiveSelectionForeground,inherit);outline:1px solid var(--vscode-contrastActiveBorder,transparent);outline-offset:-1px}
.frame-list:is(:focus,.has-menu) .frame-row[aria-selected=true]{background:var(--vscode-list-activeSelectionBackground);color:var(--vscode-list-activeSelectionForeground,inherit)}
:root:has(body.vscode-light) .frame-list:is(:focus,.has-menu) .frame-row[aria-selected=true] .frame-kind-icon{color:var(--vscode-list-activeSelectionIconForeground,var(--frame-kind))}
.frame-list:is(:focus,.has-menu) .frame-row.is-focused{outline:1px solid var(--vscode-list-focusOutline,var(--vscode-focusBorder));outline-offset:-1px}
`;

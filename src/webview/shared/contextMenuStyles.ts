export const CONTEXT_MENU_STYLES = `
.context-menu{position:fixed;z-index:20;padding:var(--sm-space-xs);background:var(--vscode-menu-background,var(--vscode-editor-background));border:1px solid var(--vscode-menu-border,var(--vscode-panel-border));box-shadow:0 4px 14px #0006}
.visualize-context-menu{max-height:calc(100vh - 8px);max-width:calc(100vw - 8px);min-width:210px;overflow:auto;border-radius:var(--sm-radius-menu)}
.visualize-context-menu button{display:flex;align-items:center;gap:var(--sm-space-md);width:100%;min-height:28px;padding:var(--sm-space-xs) var(--sm-space-md);text-align:left;font-size:var(--sm-font-small);border:0;border-radius:var(--sm-radius-control);background:transparent}
.visualize-context-menu button:hover,.visualize-context-menu button:focus-visible{background:var(--vscode-menu-selectionBackground,var(--vscode-list-hoverBackground));outline:none}
.visualize-context-menu button .codicon{flex:0 0 16px;font-size:var(--sm-font-heading)}.visualize-context-menu button .submenu-arrow{margin-left:auto}.visualize-context-menu button[aria-expanded=true]{background:var(--vscode-menu-selectionBackground,var(--vscode-list-hoverBackground))}
.visualize-context-menu button.is-full{color:var(--vscode-errorForeground)}
.visualize-context-menu button:disabled{opacity:.4;background:transparent;cursor:default}
.visualize-context-menu [role=separator]{height:1px;background:var(--vscode-menu-separatorBackground,var(--vscode-panel-border));margin:var(--sm-space-xs) var(--sm-space-sm)}
`;

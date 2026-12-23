/**
 * Design tokens and the base control look shared by every SigMixa Webview (and the extension-rendered pages).
 * Colours come from VS Code theme variables; these tokens hold SigMixa's own type and shape scale.
 *
 * `legacy-*` tokens keep values that are still in use by one-off parts; deliberate exceptions
 * (compact table headings, pill chips, bit digits) keep their own values on purpose.
 */
export const DESIGN_TOKENS = `:root{
--sm-font-caption:11px;--sm-font-small:12px;--sm-font-body:13px;--sm-font-heading:16px;--sm-font-title:20px;
--sm-font-page-title:16px;--sm-font-section:13px;
--sm-font-legacy-8:8px;--sm-font-legacy-9:9px;--sm-font-legacy-10:10px;--sm-font-legacy-14:14px;--sm-font-legacy-15:15px;
--sm-weight-regular:400;--sm-weight-medium:500;--sm-weight-semibold:600;--sm-weight-legacy-650:650;
--sm-radius-sm:2px;--sm-radius-md:4px;--sm-radius-round:50%;
--sm-radius-control:3px;--sm-radius-menu:4px;--sm-radius-card:6px;
--sm-radius-legacy-3:3px;--sm-radius-legacy-5:5px;--sm-radius-legacy-6:6px;--sm-radius-legacy-8:8px;--sm-radius-legacy-9:9px;--sm-radius-legacy-10:10px;
--sm-control-height:26px;--sm-control-height-compact:22px;--sm-icon-button-size:28px;
--sm-definition-row-height:calc(var(--sm-icon-button-size) + 2 * var(--sm-space-xs));--sm-control-padding-x:var(--sm-space-md);--sm-control-padding-x-compact:var(--sm-space-sm);
--sm-trace-color:#d18616;
--sm-space-2xs:2px;--sm-space-xs:4px;--sm-space-sm:6px;--sm-space-md:8px;--sm-space-lg:12px;--sm-space-xl:16px;--sm-space-2xl:24px;--sm-space-3xl:32px;--sm-space-4xl:48px;
--sm-toolbar-padding:var(--sm-space-sm) var(--sm-space-md);--sm-toolbar-gap:var(--sm-space-md)}
.header-fields{display:flex;align-items:flex-end;gap:var(--sm-space-md);flex-wrap:wrap}
.definition-columns{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,var(--definition-column-min,26rem)),1fr));align-items:start;gap:var(--definition-column-gap,var(--sm-space-xl))}
.view-card{border:1px solid var(--vscode-panel-border);border-radius:var(--sm-radius-card);overflow:hidden}
.definition-cards>div{display:grid;gap:var(--sm-space-md)}
.property-fields .view-card{padding:var(--sm-space-md);margin:0}
.bit-tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,9rem),1fr));gap:var(--sm-space-xs)}
.bit-tiles .bit{cursor:default}
.definition-cards meter{width:100%;accent-color:var(--vscode-charts-blue)}
.definition-columns>*{min-width:0}
.definition-page{padding:var(--sm-space-lg)}
.definition-page-title{font-size:var(--sm-font-page-title);font-weight:var(--sm-weight-semibold);margin:0 0 var(--sm-space-lg)}
.definition-page h2,.property-fields h2{font-size:var(--sm-font-section);font-weight:var(--sm-weight-semibold);margin:var(--sm-space-xl) 0 var(--sm-space-md)}
/* The one base look of every screen's text, inputs, dropdowns and buttons. Pages add layout only; they do not restyle these. */
body{margin:0;color:var(--vscode-foreground);background:var(--vscode-editor-background);font-family:var(--vscode-font-family);font-size:var(--sm-font-body)}
input,select,textarea,button{font:inherit;color:inherit;background:var(--vscode-input-background);border:1px solid var(--vscode-input-border,transparent);border-radius:var(--sm-radius-control);padding:var(--sm-space-xs) var(--sm-space-md)}
button{background:var(--vscode-button-secondaryBackground);cursor:pointer}
button.primary{background:var(--vscode-button-background);color:var(--vscode-button-foreground)}
button:disabled{opacity:.55;cursor:default}
:root:has(body.vscode-light),:root:has(body.vscode-high-contrast-light){--sm-trace-color:#a85e00}
@media (prefers-color-scheme: light){:root:not(:has(body[class*="vscode-"])){--sm-trace-color:#a85e00}}
`;

/**
 * Standard component sizes. Include after a page's own styles so one definition wins everywhere:
 * controls are 26px / 13px, and 22px / 12px inside tables.
 */
export const COMPONENT_STYLES = `
/* One keyboard-focus line for every control on every screen. Without it the browser draws its own ring in the system accent colour. */
input:focus-visible,select:focus-visible,textarea:focus-visible,button:focus-visible,summary:focus-visible{outline:1px solid var(--vscode-focusBorder);outline-offset:1px}
input[aria-invalid=true],select[aria-invalid=true],textarea[aria-invalid=true]{border-color:var(--vscode-inputValidation-errorBorder);background:var(--vscode-inputValidation-errorBackground,var(--vscode-input-background))}
.table-wrap .cell input[aria-invalid=true],.table-wrap .cell select[aria-invalid=true]{border-color:var(--vscode-inputValidation-errorBorder);background:var(--vscode-inputValidation-errorBackground,var(--vscode-input-background))}
.cell:has([aria-invalid=true]),.data-table td:has([aria-invalid=true]){background:var(--vscode-inputValidation-errorBackground,var(--vscode-input-background));box-shadow:inset 0 0 0 1px var(--vscode-inputValidation-errorBorder)}
/* Number up/down: one button width split into upper and lower chevrons, everywhere; the browser's spin buttons are hidden. */
input[type=number]{appearance:textfield}input[type=number]::-webkit-inner-spin-button,input[type=number]::-webkit-outer-spin-button{appearance:none;margin:0}
.stepper-buttons{display:flex;flex-direction:column;flex:0 0 20px;width:20px;height:var(--sm-control-height-compact)}
.stepper-buttons>button{display:flex;align-items:center;justify-content:center;flex:1 1 0;min-height:0;height:auto;width:100%;padding:0;border:0;border-radius:0;background:transparent;color:var(--vscode-descriptionForeground);cursor:pointer}
.stepper-buttons>button:hover{color:var(--vscode-foreground);background:var(--vscode-toolbar-hoverBackground)}
.stepper-buttons>button>.codicon{font-size:10px;line-height:1}
.number-stepper{position:relative;display:inline-flex;align-items:center;min-width:0}.number-stepper>input{flex:1 1 auto;min-width:0;padding-right:22px}.number-stepper>.stepper-buttons{position:absolute;right:1px;top:50%;transform:translateY(-50%)}
/* Adding a row to any table: the table's last row is one dashed button as wide as the table. Blue when the row fits, error red when it will not. */
button.add-row-button{--add-row-color:var(--vscode-charts-blue);box-sizing:border-box;display:flex;align-items:center;justify-content:center;width:100%;height:var(--sm-control-height);min-height:0;padding:0;border-radius:var(--sm-radius-md);font-size:var(--sm-font-small);cursor:pointer;color:color-mix(in srgb,var(--add-row-color) 70%,var(--vscode-foreground));background:color-mix(in srgb,var(--add-row-color) 12%,var(--vscode-editor-background));border:1px dashed color-mix(in srgb,var(--add-row-color) 50%,var(--vscode-editor-background))}
button.add-row-button.is-full{--add-row-color:var(--vscode-errorForeground)}
button.add-row-button:hover{background:color-mix(in srgb,var(--add-row-color) 26%,var(--vscode-editor-background))}
.data-table td.add-row-cell{padding:var(--sm-space-sm) var(--sm-space-md);border-bottom:0}
input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=color]),select{box-sizing:border-box;height:var(--sm-control-height);min-height:0;padding-top:0;padding-bottom:0;font-size:var(--sm-font-body);border-radius:var(--sm-radius-control)}
.choice-group>button,.segmented>button,.content-mode>button{box-sizing:border-box;height:var(--sm-control-height);min-height:0;padding:0 var(--sm-control-padding-x);font-size:var(--sm-font-body);line-height:1}
:is(.toolbar,.view-toolbar,.section-heading,.dialog-actions,.range-actions,footer)>button:not(.icon-button),button.primary:not(.icon-button){box-sizing:border-box;height:var(--sm-control-height);min-height:0;padding:0 var(--sm-control-padding-x);font-size:var(--sm-font-body);line-height:1;border-radius:var(--sm-radius-control)}
:is(.cell,.data-table td) input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=color]),:is(.cell,.data-table td) select{height:var(--sm-control-height-compact);font-size:var(--sm-font-small)}
:is(.cell,.data-table td) .choice-group>button{height:var(--sm-control-height-compact);min-height:0;padding:0 var(--sm-control-padding-x-compact);font-size:var(--sm-font-small)}
.toolbar,.view-toolbar{gap:var(--sm-toolbar-gap)}
.property-fields h2{overflow-wrap:anywhere}
:is(.definition-page,.property-fields) .field{display:flex;flex-direction:column;gap:var(--sm-space-xs)}
:is(.definition-page,.property-fields) .field>span:first-child{font-size:var(--sm-font-caption);color:var(--vscode-descriptionForeground)}
.property-fields label{display:grid;gap:var(--sm-space-xs);margin:var(--sm-space-md) 0;min-width:0}
.property-fields :is(input,textarea,select){width:100%;min-width:0}
.check-field,.property-fields label.check-field{display:flex;align-items:center;gap:var(--sm-space-sm);min-height:var(--sm-control-height)}
.check-field input[type=checkbox]{margin:0;width:auto}
.property-fields .header-fields>.field{flex:1 1 8em;min-width:0;max-width:100%}
.property-fields .header-fields>.field:has(select){flex-basis:12em}
.property-fields footer{flex-wrap:wrap;display:flex;gap:var(--sm-space-sm);margin:var(--sm-space-md) 0}
.property-fields details{padding:var(--sm-space-md) 0;border-top:1px solid var(--vscode-panel-border)} .property-fields summary{cursor:pointer;font-weight:var(--sm-weight-semibold)}
.property-row{display:flex;align-items:center;gap:var(--sm-space-sm)}.add-row-button[hidden]{display:none}.new-attribute{flex-direction:column;align-items:stretch;gap:var(--sm-space-xs);margin:var(--sm-space-sm) 0}.new-attribute-fields{display:grid;grid-template-columns:minmax(5em,1fr) minmax(0,2fr);gap:var(--sm-space-xs)}.new-attribute-fields>:first-child{grid-column:1/-1}.new-attribute [aria-invalid=true]{outline:1px solid var(--vscode-inputValidation-errorBorder,var(--vscode-errorForeground,#e51400))}.new-attribute-fields>select[hidden]+*{grid-column:1/-1}.new-attribute-fields>*{min-width:0;width:100%}.new-attribute-status{color:var(--vscode-errorForeground,#e51400)}.new-attribute-status:empty{display:none}.property-row>label{flex:1;min-width:0}.property-chip{display:inline-flex;align-items:center;gap:var(--sm-space-xs);margin-right:var(--sm-space-sm)}.definition-form{display:flex;flex-direction:column;gap:var(--sm-space-sm);padding-top:var(--sm-space-md)}.definition-form h2{margin:0;overflow-wrap:anywhere}.definition-form .definition-scope{margin:0 0 var(--sm-space-sm);color:var(--vscode-descriptionForeground)}.definition-form [hidden]{display:none}.definition-form .field>span{display:block;margin-bottom:var(--sm-space-2xs)}.definition-form :is(input,select,textarea){width:100%}.definition-form [data-problem],.definition-form :has(>[data-problem]){outline:1px solid var(--vscode-inputValidation-errorBorder,var(--vscode-errorForeground,#e51400));background:var(--vscode-inputValidation-errorBackground,rgba(229,20,0,.1))}.definition-form .definition-status{margin:0;color:var(--vscode-errorForeground,#e51400);white-space:normal}.definition-form .definition-status:empty{display:none}.attribute-caption{display:inline;padding:0;margin:0;border:0;background:none;font:inherit;color:inherit;cursor:pointer;text-align:start;text-decoration:underline dotted;text-underline-offset:2px}.attribute-caption:hover{color:var(--vscode-textLink-activeForeground,inherit);background:none}.attribute-caption[aria-expanded=true]{font-weight:var(--sm-weight-semibold)}.attribute-definition{margin:0 0 var(--sm-space-sm) var(--sm-space-sm);padding:0 0 var(--sm-space-xs) var(--sm-space-sm);border-left:2px solid var(--vscode-focusBorder,#0a66c2)}.definition-form.inline-definition{padding-top:var(--sm-space-xs)}.definition-form .value-preview{display:block;text-align:start;width:100%;min-height:var(--sm-control-height-compact);padding:0 var(--sm-space-xs);border:0;background:transparent;white-space:nowrap;text-overflow:ellipsis;overflow:hidden;cursor:text}.definition-form .value-pair{margin-inline-end:var(--sm-space-md)}.definition-form .value-preview small{color:var(--vscode-descriptionForeground)}.definition-form textarea.value-text{white-space:pre-wrap;overflow-wrap:anywhere}
.editor-side-panel{flex:0 0 310px;width:310px;max-width:42%;min-width:min(240px,60%);overflow:auto;border-left:1px solid var(--vscode-panel-border);background:var(--vscode-sideBar-background,var(--vscode-editor-background))}
.editor-side-panel[hidden]{display:none}.editor-side-panel>header{display:flex;align-items:center;justify-content:space-between;gap:var(--sm-space-md);padding:var(--sm-space-sm) var(--sm-space-md);border-bottom:1px solid var(--vscode-panel-border)}
.side-panel-resizer{position:relative;z-index:2;flex:0 0 5px;margin-right:-5px;cursor:col-resize;background:transparent}.side-panel-resizer:hover,.side-panel-resizer.dragging{background:var(--vscode-focusBorder)}.side-panel-resizer:has(+[hidden]){display:none}
.add-view,.add-graph{display:inline-flex;align-items:center;gap:var(--sm-space-xs)}.add-view .codicon,.add-graph .codicon{font-size:var(--sm-font-heading)}
/* In toolbars a labelled choice reads inline, like the checkboxes beside it. */
:is(.axis-mode,.chart-axis-mode).choice-field{flex-direction:row;align-items:center;gap:var(--sm-space-sm)}
.trajectory-color-settings{display:grid;gap:var(--sm-space-xs);margin-block:var(--sm-space-sm)}
.trajectory-color-settings label{display:grid;grid-template-columns:auto minmax(0,1fr);align-items:center;gap:var(--sm-space-sm)}
.trajectory-color-settings select{min-width:0;width:100%}
.trajectory-color-settings [hidden]{display:none}
/* Icon buttons inside a joined group keep the standard hover shape. */
.segmented>button.icon-button{border-radius:var(--sm-radius-control)}
`;

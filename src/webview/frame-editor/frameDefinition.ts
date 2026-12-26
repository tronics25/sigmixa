import { keepHeaderInView } from '../shared/stickyHeader';
import { limitDefaultContextMenu } from '../shared/contextMenu';
import { FRAME_TABLE_STYLES, definitionTableHeading, DEFINITION_NAME_MIN_WIDTH, frameTable, addRowButton, deleteRowButton } from './frameTable';
import { busTypeAllowsFd, busTypeOf, isFdFrame, networkMisfit, protocolAllowsPgn, protocolOf } from '../../core/project/networks';
import { renameSignalTable, unlinkSignalTable } from '../../core/dbc/valueTableReferences';
import { updateFrameIdentity } from '../../core/dbc/definitionIdentity';
import { withAttribute } from '../../core/dbc/attributeEditing';
import { J1939_ANY_SOURCE_ADDRESS, J1939_DEFAULT_PRIORITY, j1939CanId, j1939Pgn, j1939Priority, j1939SourceAddress, nodesBySourceAddress, pgnText, sourceAddressText, usesJ1939 } from '../../core/frame/j1939';
import { frameIdText, frameKind, mergeTags, withTags, type FrameKind } from '../../core/frame/frameTags';
import { compileFrameCondition, frameActivation, hasAdvancedActivation, isMultiplexer, renameFrameConditionSignal } from '../../core/manual/frameActivation';
import { parseHexBytes } from '../../core/manual/framePreview';
import { definitionShell, COMMON_LAYOUT_STYLES } from './commonList';
import type { AttributeDefinitionEdit } from '../../core/dbc/attributeDefinitionEdit';
import type { AttributeDefined, CommonListState, CommonSaveResult, LabelMessage, LabelPage } from '../../extension/frame-editor/labelProtocol';
import { bitTile, BIT_TILE_STYLES } from './bitTile';
import { field, headerFields, panelGroup } from '../shared/definitionField';
import type { FrameNetwork, PropertyCatalog } from '../../extension/frame-editor/frameDefinitionProtocol';
import { signalGroupFields } from './signalGroups';
import { FRAME_TOP_STYLES, frameTagField, layoutFrameTop } from './frameTagField';
import { attributeFields, chipField, commentField, keepChipEntries, relationAttributeFields, withNewAttribute, type NewAttribute } from './propertyFields';
import type { DbcAttributeObjectType, DbcValueTable } from '../../core/dbc/database';
import { frameKindIcon, frameKindLabel, setFrameKindIcon } from '../shared/frameKindIcon';
import { FRAME_TAG_STYLES } from '../shared/frameTagChips';
import { EditorSidePanel } from '../shared/editorSidePanel';
import { bindDefinitionTableCopy } from './definitionTableCopy';
import { appendOrStop, asOneStep, bindDefinitionHistory, freeName, joinsOneStep, definitionPasteLimitMessage, isTableComposition, isTableFull, navigateDefinitionTable, pasteNotice, readDefinitionTablePaste, restoresOnEscape, setCellValue } from './definitionTableInteraction';
import { EditHistory, TypingSteps } from '../../core/manual/editHistory';
import { bindDefinitionRowMenu, connectRowClipboard, type DefinitionRowActions } from './definitionRowMenu';
import { el, renderSignalLabels } from './valueLabelGrid';
import { installOverlayScrollbars } from '../shared/overlayScrollbars';
import { diagnosticText } from '../../shared/diagnosticText';
import { stepperButtons } from '../shared/numberStepper';
import { enhanceChoiceSelect } from '../shared/choiceGroup';
import { bindColumnHover, bindDefinitionHeading, widthToFit } from '../shared/tableBehavior';
import { DESIGN_TOKENS } from '../shared/designTokens';
import { iconButton as styleIconButton } from '../shared/iconButton';
import type { Diagnostic } from '../../core/diagnostics/diagnostic';
import {
  createManualSignal,
  createManualDerivedSignal,
  formatMultiplexerActivation,
  isSignalActive,
  occupiedBits,
  orderSignalsByDataPosition,
  parseMultiplexerActivation,
  validateFrameDefinition, validateSignalFields,
  type ManualFrameDefinition,
  type ManualDerivedSignalDefinition,
  type ManualSignalDefinition,
} from '../../core/manual/manualDefinition';
import { adjustResolution, parseResolution, resolutionStepFactor } from '../../core/manual/resolution';
import type { FrameEditorToExtension, FrameEditorToWebview } from '../../extension/frame-editor/frameDefinitionProtocol';
import { formatCanId, parseCanId } from '../../core/frame/canId';
import { autoFitColumns as measureColumnWidths, type SizingColumn } from '../shared/columnSizing';
import { t } from '../shared/i18n';
import { lookupPointBetween, nextLookupPoint, pasteLookupPoints } from '../../core/manual/tablePaste';
import { definitionControlKey, definitionSignalColor, signalBitEndpoints } from './definitionInteraction';
import { createCurvePreview, filterStepPreview, lookupPreviewPoints } from './definitionPreview';
import { dependencyDiagram } from './dependencyDiagram';
import { BREADCRUMB_STYLES, definitionPageTitle } from '../shared/breadcrumb';
import { dataIdModes, E2E_PROFILES, formatDataIdList, hasCrc, parseDataId, parseDataIdList, suggestE2E, usesDataIdList, type E2EDataIdMode, type E2EProfile } from '../../core/e2e/e2e';

declare function acquireVsCodeApi(): { postMessage(message: FrameEditorToExtension | LabelMessage): void; getState(): unknown; setState(value: unknown): void };
const vscode = acquireVsCodeApi();
connectRowClipboard(message => vscode.postMessage(message));
limitDefaultContextMenu();
const app = document.getElementById('app')!;
const independent = document.body.dataset.section === 'independent';
let lastPage: LabelPage | undefined;
let baseline: readonly ManualSignalDefinition[] = [];
let pendingRevision: number | undefined;
let independentDirty = false;
let initialSignal: string | undefined;
let independentShell: ReturnType<typeof definitionShell> | undefined;
const independentLocation: CommonListState = {};
installOverlayScrollbars(document);
/** Grid tables have no column attribute on cells, so a column is its position within the row. */
const columnHover = bindColumnHover(app, (element) => {
  if (element.closest('.definition-subtable')) return undefined;
  const cellElement = element.closest<HTMLElement>('.signal-row>*,.derived-row>*,.signal-header>.head,.derived-header>.head'); const row = cellElement?.parentElement;
  if (!cellElement || !row) return undefined;
  return `${row.matches('.derived-row,.derived-header') ? 'derived' : 'signal'}:${Array.prototype.indexOf.call(row.children, cellElement)}`;
}, (column) => {
  const [kind, index] = column.split(':'); const head = app.querySelector(kind === 'derived' ? '.derived-header' : '.signal-header')?.children[Number(index)];
  return head instanceof HTMLElement ? [head] : [];
});
let frame: ManualFrameDefinition | undefined;
let crumbs: readonly { readonly label: string; readonly level?: string }[] = []; let listLevel = '';
let bitLayoutExpanded = false;
/** Whether the E2E section is open; undefined until toggled, when it is open for a Frame with E2E settings. */
let e2eExpanded: boolean | undefined;
let serverDiagnostics: readonly Diagnostic[] = [];
let editRevision = 0;
let identityRevision = 0;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
// Undo history (⌘Z / ⇧⌘Z): each edit is saved at once, so undoing puts the earlier definition back and saves that.
const history = new EditHistory<ManualFrameDefinition>(); const typingSteps = new TypingSteps();
let multiplexerPreview = 0;
let activationPreviewText = '';
let previewActivation: ((signal: ManualSignalDefinition) => boolean) | undefined;
const previewActive = (signal: ManualSignalDefinition) => previewActivation?.(signal) ?? isSignalActive(signal, multiplexerPreview);
let hoveredSignalId: string | undefined;
let hoveredByteSignalIds: readonly string[] = [];
let editingSignalId: string | undefined;
let selectedSignalId: string | undefined;
let renderPending = false;
let expandedDerivedId: string | undefined;
let expandedDependencyId: string | undefined;
let selectedGroup = '';
let inspectedSignalId: string | undefined;
const relationSelection: { node?: string } = {};
let valueTables: readonly DbcValueTable[] = [];
let propertyCatalog: PropertyCatalog = {};
let knownTags: readonly string[] = [];
let networks: readonly FrameNetwork[] = [];
/** The Frame's network as last saved: one chosen here and not saved yet stays when it is changed elsewhere. */
let baseNetwork: string | undefined;
function takeNetwork(theirs: string | undefined): void {
  const base = baseNetwork; baseNetwork = theirs; if (!frame || frame.networkId !== base || theirs === base) return;
  const move = (item: ManualFrameDefinition): ManualFrameDefinition => item.networkId === base ? { ...item, networkId: theirs } : item;
  frame = move(frame); history.map(move); render();
}
/** The network the Frame is in: the one it names, else the first. */
const ownNetwork = (): FrameNetwork | undefined => networks.find((network) => network.id === frame?.networkId) ?? networks[0];
/** The Frame's tags as saved, and the ones the next edit starts from: as saved, or as in the save on its way. */
let savedTags: readonly string[] = []; let baseTags: readonly string[] = [];
/** Tags as saved now: what changed elsewhere (the list) is taken over, also into the undo history, and edits here not saved yet stay. */
function takeTags(theirs: readonly string[]): void {
  const base = baseTags; savedTags = baseTags = theirs; if (!frame) return;
  const merge = (item: ManualFrameDefinition) => withTags(item, mergeTags(base, item.tags ?? [], theirs)); const next = merge(frame);
  if (JSON.stringify(next.tags) === JSON.stringify(frame.tags)) return;
  frame = next; history.map(merge); tagField.show(frame.tags ?? []);
}
/** The title, the ID kind switch and the tags, above the card. */
let frameTop: HTMLElement | undefined;
const tagField = frameTagField(() => knownTags, (tags) => updateFrame({ tags: tags.length ? tags : undefined }), () => { if (frameTop?.isConnected) layoutFrameTop(frameTop); });
let renderedProperties = '';
let restoringCell = false;
let lastCellKey: string | undefined;
function activeRow(): HTMLElement | undefined {
  return Array.from(content.querySelectorAll<HTMLElement>('.signal-row,.derived-row')).find(row => row.dataset.signalId === inspectedSignalId);
}
function propertySnapshot(): string {
  if (!frame) return '';
  const direct = frame.signals.find(item => item.id === inspectedSignalId);
  if (direct) return JSON.stringify([direct, frame.multiplexing, frame.signals.map(item => [item.id, item.name])]);
  const derived = frame.derivedSignals?.find(item => item.id === inspectedSignalId);
  return JSON.stringify(derived ?? [frame.name, frame.canId, frame.extended, frame.j1939, frame.j1939Source, frame.transmitter, frame.extraTransmitters, frame.comment, frame.attributes, frame.nodeAttributes, frame.signalGroups, frame.e2e, frame.signals.map(item => [item.id, item.name])]);
}
function inspectSignal(id?: string, reveal = false): void {
  if (!frame) return;
  const same = id === inspectedSignalId; if (!same) relationSelection.node = undefined;
  inspectedSignalId = id;
  if (independent && !id) { propertiesPanel.close(); renderedProperties = ''; return; }
  if (reveal) propertiesPanel.open();
  content.querySelectorAll<HTMLElement>('.is-inspected').forEach(row => row.classList.remove('is-inspected'));
  if (!propertiesPanel.isOpen) { renderedProperties = ''; return; }
  activeRow()?.classList.add('is-inspected');
  const snapshot = propertySnapshot();
  if (snapshot === renderedProperties) return;
  renderedProperties = snapshot;
  const direct = frame.signals.find(item => item.id === id), derived = frame.derivedSignals?.find(item => item.id === id);
  if (same) queueMicrotask(keepChipEntries(propertiesBody));
  propertiesBody.replaceChildren(el('h2', direct?.name ?? derived?.name ?? frame.name));
  const nodes = [...new Set([...(propertyCatalog.nodes ?? []).map(node => node.name), ...frame.signals.flatMap(signal => signal.receivers ?? []), ...(frame.extraTransmitters ?? []), ...(frame.transmitter ? [frame.transmitter] : [])])];
  const overview = t('Overview', '概要'), attrs = t('Attributes', '属性');
  if (direct) {
    const change = (patch: Partial<ManualSignalDefinition>, live = false) => {
      updateSignal(direct.id, signal => ({ ...signal, ...patch }));
      if (live) renderedProperties = propertySnapshot();
      else { inspectSignal(id); render(); }
    };
    propertiesBody.append(panelGroup(overview, commentField(direct.comment, comment => change({ comment }, true)),
      chipField(t('Receiving nodes', '受信ノード'), direct.receivers ?? [], () => nodes, receivers => change({ receivers: receivers.length ? receivers : undefined }))));
    const labels = el('div');
    renderSignalLabels(labels, direct, valueTables, edit => {
      const live = edit.source === 'individual' && !direct.labelSource;
      if (edit.source === 'individual') change({ valueTableName: undefined, labelSource: undefined, valueLabels: Object.keys(edit.values).length ? edit.values : undefined }, live);
      else {
        const current = frame!.signals.find(item => item.id === id)!;
        change({ valueTableName: undefined, labelSource: { table: edit.name, individual: current.labelSource ? current.labelSource.individual : current.valueLabels }, valueLabels: valueTables.find(table => table.name === edit.name)?.values });
      }
      const indicator = activeRow()?.querySelector<HTMLElement>('.value-label-indicator');
      if (indicator) updateLabelIndicator(indicator, frame!.signals.find(item => item.id === id)!);
    });
    propertiesBody.append(panelGroup(t('Value labels', '値ラベル'), labels));
    if (frame.multiplexing) {
      const activation = !direct.multiplexing && !direct.activeWhen ? t('Always active', '常に有効') : formatMultiplexerActivation(direct, frame.signals);
      propertiesBody.append(panelGroup(t('Multiplexing', 'マルチプレクス'), el('p', activation)));
    }
    propertiesBody.append(panelGroup(attrs, attributeFields(propertyCatalog, 'SG_', direct.attributes, attributes => change({ attributes }),
      attributes => change({ attributes }, true), false, { define: attribute => requestAttribute('SG_', attribute), editDefinition }),
      relationAttributeFields(propertyCatalog, 'BU_SG_REL_', direct.nodeAttributes, direct.receivers ?? [], relationSelection,
        nodeAttributes => change({ nodeAttributes }, true))));
    if (independent) {
      const copy = button(t('Copy to Frame…', 'フレームへコピー…'), () => vscode.postMessage({ type: 'copyIndependent', id: direct.id }));
      copy.disabled = independentDirty;
      copy.dataset.copyIndependent = '';
      propertiesBody.append(copy);
    }
  } else if (derived) {
    const operation = derived.operation;
    const title = operation.type === 'expression' ? t('Expression', '計算式') : operation.type === 'lookup' ? t('Linear interpolation', '線形補間') : t('Filter', 'フィルター');
    propertiesBody.append(panelGroup(t('Derived Signal', '派生シグナル'), el('strong', title), el('p', operation.type === 'expression' ? operation.expression : operation.input)));
  } else {
    const change = (patch: Partial<ManualFrameDefinition>, live = false) => { updateFrame(patch); if (live) renderedProperties = propertySnapshot(); else { inspectSignal(); render(); } };
    const senders = [...new Set([...(frame.transmitter ? [frame.transmitter] : []), ...(frame.extraTransmitters ?? [])])];
    propertiesBody.append(
      panelGroup(overview, chipField(t('Sending nodes', '送信ノード'), senders, () => nodes, names => change({ transmitter: names[0], extraTransmitters: names.length > 1 ? names.slice(1) : undefined })),
        commentField(frame.comment, comment => change({ comment }, true))),
      panelGroup(attrs, attributeFields(propertyCatalog, 'BO_', frame.attributes, attributes => change({ attributes }),
        attributes => change({ attributes }, true), false, { define: attribute => requestAttribute('BO_', attribute), editDefinition }),
      relationAttributeFields(propertyCatalog, 'BU_BO_REL_', frame.nodeAttributes, senders, relationSelection,
        nodeAttributes => change({ nodeAttributes }, true))));
    propertiesBody.append(panelGroup(t('Signal groups', 'シグナルグループ'), signalGroupFields(frame, selectedGroup, (groups, selected) => {
      selectedGroup = selected;
      change({ signalGroups: groups.length ? groups : undefined });
    })), buildE2ESection(frame));
  }
}
/** A definition edited below its attribute's name; the extension answers with attributeDefined. */
function editDefinition(edit: AttributeDefinitionEdit): void { vscode.postMessage({ type: 'saveAttributeDefinition', edit }); }
/** The value typed with the attribute being defined, set once the extension has defined it (attributeDefined). */
let definingValue = '';
function requestAttribute(objectType: 'BO_' | 'SG_', attribute: NewAttribute): void {
  definingValue = attribute.value;
  vscode.postMessage({ type: 'defineAttribute', objectType, name: attribute.name, valueType: attribute.valueType, values: attribute.values });
}
function attributeDefined(objectType: DbcAttributeObjectType, name: string | undefined, error: string | undefined, catalog: PropertyCatalog): void {
  propertyCatalog = catalog;
  // A refused definition edit keeps what was typed below the attribute, with the reason.
  const opened = propertiesBody.querySelector('.attribute-definition .definition-status');
  if (error && opened) { opened.textContent = error; return; }
  renderedProperties = '';
  if (name) withNewAttribute(objectType, name, definingValue, () => inspectSignal(inspectedSignalId));
  else inspectSignal(inspectedSignalId);
  // Refused definitions are rare (a namesake's default that does not fit): say why where the row was.
  if (error) propertiesBody.querySelector('[data-add-attribute]')?.parentElement?.append(Object.assign(el('p', error), { className: 'error', role: 'status' }));
}
function setValueTables(tables: readonly DbcValueTable[] = []): void {
  if (JSON.stringify(tables) === JSON.stringify(valueTables)) return;
  valueTables = tables;
  renderedProperties = '';
  if (frame) frame = { ...frame, signals: frame.signals.map(signal => signal.labelSource
    ? { ...signal, valueLabels: tables.find(table => table.name === signal.labelSource!.table)?.values } : signal) };
}
const bitOwners = new Map<HTMLElement, readonly string[]>();
const previewDisposers: Array<() => void> = [];

interface RenderViewState {
  readonly windowX: number;
  readonly windowY: number;
  readonly scrollAreas: Readonly<Record<string, { readonly left: number; readonly top: number }>>;
  readonly activeControlKey?: string;
  readonly selectionStart?: number | null;
  readonly selectionEnd?: number | null;
}

const columnDefinitions: readonly SizingColumn<ManualSignalDefinition>[] = [
  { id: 'name', label: 'NAME', minWidth: DEFINITION_NAME_MIN_WIDTH, maxWidth: 4096, flex: 1, value: (signal) => signal.name },
  { id: 'unit', label: 'UNIT', minWidth: 112, maxWidth: 4096, value: (signal) => signal.unit },
  { id: 'byte', label: 'BYTE', minWidth: 48, maxWidth: 48, value: (signal) => String(signal.byteOffset) },
  { id: 'bit', label: 'BIT', minWidth: 44, maxWidth: 44, value: (signal) => String(signal.bitOffset) },
  { id: 'length', label: 'LENGTH', minWidth: 68, maxWidth: 68, value: (signal) => String(signal.lengthBits) },
  { id: 'signed', label: 'TYPE', minWidth: 116, maxWidth: 116, value: (signal) => signal.signedness },
  { id: 'endian', label: 'BYTE ORDER', minWidth: 96, maxWidth: 96, value: (signal) => signal.byteOrder },
  { id: 'scale', label: 'SCALE', minWidth: 104, maxWidth: 104, value: (signal) => scaleFor(signal).lsbText },
  { id: 'offset', label: 'OFFSET', minWidth: 74, maxWidth: 74, value: (signal) => String(scaleFor(signal).offset) },
  { id: 'minimum', label: 'MIN', minWidth: 74, maxWidth: 74, value: (signal) => signal.minimum === undefined ? '' : String(signal.minimum) },
  { id: 'maximum', label: 'MAX', minWidth: 74, maxWidth: 74, value: (signal) => signal.maximum === undefined ? '' : String(signal.maximum) },
  { id: 'activation', label: 'ACTIVE WHEN', minWidth: 136, maxWidth: 370, value: signal => formatMultiplexerActivation(signal, frame?.signals) },
  { id: 'actions', label: '', minWidth: 36, maxWidth: 36, value: () => '' },
];

const derivedColumnDefinitions: readonly SizingColumn<ManualDerivedSignalDefinition>[] = [
  { id: 'derivedName', label: 'NAME', minWidth: DEFINITION_NAME_MIN_WIDTH, maxWidth: 4096, flex: 1, value: (signal) => signal.name },
  { id: 'derivedUnit', label: 'UNIT', minWidth: 112, maxWidth: 4096, value: (signal) => signal.unit },
  { id: 'derivedType', label: 'TYPE', minWidth: 112, maxWidth: 112, value: (signal) => signal.operation.type },
  { id: 'definition', label: 'DEFINITION', minWidth: 280, maxWidth: 4096, flex: 3, value: derivedSummary },
  { id: 'derivedActions', label: '', minWidth: 36, maxWidth: 36, value: () => '' },
];

const saved = (vscode.getState() ?? {}) as { widths?: Record<string, number> };
const allColumns = [...columnDefinitions, ...derivedColumnDefinitions];
function initialWidths(stored?: Readonly<Record<string, number>>): Record<string, number> {
  return Object.fromEntries(allColumns.map((column) => [column.id,
    column.minWidth !== column.maxWidth && Number.isFinite(stored?.[column.id])
      ? Math.max(column.minWidth, Math.min(column.maxWidth, stored![column.id])) : column.minWidth]));
}
let widths = initialWidths(saved.widths);

function derivedSummary(signal: ManualDerivedSignalDefinition): string {
  if (signal.operation.type === 'expression') return signal.operation.expression;
  if (signal.operation.type === 'lookup') return `${signal.operation.input} · ${t('Linear interpolation', '線形補間')} · ${signal.operation.points.length} ${t('points', '点')} · ${signal.operation.outOfRange}`;
  return `${signal.operation.input} · ${signal.operation.filter} · ${signal.operation.timeSeconds}s`;
}

app.innerHTML = `<style>${DESIGN_TOKENS}${BREADCRUMB_STYLES}${FRAME_TAG_STYLES}${FRAME_TOP_STYLES}
*{box-sizing:border-box}body{margin:0;color:var(--vscode-foreground);background:var(--vscode-editor-background);font-family:var(--vscode-font-family)}.toolbar{display:flex;align-items:flex-end;gap:var(--sm-space-md);flex-wrap:wrap}
input,select,button{min-width:0}button{cursor:pointer;background:var(--vscode-button-secondaryBackground)}button:hover{background:var(--vscode-button-secondaryHoverBackground)}.spacer{flex:1}.muted{color:var(--vscode-descriptionForeground);font-size:var(--sm-font-small)}.error{color:var(--vscode-errorForeground);font-size:var(--sm-font-small)}.success{color:var(--vscode-testing-iconPassed);font-size:var(--sm-font-small)}
.bit-heading{display:flex;align-items:center;gap:var(--sm-space-md);margin-top:var(--sm-space-xl)}.bit-heading h2{margin:0}.mux-preview{display:flex;align-items:center;gap:var(--sm-space-xs)}.mux-preview .icon{width:25px;height:25px}.mux-value{min-width:72px;text-align:center;font:var(--sm-font-small) var(--vscode-editor-font-family)}
.bit-layout{border:1px solid var(--vscode-panel-border);border-radius:var(--sm-radius-md);padding:var(--sm-space-md);overflow:auto}.byte-grid{display:grid;grid-template-columns:repeat(8,minmax(70px,1fr));gap:var(--sm-space-sm);min-width:620px}${BIT_TILE_STYLES}.overlap{background:var(--vscode-inputValidation-errorBackground)!important;border-color:var(--vscode-inputValidation-errorBorder)!important}
.signal-header,.signal-row,.derived-header,.derived-row{display:grid;min-width:max-content;align-items:center}.derived-row{align-items:start}.signal-header,.derived-header{position:sticky;top:0;z-index:2;background:var(--vscode-editor-background);border-bottom:1px solid var(--vscode-panel-border)}.head{position:relative;padding:var(--sm-space-md);font-size:var(--sm-font-legacy-10);font-weight:var(--sm-weight-legacy-650);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.resize{position:absolute;right:-3px;top:0;width:7px;height:100%;cursor:col-resize}.cell{position:relative;padding:var(--sm-space-xs);overflow:visible}.cell input,.cell select{width:100%}.resolution{display:flex;align-items:center;gap:var(--sm-space-xs)}.resolution>input{min-width:70px}.icon{display:flex;align-items:center;justify-content:center;min-width:0;padding:var(--sm-space-xs);color:var(--vscode-descriptionForeground);background:transparent}.diagnostics{margin:var(--sm-space-md) 0;padding:var(--sm-space-md) var(--sm-space-md);border:1px solid var(--vscode-inputValidation-errorBorder);background:var(--vscode-inputValidation-errorBackground);border-radius:var(--sm-radius-md)}.diagnostics ul{margin:var(--sm-space-xs) 0 0;padding-left:var(--sm-space-xl)}.hidden{display:none}
.expression-wrap{position:relative}.expression-suggestions{position:static;margin-top:var(--sm-space-xs);max-height:160px;overflow:auto;border:1px solid var(--vscode-widget-border,var(--vscode-panel-border));background:var(--vscode-editorSuggestWidget-background,var(--vscode-editor-background));box-shadow:0 4px 12px #0006}.expression-suggestions button{display:block;width:100%;padding:var(--sm-space-xs) var(--sm-space-md);text-align:left;border:0;border-radius:0;background:transparent}.expression-suggestions button:hover,.expression-suggestions button.active{background:var(--vscode-editorSuggestWidget-selectedBackground,var(--vscode-list-activeSelectionBackground))}
.definition-stack{display:flex;flex-direction:column;gap:var(--sm-space-xs)}.definition-controls{display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:var(--sm-space-xs)}.definition-stack>.secondary{align-self:flex-start}
.invalid-row{box-shadow:inset 3px 0 var(--vscode-inputValidation-errorBorder)}.inline-error{display:block;margin-top:var(--sm-space-xs);color:var(--vscode-errorForeground);font-size:var(--sm-font-caption);white-space:normal}
.icon:hover{color:var(--vscode-foreground)}.icon.danger:hover{color:var(--vscode-errorForeground)}
.signal-row,.derived-row{position:relative;border-left:3px solid transparent}.signal-row{border-left-color:var(--signal-color);min-height:var(--sm-definition-row-height)}.signal-header,.derived-header{border-left:3px solid transparent}.signal-row.is-selected,.derived-row.is-selected{border-left-color:var(--vscode-focusBorder)}.signal-row.invalid-row,.derived-row.invalid-row{border-left-color:var(--vscode-inputValidation-errorBorder)}
.bit.owned{cursor:pointer}.bit.owned:hover{background:color-mix(in srgb,var(--signal-color) 40%,var(--vscode-editor-background))}.bit.is-hovered{outline:1px solid var(--signal-color,var(--vscode-focusBorder));outline-offset:-1px}.bit.is-editing,.bit.is-selected{box-shadow:inset 0 0 0 2px var(--signal-color,var(--vscode-focusBorder))}.bit.is-msb{border-top:3px solid var(--vscode-foreground)}.bit.is-lsb{border-bottom:3px solid var(--vscode-foreground)}.bit-detail{min-height:23px;display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:var(--sm-font-small) var(--vscode-editor-font-family);color:var(--vscode-descriptionForeground);padding:var(--sm-space-xs) 0 0}.bit.overlap{background:var(--vscode-inputValidation-errorBackground)!important;border-color:var(--vscode-inputValidation-errorBorder)!important}.bit:disabled{opacity:1}.definition-summary{cursor:pointer;min-height:29px;line-height:29px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.definition-details[open]>.definition-summary{color:var(--vscode-descriptionForeground)}
.definition-visual{--definition-column-min:180px;--definition-column-gap:var(--sm-space-md)}.definition-preview{min-width:0}.definition-preview svg{display:block;width:100%;height:150px;overflow:visible}.definition-preview text{font:var(--sm-font-caption) var(--vscode-editor-font-family);fill:var(--vscode-descriptionForeground)}.preview-grid{stroke:var(--vscode-panel-border);stroke-width:.6;fill:none}.preview-output,.preview-extension{stroke:var(--vscode-charts-blue);stroke-width:1.7;fill:none}.preview-input{stroke:var(--vscode-descriptionForeground);stroke-dasharray:4 3;stroke-width:1.2;fill:none}.preview-extension{stroke-dasharray:3 3;opacity:.65}.preview-point{fill:var(--vscode-charts-blue);stroke:var(--vscode-editor-background);stroke-width:1;cursor:pointer}.preview-caption{font-size:var(--sm-font-caption);color:var(--vscode-descriptionForeground);margin:0 0 var(--sm-space-xs)}
body{font-size:var(--vscode-font-size,13px)}
.header-fields>.field{flex:0 0 auto;min-width:0}.header-fields>.frame-name-field{flex:1 1 160px;min-width:160px}.e2e-fields{margin-top:var(--sm-space-md)}.header-fields>.e2e-data-id-list{flex:1 1 360px}.e2e-summary{font-size:var(--sm-font-small)}.e2e-details[open] .e2e-summary{display:none}.frame-name-field>input{width:100%!important}.frame-length-field select{width:160px}.header-fields .check-field{height:29px;min-width:90px}
.frame-kind-switch .choice-group{gap:var(--sm-space-2xs);padding:var(--sm-space-2xs);border:1px solid var(--vscode-panel-border);border-radius:var(--sm-radius-legacy-5)}
.frame-kind-switch .choice-group>button{display:inline-flex;align-items:center;gap:var(--sm-space-sm);border:1px solid transparent;border-radius:var(--sm-radius-control);background:transparent}
.frame-kind-switch .choice-group>button:hover:not(:disabled){background:var(--vscode-toolbar-hoverBackground,var(--vscode-list-hoverBackground))}
.frame-kind-switch .choice-group>button[aria-pressed=true]{color:var(--vscode-foreground);background:color-mix(in srgb,var(--frame-kind) var(--kind-fill-chosen),var(--vscode-editor-background));border-color:var(--kind-chosen-line);font-weight:var(--sm-weight-semibold)}
.frame-kind-switch .frame-kind-icon.is-unused{color:var(--vscode-descriptionForeground)}
.frame-card{--sm-control-height:28px;--sm-font-body:var(--sm-font-legacy-14);--sm-font-caption:var(--sm-font-small);padding:var(--sm-space-lg);border:1px solid color-mix(in srgb,var(--frame-kind) var(--kind-line),var(--vscode-editor-background));border-radius:var(--sm-radius-card);background:color-mix(in srgb,var(--frame-kind) var(--kind-fill),var(--vscode-editor-background))}
.frame-card .check-field{height:var(--sm-control-height);min-width:0;font-size:var(--sm-font-body)}.frame-card .check-field input{width:14px;height:14px}.frame-card>.frame-multiplexing-field{margin-left:auto}.frame-card>.field>span:first-child{line-height:var(--sm-space-xl)}
.frame-card :is(input,select)[aria-invalid=true]{box-shadow:0 0 0 1px var(--vscode-inputValidation-errorBorder,var(--vscode-errorForeground))}
.frame-kind-name{margin-left:var(--sm-space-xs);color:var(--frame-kind);font-weight:var(--sm-weight-semibold)}
.definition-page-title>.frame-kind-icon{margin-right:var(--sm-space-xs);vertical-align:-2px}
.signal-header,.signal-row,.derived-header,.derived-row{width:100%;min-width:var(--definition-min-width)}
.cell{min-width:0}.head{padding:var(--sm-space-md) var(--sm-space-xs)}.cell input,.cell select{padding:var(--sm-space-xs) var(--sm-space-xs);font-size:var(--sm-font-small);height:29px}.cell:first-child input,.expression-wrap>input{font-size:inherit}
.cell input[type=number]{font-variant-numeric:tabular-nums}
.resolution>input{flex:1 1 0;min-width:0}
.definition-controls{grid-template-columns:repeat(auto-fit,minmax(min(100%,110px),1fr))}
.definition-stack .field input[type=number]{width:100px;max-width:100%}
.bit-heading{flex-wrap:wrap}.dependency-diagram{max-width:100%}
.bit-details{border:1px solid var(--vscode-panel-border);border-radius:var(--sm-radius-card);margin-top:var(--sm-space-xl);padding:var(--sm-space-md)}.bit-details summary{display:flex;align-items:center;gap:var(--sm-space-lg);cursor:pointer}.bit-minimap{display:block;flex:1;min-width:0}.bit-minimap .byte-grid{min-width:0}.bit-minimap .byte,.bit-minimap .byte-label{display:block}.bit-minimap .bit{cursor:inherit}.bit-minimap .bit.is-msb,.bit-minimap .bit.is-lsb{border-top:1px dashed var(--vscode-panel-border);border-bottom:1px dashed var(--vscode-panel-border)}.bit-details>.bit-layout{margin-top:var(--sm-space-md)}.signal-insert-row{display:grid;grid-template-columns:var(--definition-template);grid-template-rows:minmax(0,1fr);width:100%;min-width:var(--definition-min-width);border-left:3px solid transparent;height:5px;position:relative}.signal-insert-row>span{grid-row:1;align-self:stretch}.signal-insert-row>button.insert-zone{--insert-color:var(--vscode-charts-blue);position:absolute;left:0;right:0;top:-3px;z-index:1;display:flex;align-items:center;justify-content:center;width:auto;height:11px;padding:0;border:0;border-radius:0;background:transparent;opacity:0;overflow:visible;cursor:pointer}.signal-insert-row>button.insert-zone.is-full{--insert-color:var(--vscode-errorForeground)}
.signal-insert-row>button.insert-zone:hover,.signal-insert-row>button.insert-zone:focus-visible{opacity:1;outline:0}.insert-zone::before{content:"";position:absolute;left:0;right:0;top:50%;height:1px;background:var(--insert-color)}.insert-pill{position:relative;pointer-events:none;padding:0 var(--sm-space-lg);height:var(--sm-control-height-compact);line-height:var(--sm-control-height-compact);border-radius:999px;font-size:var(--sm-font-caption);white-space:nowrap;color:color-mix(in srgb,var(--insert-color) 70%,var(--vscode-foreground));background:color-mix(in srgb,var(--insert-color) 18%,var(--vscode-editor-background));border:1px solid color-mix(in srgb,var(--insert-color) 55%,var(--vscode-editor-background))}.signal-row.is-new,.derived-row.is-new{background:color-mix(in srgb,var(--vscode-charts-green) 14%,transparent)}.definition-add-row{position:sticky;left:0;padding:var(--sm-space-sm) var(--sm-space-md)}.signal-row>.cell{align-self:stretch;display:flex;align-items:center}.signal-row>.cell>*{flex:1 1 auto;min-width:0}.derived-row>.cell:last-child{display:flex}.derived-row>.cell:last-child>*{flex:1 1 auto;min-width:0}.column-position{background:color-mix(in srgb,var(--vscode-charts-blue) 6%,transparent)}.column-conversion{background:color-mix(in srgb,var(--vscode-charts-green) 6%,transparent)}.column-range{background:color-mix(in srgb,var(--vscode-charts-orange) 6%,transparent)}
.bit-details[open] > summary > .bit-minimap{display:none}
.bit-details > summary{min-height:28px;border-radius:var(--sm-radius-legacy-3);list-style:none}
.bit-details > summary::-webkit-details-marker{display:none}
.bit-details > summary:hover{background:var(--vscode-list-hoverBackground)}
.bit-details > summary:focus-visible{outline:1px solid var(--vscode-focusBorder);outline-offset:2px}
.bit-summary-label{display:inline-flex;align-items:center;gap:var(--sm-space-xs);flex-shrink:0;white-space:nowrap}
.bit-summary-label .codicon{font-size:var(--sm-font-heading)}
.bit-details[open] .bit-summary-label .codicon{transform:rotate(90deg)}
${FRAME_TABLE_STYLES}
#app{display:flex;min-width:0;min-height:100vh;padding:0}#content{flex:1 1 0;min-width:0}
#signal-details{position:sticky;top:0;align-self:flex-start;height:100vh} .property-fields{padding:0 var(--sm-space-md)}
.value-label-indicator{flex:none;color:var(--vscode-descriptionForeground)}.value-label-indicator[hidden]{display:none}.is-inspected{box-shadow:inset 2px 0 var(--vscode-focusBorder)}

</style><div id="content" class="definition-page"><p class="muted">${t('Loading frame definition…', 'フレーム定義を読み込み中…')}</p></div><aside id="signal-details" hidden><div class="property-fields"></div></aside>`;

const content = document.getElementById('content')!;
let contentWidth = 0;
new ResizeObserver(() => { const width = content.clientWidth; if (width === contentWidth) return; contentWidth = width; if (frameTop?.isConnected) layoutFrameTop(frameTop); }).observe(content);
const propertiesPanel = new EditorSidePanel(document.getElementById('signal-details')!, t('Properties', 'プロパティ'),
  t('Close properties', 'プロパティを閉じる'), t('Resize properties', 'プロパティの幅を変更'), () => {
    inspectSignal(inspectedSignalId);
    const cells = activeRow()?.querySelectorAll<HTMLElement>('[data-control-key]');
    const target = cells && (Array.from(cells).find(cell => cell.dataset.controlKey === lastCellKey) ?? cells[0]);
    restoringCell = true; target?.focus({ preventScroll: true }); restoringCell = false;
  });
const propertiesBody = propertiesPanel.element.querySelector<HTMLElement>('.property-fields')!;


content.addEventListener('focusin', event => {
  const target = event.target as HTMLElement;
  if (!restoringCell && !target.closest('[data-signal-id]') && target.closest('.header-fields,.frame-kind-row')) inspectSignal(undefined, true);
});
content.addEventListener('click', event => {
  const target = event.target as HTMLElement;
  if (target === content || target === frameTop || target.closest('h1') || target.classList.contains('section-heading')) inspectSignal(undefined, true);
});
window.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !isTableComposition(event) && !event.defaultPrevented && inspectedSignalId && propertiesPanel.isOpen) {
    inspectSignal(undefined, true);
  }
});
// ---- Keyboard entry in the Signal tables, as in a spreadsheet ----
// ↑/↓ and Enter/Shift+Enter move within a column, Tab/Shift+Tab along a row and on to the next row, Esc puts back the value
// the cell had. A cell is ready to type into as soon as it is entered (its text is selected); there is no separate edit mode.
// In a cell with choices, ←/→ change the choice, so ↑/↓ always mean "another row".
const ROW_SELECTOR = '.signal-row,.derived-row';
const valueAtFocus = new WeakMap<HTMLElement, string>();
let keyboardMoveAt = 0;
const cellControls = (cell: Element): HTMLElement[] => Array.from(cell.querySelectorAll<HTMLElement>('input,select,button,summary')).filter((element) => element.tabIndex >= 0 && !element.matches(':disabled') && element.getClientRects().length > 0);
function definitionControl(key: string | undefined): HTMLElement | undefined {
  return key === undefined ? undefined : Array.from(content.querySelectorAll<HTMLElement>('[data-control-key]')).find(item => item.dataset.controlKey === key);
}
let definitionVersion = 0;
function enterCell(control: HTMLElement | undefined): void {
  if (!control) return;
  control.focus({ preventScroll: true }); if (control instanceof HTMLInputElement && control.type !== 'checkbox') control.select();
  control.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
/** Leaves the current cell (which commits it and may redraw the table), then enters the cell that had `key`. */
function moveToControl(from: HTMLElement, target: HTMLElement | undefined, otherwise?: () => void): void {
  const key = target?.dataset.controlKey;
  const version = definitionVersion;
  keyboardMoveAt = performance.now();
  from.blur();
  if (!renderPending && target?.isConnected) { enterCell(target); return; }
  requestAnimationFrame(() => {
    if (version !== definitionVersion || (document.activeElement !== document.body && document.activeElement !== from)) return;
    const next = definitionControl(key);
    if (next) enterCell(next); else otherwise?.();
  });
}
content.addEventListener('focusin', (event) => {
  const control = event.target as HTMLElement; if (!control.closest(ROW_SELECTOR)) return;
  if (control instanceof HTMLInputElement || control instanceof HTMLSelectElement) valueAtFocus.set(control, control.value);
  // Reached with Tab: the text is selected, so typing replaces it.
  if (control instanceof HTMLInputElement && control.type !== 'checkbox' && performance.now() - keyboardMoveAt < 150) control.select();
});
content.addEventListener('keydown', event => {
  if (event.defaultPrevented || isTableComposition(event) || event.ctrlKey || event.metaKey || event.altKey) return;
  const control = event.target;
  if (!(control instanceof HTMLElement) || control.closest('.definition-subtable')) return;
  const row = control.closest<HTMLElement>(ROW_SELECTOR);
  if (!row) return;
  if (event.key === 'Escape') {
    const initial = valueAtFocus.get(control);
    if ((control instanceof HTMLInputElement || control instanceof HTMLSelectElement) && restoresOnEscape(initial, control.value)) {
      event.preventDefault(); control.value = initial; control.dispatchEvent(new Event('input', { bubbles: true }));
      if (control instanceof HTMLInputElement) control.select();
    }
    return;
  }
  if (event.key === 'Tab') keyboardMoveAt = performance.now();
  const table = tableOf(row);
  navigateDefinitionTable(event, row, {
    rows: () => tableRows(table), controls: cellControls, move: moveToControl,
    append: from => moveToControl(from, undefined, () => appendOrStop(tableAddButton(table))),
  });
});
// ---- Cells from a spreadsheet, and the value of the cell above ----
// Pasting more than one cell fills the table from the focused cell: across the columns as they are shown, and down the rows,
// adding rows after the last one. Ctrl+D (⌘D) copies the cell above into the focused cell.
type SignalTable = 'signal' | 'derived';
const tableOf = (row: HTMLElement): SignalTable => row.classList.contains('signal-row') ? 'signal' : 'derived';
const tableViewport = (table: SignalTable) => content.querySelector<HTMLElement>(`[data-scroll-key="${table}-table"]`);
const tableAddButton = (table: SignalTable) => tableViewport(table)?.querySelector<HTMLButtonElement>(`button[data-add-row="${table}"]`);
// The rows may be redrawn when the editor adds one or commits a value.
const tableRows = (table: SignalTable) => Array.from(tableViewport(table)?.querySelectorAll<HTMLElement>(`:scope > .${table}-row`) ?? []);
/**
 * The row's values in the order shown: text and number boxes, checkboxes and choices. A choice shown as buttons counts once,
 * as its (hidden) select. Buttons such as delete are not values, so pasted columns never land on them.
 */
const rowFields = (row: Element | undefined): (HTMLInputElement | HTMLSelectElement)[] => !row ? [] : Array.from(row.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input,select'))
  .filter((field) => !field.closest('.definition-subtable') && (field instanceof HTMLSelectElement ? field.dataset.choiceEnhanced !== undefined || field.getClientRects().length > 0 || !!field.parentElement?.querySelector('.choice-group') : field.type !== 'hidden' && field.getClientRects().length > 0));
/** The value the focused control belongs to: itself, or the select behind a choice button. */
const fieldOf = (control: HTMLElement): HTMLInputElement | HTMLSelectElement | undefined => control instanceof HTMLInputElement || control instanceof HTMLSelectElement ? control
  : control.closest('.choice-group')?.parentElement?.querySelector<HTMLSelectElement>('select') ?? undefined;
const fieldValue = (field: HTMLInputElement | HTMLSelectElement): string => field instanceof HTMLInputElement && field.type === 'checkbox' ? String(field.checked) : field.value;
/** Focuses a value: the box itself, or the pressed button of a choice. */
function enterField(field: HTMLInputElement | HTMLSelectElement | undefined): void {
  if (!field) return; const shown = field.getClientRects().length > 0 ? field : field.parentElement?.querySelector<HTMLElement>('.choice-group>button[aria-pressed=true]') ?? undefined; enterCell(shown);
}
const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
let pasteNote: HTMLElement | undefined;
let pasteVersion = 0;
/** A line under the table saying what a paste could not place. It goes away with the next redraw of the editor. */
function showPasteNote(table: SignalTable, text: string): void {
  pasteNote?.remove(); pasteNote = undefined; if (!text) return;
  const wrap = tableViewport(table); if (!wrap) return;
  pasteNote = document.createElement('p'); pasteNote.className = 'paste-note'; pasteNote.setAttribute('role', 'status'); pasteNote.style.cssText = 'margin:var(--sm-space-sm) 0 0;color:var(--vscode-errorForeground)'; pasteNote.textContent = text; wrap.after(pasteNote);
}
/** note: false when the caller says what the paste could not place (the row menu's paste of several rows). */
async function pasteCells(row: HTMLElement, column: number, cells: readonly (readonly string[])[], note = true): Promise<{ refused: number; rowsLeft: number }> {
  const table = tableOf(row);
  const rows = tableRows(table);
  const first = rows.indexOf(row);
  if (first < 0) return { refused: 0, rowsLeft: 0 };
  const initialIds = rows.map(item => item.dataset.signalId);
  const version = definitionVersion;
  const thisPaste = ++pasteVersion;
  const stillEditingTable = () => {
    if (definitionVersion !== version || pasteVersion !== thisPaste || document.hidden) return false;
    const current = tableRows(table);
    return initialIds.every((id, index) => current[index]?.dataset.signalId === id);
  };
  let refused = 0; let rowsLeft = 0;
  for (let r = 0; r < cells.length; r++) {
    if (!tableRows(table)[first + r]) {
      // Past the last row: a row is added, unless the Frame has no free bits (then adding is only done on purpose).
      const add = tableAddButton(table);
      if (!add || add.disabled || isTableFull(add)) { rowsLeft = cells.length - r; break; }
      add.click(); await nextFrame();
      if (!stillEditingTable()) return { refused, rowsLeft };
      if (!tableRows(table)[first + r]) { rowsLeft = cells.length - r; break; }
    }
    for (let c = 0; c < cells[r].length; c++) {
      // Anything right of the last column is dropped.
      const field = rowFields(tableRows(table)[first + r])[column + c]; if (!field) break;
      if (!setCellValue(field, cells[r][c])) refused++;
    }
  }
  await nextFrame();
  if (!stillEditingTable()) return { refused, rowsLeft };
  if (document.activeElement === document.body || tableViewport(table)?.contains(document.activeElement)) {
    enterField(rowFields(tableRows(table)[first])[column]);
  }
  if (note) showPasteNote(table, pasteNotice(refused, rowsLeft));
  return { refused, rowsLeft };
}
// ---- The rows' right-click menu, shared with every definition table ----
bindDefinitionRowMenu(content, target => {
  if (target.closest('.definition-subtable')) return undefined;
  return target.closest<HTMLElement>(ROW_SELECTOR) ?? undefined;
}, {
  rows: () => Array.from(content.querySelectorAll<HTMLElement>(ROW_SELECTOR)),
  actions: row => signalRowActions(row),
  values: row => Array.from(row.querySelectorAll<HTMLElement>(':scope > .cell:not(:last-child)')).map(signalCellValue),
  paste: (row, cells) => void pasteSignalRows(row, cells),
  note: text => { const row = content.querySelector<HTMLElement>(ROW_SELECTOR); if (row) showPasteNote(tableOf(row), text); },
});
/**
 * The row menu's paste: the copied rows go in as new Signals below the row, each placed as an inserted one is (past the
 * Frame's free bits too, as the red insert command does), and their cells are pasted into them. A copied name
 * that is taken becomes a free one; a copied position that would overlap keeps the place the insert gave it.
 */
async function pasteSignalRows(row: HTMLElement, cells: readonly (readonly string[])[]): Promise<void> {
  const table = tableOf(row);
  const ids = () => table === 'signal' ? (frame?.signals ?? []).map(item => item.id) : (frame?.derivedSignals ?? []).map(item => item.id);
  const added: string[] = []; let refused = 0, rowsLeft = 0;
  await asOneStep(async () => {
    let after = row.dataset.signalId;
    for (let r = 0; r < cells.length; r++) {
      const afterRow = tableRows(table).find(item => item.dataset.signalId === after);
      const insert = afterRow && signalRowActions(afterRow).insertBelow;
      // Pasting from the menu is done on purpose, as pressing the red add button: past the free bits it still adds.
      if (!insert) { rowsLeft = cells.length - r; break; }
      const before = new Set(ids()); insert.run(); await nextFrame();
      const id = ids().find(item => !before.has(item)); const fresh = id && tableRows(table).find(item => item.dataset.signalId === id);
      if (!id || !fresh || !frame) { rowsLeft = cells.length - r; break; }
      added.push(id); after = id;
      const placed = frame.signals.find(item => item.id === id); const overlaps = frame ? signalLayoutErrors(frame, frame.signals) : 0;
      const names = new Set((table === 'signal' ? frame.signals : frame.derivedSignals ?? []).filter(item => item.id !== id).map(item => item.name.trim()));
      refused += (await pasteCells(fresh, 0, [cells[r].map((text, c) => c === 0 ? freeName(text, name => names.has(name)) : text)], false)).refused;
      if (placed && frame && signalLayoutErrors(frame, frame.signals) > overlaps) {
        updateSignal(id, current => ({ ...current, byteOffset: placed.byteOffset, bitOffset: placed.bitOffset, lengthBits: placed.lengthBits })); render(); await nextFrame();
      }
    }
  });
  for (const item of tableRows(table)) if (added.includes(item.dataset.signalId ?? '')) item.classList.add('is-new');
  showPasteNote(table, pasteNotice(refused, rowsLeft));
  enterField(rowFields(tableRows(table).find(item => item.dataset.signalId === added[0]))[0]);
}
/** Insert, duplicate and delete of a Signal or Derived Signal row; inserting past the Frame's free bits is red and still adds. */
function signalRowActions(row: HTMLElement): DefinitionRowActions {
  const value = frame; const id = row.dataset.signalId;
  if (!value || !id) return {};
  const remove = (() => { const button = row.querySelector<HTMLButtonElement>(':scope > .cell:last-child button'); return button ? { run: () => button.click() } : undefined; })();
  if (tableOf(row) === 'signal') {
    const index = value.signals.findIndex(item => item.id === id); if (index < 0) return {};
    const place = (signal: ManualSignalDefinition, at: number) => {
      if (!frame) return; addedSignalId = signal.id;
      updateFrame({ signals: [...frame.signals.slice(0, at), signal, ...frame.signals.slice(at)] }); render();
    };
    const insert = (at: number) => ({ run: () => { if (frame) place(newSignalAt(frame, at, uuid()).signal, at); },
      warning: newSignalAt(value, at, 'probe').fits ? undefined : frameFullMessage() });
    return { insertAbove: insert(index), insertBelow: insert(index + 1), remove,
      duplicate: { run: () => { if (frame) place(duplicateSignalAt(frame, index, uuid()).signal, index + 1); },
        warning: duplicateSignalAt(value, index, 'probe').fits ? undefined : frameFullMessage() } };
  }
  const derived = value.derivedSignals ?? [];
  const index = derived.findIndex(item => item.id === id); if (index < 0) return {};
  const place = (signal: ManualDerivedSignalDefinition, at: number) => {
    if (!frame) return; addedSignalId = signal.id;
    const list = frame.derivedSignals ?? [];
    updateFrame({ derivedSignals: [...list.slice(0, at), signal, ...list.slice(at)] }); render();
  };
  const copy = () => {
    const original = derived[index]; const names = new Set(derived.map(item => item.name.trim()));
    let n = 2; while (names.has(`${original.name.trim()}_${n}`)) n++;
    return { ...structuredClone(original), id: uuid(), name: `${original.name.trim()}_${n}` };
  };
  return { insertAbove: { run: () => place(createManualDerivedSignal(uuid()), index) }, insertBelow: { run: () => place(createManualDerivedSignal(uuid()), index + 1) },
    duplicate: { run: () => place(copy(), index + 1) }, remove };
}
content.addEventListener('paste', event => {
  const control = event.target;
  if (event.defaultPrevented || !(control instanceof HTMLElement) || control.closest('.definition-subtable')) return;
  const row = control.closest<HTMLElement>(ROW_SELECTOR);
  if (!row) return;
  const field = fieldOf(control);
  const column = field ? rowFields(row).indexOf(field) : -1;
  if (column < 0) return;
  const cells = readDefinitionTablePaste(event.clipboardData?.getData('text/plain') ?? '');
  if (!cells) { event.preventDefault(); showPasteNote(tableOf(row), definitionPasteLimitMessage()); return; }
  // Ordinary one-cell text stays with the native editor.
  if (cells.length === 0 || (cells.length === 1 && cells[0].length === 1)) return;
  event.preventDefault(); void pasteCells(row, column, cells);
});
content.addEventListener('keydown', event => {
  if (event.defaultPrevented || isTableComposition(event) || event.altKey || event.shiftKey || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'd') return;
  const control = event.target;
  if (!(control instanceof HTMLElement) || control.closest('.definition-subtable')) return;
  const row = control.closest<HTMLElement>(ROW_SELECTOR);
  if (!row) return;
  const field = fieldOf(control);
  const column = field ? rowFields(row).indexOf(field) : -1;
  if (!field || column < 0) return;
  const table = tableOf(row);
  const rows = tableRows(table);
  const above = rowFields(rows[rows.indexOf(row) - 1])[column];
  if (!above) return;
  event.preventDefault(); event.stopPropagation();
  setCellValue(field, fieldValue(above));
  moveToControl(control, control);
});
const template = (columns: readonly { readonly id: string }[]) => columns.map((column) => {
  const flex = allColumns.find((item) => item.id === column.id)?.flex;
  return flex ? `minmax(${Math.round(widths[column.id])}px,${flex}fr)` : `${Math.round(widths[column.id])}px`;
}).join(' ');
function setTableMinimum(table: HTMLElement, columns: readonly { readonly id: string }[]): void {
  table.style.setProperty('--definition-min-width', `${columns.reduce((sum, column) => sum + widths[column.id], 3)}px`);
}
function applyTableWidths(columns: readonly { readonly id: string }[], selector: string): void {
  for (const row of Array.from(document.querySelectorAll<HTMLElement>(selector))) {
    row.style.gridTemplateColumns = template(columns);
    if (row.parentElement) { setTableMinimum(row.parentElement, columns); row.parentElement.style.setProperty('--definition-template', template(columns)); }
  }
}
/** No resizable column cuts off its header or cell values: widen overflowing ones after each render. */
function fitRenderedColumns(): void {
  const tables: [readonly SizingColumn<unknown>[], string, string][] = [
    [signalColumns() as readonly SizingColumn<unknown>[], '.signal-header', '.signal-row'],
    [derivedColumnDefinitions as readonly SizingColumn<unknown>[], '.derived-header', '.derived-row'],
  ];
  for (const [columns, headerSelector, rowSelector] of tables) {
    const header = app.querySelector<HTMLElement>(headerSelector); if (!header) continue; let changed = false;
    columns.forEach((column, index) => {
      if (column.minWidth === column.maxWidth) return;
      const head = header.children[index] as HTMLElement | undefined; if (!head) return;
      const cells = [head, ...Array.from(app.querySelectorAll<HTMLElement>(rowSelector)).map((row) => row.children[index] as HTMLElement).filter(Boolean)];
      const width = widthToFit(cells, head.getBoundingClientRect().width);
      if (width !== undefined) { widths[column.id] = Math.max(widths[column.id] ?? 0, width); changed = true; }
    });
    if (changed) applyTableWidths(columns, `${headerSelector},${rowSelector}`);
  }
}
const persist = () => { vscode.setState({ widths }); if (!independent) vscode.postMessage({ type: 'saveViewState', widths }); };
const signalColumns = () => frame?.multiplexing ? columnDefinitions : columnDefinitions.filter((column) => column.id !== 'activation');

function changed(record = true): void {
  if (record) remember();
  editRevision++;
  if (independent) setIndependentDirty(true);
  serverDiagnostics = [];
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(saveFrame, 150);
}
function remember(): void {
  // Typing in one field without a pause is one step, as in a text editor.
  const source = document.activeElement;
  const typing = source instanceof HTMLInputElement || source instanceof HTMLTextAreaElement;
  const typed = typingSteps.joins(source, typing, performance.now());
  if (frame) history.record(frame, joinsOneStep() || typed);
}
function resetHistory(): void { history.reset(frame); typingSteps.clear(); }
function stepHistory(redo: boolean): void {
  if (!frame) return;
  const target = history.step(redo); if (!target) return;
  frame = target; typingSteps.clear();
  editingSignalId = undefined; changed(false); refreshDependencyDiagram(); render(); inspectSignal(inspectedSignalId);
}
bindDefinitionHistory(stepHistory);
function updateFrame(patch: Partial<ManualFrameDefinition>): void { if (frame) { frame = { ...frame, ...patch }; changed(); } }
function updateSignal(id: string, transform: (signal: ManualSignalDefinition) => ManualSignalDefinition): void {
  if (frame) { frame = { ...frame, signals: frame.signals.map((signal) => signal.id === id ? transform(signal) : signal) }; changed(); }
}
function updateMultiplexerActivation(id: string, text: string): void {
  if (!frame) return;
  const edit = activationEdit(text);
  if (!edit) return;
  const replaceRoot = edit.multiplexing?.type === 'multiplexer' && !hasAdvancedActivation(frame);
  updateFrame({ signals: frame.signals.map(signal => signal.id === id ? { ...signal, multiplexing: undefined, activeWhen: undefined, ...edit }
    : replaceRoot && signal.multiplexing?.type === 'multiplexer' ? { ...signal, multiplexing: undefined } : signal) });
}
function activationEdit(text: string): Pick<ManualSignalDefinition, 'multiplexing' | 'activeWhen'> | undefined {
  const signals = frame?.signals ?? [];
  const value = text.trim();
  if (!value || /^always$/i.test(value)) return {};
  const byName = new Map(signals.map(signal => [signal.name, signal]));
  const keyed = /^(Multiplexer\s+)?\[([^\]]+)\]\s*=\s*([^;]+?)(?:;\s*([\s\S]+))?$/i.exec(value);
  const selector = keyed && byName.get(keyed[2]);
  const range = keyed && parseMultiplexerActivation(keyed[3]);
  if (keyed && selector && isMultiplexer(selector) && range?.type === 'conditional') {
    const activeWhen = keyed[4];
    if (activeWhen && !compileFrameCondition(activeWhen, byName)) return undefined;
    return { multiplexing: { ...range, selectorId: selector.id, ...(keyed[1] ? { isMultiplexer: true } : {}) }, activeWhen };
  }
  const combined = /^([^;]+);\s*([\s\S]+)$/.exec(value);
  const mux = parseMultiplexerActivation(combined?.[1] ?? value);
  if (mux && (!combined || compileFrameCondition(combined[2], byName))) return { multiplexing: mux, activeWhen: combined?.[2] };
  return compileFrameCondition(value, byName) ? { activeWhen: value } : undefined;
}
function updateDerivedSignal(id: string, transform: (signal: ManualDerivedSignalDefinition) => ManualDerivedSignalDefinition): void {
  if (frame) { frame = { ...frame, derivedSignals: (frame.derivedSignals ?? []).map((signal) => signal.id === id ? transform(signal) : signal) }; changed(); refreshDependencyDiagram(); }
}
function uuid(): string { return `signal-${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}`; }

function inputField(label: string, value: string, onChange: (value: string) => void, options: { type?: string; width?: string; disabled?: boolean } = {}): HTMLElement {
  const input = document.createElement('input'); input.type = options.type ?? 'text'; input.value = value; input.style.width = options.width ?? '150px'; input.disabled = options.disabled ?? false;
  input.addEventListener('change', () => { onChange(input.value); serverDiagnostics = []; render(); });
  return field(label, input);
}

function render(): void {
  if (renderPending) return;
  renderPending = true;
  const viewport = { windowX: window.scrollX, windowY: window.scrollY };
  requestAnimationFrame(() => { renderPending = false; tagField.keep(() => renderNow(viewport)); });
}

/** The source being typed in the Source field ("Enter SA…"), until it is a valid address or given up. */
let enteringSource: { text: string } | undefined;
/** Set by `init` for a Frame just registered: the next render focuses and selects its ID. */
let focusIdentity = false;
/** CAN ID or J1939 PGN: chosen before the rest, which follows from it. The button of the kind the Frame has is in its colour. */
function idKindSwitch(pluginOwned: boolean, nodes: ReadonlyMap<number, string>): HTMLElement {
  const kind = document.createElement('select'); kind.setAttribute('aria-label', t('ID kind', 'ID の種類')); kind.disabled = pluginOwned; kind.dataset.controlKey = 'frame:kind';
  const pgn = !!frame && usesJ1939(frame);
  for (const [value, text] of [['can', 'CAN ID'], ['pgn', 'J1939 PGN']] as const) { const option = document.createElement('option'); option.value = value; option.textContent = text; option.selected = (value === 'pgn') === pgn; kind.appendChild(option);
    if (value === 'pgn' && !pgn && ownNetwork() && !protocolAllowsPgn(protocolOf(ownNetwork()!))) { option.disabled = true; option.title = t(`Not available: the protocol is ${protocolOf(ownNetwork()!)}`, `プロトコルが ${protocolOf(ownNetwork()!)} のため選べません`); } }
  kind.addEventListener('change', () => { switchIdKind(kind.value === 'pgn', nodes); serverDiagnostics = []; render(); });
  const host = document.createElement('div'); host.append(kind); enhanceChoiceSelect(kind);
  host.querySelectorAll('button').forEach((button) => button.prepend(frameKindIcon(button.dataset.choiceValue === 'pgn' ? 'pgn' : 'standard')));
  return host;
}
/** The network, where there is a choice: those the Frame does not fit say why and cannot be chosen. */
function networkField(pluginOwned: boolean): HTMLElement | undefined {
  if (!frame || networks.length < 2 || pluginOwned) return undefined;
  const host = document.createElement('label'); host.className = 'frame-network';
  const caption = document.createElement('span'); caption.textContent = t('Network', 'ネットワーク');
  const select = document.createElement('select'); select.dataset.controlKey = 'frame:network'; const own = ownNetwork();
  for (const network of networks) {
    const misfit = network === own ? undefined : networkMisfit(frame, network);
    const option = new Option(!misfit ? network.name : misfit === 'pgn' ? t(`${network.name} (no PGN)`, `${network.name}（PGN 不可）`) : t(`${network.name} (no CAN FD)`, `${network.name}（CAN FD 不可）`), network.id);
    option.disabled = !!misfit; option.selected = network === own; select.add(option);
  }
  select.addEventListener('change', () => { updateFrame({ networkId: select.value === networks[0].id ? undefined : select.value }); serverDiagnostics = []; render(); });
  host.append(caption, select); return host;
}
/** The fields that say which frames a Frame matches: a CAN ID, or a PGN and its source. */
function identityFields(pluginOwned: boolean, nodes: ReadonlyMap<number, string>): HTMLElement[] {
  if (!frame) return [];
  const current = frame;
  const pgnKind = usesJ1939(current);
  const invalid = (codes: readonly string[]) => validationDiagnostics().some((item) => codes.includes(item.code));
  if (!pgnKind) {
    const canId = inputField('CAN ID', formatCanId(current.canId, current.extended), (value) => {
      const parsed = parseCanId(value); updateFrame(parsed ?? { canId: Number.NaN, extended: false });
    }, { width: '108px', disabled: pluginOwned });
    const input = canId.querySelector('input')!; input.dataset.identityInput = '';
    if (!Number.isInteger(current.canId) || invalid(['FRAME_CAN_ID_RANGE', 'FRAME_CAN_ID_DUPLICATE'])) input.setAttribute('aria-invalid', 'true');
    // Standard or Extended beside the caption: what the ID as written makes of the Frame.
    const name = document.createElement('span'); name.className = 'frame-kind-name'; name.id = 'frame-kind-name'; canId.querySelector('span')!.append(name);
    input.setAttribute('aria-label', 'CAN ID'); input.setAttribute('aria-describedby', name.id);
    return [canId];
  }
  // A J1939 Frame: the PGN, and where it comes from. The priority stays in the CAN ID as it is.
  const valid = Number.isInteger(current.canId) && current.extended;
  const pgn = inputField('PGN', valid ? pgnText(j1939Pgn(current.canId)) : '', (value) => {
    const text = value.trim().replace(/^0x/i, '');
    const parsed = /^[0-9a-f]{1,5}$/i.test(text) ? Number.parseInt(text, 16) : Number.NaN;
    if (!(parsed >= 0 && parsed <= 0x3ffff)) { updateFrame({ canId: Number.NaN }); return; }
    const base = frame!.canId; const known = Number.isInteger(base) && frame!.extended;
    updateFrame({ extended: true, canId: j1939CanId(known ? j1939Priority(base) : J1939_DEFAULT_PRIORITY, parsed, frame!.j1939Source ?? (known ? j1939SourceAddress(base) : J1939_ANY_SOURCE_ADDRESS), known ? base : undefined) });
  }, { width: '72px', disabled: pluginOwned });
  const pgnInput = pgn.querySelector('input')!; pgnInput.dataset.identityInput = '';
  if (!valid || invalid(['FRAME_CAN_ID_RANGE', 'FRAME_CAN_ID_DUPLICATE', 'FRAME_PGN_DUPLICATE', 'FRAME_J1939_ID'])) pgnInput.setAttribute('aria-invalid', 'true');
  return [pgn, sourceField(pluginOwned, nodes)];
}
/** Source: any source, a node that has a source address, or an address typed in place. */
function sourceField(pluginOwned: boolean, nodes: ReadonlyMap<number, string>): HTMLElement {
  const caption = t('Source', '送信元');
  if (enteringSource) {
    const input = document.createElement('input'); input.value = enteringSource.text; input.placeholder = '00–FF'; input.style.width = '72px';
    input.setAttribute('aria-label', caption); input.dataset.sourceInput = '';
    const parse = (text: string) => { const value = text.trim().replace(/^0x/i, ''); return /^[0-9a-f]{1,2}$/i.test(value) ? Number.parseInt(value, 16) : undefined; };
    const mark = () => { const ok = parse(input.value) !== undefined || !input.value.trim(); if (ok) input.removeAttribute('aria-invalid'); else input.setAttribute('aria-invalid', 'true'); };
    if (enteringSource.text) mark();
    input.addEventListener('input', () => { enteringSource = { text: input.value }; input.removeAttribute('aria-invalid'); });
    input.addEventListener('change', () => {
      const address = parse(input.value);
      if (address === undefined) { mark(); return; }
      enteringSource = undefined; setSource(address, nodes); serverDiagnostics = []; render();
    });
    input.addEventListener('keydown', (event) => { if (event.key === 'Escape') { event.preventDefault(); enteringSource = undefined; render(); } });
    input.addEventListener('blur', () => { if (!input.value.trim() && enteringSource) { enteringSource = undefined; render(); } });
    requestAnimationFrame(() => { if (input.isConnected && document.activeElement !== input) input.focus(); });
    return field(caption, input);
  }
  const source = frame?.j1939Source;
  const select = document.createElement('select'); select.setAttribute('aria-label', caption); select.dataset.sourceSelect = ''; select.disabled = pluginOwned;
  const add = (value: string, text: string, selected = false) => { const option = document.createElement('option'); option.value = value; option.textContent = text; option.selected = selected; select.appendChild(option); };
  add('any', t('Any', '指定なし'), source === undefined);
  for (const [address, name] of [...nodes].sort((a, b) => a[0] - b[0])) add(`sa:${address}`, `${name} (${sourceAddressText(address)})`, source === address);
  if (source !== undefined && !nodes.has(source)) add(`sa:${source}`, `SA ${sourceAddressText(source)}`, true);
  add('enter', t('Enter SA…', 'SA を入力…'));
  if (validationDiagnostics().some((item) => item.code === 'FRAME_J1939_SOURCE' || item.code === 'FRAME_PGN_DUPLICATE')) select.setAttribute('aria-invalid', 'true');
  select.addEventListener('change', () => {
    if (select.value === 'enter') { enteringSource = { text: '' }; render(); return; }
    setSource(select.value === 'any' ? undefined : Number(select.value.slice(3)), nodes); serverDiagnostics = []; render();
  });
  return field(caption, select);
}
/** Sets the source a J1939 Frame matches (undefined: any), in its CAN ID too; a node's address makes it the sending node. */
function setSource(address: number | undefined, nodes: ReadonlyMap<number, string>): void {
  if (!frame) return;
  const base = Number.isInteger(frame.canId) && frame.extended ? frame.canId : j1939CanId(J1939_DEFAULT_PRIORITY, 0xf000, J1939_ANY_SOURCE_ADDRESS);
  const canId = ((base & ~0xff) | (address ?? J1939_ANY_SOURCE_ADDRESS)) >>> 0;
  const node = address === undefined ? undefined : nodes.get(address);
  updateFrame({ canId, extended: true, j1939Source: address, ...(node ? { transmitter: node } : {}) });
}
/**
 * CAN ID → J1939 PGN takes the PGN and source from the CAN ID (FE: any source); J1939 PGN → CAN ID keeps the whole
 * CAN ID. Either way the Frame format follows the kind.
 */
function switchIdKind(pgn: boolean, nodes: ReadonlyMap<number, string>): void {
  if (!frame) return;
  enteringSource = undefined;
  const attributes = usesJ1939(frame) || pgn ? withAttribute(frame.attributes, 'VFrameFormat', undefined) : frame.attributes;
  if (!pgn) { updateFrame({ j1939: undefined, j1939Source: undefined, attributes }); return; }
  const id = Number.isInteger(frame.canId) ? frame.canId : 0;
  const canId = frame.extended && Number.isInteger(frame.canId) ? id : j1939CanId(J1939_DEFAULT_PRIORITY, j1939Pgn(id), J1939_ANY_SOURCE_ADDRESS);
  const address = j1939SourceAddress(canId); const source = address === J1939_ANY_SOURCE_ADDRESS ? undefined : address;
  const node = source === undefined ? undefined : nodes.get(source);
  // A parameter group is up to 8 bytes only on Classical CAN.
  updateFrame({ ...(frame.frameLength <= 8 ? { canFd: undefined } : {}), canId, extended: true, j1939: true, j1939Source: source, attributes, ...(node ? { transmitter: node } : {}) });
}

function renderFrameHeader(): void {
  if (!frame) return;
  const openList = (level: string) => () => vscode.postMessage({ type: 'openList', level });
  // Every step above the Frame links to a Frame definitions page: the workspace's, a group's, or the list this Frame is in.
  const nodes = nodesBySourceAddress(propertyCatalog.nodes);
  const label = `${frameIdText(frame)} ${frame.name}`;
  const title = definitionPageTitle([...crumbs.map((crumb) => ({ label: crumb.label, open: crumb.level === undefined ? undefined : openList(crumb.level) })), { label: t('Frame Definitions', 'フレーム定義'), open: openList(listLevel) }, { label }]);
  const fields = headerFields(); fields.classList.add('frame-card');
  const titleIcon = document.createElement('span'); title.lastChild!.before(titleIcon);
  const pluginOwned = frame.origin?.type === 'plugin';
  const identity = identityFields(pluginOwned, nodes);
  fields.append(...identity, inputField(t('Frame name', 'フレーム名'), frame.name, (value) => updateFrame({ name: value }), { width: '100%' }));
  fields.children[identity.length].classList.add('frame-name-field');
  const lengthField = document.createElement('label'); lengthField.className = 'field'; lengthField.innerHTML = `<span>${t('Frame length', 'フレーム長')}</span>`;
  const length = document.createElement('select');
  lengthField.classList.add('frame-length-field');
  // Up to 8 bytes there is a CAN FD choice too; a parameter group of that length is always a Classical CAN one.
  const isFd = isFdFrame(frame); const allowsFd = pluginOwned || !ownNetwork() || busTypeAllowsFd(busTypeOf(ownNetwork()!)); const shortFd = !usesJ1939(frame) || (isFd && frame.frameLength <= 8);
  const addLength = (value: number, fd: boolean) => {
    const option = new Option(`${value} bytes${fd ? ' (CAN FD)' : ''}`, `${value}${fd && value <= 8 ? ' fd' : ''}`); option.selected = frame!.frameLength === value && isFd === fd;
    if (fd && !allowsFd && !option.selected) { option.disabled = true; option.title = t('Not available: the bus type is CAN', 'バス種別が CAN のため選べません'); }
    length.add(option);
  };
  for (let value = 0; value <= 8; value++) addLength(value, false);
  if (shortFd) for (let value = frame.frameLength === 0 && isFd ? 0 : 1; value <= 8; value++) addLength(value, true);
  for (const value of [12, 16, 20, 24, 32, 48, 64]) addLength(value, true);
  length.addEventListener('change', () => { const [bytes, fd] = length.value.split(' '); updateFrame({ frameLength: Number(bytes), canFd: fd ? true : undefined }); serverDiagnostics = []; render(); }); lengthField.appendChild(length); fields.appendChild(lengthField);
  const multiplexingField = document.createElement('label'); multiplexingField.className = 'field frame-multiplexing-field';
  const multiplexingCaption = document.createElement('span'); multiplexingCaption.textContent = 'Multiplexing';
  const multiplexingControl = document.createElement('span'); multiplexingControl.className = 'check-field';
  const multiplexing = document.createElement('input'); multiplexing.type = 'checkbox'; multiplexing.checked = frame.multiplexing === true;
  const multiplexingText = document.createElement('span'); multiplexingText.textContent = multiplexing.checked ? 'ON' : 'OFF';
  multiplexing.addEventListener('change', () => { updateFrame({ multiplexing: multiplexing.checked || undefined, ...(!multiplexing.checked ? { signals: frame?.signals.map((signal) => ({ ...signal, multiplexing: undefined, activeWhen: undefined })) } : {}) }); multiplexerPreview = 0; activationPreviewText = ''; render(); });
  multiplexingControl.append(multiplexing, multiplexingText); multiplexingField.append(multiplexingCaption, multiplexingControl);
  if (pluginOwned) { const ownership = document.createElement('div'); ownership.className = 'muted'; const pluginId = frame.origin?.type === 'plugin' ? frame.origin.pluginId : ''; ownership.textContent = t(`Provided by ${pluginId}`, `${pluginId} が提供`); fields.appendChild(ownership); }
  fields.appendChild(inputField(t('Expected period (ms)', '期待周期 (ms)'), frame.expectedPeriodMs === undefined ? '' : String(frame.expectedPeriodMs), (value) => updateFrame({ expectedPeriodMs: value.trim() ? Number(value) : undefined }), { width: '100px' }));
  // How the Frame is sent; left automatic, each log estimates it (shown in its frame timing).
  const sendModeField = document.createElement('label'); sendModeField.className = 'field frame-send-mode-field'; sendModeField.innerHTML = `<span>${t('Send mode', '送信モード')}</span>`;
  const sendMode = document.createElement('select'); sendMode.setAttribute('aria-label', t('Send mode', '送信モード'));
  for (const [value, label] of [['', t('Automatic (estimated from each log)', '自動（ログから推定）')], ['periodic', t('Periodic', '周期')], ['event', t('On events', 'イベント')], ['mixed', t('Periodic + events', '周期＋イベント')]] as const) { const option = document.createElement('option'); option.value = value; option.textContent = label; option.selected = (frame.sendMode ?? '') === value; sendMode.appendChild(option); }
  sendMode.addEventListener('change', () => updateFrame({ sendMode: sendMode.value === 'periodic' || sendMode.value === 'event' || sendMode.value === 'mixed' ? sendMode.value : undefined }));
  sendModeField.appendChild(sendMode); fields.append(sendModeField, multiplexingField);
  const kindSwitch = idKindSwitch(pluginOwned, nodes);
  const showKind = (kind: FrameKind) => {
    setFrameKindIcon(titleIcon, kind, t); kindSwitch.className = `frame-kind-switch is-${kind}`;
    fields.classList.remove('is-standard', 'is-extended', 'is-pgn'); fields.classList.add(`is-${kind}`);
    const canIcon = kindSwitch.querySelector<HTMLElement>('[data-choice-value=can]>.frame-kind-icon')!; setFrameKindIcon(canIcon, kind === 'extended' ? 'extended' : 'standard'); canIcon.classList.toggle('is-unused', kind === 'pgn');
    const name = fields.querySelector('.frame-kind-name'); if (name) name.textContent = frameKindLabel(kind, t);
  };
  // Marked as J1939, the Frame is edited as a PGN, whatever its ID is meanwhile.
  showKind(usesJ1939(frame) ? 'pgn' : frameKind(frame));
  // The kind follows a CAN ID while it is typed; the Frame itself changes when it is entered.
  if (!usesJ1939(frame)) fields.querySelector<HTMLInputElement>('[data-identity-input]')?.addEventListener('input', (event) => { const parsed = parseCanId((event.target as HTMLInputElement).value); if (frame && parsed) showKind(frameKind({ ...frame, ...parsed })); });
  // Laid out once in the page, and again when its width or the tags change.
  frameTop = document.createElement('div'); frameTop.className = 'frame-top'; const kindRow = document.createElement('div'); kindRow.className = 'frame-kind-row'; kindRow.append(kindSwitch, ...[networkField(pluginOwned) ?? []].flat());
  frameTop.append(title, kindRow, tagField.element); content.append(frameTop, fields); tagField.show(frame.tags ?? []);

  const bitHeading = document.createElement('div'); bitHeading.className = 'bit-heading';
  if (frame.multiplexing && hasAdvancedActivation(frame)) {
    const data = el('input'); data.value = activationPreviewText; data.placeholder = '00 00';
    data.dataset.controlKey = 'bit:preview';
    data.oninput = () => data.setCustomValidity('');
    data.onchange = () => {
      if (!parseHexBytes(data.value)) {
        data.setCustomValidity(t('Enter up to 64 hexadecimal bytes.', '16進数で64バイトまで入力してください。')); data.reportValidity(); return;
      }
      activationPreviewText = data.value.trim(); render();
    };
    bitHeading.append(field(t('Preview data (hex)', 'プレビュー データ（16進）'), data));
  } else if (frame.multiplexing) {
    const selector = frame.signals.find((signal) => signal.multiplexing?.type === 'multiplexer'); const maximum = selector ? Math.min(2 ** Math.min(selector.lengthBits, 32) - 1, Number.MAX_SAFE_INTEGER) : 0;
    multiplexerPreview = Math.max(0, Math.min(maximum, multiplexerPreview));
    const preview = document.createElement('span'); preview.className = 'mux-preview';
    const previous = iconButton('chevron-left', t('Previous Multiplexer value', '前のMultiplexer値'), () => { multiplexerPreview = Math.max(0, multiplexerPreview - 1); render(); }); previous.disabled = multiplexerPreview <= 0;
    const value = document.createElement('span'); value.className = 'mux-value'; value.textContent = `MUX ${multiplexerPreview}`;
    const next = iconButton('chevron-right', t('Next Multiplexer value', '次のMultiplexer値'), () => { multiplexerPreview = Math.min(maximum, multiplexerPreview + 1); render(); }); next.disabled = multiplexerPreview >= maximum;
    preview.append(previous, value, next); bitHeading.appendChild(preview);
  }
  const bitDetails = document.createElement('details'); bitDetails.className = 'bit-details'; bitDetails.open = bitLayoutExpanded;
  const summary = document.createElement('summary');
  summary.dataset.controlKey = 'bit:summary';
  const summaryLabel = document.createElement('span'); summaryLabel.className = 'bit-summary-label';
  const chevron = document.createElement('span'); chevron.className = 'codicon codicon-chevron-right'; chevron.setAttribute('aria-hidden', 'true');
  const summaryText = document.createElement('span');
  const updateSummary = () => { summaryText.textContent = bitDetails.open ? t('Bit layout', 'ビット配置') : t('Byte layout', 'バイト配置'); summary.setAttribute('aria-label', summaryText.textContent); };
  updateSummary();
  summaryLabel.append(chevron, summaryText); summary.appendChild(summaryLabel);
  const mini = document.createElement('span'); mini.className = 'bit-minimap';
  const miniGrid = document.createElement('span'); miniGrid.className = 'byte-grid'; mini.append(miniGrid);
  let byteCells: HTMLElement | undefined;
  for (let byte = 0; byte < frame.frameLength; byte++) {
    if (byte % 8 === 0) {
      const last = Math.min(byte + 7, frame.frameLength - 1);
      const box = document.createElement('span'); box.className = 'byte'; const label = document.createElement('span'); label.className = 'byte-label'; label.textContent = last > byte ? `BYTE ${byte}–${last}` : `BYTE ${byte}`;
      byteCells = document.createElement('span'); byteCells.className = 'bits'; box.append(label, byteCells); miniGrid.appendChild(box);
    }
    const swatch = document.createElement('span'); swatch.className = 'bit';
    const owners = frame.signals.filter((signal) => signalBitEndpoints(signal).start !== undefined && (!frame?.multiplexing || previewActive(signal)) && occupiedBits(signal).some((bit) => Math.floor(bit / 8) === byte));
    if (owners[0]) { swatch.classList.add('owned'); swatch.style.setProperty('--signal-color', definitionSignalColor(owners[0].id)); }
    swatch.title = `BYTE ${byte} · ${owners.length ? owners.map((signal) => signal.name).join(' / ') : t('Unassigned', '未割り当て')}`; swatch.setAttribute('aria-label', swatch.title);
    bitOwners.set(swatch, owners.map((signal) => signal.id));
    swatch.addEventListener('mouseenter', () => { hoveredSignalId = owners[0]?.id; hoveredByteSignalIds = owners.map((signal) => signal.id); updateLinkedHighlights(); });
    swatch.addEventListener('mouseleave', () => { hoveredSignalId = undefined; hoveredByteSignalIds = []; updateLinkedHighlights(); });
    byteCells!.appendChild(swatch);
  }
  summary.appendChild(mini); bitDetails.append(summary); if (bitHeading.childElementCount) bitDetails.append(bitHeading); bitDetails.append(buildBitLayout(frame)); bitDetails.addEventListener('toggle', () => { bitLayoutExpanded = bitDetails.open; updateSummary(); }); content.appendChild(bitDetails);

}
function renderDerivedSection(): void {
  if (!frame) return;
  const addDerived = addRowButton(t('+ Add Derived Signal', '＋ 派生シグナルを追加'), () => { expandedDerivedId = uuid(); addedSignalId = expandedDerivedId; if (frame) updateFrame({ derivedSignals: [...(frame.derivedSignals ?? []), createManualDerivedSignal(expandedDerivedId)] }); render(); });
  addDerived.dataset.addRow = 'derived';
  const derivedTable = buildDerivedTable(frame); derivedTable.appendChild(addRow(addDerived));
  content.append(definitionTableHeading('DERIVED SIGNALS'), derivedTable);
}

function renderNow(viewport: { windowX: number; windowY: number }): void {
  if (!frame) return;
  if (inspectedSignalId && !frame.signals.some(item => item.id === inspectedSignalId) && !frame.derivedSignals?.some(item => item.id === inspectedSignalId)) inspectedSignalId = undefined;
  const view = { ...captureRenderView(), ...viewport };
  previewDisposers.splice(0).forEach((dispose) => dispose());
  bitOwners.clear();
  hoveredSignalId = undefined; hoveredByteSignalIds = [];
  const data = activationPreviewText ? parseHexBytes(activationPreviewText) : undefined;
  previewActivation = hasAdvancedActivation(frame) ? (data && frameActivation(frame, data)) ?? (() => true) : undefined;
  content.replaceChildren();
  if (!independent) renderFrameHeader();
  const add = addRowButton(t('+ Add Signal', '＋ シグナルを追加'), () => { if (!frame) return; const added = newSignalAt(frame, frame.signals.length, uuid()).signal; addedSignalId = added.id; updateFrame({ signals: [...frame.signals, added] }); render(); });
  add.dataset.addRow = 'signal';
  if (!newSignalAt(frame, frame.signals.length, 'probe').fits) { add.classList.add('is-full'); add.title = frameFullMessage(); }
  if (!independent) content.append(definitionTableHeading('SIGNALS'));
  const signalTable = buildSignalTable(frame); signalTable.appendChild(addRow(add)); content.append(signalTable);
  if (!independent) renderDerivedSection();
  else {
    discardIndependent.hidden = !independentDirty;
    content.append(discardIndependent);
  }
  const validation = validationDiagnostics();
  if (validation.length) content.appendChild(buildDiagnostics(validation));
  content.querySelectorAll<HTMLElement>('.header-fields input,.header-fields select').forEach((control, index) => { control.dataset.controlKey = `frame:${index}`; });
  content.querySelectorAll<HTMLSelectElement>('select[data-finite-choice]').forEach((select) => enhanceChoiceSelect(select));
  inspectSignal(inspectedSignalId);
  restoreRenderView(view);
  // A Frame just registered: its ID is typed first.
  if (focusIdentity) { focusIdentity = false; const input = content.querySelector<HTMLInputElement>('[data-identity-input]'); input?.focus(); input?.select(); }
  if (independent && initialSignal !== undefined) {
    const selection = initialSignal;
    initialSignal = undefined;
    if (selection === '') add.click();
    else content.querySelector<HTMLInputElement>(`.signal-row[data-signal-id="${CSS.escape(selection)}"] input`)?.focus({ preventScroll:true });
  }
  fitRenderedColumns();
  columnHover.refresh();
  updateLinkedHighlights();
}

function captureRenderView(): RenderViewState {
  const scrollAreas: Record<string, { left: number; top: number }> = {};
  document.querySelectorAll<HTMLElement>('[data-scroll-key]').forEach((element) => {
    const key = element.dataset.scrollKey;
    if (key) scrollAreas[key] = { left: element.scrollLeft, top: element.scrollTop };
  });
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
  const selection = active instanceof HTMLInputElement ? active : undefined;
  return {
    windowX: window.scrollX,
    windowY: window.scrollY,
    scrollAreas,
    activeControlKey: active?.dataset.controlKey,
    selectionStart: selection?.selectionStart,
    selectionEnd: selection?.selectionEnd,
  };
}

function restoreRenderView(view: RenderViewState): void {
  document.querySelectorAll<HTMLElement>('[data-scroll-key]').forEach((element) => {
    const saved = element.dataset.scrollKey ? view.scrollAreas[element.dataset.scrollKey] : undefined;
    if (saved) { element.scrollLeft = saved.left; element.scrollTop = saved.top; }
  });
  if (view.activeControlKey !== undefined) {
    let control = definitionControl(view.activeControlKey);
    if (view.activeControlKey.startsWith('bit:cell:')) {
      if (control instanceof HTMLButtonElement && !control.disabled) {
        const first = content.querySelector<HTMLButtonElement>('.bit-layout button[tabindex="0"]');
        if (first) first.tabIndex = -1;
        control.tabIndex = 0;
      } else {
        control = content.querySelector<HTMLButtonElement>('.bit-layout button[tabindex="0"]') ?? definitionControl('bit:preview');
      }
    }
    restoringCell = true; control?.focus({ preventScroll: true }); restoringCell = false;
    if (control instanceof HTMLInputElement && view.selectionStart != null && view.selectionEnd != null) {
      control.setSelectionRange(view.selectionStart, view.selectionEnd);
    }
  }
  window.scrollTo(view.windowX, view.windowY);
  requestAnimationFrame(() => window.scrollTo(view.windowX, view.windowY));
}

const E2E_PROFILE_LABELS: Record<E2EProfile, string> = { P01: 'P01 (CRC8, 4-bit counter)', P02: 'P02 (CRC8H2F, Data ID List)', P05: 'P05 (CRC16, 8-bit counter)', P11: 'P11 (CRC8, 4-bit counter)', P22: 'P22 (CRC8H2F, Data ID List)', counter: t('Counter only', 'カウンタのみ') };
const E2E_MODE_LABELS: Record<E2EDataIdMode, string> = { both: 'Both', alt: 'Alt', low: 'Low', nibble: 'Nibble' };

/** A labelled choice of the E2E section. */
function e2eSelect(label: string, options: readonly (readonly [string, string])[], value: string, onChange: (value: string) => void): HTMLElement {
  const field = document.createElement('label'); field.className = 'field'; const caption = document.createElement('span'); caption.textContent = label;
  const select = document.createElement('select'); select.setAttribute('aria-label', label);
  for (const [optionValue, text] of options) { const option = document.createElement('option'); option.value = optionValue; option.textContent = text; option.selected = optionValue === value; select.appendChild(option); }
  select.addEventListener('change', () => { onChange(select.value); serverDiagnostics = []; render(); });
  field.append(caption, select); return field;
}

/**
 * The Frame's AUTOSAR E2E settings: the profile, which Signals hold the CRC and the counter, and the Data ID (a list of
 * 16 for P02/P22). Choosing a profile fills in the Signals that fit it.
 */
function buildE2ESection(value: ManualFrameDefinition): HTMLElement {
  const e2e = value.e2e; const details = document.createElement('details'); details.className = 'bit-details e2e-details'; details.open = e2eExpanded ?? e2e !== undefined;
  const summary = document.createElement('summary'); const label = document.createElement('span'); label.className = 'bit-summary-label';
  const chevron = document.createElement('span'); chevron.className = 'codicon codicon-chevron-right'; chevron.setAttribute('aria-hidden', 'true');
  const text = document.createElement('span'); text.textContent = 'E2E'; label.append(chevron, text); summary.append(label);
  if (e2e) { const state = document.createElement('span'); state.className = 'muted e2e-summary'; state.textContent = e2e.profile === 'counter' ? E2E_PROFILE_LABELS.counter : e2e.profile; summary.append(state); }
  details.append(summary); details.addEventListener('toggle', () => { e2eExpanded = details.open; });
  const fields = document.createElement('div'); fields.className = 'header-fields e2e-fields';
  const signals = (bits?: number) => [['', '—'] as const, ...value.signals.filter((signal) => bits === undefined || signal.lengthBits === bits).map((signal) => [signal.id, signal.name] as const)];
  fields.append(e2eSelect('Profile', [['', t('Off', 'オフ')], ...E2E_PROFILES.map((profile) => [profile, E2E_PROFILE_LABELS[profile]] as const)], e2e?.profile ?? '', (chosen) => {
    updateFrame({ e2e: chosen ? suggestE2E(value, chosen as E2EProfile, e2e) : undefined });
  }));
  if (e2e) {
    if (hasCrc(e2e.profile)) fields.append(e2eSelect('CRC signal', signals(), e2e.crcSignalId ?? '', (id) => updateFrame({ e2e: { ...e2e, crcSignalId: id || undefined } })));
    fields.append(e2eSelect('Counter signal', signals(), e2e.counterSignalId, (id) => updateFrame({ e2e: { ...e2e, counterSignalId: id } })));
    if (usesDataIdList(e2e.profile)) {
      const list = inputField('Data ID List', formatDataIdList(e2e.dataIdList ?? []), (typed) => updateFrame({ e2e: { ...e2e, dataIdList: parseDataIdList(typed) } }), { width: '100%' });
      list.classList.add('e2e-data-id-list'); fields.append(list);
    } else if (hasCrc(e2e.profile)) {
      fields.append(inputField('Data ID', e2e.dataId === undefined ? '' : Number.isInteger(e2e.dataId) ? `0x${e2e.dataId.toString(16).toUpperCase().padStart(e2e.dataIdMode === 'nibble' ? 3 : 4, '0')}` : String(e2e.dataId), (typed) => updateFrame({ e2e: { ...e2e, dataId: parseDataId(typed) } }), { width: '110px' }));
      const modes = dataIdModes(e2e.profile);
      if (modes.length) fields.append(e2eSelect('Data ID mode', modes.map((mode) => [mode, E2E_MODE_LABELS[mode]] as const), e2e.dataIdMode ?? 'both', (mode) => updateFrame({ e2e: { ...e2e, dataIdMode: mode === 'both' ? undefined : mode as E2EDataIdMode } })));
    }
  }
  details.append(fields); return details;
}

function buildBitLayout(value: ManualFrameDefinition): HTMLElement {
  const owner = new Map<number, number[]>();
  value.signals.forEach((signal, signalIndex) => { if (signalBitEndpoints(signal).start === undefined || (value.multiplexing && !previewActive(signal))) return; for (const bit of occupiedBits(signal)) { const entries = owner.get(bit) ?? []; entries.push(signalIndex); owner.set(bit, entries); } });
  const wrap = document.createElement('div'); wrap.className = 'bit-layout'; wrap.dataset.scrollKey = 'bit-layout'; const grid = document.createElement('div'); grid.className = 'byte-grid';
  for (let byte = 0; byte < value.frameLength; byte++) {
    grid.append(bitTile(byte, bit => {
      const element = document.createElement('button'); element.type = 'button'; element.className = 'bit'; element.dataset.bit = String(byte * 8 + bit); element.tabIndex = -1;
      element.dataset.controlKey = `bit:cell:${byte * 8 + bit}`;
      const owners = (owner.get(byte * 8 + bit) ?? []).map((index) => value.signals[index]); element.textContent = String(bit); element.disabled = owners.length === 0;
      if (owners.length) { element.classList.add('owned'); element.style.setProperty('--signal-color', definitionSignalColor(owners[0].id)); }
      if (owners.length > 1) element.classList.add('overlap');
      const label = `BYTE ${byte} · BIT ${bit}${owners.length ? ` · ${owners.map((signal) => signal.name).join(' / ')}` : ''}`;
      element.title = label; element.setAttribute('aria-label', label); bitOwners.set(element, owners.map((signal) => signal.id));
      element.addEventListener('mouseenter', () => { hoveredSignalId = owners[0]?.id; updateLinkedHighlights(); });
      element.addEventListener('mouseleave', () => { hoveredSignalId = undefined; updateLinkedHighlights(); });
      element.addEventListener('focus', () => { hoveredSignalId = owners[0]?.id; updateLinkedHighlights(); });
      element.addEventListener('blur', () => { hoveredSignalId = undefined; updateLinkedHighlights(); });
      element.addEventListener('click', () => {
        const selected = owners.find((signal, index) => owners[(index + owners.length - 1) % owners.length]?.id === selectedSignalId) ?? owners[0];
        if (!selected) return; selectedSignalId = selected.id;
        const row = Array.from(content.querySelectorAll<HTMLElement>('[data-signal-id]')).find((item) => item.dataset.signalId === selected.id);
        row?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); row?.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true }); updateLinkedHighlights();
      });
      return element;
    }));
  }
  const owned = Array.from(grid.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')); if (owned[0]) owned[0].tabIndex = 0;
  grid.addEventListener('keydown', (event) => {
    const buttons = Array.from(grid.querySelectorAll<HTMLButtonElement>('button')); const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (current < 0) return;
    const directions: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -64, ArrowDown: 64 };
    const step = directions[event.key]; if (!step) return;
    let index = current + step; while (index >= 0 && index < buttons.length && buttons[index].disabled) index += step;
    if (!buttons[index]) return; event.preventDefault(); buttons.forEach((button) => { button.tabIndex = -1; }); buttons[index].tabIndex = 0; buttons[index].focus({ preventScroll: true });
  });
  const detail = document.createElement('span'); detail.className = 'bit-detail'; detail.dataset.bitDetail = 'true';
  wrap.append(grid, detail); return wrap;
}

let addedSignalId: string | undefined;
function linkSignalRow(row: HTMLElement, id: string, columns: readonly { id: string }[]): void {
  row.dataset.signalId = id; row.classList.toggle('is-inspected', propertiesPanel.isOpen && inspectedSignalId === id); row.style.setProperty('--signal-color', definitionSignalColor(id));
  // A row just added is tinted and its name takes the focus, so it is found at once and can be typed into.
  if (id === addedSignalId) { addedSignalId = undefined; row.classList.add('is-new'); requestAnimationFrame(() => { const name = row.querySelector<HTMLInputElement>('input'); name?.focus({ preventScroll: true }); name?.select(); row.scrollIntoView({ block: 'nearest' }); }); }
  Array.from(row.children).forEach((cell, column) => cell.querySelectorAll<HTMLElement>('input,select,button,summary').forEach((control, index) => { control.dataset.controlKey = definitionControlKey(id, columns[column].id, index); }));
  row.querySelectorAll<HTMLInputElement>('input').forEach((input) => { input.addEventListener('mouseenter', () => { input.title = input.value; }); });
  row.addEventListener('mouseenter', () => { hoveredSignalId = id; updateLinkedHighlights(); });
  row.addEventListener('mouseleave', () => { hoveredSignalId = undefined; updateLinkedHighlights(); });
  const inspectRow = () => {
    if (restoringCell) return;
    lastCellKey = (document.activeElement as HTMLElement | null)?.dataset.controlKey;
    if (inspectedSignalId !== id || !propertiesPanel.isOpen) inspectSignal(id, true);
  };
  row.addEventListener('click', inspectRow);
  row.addEventListener('focusin', () => { inspectRow(); editingSignalId = id; updateLinkedHighlights(); });
  row.addEventListener('focusout', () => queueMicrotask(() => { if (row.isConnected && !row.contains(document.activeElement) && editingSignalId === id) { editingSignalId = undefined; updateLinkedHighlights(); } }));

}

function updateLinkedHighlights(): void {
  const direct = frame?.signals.find((signal) => signal.id === (editingSignalId ?? hoveredSignalId ?? selectedSignalId));
  const endpoints = direct ? signalBitEndpoints(direct) : {};
  for (const row of Array.from(content.querySelectorAll<HTMLElement>('[data-signal-id]'))) {
    row.classList.toggle('is-hovered', row.dataset.signalId === hoveredSignalId || hoveredByteSignalIds.includes(row.dataset.signalId ?? ''));
    row.classList.toggle('is-editing', row.dataset.signalId === editingSignalId);
    row.classList.toggle('is-selected', row.dataset.signalId === selectedSignalId);
  }
  for (const [element, owners] of bitOwners) {
    element.classList.toggle('is-hovered', (!!hoveredSignalId && owners.includes(hoveredSignalId)) || hoveredByteSignalIds.some((id) => owners.includes(id)));
    element.classList.toggle('is-editing', !!editingSignalId && owners.includes(editingSignalId));
    element.classList.toggle('is-selected', !!selectedSignalId && owners.includes(selectedSignalId));
    const bit = Number(element.dataset.bit);
    element.classList.toggle('is-msb', owners.includes(direct?.id ?? '') && bit === endpoints.msb);
    element.classList.toggle('is-lsb', owners.includes(direct?.id ?? '') && bit === endpoints.lsb);
  }
  const detail = content.querySelector<HTMLElement>('[data-bit-detail]');
  if (detail) {
    const position = (bit: number | undefined) => bit === undefined ? '—' : `${Math.floor(bit / 8)}.${bit % 8}`;
    detail.textContent = direct ? `${direct.name} · ${direct.byteOrder.toUpperCase()} · ${direct.lengthBits} bit · MSB ${position(endpoints.msb)} / LSB ${position(endpoints.lsb)}${frame?.multiplexing && !previewActive(direct) ? ` · ${t('Inactive in this preview', '現在のプレビューでは非アクティブ')}` : ''}` : '';
    detail.title = detail.textContent;
  }
}

/** The last row of a definition table: one button as wide as the table, so adding is always under the last row. */
function addRow(add: HTMLButtonElement): HTMLElement { const row = document.createElement('div'); row.className = 'definition-add-row'; row.appendChild(add); return row; }
/**
 * The Signal that adding at `index` creates: it starts right after the previous Signal and keeps that Signal's length,
 * shortened to the free bits there. `fits` is false when not even one bit is free (it overlaps or leaves the Frame).
 */
function newSignalAt(value: ManualFrameDefinition, index: number, id: string): { signal: ManualSignalDefinition; fits: boolean } {
  if (independent) return { signal: createManualSignal(id), fits: true };
  const layoutErrors = (signals: readonly ManualSignalDefinition[]) => signalLayoutErrors(value, signals);
  const base = createManualSignal(id, value.signals[index - 1], value.frameLength); const before = layoutErrors(value.signals);
  for (let lengthBits = base.lengthBits; lengthBits >= 1; lengthBits--) {
    const signal = { ...base, lengthBits };
    if (layoutErrors([...value.signals.slice(0, index), signal, ...value.signals.slice(index)]) <= before) return { signal, fits: true };
  }
  return { signal: base, fits: false };
}
const signalLayoutErrors = (value: ManualFrameDefinition, signals: readonly ManualSignalDefinition[]) => validateFrameDefinition({ ...value, signals: [...signals] }).diagnostics.filter((item) => item.code === 'SIGNAL_OVERLAP' || item.code === 'SIGNAL_OUTSIDE_FRAME').length;
/**
 * The copy of the Signal at `index` that duplicating it puts below it: everything but its name (made free) and its
 * position, which starts right after it. There is one Multiplexer, so that role is not copied. `fits` as for a new Signal.
 */
function duplicateSignalAt(value: ManualFrameDefinition, index: number, id: string): { signal: ManualSignalDefinition; fits: boolean } {
  const original = value.signals[index];
  const names = new Set(value.signals.map(item => item.name.trim()));
  let n = 2; while (names.has(`${original.name.trim()}_${n}`)) n++;
  const after = createManualSignal(id, original, value.frameLength);
  const { multiplexing, ...copied } = structuredClone(original);
  const signal: ManualSignalDefinition = { ...copied, ...(multiplexing?.type === 'multiplexer' ? {} : { multiplexing }), id, name: `${original.name.trim()}_${n}`,
    ...(independent ? {} : { byteOffset: after.byteOffset, bitOffset: after.bitOffset }) };
  if (independent) return { signal, fits: true };
  const signals = [...value.signals.slice(0, index + 1), signal, ...value.signals.slice(index + 1)];
  return { signal, fits: signalLayoutErrors(value, signals) <= signalLayoutErrors(value, value.signals) };
}
function frameFullMessage(): string { return t('No free bits here: the new Signal would overlap another Signal or exceed the Frame length. It can still be added; review the bit layout.', 'ここには空きビットがありません。追加したシグナルは他のシグナルと重なるか、フレーム長を超えます。追加はできますが、ビット配置を見直してください。'); }

/** Signal columns are tinted by what they describe: position in the Frame, conversion, valid range. */
function columnGroupClass(index: number): string | undefined {
  return index >= 2 && index <= 6 ? 'column-position' : index === 7 || index === 8 ? 'column-conversion' : index === 9 || index === 10 ? 'column-range' : undefined;
}

function signalCellValue(cell: HTMLElement): string {
  const summary = cell.querySelector('summary');
  if (summary) return summary.textContent ?? '';
  const field = cell.querySelector<HTMLInputElement | HTMLSelectElement>('input,select');
  if (field) return fieldValue(field);
  return cell.innerText;
}
function bindSignalTableCopy(wrap: HTMLElement, rowSelector: string): void {
  bindDefinitionTableCopy(wrap, rowSelector, '.cell:not(:last-child)', signalCellValue);
}

function buildSignalTable(value: ManualFrameDefinition): HTMLElement {
  const columns = signalColumns(); const wrap = document.createElement('div'); wrap.className = 'table-wrap table-scroll'; wrap.dataset.scrollKey = 'signal-table'; bindSignalTableCopy(wrap, '.signal-row'); const header = document.createElement('div'); header.className = 'signal-header'; header.style.gridTemplateColumns = template(columns);
  setTableMinimum(wrap, columns); wrap.style.setProperty('--definition-template', template(columns));
  columns.forEach((column, index) => { const head = definitionHeader(wrap, column, columns, () => frame?.signals ?? [], '.signal-header,.signal-row'); const group = columnGroupClass(index); if (group) head.classList.add(group); header.appendChild(head); }); wrap.appendChild(header); keepHeaderInView(header, wrap);
  const validation = signalDiagnostics(value);
  for (const [signalIndex, signal] of value.signals.entries()) {
    const insertRow = document.createElement('div'); insertRow.className = 'signal-insert-row';
    const insert = button('', () => {
      if (!frame) return; const added = newSignalAt(frame, signalIndex, uuid()).signal; addedSignalId = added.id;
      updateFrame({ signals: [...frame.signals.slice(0, signalIndex), added, ...frame.signals.slice(signalIndex)] }); render();
    });
    // The gap between rows carries the column-group tints too, so each tinted band runs unbroken down the table.
    columns.forEach((_, index) => { const group = columnGroupClass(index); if (!group) return; const band = document.createElement('span'); band.className = group; band.style.gridColumn = String(index + 1); insertRow.appendChild(band); });
    const pill = document.createElement('span'); pill.className = 'insert-pill'; pill.textContent = t('+ Insert Signal', '+ 挿入'); insert.append(pill);
    insert.type = 'button'; insert.className = 'insert-zone'; insert.setAttribute('aria-label', pill.textContent);
    if (!newSignalAt(value, signalIndex, 'probe').fits) { insert.classList.add('is-full'); insert.title = frameFullMessage(); }
    insertRow.appendChild(insert); wrap.appendChild(insertRow);
    const row = document.createElement('div'); const signalErrors = validation.filter((item) => item.details?.signalId === signal.id); row.className = `signal-row${signalErrors.length ? ' invalid-row' : ''}`; row.title = signalErrors.map((item) => diagnosticText(item.message, document.documentElement.lang)).join('\n'); row.style.gridTemplateColumns = template(columns);
    const cells = [
      cell(signalNameInput(signal)),
      cell(sizedTextInput(signal.unit, (next) => updateSignal(signal.id, (current) => ({ ...current, unit: next })), 'unit', columns, '.signal-header,.signal-row')),
      cell(numberInput(signal.byteOffset, 0, independent ? Math.floor((Number.MAX_SAFE_INTEGER - 63) / 8) : 63, (next) => updateSignal(signal.id, (current) => ({ ...current, byteOffset: next })))),
      cell(numberInput(signal.bitOffset, 0, 7, (next) => updateSignal(signal.id, (current) => ({ ...current, bitOffset: next })))),
      cell(numberInput(signal.lengthBits, 1, 64, (next) => updateSignal(signal.id, (current) => ({ ...current, lengthBits: next })))),
      cell(selectInput([['unsigned',t('Unsigned','符号なし')],['signed',t('Signed','符号あり')],['float',t('Float','浮動小数点')]], signal.signedness, (next) => updateSignal(signal.id, (current) => ({ ...current, signedness: next as 'unsigned' | 'signed' | 'float' })), false)),
      cell(selectInput([['little','LITTLE'],['big','BIG']], signal.byteOrder, (next) => updateSignal(signal.id, (current) => ({ ...current, byteOrder: next as 'little' | 'big' })), false)),
      cell(scaleInput(signal)), cell(offsetInput(signal)),
      cell(optionalNumberInput(signal.minimum, (next) => updateSignal(signal.id, (current) => ({ ...current, minimum: next })))),
      cell(optionalNumberInput(signal.maximum, (next) => updateSignal(signal.id, (current) => ({ ...current, maximum: next }))))
    ];
    if (value.multiplexing) cells.push(cell(multiplexerActivationInput(signal)));
    cells.push(cell(deleteRowButton(t(`Delete ${signal.name}`, `${signal.name}を削除`), () => { if (!frame) return;
      updateFrame({ signals: frame.signals.filter(item => item.id !== signal.id),
        signalGroups: frame.signalGroups?.map(group => ({ ...group, signalIds: group.signalIds.filter(id => id !== signal.id) })) });
      render(); })));
    cells.forEach((element, index) => { const group = columnGroupClass(index); if (group) element.classList.add(group); });
    row.append(...cells); linkSignalRow(row, signal.id, columns); wrap.appendChild(row);
  }
  if (!value.signals.length) { const empty = document.createElement('p'); empty.className = 'muted'; empty.style.padding = '8px'; empty.textContent = t('No manual signals are defined.', 'シグナルが定義されていません。'); wrap.appendChild(empty); }
  return wrap;
}

function signalNameInput(signal: ManualSignalDefinition): HTMLElement {
  const wrap = document.createElement('div'); wrap.style.cssText = 'display:flex;align-items:center;gap:var(--sm-space-xs)';
  let referencedName = signal.name.trim();
  const input = sizedTextInput(signal.name, next => {
    if (!frame) return;
    const name = next.trim();
    const canRename = name && !name.includes(']') && name !== referencedName &&
      !frame.signals.some(item => item.id !== signal.id && item.name.trim() === name);
    updateFrame({ signals: frame.signals.map(item => {
      const activeWhen = item.activeWhen && canRename ? renameFrameConditionSignal(item.activeWhen, referencedName, name) : item.activeWhen;
      return item.id === signal.id ? { ...item, name: next, activeWhen } : activeWhen === item.activeWhen ? item : { ...item, activeWhen };
    }) });
    if (canRename) referencedName = name;
  }, 'name', signalColumns(), '.signal-header,.signal-row');
  const indicator = el('span'); indicator.className = 'value-label-indicator codicon codicon-symbol-enum';
  indicator.setAttribute('role', 'img'); updateLabelIndicator(indicator, signal);
  wrap.append(input, indicator); return wrap;
}
function updateLabelIndicator(indicator: HTMLElement, signal: ManualSignalDefinition): void {
  const count = Object.keys(signal.valueLabels ?? {}).length;
  indicator.hidden = !signal.labelSource && count === 0;
  const source = signal.labelSource ? ' · ' + signal.labelSource.table : '';
  indicator.title = t(`Value labels: ${count}${source}`, `値ラベル: ${count}件${source}`);
  indicator.setAttribute('aria-label', indicator.title);
}

function buildDerivedTable(value: ManualFrameDefinition): HTMLElement {
  const derived = value.derivedSignals ?? []; const wrap = document.createElement('div'); wrap.className = 'table-wrap table-scroll'; wrap.dataset.scrollKey = 'derived-table'; bindSignalTableCopy(wrap, '.derived-row'); const header = document.createElement('div'); header.className = 'derived-header'; header.style.gridTemplateColumns = template(derivedColumnDefinitions);
  setTableMinimum(wrap, derivedColumnDefinitions);
  for (const column of derivedColumnDefinitions) header.appendChild(definitionHeader(wrap, column, derivedColumnDefinitions, () => frame?.derivedSignals ?? [], '.derived-header,.derived-row')); wrap.appendChild(header); keepHeaderInView(header, wrap);
  const validation = validateFrameDefinition(value).diagnostics;
  derived.forEach((signal, index) => {
    const errors = validation.filter((item) => item.details?.signalId === signal.id); const row = document.createElement('div'); row.className = `derived-row${errors.length ? ' invalid-row' : ''}`; row.title = errors.map((item) => diagnosticText(item.message, document.documentElement.lang)).join('\n'); row.style.gridTemplateColumns = template(derivedColumnDefinitions);
    const available = [...value.signals.map((item) => item.name), ...derived.slice(0, index).map((item) => item.name)].filter(Boolean);
    row.append(
      cell(derivedNameInput(signal)),
      cell(sizedTextInput(signal.unit, (next) => updateDerivedSignal(signal.id, (current) => ({ ...current, unit: next })), 'derivedUnit', derivedColumnDefinitions, '.derived-header,.derived-row')),
      cell(selectInput([['expression',t('Expression','計算式')],['lookup',t('Linear interpolation','線形補間')],['filter',t('Filter','フィルター')]], signal.operation.type, (next) => { expandedDerivedId = signal.id; updateDerivedSignal(signal.id, (current) => ({ ...current, operation: operationForType(next as ManualDerivedSignalDefinition['operation']['type'], current.operation, available) })); }, false)),
      cell(derivedDefinitionInput(signal, available)),
      cell(deleteRowButton(t(`Delete ${signal.name}`, `${signal.name}を削除`), () => { if (frame) updateFrame({ derivedSignals: (frame.derivedSignals ?? []).filter((item) => item.id !== signal.id) }); render(); }))
    ); linkSignalRow(row, signal.id, derivedColumnDefinitions); wrap.appendChild(row);
    if (expandedDependencyId === signal.id) wrap.appendChild(makeDependencyDiagram(value, signal.id));
  });
  if (!derived.length) { const empty = document.createElement('p'); empty.className = 'muted'; empty.style.padding = '8px'; empty.textContent = t('No Derived Signals are defined.', '派生シグナルが定義されていません。'); wrap.appendChild(empty); }
  return wrap;
}

function derivedNameInput(signal: ManualDerivedSignalDefinition): HTMLElement {
  const wrap = document.createElement('div'); wrap.style.cssText = 'display:flex;align-items:center;gap:var(--sm-space-xs)';
  const input = sizedTextInput(signal.name, (next) => updateDerivedSignal(signal.id, (current) => ({ ...current, name: next })), 'derivedName', derivedColumnDefinitions, '.derived-header,.derived-row');
  const toggle = iconButton('type-hierarchy-sub', t('Signal flow', 'シグナル接続図'), () => { expandedDependencyId = expandedDependencyId === signal.id ? undefined : signal.id; render(); }); toggle.setAttribute('aria-expanded', String(expandedDependencyId === signal.id)); toggle.style.cssText = 'flex:0 0 28px;color:var(--vscode-descriptionForeground)'; wrap.append(input, toggle); return wrap;
}
function makeDependencyDiagram(value: ManualFrameDefinition, id: string): HTMLElement {
  return dependencyDiagram(value, id, focusSignalRow);
}
function focusSignalRow(selected: string): void {
    const row = Array.from(content.querySelectorAll<HTMLElement>('.signal-row,.derived-row')).find((element) => element.dataset.signalId === selected);
    row?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); row?.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true }); selectedSignalId = selected; updateLinkedHighlights();
}
function refreshDependencyDiagram(): void {
  const previous = content.querySelector<HTMLElement>('.dependency-diagram');
  if (previous && frame && expandedDependencyId) { const next = makeDependencyDiagram(frame, expandedDependencyId); const left = previous.scrollLeft; const top = previous.scrollTop; previous.replaceWith(next); next.scrollLeft = left; next.scrollTop = top; }
}

function operationForType(type: ManualDerivedSignalDefinition['operation']['type'], current: ManualDerivedSignalDefinition['operation'], available: readonly string[]): ManualDerivedSignalDefinition['operation'] {
  if (type === current.type) return current;
  if (type === 'expression') return { type, expression: available[0] ? `[${available[0]}]` : '' };
  if (type === 'lookup') return { type, input: available[0] ?? '', outOfRange: 'clamp', points: [{ input: 0, output: 0 }, { input: 1, output: 1 }] };
  return { type, input: available[0] ?? '', filter: 'low-pass', timeSeconds: 1 };
}

function derivedDefinitionInput(signal: ManualDerivedSignalDefinition, available: readonly string[]): HTMLElement {
  if (signal.operation.type === 'expression') return expressionInput(signal, available);
  const details = document.createElement('details'); details.className = 'definition-details'; details.open = expandedDerivedId === signal.id; details.dataset.derivedId = signal.id;
  const summary = document.createElement('summary'); summary.className = 'definition-summary';
  summary.textContent = signal.operation.type === 'lookup' ? `${signal.operation.input || '—'} · ${signal.operation.points.length} ${t('points', '点')}` : `${signal.operation.input || '—'} · ${signal.operation.filter === 'low-pass' ? t('Time constant', '時定数') : t('Window', '時間窓')} ${signal.operation.timeSeconds} s`;
  details.append(summary, signal.operation.type === 'lookup' ? lookupInput(signal, available) : filterInput(signal, available));
  summary.addEventListener('click', (event) => {
    event.preventDefault(); const open = !details.open; expandedDerivedId = open ? signal.id : undefined;
    content.querySelectorAll<HTMLDetailsElement>('.definition-details').forEach((other) => { other.open = other === details && open; });
  });
  return details;
}

function signalNameSelect(names: readonly string[], value: string, change: (value: string) => void): HTMLSelectElement {
  const options: Array<readonly [string, string]> = [['', t('Select input Signal…', '入力シグナルを選択…')], ...names.map((name) => [name, name] as const)];
  return selectInput(options, value, change, false);
}

let lookupPasteNote: { readonly signalId: string; readonly text: string } | undefined;
let addedLookupPoint: { readonly signalId: string; readonly index: number; readonly count?: number } | undefined;
function lookupInput(signal: ManualDerivedSignalDefinition, available: readonly string[]): HTMLElement {
  const wrap = document.createElement('div'); wrap.className = 'definition-stack'; if (signal.operation.type !== 'lookup') return wrap; const operation = signal.operation;
  const controls = document.createElement('div'); controls.className = 'definition-controls';
  controls.append(
    signalNameSelect(available, operation.input, (next) => updateDerivedSignal(signal.id, (current) => ({ ...current, operation: current.operation.type === 'lookup' ? { ...current.operation, input: next } : current.operation }))),
    selectInput([['clamp',t('Clamp outside range','範囲外を端値に固定')],['error',t('Error outside range','範囲外をエラー')]], operation.outOfRange, (next) => updateDerivedSignal(signal.id, (current) => ({ ...current, operation: current.operation.type === 'lookup' ? { ...current.operation, outOfRange: next as 'clamp' | 'error' } : current.operation })))
  );
  const { table, viewport, appendRow, showPasteNote, markNew } = frameTable(['INPUT', 'OUTPUT', ''], [0, 1], {
    addLabel: t('+ Add Point', '+ 点を追加'), append: addPoint, paste,
    restore: input => input.dispatchEvent(new Event('change',{bubbles:true})),
    // A point inserted between two lies halfway along the line between them, so the curve keeps its shape.
    rows: row => {
      const index = row.sectionRowIndex, points = operation.points;
      const insert = (at: number, output?: number) => ({ run: () => {
        const point = lookupPointBetween(points[at - 1], points[at]);
        insertLookupPoint(at, output === undefined ? point : { ...point, output });
      } });
      return { insertAbove: insert(index), insertBelow: insert(index + 1), duplicate: insert(index + 1, points[index]?.output) };
    },
    // Copied rows go in as new points below the row; a cell without a number takes the point halfway, and is counted.
    pasteRows: (row, cells) => {
      const at = row.sectionRowIndex + 1; const points = [...operation.points]; let refused = 0;
      cells.forEach((cell, r) => {
        const between = lookupPointBetween(points[at + r - 1], points[at + r]);
        const read = (text: string | undefined, fallback: number) => { if (text === undefined) return fallback; const value = Number(text.trim()); if (text.trim() && Number.isFinite(value)) return value; refused++; return fallback; };
        points.splice(at + r, 0, { input: read(cell[0], between.input), output: read(cell[1], between.output) });
      });
      updateDerivedSignal(signal.id, item => item.operation.type === 'lookup' ? { ...item, operation: { ...item.operation, points } } : item);
      addedLookupPoint = { signalId: signal.id, index: at, count: cells.length };
      lookupPasteNote = { signalId: signal.id, text: pasteNotice(refused, 0) };
      render();
      requestAnimationFrame(() => {
        const target = content.querySelector<HTMLElement>(`.derived-row[data-signal-id="${CSS.escape(signal.id)}"] .lookup-table tbody tr:nth-child(${at + 1})`);
        const input = target?.querySelector('input'); input?.focus(); input?.select();
      });
    },
  }); table.classList.add('lookup-table');
  // What the last paste into this table could not place, shown once after the table is drawn again.
  if (lookupPasteNote?.signalId === signal.id) { showPasteNote(lookupPasteNote.text); lookupPasteNote = undefined; }
  const pointInputs: Array<{ input: HTMLInputElement; output: HTMLInputElement }> = [];
  const preview = createCurvePreview({ title: t('Linear interpolation', '線形補間'), xLabel: t('INPUT', '入力'), yLabel: signal.unit ? `${t('OUTPUT', '出力')} (${signal.unit})` : t('OUTPUT', '出力'), lines: [{ points: lookupPreviewPoints(operation.points) }], clamp: operation.outOfRange === 'clamp', onSelect: (index) => pointInputs[index]?.output.focus({ preventScroll: true }) });
  previewDisposers.push(preview.dispose);
  operation.points.forEach((point, index) => {
    const input = numberInput(point.input, -Number.MAX_VALUE, Number.MAX_VALUE, (next) => updateLookupPoint(signal.id, index, { input: next }));
    const output = numberInput(point.output, -Number.MAX_VALUE, Number.MAX_VALUE, (next) => updateLookupPoint(signal.id, index, { output: next }));
    pointInputs.push({ input, output });
    for (const control of [input, output]) {
      control.addEventListener('focus', () => { preview.select(index); pointInputs.forEach((pair, row) => { pair.input.classList.toggle('is-point-active', row === index); pair.output.classList.toggle('is-point-active', row === index); }); });
      control.addEventListener('input', () => preview.update([{ points: lookupPreviewPoints(pointInputs.map((pair) => ({ input: pair.input.valueAsNumber, output: pair.output.valueAsNumber }))) }]));
    }
    appendRow(
      input,
      output,
      deleteRowButton(t(`Delete lookup point ${index + 1}`, `補間点 ${index + 1} を削除`), () => { updateDerivedSignal(signal.id, (current) => ({ ...current, operation: current.operation.type === 'lookup' ? { ...current.operation, points: current.operation.points.filter((_, pointIndex) => pointIndex !== index) } : current.operation })); render(); })
    );
  });
  function insertLookupPoint(at: number, point: { input: number; output: number }): void {
    if (document.activeElement instanceof HTMLInputElement && table.contains(document.activeElement)) document.activeElement.blur();
    updateDerivedSignal(signal.id, current => current.operation.type !== 'lookup' ? current
      : { ...current, operation: { ...current.operation, points: [...current.operation.points.slice(0, at), point, ...current.operation.points.slice(at)] } });
    addedLookupPoint = { signalId: signal.id, index: at };
    render();
    requestAnimationFrame(() => {
      const target = content.querySelector<HTMLElement>(`.derived-row[data-signal-id="${CSS.escape(signal.id)}"] .lookup-table tbody tr:nth-child(${at + 1})`);
      const input = target?.querySelector('input'); input?.focus(); input?.select();
    });
  }
  function addPoint(column: number): void {
    // Commit a number still being typed before computing the new last point.
    if (document.activeElement instanceof HTMLInputElement && table.contains(document.activeElement)) document.activeElement.blur();
    updateDerivedSignal(signal.id, current => {
      if (current.operation.type !== 'lookup') return current;
      const points = current.operation.points;
      addedLookupPoint = { signalId: signal.id, index: points.length };
      return { ...current, operation: { ...current.operation, points: [...points, nextLookupPoint(points.at(-1))] } };
    });
    render();
    requestAnimationFrame(() => {
      const target = content.querySelector<HTMLElement>(`.derived-row[data-signal-id="${CSS.escape(signal.id)}"] .lookup-table tbody tr:last-child`);
      const input = target?.children[column]?.querySelector('input'); input?.focus(); input?.select();
    });
  }
  function paste(row: number, column: number, cells: readonly (readonly string[])[]): void {
    const current = pointInputs.map(pair => ({ input: pair.input.valueAsNumber, output: pair.output.valueAsNumber }));
    const { points, refused } = pasteLookupPoints(current, row, column, cells);
    lookupPasteNote = { signalId: signal.id, text: pasteNotice(refused, 0) };
    updateDerivedSignal(signal.id, item => item.operation.type === 'lookup' ? { ...item, operation: { ...item.operation, points } } : item);
    render();
    // As after any paste, the first pasted cell is entered again once the table is drawn.
    requestAnimationFrame(() => {
      const target = content.querySelector<HTMLElement>(`.derived-row[data-signal-id="${CSS.escape(signal.id)}"] .lookup-table tbody tr:nth-child(${row + 1})`);
      const input = target?.children[column]?.querySelector('input'); input?.focus(); input?.select();
    });
  }
  // The point just added or inserted is tinted once the table is drawn again, as a new Signal's row is.
  if (addedLookupPoint?.signalId === signal.id) {
    const { index, count = 1 } = addedLookupPoint;
    markNew(...Array.from(table.tBodies[0]?.rows ?? []).slice(index, index + count)); addedLookupPoint = undefined;
  }
  const visual = document.createElement('div'); visual.className = 'definition-columns definition-visual'; visual.append(viewport, preview.element);
  wrap.append(controls, visual); return wrap;
}

function updateLookupPoint(id: string, index: number, patch: { readonly input?: number; readonly output?: number }): void {
  updateDerivedSignal(id, (current) => current.operation.type !== 'lookup' ? current : { ...current, operation: { ...current.operation, points: current.operation.points.map((point, pointIndex) => pointIndex === index ? { ...point, ...patch } : point) } });
}

function filterInput(signal: ManualDerivedSignalDefinition, available: readonly string[]): HTMLElement {
  const wrap = document.createElement('div'); wrap.className = 'definition-stack'; if (signal.operation.type !== 'filter') return wrap; const operation = signal.operation; const controls = document.createElement('div'); controls.className = 'definition-controls';
  controls.append(
    signalNameSelect(available, operation.input, (next) => updateDerivedSignal(signal.id, (current) => ({ ...current, operation: current.operation.type === 'filter' ? { ...current.operation, input: next } : current.operation }))),
    selectInput([['low-pass',t('Low-pass','ローパス')],['moving-average',t('Moving average','移動平均')]], operation.filter, (next) => updateDerivedSignal(signal.id, (current) => ({ ...current, operation: current.operation.type === 'filter' ? { ...current.operation, filter: next as 'low-pass' | 'moving-average' } : current.operation })))
  );
  const time = document.createElement('label'); time.className = 'field'; const caption = document.createElement('span'); caption.textContent = operation.filter === 'low-pass' ? t('Time constant (seconds)', '時定数（秒）') : t('Window (seconds)', '時間窓（秒）');
  const input = numberInput(operation.timeSeconds, 0.000001, Number.MAX_VALUE, (next) => updateDerivedSignal(signal.id, (current) => ({ ...current, operation: current.operation.type === 'filter' ? { ...current.operation, timeSeconds: next } : current.operation })));
  time.append(caption, input);
  const preview = createCurvePreview({ title: t('Example step response', 'ステップ応答の例'), xLabel: 's', yLabel: t('Relative value', '相対値'), lines: filterStepPreview(operation) }); previewDisposers.push(preview.dispose);
  input.addEventListener('input', () => preview.update(filterStepPreview({ ...operation, timeSeconds: input.valueAsNumber })));
  const visual = document.createElement('div'); visual.className = 'definition-columns definition-visual'; const example = document.createElement('div'); const label = document.createElement('p'); label.className = 'preview-caption'; label.textContent = t('Example step response · dashed: input / solid: output', 'ステップ応答の例 · 破線: 入力 / 実線: 出力'); example.append(label, preview.element); visual.append(time, example);
  wrap.append(controls, visual); return wrap;
}

function textInput(value: string, change: (value: string) => void): HTMLInputElement { const input = document.createElement('input'); input.value = value; input.addEventListener('change', () => { change(input.value); serverDiagnostics = []; render(); }); return input; }
function multiplexerActivationInput(signal: ManualSignalDefinition): HTMLInputElement {
  const input = document.createElement('input'); input.value = formatMultiplexerActivation(signal, frame?.signals);
  input.title = input.value; input.placeholder = 'Always / Multiplexer / 1, 2-4';
  input.setAttribute('aria-label', t('Active when', '有効条件'));
  input.addEventListener('input', () => input.setCustomValidity(''));
  input.addEventListener('change', () => {
    const text = input.value.trim();
    if (!activationEdit(text)) {
      input.setCustomValidity(t('Enter a MUX range or a condition using Signals from this Frame.', 'MUXの範囲、または同じフレーム内のシグナルを使う条件を入力してください。'));
      input.reportValidity(); return;
    }
    input.setCustomValidity(''); updateMultiplexerActivation(signal.id, text); serverDiagnostics = []; render();
  });
  return input;
}
function numberInput(value: number, min: number, max: number, change: (value: number) => void): HTMLInputElement { const input = document.createElement('input'); input.type = 'number'; input.min = String(min); input.max = String(max); input.value = String(value); input.addEventListener('change', () => { change(Number(input.value)); serverDiagnostics = []; render(); }); return input; }
function optionalNumberInput(value: number | undefined, change: (value: number | undefined) => void): HTMLInputElement { const input = document.createElement('input'); input.type = 'number'; input.value = value === undefined ? '' : String(value); input.addEventListener('change', () => { change(input.value.trim() ? Number(input.value) : undefined); serverDiagnostics = []; render(); }); return input; }
function selectInput(options: readonly (readonly [string,string])[], value: string, change: (value: string) => void, finite = true): HTMLSelectElement { const select = document.createElement('select'); if (finite) select.dataset.finiteChoice = 'true'; for (const [id,label] of options) { const option = document.createElement('option'); option.value = id; option.textContent = label; option.selected = id === value; select.appendChild(option); } select.addEventListener('change', () => { change(select.value); serverDiagnostics = []; render(); }); return select; }
function scaleFor(signal: ManualSignalDefinition): { readonly type: 'scale-offset'; readonly lsb: number; readonly lsbText: string; readonly offset: number } { return signal.conversion; }
function scaleInput(signal: ManualSignalDefinition): HTMLElement { const conversion = scaleFor(signal); const container = document.createElement('div'); const wrap = document.createElement('div'); wrap.className = 'resolution'; const factor = resolutionStepFactor(conversion.lsbText); const input = document.createElement('input'); input.value = conversion.lsbText; input.setAttribute('aria-label', t(`Scale for ${signal.name}`, `${signal.name}のSCALE`)); const parsed = parseResolution(input.value); if (!parsed.valid) input.setAttribute('aria-invalid','true'); input.addEventListener('change', () => { const result = parseResolution(input.value); updateSignal(signal.id, (current) => ({ ...current, conversion: { ...scaleFor(current), lsbText: input.value, ...(result.valid ? { lsb: result.resolution.value } : {}) } })); render(); }); wrap.append(input, stepperButtons(() => stepScale(signal, 'increase'), () => stepScale(signal, 'decrease'), { up: `Scale ×${factor}`, down: `Scale ÷${factor}` })); container.appendChild(wrap); return container; }
function stepScale(signal: ManualSignalDefinition, direction: 'increase'|'decrease'): void { const current = scaleFor(signal); const adjusted = adjustResolution(current.lsbText, direction); if (!adjusted.valid) return; updateSignal(signal.id, (item) => ({ ...item, conversion: { ...scaleFor(item), lsb: adjusted.resolution.value, lsbText: adjusted.resolution.text } })); render(); }
function offsetInput(signal: ManualSignalDefinition): HTMLElement { const conversion = scaleFor(signal); return numberInput(conversion.offset, -Number.MAX_VALUE, Number.MAX_VALUE, (next) => updateSignal(signal.id, (current) => ({ ...current, conversion: { ...scaleFor(current), offset: next } }))); }
function expressionInput(signal: ManualDerivedSignalDefinition, names: readonly string[]): HTMLElement {
  const wrap = document.createElement('div'); wrap.className = 'expression-wrap';
  const expression = signal.operation.type === 'expression' ? signal.operation.expression : '';
  const updateExpression = (value: string) => updateDerivedSignal(signal.id, (current) => ({ ...current, operation: current.operation.type === 'expression' ? { ...current.operation, expression: value } : current.operation }));
  const input = document.createElement('input'); input.value = expression; input.placeholder = '[Vehicle Speed] * 3.6'; input.setAttribute('aria-label', t(`Expression for ${signal.name}`, `${signal.name}の計算式`));
  const suggestions = document.createElement('div'); suggestions.className = 'expression-suggestions hidden';
  let candidates: readonly string[] = []; let active = 0; let replaceStart = -1;
  const close = () => { suggestions.classList.add('hidden'); suggestions.replaceChildren(); };
  const insert = (name: string) => {
    const cursor = input.selectionStart ?? input.value.length; const start = replaceStart >= 0 ? replaceStart : cursor;
    input.value = `${input.value.slice(0, start)}[${name}]${input.value.slice(cursor)}`;
    updateExpression(input.value);
    const nextCursor = start + name.length + 2; input.focus(); input.setSelectionRange(nextCursor, nextCursor); close();
  };
  const refresh = () => {
    const cursor = input.selectionStart ?? input.value.length; const before = input.value.slice(0, cursor); const open = before.lastIndexOf('['); const bracketClose = before.lastIndexOf(']');
    if (open <= bracketClose) { close(); return; }
    replaceStart = open; const query = before.slice(open + 1).trim().toLocaleLowerCase(); candidates = names.filter((name) => name.toLocaleLowerCase().includes(query)); active = 0; suggestions.replaceChildren();
    candidates.forEach((name, index) => { const option = button(name, () => insert(name)); option.type = 'button'; option.className = index === active ? 'active' : ''; option.addEventListener('mousedown', (event) => event.preventDefault()); suggestions.appendChild(option); });
    suggestions.classList.toggle('hidden', candidates.length === 0);
  };
  const selectActive = (delta: number) => { if (!candidates.length) return; active = (active + delta + candidates.length) % candidates.length; Array.from(suggestions.children).forEach((child, index) => child.classList.toggle('active', index === active)); };
  input.addEventListener('input', () => { updateExpression(input.value); refresh(); }); input.addEventListener('click', refresh); input.addEventListener('keydown', (event) => {
    if (isTableComposition(event) || suggestions.classList.contains('hidden')) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); selectActive(event.key === 'ArrowDown' ? 1 : -1); }
    else if (event.key === 'Enter' || event.key === 'Tab') { event.preventDefault(); if (candidates[active]) insert(candidates[active]); }
    else if (event.key === 'Escape') { event.preventDefault(); close(); }
  });
  input.addEventListener('blur', () => setTimeout(close, 0));
  input.addEventListener('change', () => { updateExpression(input.value); serverDiagnostics = []; render(); });
  wrap.append(input, suggestions); return wrap;
}
function cell(child: Node): HTMLElement { const element = document.createElement('div'); element.className = 'cell'; element.appendChild(child); return element; }
function definitionHeader<Row>(scroller: HTMLElement, column: SizingColumn<Row>, columns: readonly SizingColumn<Row>[], rows: () => readonly Row[], selector: string): HTMLElement {
  const head = document.createElement('div'); head.className = 'head'; head.textContent = column.label; head.title = column.label; head.dataset.columnId = column.id;
  if (column.minWidth !== column.maxWidth) {
    bindDefinitionHeading(head, scroller, { label: column.label, width: () => head.getBoundingClientRect().width,
      setWidth: width => {
        widths[column.id] = Math.max(column.minWidth, Math.min(column.maxWidth, width));
        applyTableWidths(columns, selector);
      },
      fit: () => { widths[column.id] = autoFitColumns([column], rows(), measureText)[column.id]; applyTableWidths(columns, selector); persist(); },
    }, true, persist);
  }
  return head;
}
function button(label: string, click: () => void, primary = false): HTMLButtonElement { const element = document.createElement('button'); element.textContent = label; if (primary) element.className = 'primary'; element.addEventListener('click', click); return element; }
function iconButton(icon: string, title: string, click: () => void): HTMLButtonElement { const element = styleIconButton(document.createElement('button'), icon, title); element.type = 'button'; element.classList.add('icon'); element.addEventListener('click', click); return element; }

const textMeasureContext = document.createElement('canvas').getContext('2d');
function measureText(text: string): number { if (!textMeasureContext) return text.length * 8; textMeasureContext.font = getComputedStyle(document.body).font; return textMeasureContext.measureText(text).width; }
// Include the input padding, cell padding and adjacent controls, not just the text.
function autoFitColumns<Row>(columns: readonly SizingColumn<Row>[], rows: readonly Row[], measure: (text: string) => number): Readonly<Record<string, number>> {
  return Object.assign({}, ...columns.map((column) => {
    const nameColumn = column.id === 'name' || column.id === 'derivedName';
    const unitColumn = column.id === 'unit' || column.id === 'derivedUnit';
    const input = nameColumn || unitColumn ? document.querySelector<HTMLInputElement>(`${column.id.startsWith('derived') ? '.derived-row' : '.signal-row'} .cell:nth-child(${unitColumn ? 2 : 1}) input`) : null;
    // Measure the actual input font and the space occupied by its cell, padding and icon.
    const style = input ? getComputedStyle(input) : undefined;
    const padding = input && style ? Math.ceil(input.closest('.cell')!.getBoundingClientRect().width - input.clientWidth + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) + 2) : nameColumn ? 60 : unitColumn ? 24 : column.id === 'scale' ? 76 : 32;
    const measureValue = style && textMeasureContext ? (text: string) => { textMeasureContext!.font = style.font; return textMeasureContext!.measureText(text).width; } : measure;
    return measureColumnWidths([column], rows, measureValue, padding);
  }));
}
function sizedTextInput(value: string, update: (value: string) => void, id: string, columns: readonly { readonly id: string }[], selector: string): HTMLInputElement {
  const input = document.createElement('input'); input.value = value; input.title = value;
  input.style.cssText = 'flex:1 1 0;min-width:0';
  input.addEventListener('input', () => {
    input.title = input.value;
    update(input.value);
    resizeTextColumn(id, columns, selector, false);
  });
  input.addEventListener('blur', () => {
    // Let the next control receive the click/focus before changing its position.
    requestAnimationFrame(() => { if (input.isConnected) resizeTextColumn(id, columns, selector, true); });
  });
  return input;
}
function resizeTextColumn(id: string, columns: readonly { readonly id: string }[], selector: string, fit: boolean): void {
  if (!frame) return;
  const needed = columnDefinitions.some((column) => column.id === id)
    ? autoFitColumns(columnDefinitions.filter((column) => column.id === id), frame.signals, measureText)[id]
    : autoFitColumns(derivedColumnDefinitions.filter((column) => column.id === id), frame.derivedSignals ?? [], measureText)[id];
  const next = fit ? needed : Math.max(widths[id], needed);
  if (next === widths[id]) { if (fit) persist(); return; }
  widths[id] = next;
  // Update only the grid: preserve the input, caret, focus and page scroll.
  applyTableWidths(columns, selector);
  if (fit) persist(); else vscode.setState({ widths });
}
function fitTextColumnsOnEntry(): void {
  if (!frame) return;
  const fitted = { ...autoFitColumns(columnDefinitions.filter((column) => column.id === 'name' || column.id === 'unit'), frame.signals, measureText), ...autoFitColumns(derivedColumnDefinitions.filter((column) => column.id === 'derivedName' || column.id === 'derivedUnit'), frame.derivedSignals ?? [], measureText) };
  for (const [id, width] of Object.entries(fitted)) widths[id] = Math.max(widths[id] ?? 0, width);
}
function buildDiagnostics(items: readonly Diagnostic[]): HTMLElement { const box = document.createElement('div'); box.className = 'diagnostics'; const strong = document.createElement('strong'); strong.textContent = t(`Definition has ${items.length} issue${items.length === 1 ? '' : 's'}`, `定義に${items.length}件の問題があります`); const list = document.createElement('ul'); for (const item of items.slice(0, 20)) { const row = document.createElement('li'); row.textContent = diagnosticText(item.message, document.documentElement.lang); list.appendChild(row); } box.append(strong,list); return box; }
function saveFrame(): void {
  saveTimer = undefined;
  if (!frame) return;
  serverDiagnostics = signalDiagnostics(frame);
  if (serverDiagnostics.some(item => item.severity === 'error')) {
    refreshValidation();
    return;
  }
  if (independent) {
    if (pendingRevision !== undefined || !independentDirty) return;
    pendingRevision = editRevision;
    discardIndependent.disabled = true;
    vscode.postMessage({ type: 'saveIndependentList', before: baseline, values: structuredClone(frame.signals) });
    return;
  }
  const revision = editRevision;
  vscode.postMessage({ type: 'save', revision, identityRevision, frame: structuredClone(frame), baseTags });
  baseTags = frame.tags ?? [];
}

function signalDiagnostics(value: ManualFrameDefinition): readonly Diagnostic[] {
  if (!independent) return validateFrameDefinition(value).diagnostics;
  const items: Diagnostic[] = [];
  const names = new Set<string>();
  for (const signal of value.signals) {
    const add = (code: string, message: string) => items.push({ id: signal.id + code, source: 'definition', severity: 'error', code, message, details: { signalId: signal.id } });
    if (!signal.name.trim() || names.has(signal.name)) add('SIGNAL_NAME', t('Enter a unique Signal name.', '重複しないシグナル名を入力してください。'));
    names.add(signal.name);
    validateSignalFields(signal, add);
  }
  return items;
}

const discardIndependent = button(t('Discard edits', '変更を破棄'), () => {
  if (lastPage && pendingRevision === undefined) {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = undefined;
    setIndependentDirty(false);
    loadIndependent(lastPage);
  }
});
function setIndependentDirty(value: boolean): void {
  independentDirty = value;
  independentShell?.lock(value);
  const copy = propertiesBody.querySelector<HTMLButtonElement>('[data-copy-independent]');
  if (copy) copy.disabled = value;
  discardIndependent.hidden = !value;
}
function loadIndependent(page: LabelPage): void {
  definitionVersion++;
  baseline = page.independentSignals;
  // The table owns its draft. Only its Signal array crosses the workspace save boundary.
  frame = { id: 'independent', name: t('Independent Signals', '独立シグナル'), canId: 0, extended: false, frameLength: 0, signals: structuredClone(baseline) };
  serverDiagnostics = []; renderedProperties = ''; resetHistory();
  fitTextColumnsOnEntry(); render();
}
function validationDiagnostics(): readonly Diagnostic[] {
  if (!frame) return [];
  return [...new Map([...signalDiagnostics(frame), ...serverDiagnostics].map((item) => [`${item.code}:${item.details?.signalId ?? ''}:${item.message}`, item])).values()];
}

function refreshValidation(): void {
  const diagnostics = validationDiagnostics();
  content.querySelector('.diagnostics')?.remove();
  for (const row of Array.from(content.querySelectorAll<HTMLElement>('[data-signal-id]'))) {
    const errors = diagnostics.filter((item) => item.details?.signalId === row.dataset.signalId);
    row.classList.toggle('invalid-row', errors.length > 0); row.title = errors.map((item) => diagnosticText(item.message, document.documentElement.lang)).join('\n');
  }
  if (diagnostics.length) content.appendChild(buildDiagnostics(diagnostics));
  // An ID another Frame already has, as the save reports it: its field turns red too.
  const codes = new Set(diagnostics.map((item) => item.code));
  if (['FRAME_CAN_ID_RANGE', 'FRAME_CAN_ID_DUPLICATE', 'FRAME_PGN_DUPLICATE', 'FRAME_J1939_ID'].some((code) => codes.has(code))) content.querySelector('[data-identity-input]')?.setAttribute('aria-invalid', 'true');
  if (codes.has('FRAME_PGN_DUPLICATE')) content.querySelector('select[data-source-select]')?.setAttribute('aria-invalid', 'true');
}

function sortSignalsForPageEntry(): void {
  if (!frame) return;
  fitTextColumnsOnEntry();
  const signals = orderSignalsByDataPosition(frame.signals);
  if (signals.every((signal, index) => signal.id === frame?.signals[index]?.id)) { render(); return; }
  frame = { ...frame, signals };
  changed(false); history.replaceCurrent(frame);
  render();
}

window.addEventListener('message', (event: MessageEvent<FrameEditorToWebview | LabelPage | CommonSaveResult | AttributeDefined>) => {
  const message = event.data;
  if (message.type === 'attributeDefined') {
    if ('page' in message) { lastPage = message.page; independentShell?.update(message.page); attributeDefined(message.objectType, message.name, message.error, message.page); }
    else attributeDefined(message.objectType, message.name, message.error, message.catalog ?? {});
    return;
  }
  if (independent && (message.type === 'common' || message.type === 'commonSaved')) {
    const page = message.type === 'common' ? message : message.page;
    if (!independentShell) {
      Object.assign(independentLocation, page.listState);
      initialSignal = independentLocation.key ?? page.independentSignals[0]?.id;
      independentShell = definitionShell(page, independentLocation, 'independent', (target, key) => {
        if (independentDirty) return;
        if (target === 'independent') {
          if (key) content.querySelector<HTMLInputElement>(`.signal-row[data-signal-id="${CSS.escape(key)}"] input`)?.focus();
          return;
        }
        vscode.postMessage({ type: 'openSection', section: 'list', listState: { ...independentLocation, section: target, key } });
      }, () => vscode.postMessage({ type: 'openWorkspace' }));
      const style = document.createElement('style'); style.textContent = COMMON_LAYOUT_STYLES; document.head.append(style);
      app.replaceWith(independentShell.host); independentShell.main.append(definitionTableHeading('INDEPENDENT SIGNALS'), app);
    } else independentShell.update(page);
    lastPage = page; propertyCatalog = page; valueTables = page.tables;
    if (message.type === 'commonSaved') {
      const revision = pendingRevision;
      pendingRevision = undefined; discardIndependent.disabled = false;
      if (!message.ok) return;
      baseline = page.independentSignals;
      if (editRevision !== revision) { saveFrame(); return; }
      setIndependentDirty(false);
    } else if (!independentDirty) {
      if (!frame || JSON.stringify(page.independentSignals) !== JSON.stringify(baseline)) loadIndependent(page);
      else { renderedProperties = ''; inspectSignal(inspectedSignalId); }
    }
    return;
  }
  if (message.type === 'init') {
    identityRevision = message.identityRevision ?? 0;
    activationPreviewText = '';
    definitionVersion++;
    crumbs = message.crumbs ?? []; listLevel = message.listLevel ?? ''; enteringSource = undefined; focusIdentity = message.focusIdentity === true;
    expandedDependencyId = undefined;
    inspectedSignalId = undefined; relationSelection.node = undefined; renderedProperties = ''; propertyCatalog = message.catalog ?? {}; valueTables = message.tables ?? []; networks = message.networks ?? []; baseNetwork = message.frame.networkId;
    const initial = structuredClone(message.frame); frame = { ...initial, signals: orderSignalsByDataPosition(initial.signals) }; savedTags = baseTags = frame.tags ?? []; knownTags = message.knownTags ?? []; resetHistory();
    widths = initialWidths(message.widths ?? saved.widths);
    fitTextColumnsOnEntry();
    editingSignalId = undefined; selectedSignalId = undefined; expandedDerivedId = undefined; serverDiagnostics = []; inspectSignal(undefined, true); render();
  } else if (message.type === 'appendSignal' && frame) {
    addedSignalId = message.signal.id;
    updateFrame({ signals: [...frame.signals, message.signal] });
    render();
  } else if (message.type === 'focusSignal') {
    focusSignalRow(message.id);
  } else if (message.type === 'identityChanged' && frame) {
    if (message.identityRevision <= identityRevision) return;
    identityRevision = message.identityRevision;
    const rewrite = (value: ManualFrameDefinition) => updateFrameIdentity(value, message.edit);
    frame = rewrite(frame);
    history.map(rewrite);
    if (message.edit.target.kind === 'node' && relationSelection.node === message.edit.target.name) relationSelection.node = message.edit.replacement;
    renderedProperties = '';
    inspectSignal(inspectedSignalId);
  } else if (message.type === 'tableRenamed' && frame) {
    const rename = (item: ManualFrameDefinition): ManualFrameDefinition => ({...item,signals:item.signals.map(signal => {
      const next = renameSignalTable(signal,message.from,message.to);
      return next !== signal && next.labelSource?.table === message.to
        ? {...next,valueLabels:valueTables.find(table => table.name === message.to)?.values} : next;
    })});
    frame = rename(frame);
    history.map(rename);
    renderedProperties = ''; inspectSignal(inspectedSignalId);
  } else if (message.type === 'tableDeleted' && frame) {
    const unlink = (item: ManualFrameDefinition): ManualFrameDefinition => ({ ...item, signals: item.signals.map(signal => unlinkSignalTable(signal, message.name, message.values)) });
    frame = unlink(frame);
    history.map(unlink);
    renderedProperties = ''; inspectSignal(inspectedSignalId);
  } else if (message.type === 'tags') {
    knownTags = message.knownTags; takeTags(message.tags);
  } else if (message.type === 'network') {
    takeNetwork(message.networkId);
  } else if (message.type === 'valueTables') {
    networks = message.networks ?? networks;
    propertyCatalog = message.catalog ?? {}; renderedProperties = ''; setValueTables(message.tables); inspectSignal(inspectedSignalId); render();
  } else if (message.type === 'sortSignals') {
    networks = message.networks ?? networks;
    setValueTables(message.tables);
    sortSignalsForPageEntry(); inspectSignal(inspectedSignalId);
  }
  else if (message.type === 'saveResult') { if (!message.saved) baseTags = savedTags; if (message.revision < editRevision ||
    (message.identityRevision !== undefined && message.identityRevision < identityRevision)) return; serverDiagnostics = message.diagnostics; if (message.saved && message.frame) {
      frame = structuredClone(message.frame); savedTags = baseTags = frame.tags ?? []; history.replaceCurrent(frame); tagField.show(frame.tags ?? []);
      inspectSignal(inspectedSignalId);
    } refreshValidation(); }
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (saveTimer) { clearTimeout(saveTimer); saveFrame(); }
    return;
  }
  if (!independent) sortSignalsForPageEntry();
});
window.addEventListener('beforeunload', () => { if (saveTimer) { clearTimeout(saveTimer); saveFrame(); } });
vscode.postMessage({ type: 'ready' });

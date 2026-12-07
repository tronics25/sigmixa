import { frameTable, focusTableInput, type TableInput } from './frameTable';
import { matchChoice } from '../../core/manual/tablePaste';
import type { CommonRowEdit, LabelMessage, LabelPage } from '../../extension/frame-editor/labelProtocol';
import { isManagedAttribute, withAttribute } from '../../core/dbc/attributeEditing';
import type { DbcAttributeDefinition, DbcAttributeObjectType } from '../../core/dbc/database';
import type { DefinitionIdentity } from '../../core/dbc/definitionIdentity';
import { showActionMenu } from '../shared/contextMenu';
import { t } from '../shared/i18n';
import { definitionKey } from './attributeDefinitionFields';
import { textCell, type DefinitionRow } from './definitionRow';
import { environmentRow } from './environmentFields';
import { attributeInput } from './propertyFields';
import { el } from './valueLabelGrid';

/** The kinds of rows a sheet edits: the network (one row), nodes and environment variables. */
export type SheetKind = 'network' | 'nodes' | 'environment';
export const sheetTitles: Record<SheetKind,string> = {
  network: 'NETWORK', nodes: 'NODES', environment: 'ENVIRONMENT VARIABLES',
};
/** The object type of each sheet's attributes, which follow its own columns, one column each. */
export const sheetScopes: Record<SheetKind, DbcAttributeObjectType> = { network: '', nodes: 'BU_', environment: 'EV_' };
const headings: Record<SheetKind, string[]> = {
  network: [],
  nodes: ['NAME','COMMENT'],
  environment: ['NAME','TYPE','INITIAL','UNIT','MIN','MAX','ACCESS NODES'],
};
const numericColumns: Record<SheetKind, number[]> = { network: [], nodes: [], environment: [2,4,5] };
function rowKey(edit: CommonRowEdit): string {
  return edit.type === 'saveDefinition' ? definitionKey(edit.value) : edit.type === 'saveTable' || edit.type === 'deleteTable' ? edit.name
    : edit.type === 'saveNetwork' ? '' : edit.value.name;
}
/** The attributes shown as columns: those not kept in a dedicated field (the network's ProtocolType has none here). */
export function columnDefinitions(page: LabelPage, scope: DbcAttributeObjectType): DbcAttributeDefinition[] {
  return page.attributeDefinitions.filter(def => def.objectType === scope && (!isManagedAttribute(scope, def.name) || (scope === '' && def.name === 'ProtocolType')));
}
type Entry = { key: string; row: HTMLTableRowElement; model: DefinitionRow; change(): void; detail?: HTMLElement; title?: HTMLElement; revision: number; dirty: boolean };
export interface SheetActions {
  changed(): void;
  onSelect(key: string): void;
  changeIdentity(message: Extract<LabelMessage, { type: 'changeIdentity' }>, trigger: HTMLElement): void;
  /** Shows an attribute column's definition in the Properties panel. */
  selectDefinition(definition: DbcAttributeDefinition): void;
  /** "+ Attribute": a new definition for this sheet's object type, typed in the Properties panel. */
  newDefinition(scope: DbcAttributeObjectType): void;
  /** Rename of an attribute column: its name in the Properties panel. */
  renameDefinition(definition: DbcAttributeDefinition): void;
  /** The network row's overview fields, saved with its attributes. */
  overview?(): Pick<LabelPage['network'], 'version' | 'comment'>;
}
/**
 * One table of objects with their attributes as columns: a column's header shows its definition, "+ Attribute" adds one.
 * detail receives the selected row's properties; the network and nodes have none.
 */
export function commonSheet(section: SheetKind, page: LabelPage, selected: string, detail: HTMLElement | undefined, addLabel: string | undefined, actions: SheetActions) {
  const { changed, onSelect, changeIdentity } = actions;
  const scope = sheetScopes[section];
  const definitions = columnDefinitions(page, scope);
  const base = headings[section];
  const labels = [...base, ...definitions.map(def => def.name), t('+ Attribute', '＋ 属性')];
  const restore = (input: TableInput) => { input.dispatchEvent(new Event('input',{bubbles:true})); input.dispatchEvent(new Event('change',{bubbles:true})); };
  const sheet = frameTable(labels, numericColumns[section], addLabel ? { addLabel, append: add, paste, restore } : { paste, restore },
    section === 'nodes' && !definitions.length ? 1 : undefined);
  const records = sheet.viewport; records.classList.add('common-records');
  const rows: Entry[] = [];
  let active: Entry | undefined;
  let pasting = false;
  let pasted = false;
  function build(index: number): DefinitionRow {
    if (section === 'environment') return environmentRow(page, page.environmentVariables[index]);
    if (section === 'network') {
      let before = page.network, attributes = before.attributes;
      return { cells: [], attributes: { get: () => attributes, set: next => { attributes = next; } },
        edit: () => ({ type: 'saveNetwork', before, value: { ...before, ...actions.overview?.(), attributes } }),
        saved(next, edit) { if (edit.type === 'saveNetwork') before = next.network; },
        detail() {} };
    }
    let before: LabelPage['nodes'][number] | undefined = page.nodes[index];
    const name = textCell(t('Node name','ノード名'), before?.name ?? '', !!before);
    name.required = true;
    const comment = el('textarea'); comment.rows = 1; comment.value = before?.comment ?? ''; comment.setAttribute('aria-label',t('Comment','コメント'));
    let attributes = before?.attributes;
    return { cells: [name,comment], attributes: { get: () => attributes, set: next => { attributes = next; } },
      edit: () => ({ type: 'saveNode', before, value: { name: name.value, comment: comment.value || undefined, attributes } }),
      saved(next, edit) {
        if (edit.type === 'saveNode') { before = next.nodes.find(n => n.name === edit.value.name); name.readOnly = true; }
      },
      detail() {} };
  }
  /** One cell per attribute column: the object's value, or its default as a placeholder. */
  function attributeCells(model: DefinitionRow): HTMLElement[] {
    const store = model.attributes!;
    return definitions.map(def => {
      const control = attributeInput(def, store.get()?.[def.name], next => store.set(withAttribute(store.get(), def.name, next)), true, true);
      control.setAttribute('aria-label', def.name);
      return control;
    });
  }
  function select(entry: Entry): void {
    if (entry === active) return;
    active = entry; onSelect(entry.key);
    if (!detail) return;
    if (!entry.detail) {
      entry.detail = el('div');
      entry.title = el('h2');
      refreshTitle(entry);
      entry.detail.append(entry.title);
      entry.model.detail(entry.detail);
      entry.detail.addEventListener('input', entry.change);
    }
    detail.replaceChildren(entry.detail);
  }
  function refreshTitle(entry: Entry): void {
    if (entry.title) entry.title.textContent = (entry.model.cells[0] as HTMLInputElement).value || t('New','新規');
  }
  function identity(entry: Entry): DefinitionIdentity | undefined {
    return entry.key && section === 'nodes' ? { kind: 'node', name: entry.key } : undefined;
  }
  /** Rename (also F2) and delete work on saved rows from the row's context menu or the Delete key, as in the Signal table. */
  function identityMenu(entry: Entry, x: number, y: number): void {
    const target = identity(entry);
    if (!target) return;
    const trigger = cellInput(entry.row, 0)!;
    showActionMenu([
      { label: t('Rename', '名前を変更'), icon: 'edit', run: () => rename(entry) },
      null,
      { label: t('Delete', '削除'), icon: 'trash', run: () => changeIdentity({ type: 'changeIdentity', target, action: 'delete' }, trigger) },
    ], target.name, x, y, trigger, { scroller: records });
  }
  /**
   * Renames in the name cell: it becomes editable with its text selected; Enter or leaving it renames, Esc keeps the name.
   * The typing is not an edit of the row, so nothing is saved until the rename is sent.
   */
  function rename(entry: Entry): void {
    const found = identity(entry);
    const cell = cellInput(entry.row, 0);
    if (!found || !(cell instanceof HTMLInputElement) || !cell.readOnly) return;
    const input: HTMLInputElement = cell, target: DefinitionIdentity = found;
    const before = input.value;
    // The typed name never reaches the row, not even as the change event that Enter or replacing the table fires later;
    // the cell is read-only again afterwards, so the listeners can stay.
    const stop = (event: Event) => event.stopPropagation();
    let done = false;
    function finish(commit: boolean): void {
      if (done) return;
      done = true;
      input.readOnly = true;
      input.removeEventListener('keydown', keydown); input.removeEventListener('blur', blur);
      const replacement = input.value.trim();
      if (!commit || !replacement || replacement === before) { input.value = before; refreshTitle(entry); return; }
      input.value = replacement;
      changeIdentity({ type: 'changeIdentity', target: target, action: 'rename', replacement }, input);
    }
    function keydown(event: KeyboardEvent): void {
      if (event.isComposing) return;
      if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); finish(true); }
      else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(false); input.focus(); }
    }
    const blur = () => finish(true);
    input.addEventListener('input', stop); input.addEventListener('change', stop);
    input.addEventListener('keydown', keydown); input.addEventListener('blur', blur);
    input.readOnly = false;
    sheet.selectRow(entry.row);
    input.focus(); input.select();
  }
  function refresh(entry: Entry): void {
    entry.model.refresh?.();
    refreshTitle(entry);
  }
  function append(index: number, key: string): Entry {
    function change(): void {
      entry.revision++; entry.dirty = true; pasted = false;
      // Once a problem is shown, its marks follow the corrections.
      if (entry.row.querySelector('[data-problem]')) entry.model.problem?.(true);
      if (!pasting) { refresh(entry); changed(); }
    }
    const model = build(index);
    const row = sheet.appendRow(...model.cells, ...attributeCells(model), '');
    const entry: Entry = { row, model, key, change, revision: 0, dirty: false };
    rows.push(entry);
    row.oninput = change; row.onchange = change;
    if (section !== 'environment') {
      row.oncontextmenu = event => {
        if (!identity(entry) || (event.target as Element).closest('input:not([readonly]),textarea')) return;
        event.preventDefault(); sheet.selectRow(row); identityMenu(entry, event.clientX, event.clientY);
      };
      row.addEventListener('keydown', event => {
        if (event.defaultPrevented || event.isComposing || !identity(entry)) return;
        const target = event.target as HTMLElement;
        const r = row.getBoundingClientRect();
        if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) { event.preventDefault(); identityMenu(entry, r.left, r.bottom); return; }
        if (event.key === 'F2' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) { event.preventDefault(); rename(entry); return; }
        // Delete removes the row only from its name, which is read-only once saved, so it never takes text from a cell.
        if (event.key === 'Delete' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey &&
          target instanceof HTMLInputElement && target.readOnly && target.closest('td')?.cellIndex === 0) {
          event.preventDefault();
          changeIdentity({ type: 'changeIdentity', target: identity(entry)!, action: 'delete' }, target);
        }
      });
    }
    return entry;
  }
  const keys = section === 'environment' ? page.environmentVariables.map(v => v.name)
    : section === 'network' ? [''] : page.nodes.map(v => v.name);
  keys.forEach((key,i) => append(i,key));
  const cellInput = (row: HTMLTableRowElement, column: number) => row.cells[column]?.querySelector<TableInput>('input,select,textarea');
  function add(column: number): void {
    const entry = append(-1,'');
    sheet.selectRow(entry.row);
    const target = cellInput(entry.row,column);
    focusTableInput(target && !target.disabled ? target : cellInput(entry.row,0)!);
  }
  function paste(start: number, column: number, block: readonly (readonly string[])[]): void {
    sheet.status.textContent = '';
    // Pasting a row with another object's identifier must never overwrite the current object's metadata.
    for (const [i, cells] of block.entries()) {
      const entry = rows[start + i];
      if (!entry) break;
      for (const [offset, text] of cells.entries()) {
        const control = cellInput(entry.row,column + offset);
        if (control && 'readOnly' in control && control.readOnly &&
          control.value !== text && !(control instanceof HTMLSelectElement && control.selectedOptions[0]?.text === text)) {
          sheet.status.textContent = t('The pasted identifier does not match the existing row.', '貼り付ける識別子が既存の行と一致しません。'); return;
        }
      }
    }
    pasting = true;
    for (const [i, cells] of block.entries()) {
      const entry = rows[start+i] ?? append(-1,'');
      const targets = cells.slice(0,labels.length-1-column).map((text, offset) => ({index: column + offset, text}));
      for (const {index, text} of targets) {
        const control = cellInput(entry.row,index);
        if (!control || control.disabled || ('readOnly' in control && control.readOnly)) continue;
        if (control instanceof HTMLSelectElement) {
          const options = Array.from(control.options).filter(option => !option.dataset.invalid);
          const choice = matchChoice(text,options.map(o => ({value:o.value,label:o.text})));
          if (choice === undefined && !options.some(o => o.value === text)) {
            // Keep the rejected value visible and block the whole save until the user corrects it.
            const invalid = new Option(text,text); invalid.dataset.invalid = 'true'; control.add(invalid);
            control.setCustomValidity(t('Select a listed value.','一覧にある値を指定してください。'));
            control.addEventListener('input',() => { invalid.remove(); control.setCustomValidity(''); },{ once:true });
            control.value = text;
            entry.revision++; entry.dirty = true; sheet.status.textContent = control.validationMessage; continue;
          }
          control.value = choice ?? text;
        } else {
          control.value = text;
          if (control instanceof HTMLInputElement && control.type === 'number' && text && !control.value) {
            control.setCustomValidity(t('Enter a finite number.', '有限の数値を入力してください。'));
            sheet.status.textContent = control.validationMessage;
            control.addEventListener('input', () => control.setCustomValidity(''), {once:true});
            entry.revision++; entry.dirty = true; continue;
          }
        }
        control.dispatchEvent(new Event('input',{bubbles:true})); control.dispatchEvent(new Event('change',{bubbles:true}));
      }
      refresh(entry);
    }
    pasting = false; pasted = true;
    if (rows.some(row => row.dirty)) changed();
  }
  const initial = rows.find(row => row.key === selected) ?? rows[0];
  sheet.onSelectionChanged(row => { if (row) select(rows[row.sectionRowIndex]); });
  if (initial) sheet.selectRow(initial.row);
  function valid(): boolean {
    return rows.filter(entry => entry.dirty).every(entry => entry.model.valid?.() !== false && entry.model.problem?.(false) === undefined &&
      [entry.row,entry.detail].every(root => !root?.querySelector(':invalid')));
  }
  function prepare() {
    const batch = rows.filter(entry => entry.dirty).map(entry => ({entry, revision:entry.revision, edit:entry.model.edit()}));
    return { edits: batch.map(item => item.edit), saved(next: LabelPage) {
      for (const {entry, revision, edit} of batch) {
        entry.model.saved(next, edit);
        entry.key = rowKey(edit);
        if (entry.revision === revision) entry.dirty = false;
      }
      if (active) onSelect(active.key);
    } };
  }
  /** Marks every unsaved row that cannot be saved yet and returns the first reason. */
  function problem(): string | undefined {
    let first: string | undefined;
    for (const entry of rows) if (entry.dirty) {
      first ??= entry.model.problem?.(true) ?? [entry.row, entry.detail].map(root => root?.querySelector<TableInput>(':invalid')?.validationMessage).find(Boolean);
    }
    return first;
  }
  function editingNewKey(): boolean {
    // A row still being typed in is saved once it is complete, or reported when it is left incomplete.
    const focused = document.activeElement;
    if (active?.dirty && focused && (active.row.contains(focused) || active.detail?.contains(focused)) && active.model.problem?.(false) !== undefined) return true;
    if (!active?.dirty || active.key || pasted || section !== 'nodes') return false;
    const cell = document.activeElement?.closest('td');
    return cell?.parentElement === active.row && cell.cellIndex === 0;
  }
  // Attribute column headers: choosing one shows its definition; its menu renames or deletes it.
  const header = sheet.table.tHead!.rows[0];
  const columnHeads = definitions.map((def, i) => {
    const cell = header.cells[base.length + i];
    cell.tabIndex = 0; cell.classList.add('attribute-column'); cell.dataset.definition = definitionKey(def);
    cell.title = t('Show the definition', '定義を表示');
    const target: DefinitionIdentity = { kind: 'attribute', name: def.name, scope };
    const menu = (x: number, y: number) => showActionMenu([
      { label: t('Rename', '名前を変更'), icon: 'edit', run: () => actions.renameDefinition(def) },
      null,
      { label: t('Delete', '削除'), icon: 'trash', run: () => changeIdentity({ type: 'changeIdentity', target, action: 'delete' }, cell) },
    ], def.name, x, y, cell, { scroller: records });
    cell.onclick = () => actions.selectDefinition(def);
    cell.oncontextmenu = event => { event.preventDefault(); actions.selectDefinition(def); menu(event.clientX, event.clientY); };
    cell.onkeydown = event => {
      if (event.isComposing) return;
      const r = cell.getBoundingClientRect();
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); actions.selectDefinition(def); }
      else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) { event.preventDefault(); menu(r.left, r.bottom); }
      else if (event.key === 'F2') { event.preventDefault(); actions.renameDefinition(def); }
      else if (event.key === 'Delete') { event.preventDefault(); changeIdentity({ type: 'changeIdentity', target, action: 'delete' }, cell); }
    };
    return cell;
  });
  const addCell = header.cells[header.cells.length - 1];
  const addColumn = el('button', labels[labels.length - 1]); addColumn.type = 'button'; addColumn.className = 'add-column';
  addColumn.onclick = () => actions.newDefinition(scope);
  addCell.replaceChildren(addColumn);
  /** Marks the column whose definition the Properties panel shows. */
  function highlight(key: string | undefined): void {
    for (const cell of columnHeads) {
      const on = cell.dataset.definition === key;
      cell.classList.toggle('selected-column', on);
      if (on) cell.setAttribute('aria-current', 'true'); else cell.removeAttribute('aria-current');
    }
  }
  return { records, valid, problem, prepare, editingNewKey, highlight, addRow: () => add(0), focusSelected() {
    const first = active && (cellInput(active.row,0) ?? active.row.querySelector<TableInput>('input,select,textarea'));
    if (first) focusTableInput(first);
  },
  /** The overview of the network row changed: it is saved with that row. */
  touch(): void { const entry = rows[0]; if (!entry) return; entry.revision++; entry.dirty = true; changed(); },
  /** Shows the selected row's properties again after a definition was shown in their place. */
  showActiveDetail(): void { if (active?.detail && detail && detail.firstChild !== active.detail) detail.replaceChildren(active.detail); },
  focusHeader(key: string): void { columnHeads.find(cell => cell.dataset.definition === key)?.focus(); },
  selectedKey() {
    if (!active) return '';
    const edit: CommonRowEdit = active.model.edit();
    return rowKey(edit);
  } };
}

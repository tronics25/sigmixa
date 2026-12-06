import { frameTable, focusTableInput, type TableInput } from './frameTable';
import { matchChoice } from '../../core/manual/tablePaste';
import type { CommonRowEdit, LabelMessage, LabelPage } from '../../extension/frame-editor/labelProtocol';
import { isManagedAttribute } from '../../core/dbc/attributeEditing';
import type { DefinitionIdentity } from '../../core/dbc/definitionIdentity';
import { showActionMenu } from '../shared/contextMenu';
import { t } from '../shared/i18n';
import { panelGroup } from '../shared/definitionField';
import { attributeRow, definitionKey, type AttributeValues } from './attributeDefinitionFields';
import { nodeDetails, nodeUsage, type OpenUse } from './commonRecords';
import { textCell, type DefinitionRow } from './definitionRow';
import { environmentRow } from './environmentFields';
import { attributeFields, type NewAttribute } from './propertyFields';
import { el } from './valueLabelGrid';

/** The kinds of rows a sheet edits: nodes and environment variables have pages; attribute definitions are on the DBC page. */
export type SheetKind = 'nodes' | 'environment' | 'attributes';
export const sheetTitles: Record<SheetKind,string> = {
  nodes: 'NODES', environment: 'ENVIRONMENT VARIABLES', attributes: 'ATTRIBUTE DEFINITIONS',
};
const headings: Record<SheetKind, string[]> = {
  nodes: ['NAME','COMMENT','TX FRAMES','RX SIGNALS'],
  environment: ['NAME','TYPE','INITIAL','UNIT','MIN','MAX','ACCESS NODES'],
  attributes: ['NAME','SCOPE','TYPE','MIN','MAX','DEFAULT','VALUE','CHOICES'],
};
const numericColumns: Record<SheetKind, number[]> = { nodes: [2,3], environment: [2,4,5], attributes: [3,4] };
function rowKey(edit: CommonRowEdit): string {
  return edit.type === 'saveDefinition' ? definitionKey(edit.value) : edit.type === 'saveTable' || edit.type === 'deleteTable' ? edit.name
    : edit.type === 'saveNetwork' ? '' : edit.value.name;
}
type Entry = { key: string; row: HTMLTableRowElement; model: DefinitionRow; detail?: HTMLElement; title?: HTMLElement; revision: number; dirty: boolean };
export interface SheetActions {
  changed(): void;
  onSelect(key: string): void;
  changeIdentity(message: Extract<LabelMessage, { type: 'changeIdentity' }>, trigger: HTMLElement): void;
  /** Defines a new attribute for an object type, from the "Set attribute" list of a row's properties. */
  defineAttribute(objectType: 'BU_' | 'EV_', attribute: NewAttribute): void;
  openUse: OpenUse;
  /** The VALUE column of attribute definitions. */
  values?: AttributeValues;
}
/** detail receives the selected row's properties; attribute definitions have none. */
export function commonSheet(section: SheetKind, page: LabelPage, selected: string, detail: HTMLElement | undefined, addLabel: string, actions: SheetActions) {
  const { changed, onSelect, changeIdentity } = actions;
  const sheet = frameTable(headings[section], numericColumns[section], {
    addLabel, append: add, paste,
    restore: input => { input.dispatchEvent(new Event('input',{bubbles:true})); input.dispatchEvent(new Event('change',{bubbles:true})); },
  }, section === 'attributes' ? 7 : undefined);
  const records = sheet.viewport; records.classList.add('common-records');
  const rows: Entry[] = [];
  const usage = section === 'nodes' ? nodeUsage(page) : undefined;
  let active: Entry | undefined;
  let pasting = false;
  let pasted = false;
  function build(index: number, change: () => void): DefinitionRow {
    if (section === 'environment') return environmentRow(page, page.environmentVariables[index], change, attribute => actions.defineAttribute('EV_', attribute));
    if (section === 'attributes') return attributeRow(page.attributeDefinitions, page.attributeDefinitions[index], change, actions.values);
    let before: LabelPage['nodes'][number] | undefined = page.nodes[index];
    const name = textCell(t('Node name','ノード名'), before?.name ?? '', !!before);
    name.required = true;
    const comment = el('textarea'); comment.rows = 1; comment.value = before?.comment ?? ''; comment.setAttribute('aria-label',t('Comment','コメント'));
    let attributes = before?.attributes;
    const refs = usage!(name.value);
    return { cells: [name,comment,String(refs.sent.length),String(refs.received.length)],
      edit: () => ({ type: 'saveNode', before, value: { name: name.value, comment: comment.value || undefined, attributes } }),
      saved(next, edit) {
        if (edit.type === 'saveNode') { before = next.nodes.find(n => n.name === edit.value.name); name.readOnly = true; }
      },
      detail(host) {
        const attrs = el('div');
        function update(): void {
          const fields = attributeFields(page,'BU_',attributes,next => { attributes = next; update(); change(); }, next => { attributes = next; change(); },
            undefined, { define: attribute => actions.defineAttribute('BU_', attribute) });
          attrs.hidden = fields.hidden; attrs.replaceChildren(fields);
        }
        attrs.oninput = change; update(); host.append(nodeDetails(refs, actions.openUse),panelGroup(t('Attributes','属性'),attrs));
      } };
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
    }
    detail.replaceChildren(entry.detail);
  }
  function refreshTitle(entry: Entry): void {
    if (entry.title) entry.title.textContent = (entry.model.cells[0] as HTMLInputElement).value || t('New','新規');
  }
  function identity(entry: Entry): DefinitionIdentity | undefined {
    const edit = entry.model.edit();
    return !entry.key ? undefined
      : edit.type === 'saveNode' ? { kind: 'node', name: entry.key }
      : edit.type === 'saveDefinition' && !isManagedAttribute(edit.value.objectType, edit.value.name)
        ? { kind: 'attribute', name: edit.value.name, scope: edit.value.objectType } : undefined;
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
      if (!pasting) { refresh(entry); if (section === 'attributes') sheet.fitColumns(); changed(); }
    }
    const model = build(index,change);
    const row = sheet.appendRow(...model.cells);
    const entry: Entry = { row, model, key, revision: 0, dirty: false };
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
    : section === 'attributes' ? page.attributeDefinitions.map(definitionKey)
    : page.nodes.map(v => v.name);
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
        if (control && (('readOnly' in control && control.readOnly) || (section === 'attributes' && column + offset === 1 && control.disabled)) &&
          control.value !== text && !(control instanceof HTMLSelectElement && control.selectedOptions[0]?.text === text)) {
          sheet.status.textContent = t('The pasted identifier does not match the existing row.', '貼り付ける識別子が既存の行と一致しません。'); return;
        }
      }
    }
    pasting = true;
    for (const [i, cells] of block.entries()) {
      const entry = rows[start+i] ?? append(-1,'');
      const targets = cells.slice(0,headings[section].length-column).map((text, offset) => ({index: column + offset, text}));
      // An ENUM default can refer to a choice introduced by the same pasted row.
      // The network VALUE follows the DEFAULT and CHOICES it is checked against.
      const order = (index: number) => ['DEFAULT','VALUE'].indexOf(headings[section][index]) + 1;
      if (section === 'attributes') targets.sort((a,b) => order(a.index) - order(b.index));
      for (const {index, text} of targets) {
        if (section === 'attributes' && headings[section][index] === 'CHOICES') { entry.model.pasteChoices?.(text); continue; }
        const control = cellInput(entry.row,index);
        if (!control || control.disabled || ('readOnly' in control && control.readOnly)) continue;
        if (control instanceof HTMLSelectElement) {
          const options = Array.from(control.options).filter(option => !option.dataset.invalid);
          const choice = matchChoice(text,options.map(o => ({value:o.value,label:o.text})));
          if (section === 'attributes' && headings[section][index] === 'DEFAULT' && text === '' && !options.some(o => o.value === '')) {
            control.selectedIndex = -1;
            control.dispatchEvent(new Event('input',{bubbles:true}));
            continue;
          }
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
      const affected = new Set(batch.map(item => item.entry));
      for (const {entry, revision, edit} of batch) {
        entry.model.saved(next, edit);
        entry.key = rowKey(edit);
        if (entry.revision === revision) entry.dirty = false;
      }
      const families = batch.filter(item => item.edit.type === 'saveDefinition');
      if (families.length) for (const entry of rows) {
        if (!affected.has(entry)) for (const item of families) entry.model.sharedDefault?.(next, item.edit);
      }
      if (active) onSelect(active.key);
    } };
  }
  /** Marks every unsaved row that cannot be saved yet and returns the first reason. */
  function problem(): string | undefined {
    let first: string | undefined;
    for (const entry of rows) if (entry.dirty) first ??= entry.model.problem?.(true);
    return first;
  }
  function editingNewKey(): boolean {
    // A row still being typed in is saved once it is complete, or reported when it is left incomplete.
    const focused = document.activeElement;
    if (active?.dirty && focused && (active.row.contains(focused) || active.detail?.contains(focused)) && active.model.problem?.(false) !== undefined) return true;
    if (!active?.dirty || active.key || pasted || section === 'environment') return false;
    const cell = document.activeElement?.closest('td');
    return cell?.parentElement === active.row && (cell.cellIndex === 0 || (section === 'attributes' && cell.cellIndex === 1));
  }
  return { records, valid, problem, prepare, editingNewKey, addRow: () => add(0), focusSelected() {
    if (active) focusTableInput(cellInput(active.row,0)!);
  }, selectedKey() {
    if (!active) return '';
    const edit: CommonRowEdit = active.model.edit();
    return rowKey(edit);
  } };
}

import { deleteRowButton, frameTable, focusTableInput, type TableInput } from './frameTable';
import { matchChoice } from '../../core/manual/tablePaste';
import type { CommonRowEdit, LabelMessage, LabelPage, CommonSection } from '../../extension/frame-editor/labelProtocol';
import { isManagedAttribute } from '../../core/dbc/attributeEditing';
import type { DefinitionIdentity } from '../../core/dbc/definitionIdentity';
import { t } from '../shared/i18n';
import { panelGroup } from '../shared/definitionField';
import { attributeRow, definitionKey, scopeNames } from './attributeDefinitionFields';
import { nodeDetails, nodeUsage } from './commonRecords';
import { textCell, type DefinitionRow } from './definitionRow';
import { environmentRow } from './environmentFields';
import { attributeFields } from './propertyFields';
import { button, el } from './valueLabelGrid';

type Category = Exclude<CommonSection, 'network' | 'independent' | 'tables'>;
export const sheetTitles: Record<Category,string> = {
  nodes: 'NODES', environment: 'ENVIRONMENT VARIABLES', attributes: 'ATTRIBUTES',
};
const headings: Record<Category, string[]> = {
  nodes: ['NAME','COMMENT','TX FRAMES','RX SIGNALS','VARIABLES'],
  environment: ['NAME','TYPE','INITIAL','UNIT','MIN','MAX','RANGE','ACCESS NODES'],
  attributes: ['NAME','SCOPE','TYPE','MIN','MAX','DEFAULT','CHOICES'],
};
type Entry = { key: string; row: HTMLTableRowElement; model: DefinitionRow; detail?: HTMLElement; title?: HTMLElement;
  scope?: HTMLElement; actions?: HTMLElement; revision: number; dirty: boolean };
export function commonSheet(section: Category, page: LabelPage, selected: string, detail: HTMLElement, addLabel: string,
  changed: () => void, onSelect: (key: string) => void, changeIdentity: (message: Extract<LabelMessage, { type: 'changeIdentity' }>, trigger: HTMLButtonElement) => void) {
  const sheet = frameTable(headings[section], section === 'environment' ? [2,4,5] : section === 'attributes' ? [3,4] : [], {
    addLabel, append: add, paste,
    restore: input => { input.dispatchEvent(new Event('input',{bubbles:true})); input.dispatchEvent(new Event('change',{bubbles:true})); },
  });
  const records = sheet.viewport; records.classList.add('common-records');
  const rows: Entry[] = [];
  const usage = section === 'nodes' ? nodeUsage(page) : undefined;
  let active: Entry | undefined;
  let pasting = false;
  let pasted = false;
  function build(index: number, change: () => void): DefinitionRow {
    if (section === 'environment') return environmentRow(page, page.environmentVariables[index], change);
    if (section === 'attributes') return attributeRow(page.attributeDefinitions, page.attributeDefinitions[index], change);
    let before: LabelPage['nodes'][number] | undefined = page.nodes[index];
    const name = textCell(t('Node name','ノード名'), before?.name ?? '', !!before);
    name.required = true;
    const comment = el('textarea'); comment.rows = 1; comment.value = before?.comment ?? ''; comment.setAttribute('aria-label',t('Comment','コメント'));
    let attributes = before?.attributes;
    const refs = usage!(name.value);
    return { cells: [name,comment,String(refs.sent.length),String(refs.received.length),String(refs.variables.length)],
      edit: () => ({ type: 'saveNode', before, value: { name: name.value, comment: comment.value || undefined, attributes } }),
      saved(next, edit) {
        if (edit.type === 'saveNode') { before = next.nodes.find(n => n.name === edit.value.name); name.readOnly = true; }
      },
      detail(host) {
        const attrs = el('div');
        function update(): void {
          const fields = attributeFields(page,'BU_',attributes,next => { attributes = next; update(); change(); }, next => { attributes = next; change(); });
          attrs.hidden = fields.hidden; attrs.replaceChildren(fields);
        }
        attrs.oninput = change; update(); host.append(nodeDetails(refs),panelGroup(t('Attributes','属性'),attrs));
      } };
  }
  function select(entry: Entry): void {
    if (entry === active) return;
    active = entry; onSelect(entry.key);
    if (!entry.detail) {
      entry.detail = el('div');
      const heading = el('header'); heading.className = 'common-detail-heading';
      const identity = el('div');
      entry.title = el('h3'); entry.scope = el('small');
      identity.append(entry.title, entry.scope); refreshIdentity(entry);
      entry.actions = el('div'); entry.actions.className = 'property-row';
      heading.append(identity, entry.actions);
      entry.detail.append(heading);
      updateIdentityActions(entry);
      entry.model.detail(entry.detail);
    }
    detail.replaceChildren(entry.detail);
  }
  function refreshIdentity(entry: Entry): void {
    if (!entry.title || !entry.scope) return;
    entry.title.textContent = (entry.model.cells[0] as HTMLInputElement).value || t('New','新規');
    const edit = entry.model.edit();
    entry.scope.hidden = edit.type !== 'saveDefinition';
    entry.scope.textContent = edit.type === 'saveDefinition' ? scopeNames[edit.value.objectType] : '';
  }
  function updateIdentityActions(entry: Entry): void {
    if (!entry.actions) return;
    const edit = entry.model.edit();
    const target: DefinitionIdentity | undefined = !entry.key ? undefined
      : edit.type === 'saveNode' ? { kind: 'node', name: entry.key }
      : edit.type === 'saveDefinition' && !isManagedAttribute(edit.value.objectType, edit.value.name)
        ? { kind: 'attribute', name: edit.value.name, scope: edit.value.objectType } : undefined;
    entry.actions.hidden = target === undefined;
    if (!target) return;
    const rename = button(t('Rename…', '名前を変更…'), () => changeIdentity({ type: 'changeIdentity', target, action: 'rename' }, rename));
    const remove = deleteRowButton(t(`Delete ${target.name}`, `${target.name}を削除`), () =>
      changeIdentity({ type: 'changeIdentity', target, action: 'delete' }, remove));
    entry.actions.replaceChildren(rename, remove);
  }
  function refresh(entry: Entry): void {
    entry.model.refresh?.();
    refreshIdentity(entry);
  }
  function append(index: number, key: string): Entry {
    function change(): void {
      entry.revision++; entry.dirty = true; pasted = false;
      if (!pasting) { refresh(entry); if (section === 'attributes') sheet.fitColumns(); changed(); }
    }
    const model = build(index,change);
    const row = sheet.appendRow(...model.cells);
    const entry: Entry = { row, model, key, revision: 0, dirty: false };
    rows.push(entry);
    row.oninput = change; row.onchange = change;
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
      if (section === 'attributes') targets.sort((a,b) => Number(headings[section][a.index] === 'DEFAULT') - Number(headings[section][b.index] === 'DEFAULT'));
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
    return rows.filter(entry => entry.dirty).every(entry => entry.model.valid?.() !== false &&
      [entry.row,entry.detail].every(root => !root?.querySelector(':invalid')));
  }
  function prepare() {
    const batch = rows.filter(entry => entry.dirty).map(entry => ({entry, revision:entry.revision, edit:entry.model.edit()}));
    return { edits: batch.map(item => item.edit), saved(next: LabelPage) {
      const affected = new Set(batch.map(item => item.entry));
      for (const {entry, revision, edit} of batch) {
        entry.model.saved(next, edit);
        entry.key = edit.type === 'saveDefinition' ? definitionKey(edit.value) : (edit.type === 'saveTable' || edit.type === 'deleteTable') ? edit.name : edit.value.name;
        updateIdentityActions(entry);
        if (entry.revision === revision) entry.dirty = false;
      }
      const families = batch.filter(item => item.edit.type === 'saveDefinition');
      if (families.length) for (const entry of rows) {
        if (!affected.has(entry)) for (const item of families) entry.model.sharedDefault?.(next, item.edit);
      }
      if (active) onSelect(active.key);
    } };
  }
  function editingNewKey(): boolean {
    if (!active?.dirty || active.key || pasted || section === 'environment') return false;
    const cell = document.activeElement?.closest('td');
    return cell?.parentElement === active.row && (cell.cellIndex === 0 || (section === 'attributes' && cell.cellIndex === 1));
  }
  return { records, valid, prepare, editingNewKey, addRow: () => add(0), focusSelected() {
    if (active) focusTableInput(cellInput(active.row,0)!);
  }, selectedKey() {
    if (!active) return '';
    const edit: CommonRowEdit = active.model.edit();
    return edit.type === 'saveDefinition' ? definitionKey(edit.value) : (edit.type === 'saveTable' || edit.type === 'deleteTable') ? edit.name : edit.value.name;
  } };
}

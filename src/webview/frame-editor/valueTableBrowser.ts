import { isTableComposition } from './definitionTableInteraction';
import { frameTable, deleteRowButton } from './frameTable';
import { parseValueLabelText } from '../../core/manual/valueLabelText';
import type { CommonRowEdit, LabelPage, ValueTableUse } from '../../extension/frame-editor/labelProtocol';
import { showActionMenu } from '../shared/contextMenu';
import { iconButton } from '../shared/iconButton';
import { t } from '../shared/i18n';
import { textCell } from './definitionRow';
import { button, el, grid } from './valueLabelGrid';
import { valueTableValues } from './valueTableValues';

type Table = LabelPage['tables'][number];
/** Tables whose RAW/LABEL rows are open below them, by name: they stay open while the page is drawn again. */
const expanded = new Set<string>();

/**
 * The shared value tables: one row each with its name, its values on one line ("0:OFF, 1:ON" while edited)
 * and how many Signals use it. The row's toggle opens its RAW/LABEL rows below it.
 */
export function valueTableBrowser(page: LabelPage, changed: () => void, openUse: (use: ValueTableUse) => void) {
  const sheet = frameTable(['NAME','VALUES','SIGNALS','',''],[2], {
    addLabel: t('+ Add value table','＋ 値テーブルを追加'), append: addRow, paste,
    restore: input => input.dispatchEvent(new Event('input',{bubbles:true})),
  },{remaining:1});
  const records = sheet.viewport; records.classList.add('value-tables');
  sheet.table.classList.add('value-table-index'); sheet.table.setAttribute('aria-label',t('Value tables','値テーブル'));
  const entries: ReturnType<typeof create>[] = [];
  const byRow = new Map<HTMLTableRowElement, ReturnType<typeof create>>();
  let uses = indexUses(page.tableUses ?? []);
  function indexUses(all: readonly ValueTableUse[]) {
    const result = new Map<string,ValueTableUse[]>();
    for (const use of all) {
      const refs = result.get(use.table) ?? [];
      refs.push(use); result.set(use.table,refs);
    }
    return result;
  }
  function create(before?: Table) {
    const name = textCell(t('Table name','テーブル名'),before?.name ?? '');
    name.pattern = '[A-Za-z_][A-Za-z0-9_]*'; name.required = true; name.spellcheck = false;
    name.placeholder = t('e.g. GearPosition','例: GearPosition');
    const nameBox = el('div'), status = el('div'); status.setAttribute('role','status'); nameBox.append(name,status);
    let revision = 0, savedRevision = 0, deleting = false, saving = false;
    const values = valueTableValues(before?.values ?? {},() => { change(); if (entriesRow) showEntries(); });
    const signals = button('',openSignals);
    signals.className = 'value-ref-count'; signals.setAttribute('aria-haspopup','menu');
    const toggle = iconButton(button('', () => setOpen(!entriesRow)), 'chevron-right', t('Show RAW and labels','RAW とラベルを表示'));
    toggle.classList.add('value-expand');
    const remove = deleteRowButton('',requestDelete);
    signals.tabIndex = -1; toggle.tabIndex = -1; remove.tabIndex = -1;
    const row = sheet.appendRow(nameBox,values.host,signals,toggle,remove);
    let entriesRow: HTMLTableRowElement | undefined;
    /** The RAW/LABEL rows below the table's row; editing them edits the line above. */
    function showEntries(): void {
      const cell = entriesRow!.cells[0];
      cell.replaceChildren();
      grid(cell, values.values(), next => { values.replace(next); change(); }, undefined, undefined, false, 'NewState');
    }
    function setOpen(open: boolean): void {
      const key = before?.name ?? name.value;
      if (open) {
        expanded.add(key);
        entriesRow = document.createElement('tr'); entriesRow.className = 'value-entries-row';
        const cell = entriesRow.insertCell(); cell.colSpan = 5; cell.className = 'value-entries';
        row.after(entriesRow); showEntries();
      } else { expanded.delete(key); entriesRow?.remove(); entriesRow = undefined; }
      iconButton(toggle, open ? 'chevron-down' : 'chevron-right', open ? t('Hide RAW and labels','RAW とラベルを閉じる') : t('Show RAW and labels','RAW とラベルを表示'));
      toggle.setAttribute('aria-expanded', String(open));
    }
    function change() {
      sheet.status.textContent = ''; revision++; updateCounts(); changed();
    }
    function updateCounts() {
      const refs = uses.get(before?.name ?? '') ?? [];
      signals.textContent = String(refs.length); signals.disabled = !refs.length;
      signals.setAttribute('aria-label', t('Used by Signals','使用しているシグナル') + ' (' + refs.length + ')');
      remove.title = t('Delete value table '+name.value,'値テーブル「'+name.value+'」を削除');
      remove.setAttribute('aria-label',remove.title);
    }
    function validName() {
      const duplicate = entries.some(other=>other.name !== name && other.name.value === name.value);
      const error = !name.validity.patternMismatch && !name.validity.valueMissing
        ? (duplicate ? t('This name already exists.','同じ名前の値テーブルがあります。') : '')
        : t('Use a DBC identifier.','英字か _ で始まる英数字と _ を入力してください。');
      status.textContent = error; name.setAttribute('aria-invalid',String(!!error)); return !error;
    }
    function openSignals() {
      const refs = uses.get(before?.name ?? '') ?? [], rect = signals.getBoundingClientRect();
      if (refs.length) showActionMenu(refs.map(ref=>({label:ref.label,icon:'symbol-field',run:()=>openUse(ref)})),
        signals.getAttribute('aria-label')!,rect.left,rect.bottom,signals,{trigger:signals,scroller:records});
    }
    function requestDelete() {
      if (saving) return;
      if (before) deleting = true; else detach(entry);
      changed();
    }
    function dirty() { return revision !== savedRevision || deleting; }
    function prepare() {
      const edit: CommonRowEdit = deleting && before ? {type:'deleteTable',name:before.name,before:before.values}
        : {type:'saveTable',name:name.value,originalName:before?.name,values:values.values(),before:before?.values,create:!before};
      const sent = revision;
      saving = true; remove.disabled = true;
      function unlock() {saving = false; remove.disabled = false;}
      return {edit,saved(next:LabelPage) {
        unlock();
        if (edit.type === 'deleteTable') {detach(entry); return;}
        if (before && before.name !== edit.name && expanded.delete(before.name)) expanded.add(edit.name);
        before = next.tables.find(table=>table.name === edit.name); savedRevision = sent; updateCounts();
      },rejected(){deleting=false;unlock();}};
    }
    function menu(x:number,y:number) {
      showActionMenu([
        {label:t('Rename','名前を変更'),icon:'edit',run:()=>{name.focus(); name.select();}},
        {label:t('Edit values','値を編集'),icon:'edit',run:values.edit},
        null, {label:t('Delete','削除'),icon:'trash',run:requestDelete},
        ...(signals.disabled ? [] : [{label:t('Used by Signals','使用しているシグナル'),icon:'references',run:openSignals}]),
      ],name.value,x,y,values.preview,{scroller:records});
    }
    row.oncontextmenu = event => {
      if ((event.target as Element).closest('input,textarea')) return;
      event.preventDefault(); sheet.selectRow(row); menu(event.clientX,event.clientY);
    };
    row.onkeydown = event => {
      if (isTableComposition(event)) return;
      if (event.target === values.input) return;
      if (!before && event.target === name && event.key === 'Enter' && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault(); if (validName()) values.edit(); return;
      }
      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
        event.preventDefault(); const r = row.getBoundingClientRect(); menu(r.left,r.bottom); return;
      }
    };
    name.oninput = () => {validName(); change();};
    const entry = {row,name,values,change,updateCounts,dirty,prepare,deleting:()=>deleting,
      remove:()=>{ row.remove(); entriesRow?.remove(); },
      blank:()=>!before && !dirty() && !saving && !name.value,
      editing:()=>document.activeElement===name || document.activeElement===values.input,
      valid:()=>validName() && values.valid()};
    row.addEventListener('focusout',event=>{
      if (!row.contains(event.relatedTarget as Node | null)) queueMicrotask(()=>{
        if (entry.blank() && !row.contains(document.activeElement)) detach(entry);
      });
    });
    byRow.set(row, entry);
    updateCounts();
    if (before && expanded.has(before.name)) setOpen(true);
    return entry;
  }
  function detach(entry: ReturnType<typeof create>) {
    const index = entries.indexOf(entry);
    if (index < 0) return;
    const focus = entry.row.contains(document.activeElement);
    entries.splice(index,1); entry.remove(); byRow.delete(entry.row);
    if (focus) (entries[index]?.values.preview ?? entries[index - 1]?.values.preview ?? sheet.addButton)?.focus();
    sheet.fitColumns();
  }
  function append(before?:Table) { const entry = create(before); entries.push(entry); return entry; }
  /** A new table starts as SW<n> with 0:OFF and 1:ON, its name selected for typing. */
  function addRow(column = 0) {
    let next = entries.find(e=>e.blank());
    if (!next) next = append();
    if (next.blank()) {
      const names = new Set([...page.tables.map(table => table.name), ...entries.map(e => e.name.value)]);
      let n = 1; while (names.has('SW' + n)) n++;
      next.name.value = 'SW' + n; next.values.replace({'0':'OFF','1':'ON'}); next.change();
    }
    if (column === 1) next.values.edit(); else { next.name.focus(); next.name.select(); }
    next.row.scrollIntoView({block:'nearest'});
  }
  function paste(start: number, column: number, cells: readonly (readonly string[])[]): void {
    const entry = byRow.get(sheet.body.rows[start]);
    if (!entry || column > 1) return;
    const following = entries.slice(entries.indexOf(entry));
    const edits = [];
    const names = new Set(entries.map(item => item.name.value));
    for (const [i, row] of cells.entries()) {
      const name = column === 0 ? row[0] : undefined;
      const text = row[1 - column];
      const parsed = text === undefined ? undefined : parseValueLabelText(text);
      if (row.length > 2 - column || (parsed && 'error' in parsed)) {
        sheet.status.textContent = t('Check NAME and RAW:label values in row ', '名前と RAW:ラベル を確認してください。行 ') + (i + 1);
        return;
      }
      // A paste starting at NAME creates new tables after the first name.
      // Never rename unrelated existing definitions underneath the insertion.
      if (name !== undefined && (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ||
        (names.has(name) && (i !== 0 || name !== entry.name.value)))) {
        sheet.status.textContent = t('Use a unique DBC name in row ', '一意のDBC名を指定してください。行 ') + (i + 1);
        return;
      }
      if (column === 1 && !following[i]) {
        sheet.status.textContent = t('Each value list needs a named table.', '各値リストに対応するテーブル名が必要です。');
        return;
      }
      if (name !== undefined) names.add(name);
      edits.push({name, values: parsed?.values});
    }
    for (const [i, edit] of edits.entries()) {
      const target = column === 1 ? following[i] : i === 0 ? entry : append();
      if (edit.name !== undefined) target.name.value = edit.name;
      if (edit.values !== undefined) target.values.replace(edit.values);
      target.change();
    }
    sheet.fitColumns();
  }
  page.tables.forEach(append);
  return {records,
    editingNewKey:()=>!entries.some(e=>e.deleting()) && entries.some(e=>e.editing() && e.dirty()),
    valid:()=>entries.some(e=>e.deleting()) || entries.every(e=>!e.dirty() || e.valid()),
    prepare(){
      const deletions=entries.filter(e=>e.deleting());
      const batch=(deletions.length?deletions:entries.filter(e=>e.dirty())).map(e=>e.prepare());
      return {edits:batch.map(b=>b.edit),saved(next:LabelPage){
        uses=indexUses(next.tableUses ?? []); batch.forEach(b=>b.saved(next)); entries.forEach(e=>e.updateCounts());
        if(deletions.length && entries.some(e=>e.dirty()))changed();
      },rejected(){batch.forEach(b=>b.rejected());}};
    }};
}


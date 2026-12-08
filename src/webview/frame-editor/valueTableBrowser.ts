import { frameTable, deleteRowButton } from './frameTable';
import { parseValueLabelText } from '../../core/manual/valueLabelText';
import type { CommonRowEdit, LabelPage, ValueTableUse } from '../../extension/frame-editor/labelProtocol';
import { showActionMenu } from '../shared/contextMenu';
import { t } from '../shared/i18n';
import { textCell } from './definitionRow';
import { emptyNote } from './commonList';
import { button, el } from './valueLabelGrid';
import { valueTableValues } from './valueTableValues';

type Table = LabelPage['tables'][number];

/**
 * The shared value tables: one row each with its name, its values as chips ("0:OFF, 1:ON" while edited)
 * and how many Signals use it.
 */
export function valueTableBrowser(page: LabelPage, changed: () => void, openUse: (use: ValueTableUse) => void) {
  const sheet = frameTable(['NAME','VALUES','SIGNALS',''],[2], {
    addLabel: t('+ Add value table','＋ 値テーブルを追加'), append: () => addRow(), set,
    restore: input => input.dispatchEvent(new Event('input',{bubbles:true})),
    rows: row => {
      const entry = byRow.get(row);
      return !entry ? {} : { insertAbove: { run: () => addRow(row, false) }, insertBelow: { run: () => addRow(row, true) },
        duplicate: { run: () => addRow(row, true, entry) }, extras: [entry.usesAction()] };
    },
  },{remaining:1});
  const records = sheet.viewport; records.classList.add('value-tables');
  sheet.table.classList.add('value-table-index'); sheet.table.setAttribute('aria-label',t('Value tables','値テーブル'));
  emptyNote(sheet.table, sheet.body, 4, t('No value tables are defined.', '値テーブルが定義されていません。'));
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
    const values = valueTableValues(before?.values ?? {},change);
    const signals = button('',openSignals);
    signals.className = 'value-ref-count'; signals.setAttribute('aria-haspopup','menu');
    const remove = deleteRowButton('',requestDelete);
    signals.tabIndex = -1;
    const row = sheet.appendRow(nameBox,values.host,signals,remove);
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
        before = next.tables.find(table=>table.name === edit.name); savedRevision = sent; updateCounts();
      },rejected(){deleting=false;unlock();}};
    }
    name.oninput = () => {validName(); change();};
    const entry = {row,name,values,change,updateCounts,dirty,prepare,deleting:()=>deleting,
      saved:()=>!!before,
      /** The row menu's own command: the Signals that use this table, greyed while none does. */
      usesAction:()=>({label:t('Used by Signals','使用しているシグナル'),icon:'references',enabled:!signals.disabled,run:openSignals}),
      remove:()=>{ row.remove(); },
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
    return entry;
  }
  function detach(entry: ReturnType<typeof create>) {
    const index = entries.indexOf(entry);
    if (index < 0) return;
    const focus = entry.row.contains(document.activeElement);
    entries.splice(index,1); entry.remove(); byRow.delete(entry.row);
    if (focus) (entries[index]?.name ?? entries[index - 1]?.name ?? sheet.addButton)?.focus();
    sheet.fitColumns();
  }
  function append(before?:Table) { const entry = create(before); entries.push(entry); return entry; }
  /**
   * A new table starts as SW<n> with 0:OFF and 1:ON, its name selected for typing, as a new Signal's is. It is added after
   * the last row, or inserted above or below a row; a duplicate copies the row's values under a free name.
   */
  function addRow(at?: HTMLTableRowElement, below = false, source?: ReturnType<typeof create>) {
    let next = at ? undefined : entries.find(e=>e.blank());
    if (!next) next = append();
    if (at) sheet.body.insertBefore(next.row, below ? at.nextSibling : at);
    if (next.blank()) {
      const names = new Set([...page.tables.map(table => table.name), ...entries.map(e => e.name.value)]);
      const base = source ? source.name.value + '_' : 'SW';
      let n = source ? 2 : 1; while (names.has(base + n)) n++;
      next.name.value = base + n; next.values.replace(source ? source.values.values() : {'0':'OFF','1':'ON'}); next.change();
    }
    next.name.focus(); next.name.select();
    next.row.scrollIntoView({block:'nearest'});
  }
  /** A pasted name must be a DBC identifier no other table has; pasted values are read as "0:OFF, 1:ON" or RAW/label lines. */
  function set(_control: unknown, text: string, row: HTMLTableRowElement, column: number): boolean | undefined {
    const entry = byRow.get(row);
    if (!entry) return undefined;
    if (column === 0) {
      const name = text.trim();
      return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !entries.some(other => other !== entry && other.name.value === name) ? undefined : false;
    }
    if (column !== 1) return undefined;
    const parsed = parseValueLabelText(text);
    if ('error' in parsed) return false;
    entry.values.replace(parsed.values); entry.change(); return true;
  }
  page.tables.forEach(append);
  return {records,
    editingNewKey:()=>!entries.some(e=>e.deleting()) && entries.some(e=>e.editing() && e.dirty()),
    valid:()=>entries.some(e=>e.deleting()) || entries.every(e=>!e.dirty() || e.valid()),
    prepare(){
      const deletions=entries.filter(e=>e.deleting());
      // In the order shown: a table inserted between others is saved there (at: the saved tables above it).
      const shown=Array.from(sheet.body.rows), order=(e:ReturnType<typeof create>)=>shown.indexOf(e.row);
      const chosen=(deletions.length?deletions:entries.filter(e=>e.dirty())).sort((a,b)=>order(a)-order(b));
      const batch=chosen.map(e=>{
        const prepared=e.prepare();
        if(prepared.edit.type==='saveTable'&&prepared.edit.create){
          const above=shown.slice(0,order(e));
          const at=entries.filter(other=>above.includes(other.row)&&(other.saved()||chosen.includes(other))).length;
          return {...prepared,edit:{...prepared.edit,at}};
        }
        return prepared;
      });
      return {edits:batch.map(b=>b.edit),saved(next:LabelPage){
        uses=indexUses(next.tableUses ?? []); batch.forEach(b=>b.saved(next)); entries.forEach(e=>e.updateCounts());
        if(deletions.length && entries.some(e=>e.dirty()))changed();
      },rejected(){batch.forEach(b=>b.rejected());}};
    }};
}


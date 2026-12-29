import { NODE_SOURCE_ADDRESS } from '../../core/frame/j1939';
import { sameDefault } from '../../core/dbc/attributeDefinitionEdit';
import { withAttribute } from '../../core/dbc/attributeEditing';
import type { DbcAttributeDefinition, DbcAttributes, DbcNode } from '../../core/dbc/database';
import type { CommonRowEdit, LabelMessage, LabelPage, NodeUse } from '../../extension/frame-editor/labelProtocol';
import { referenceCount } from './referenceCount';
import { growingCell } from '../shared/growingText';
import { t } from '../shared/i18n';
import { textCell } from './definitionRow';
import { deleteRowButton, focusTableInput, frameTable } from './frameTable';
import { appendOrStop, freeName } from './definitionTableInteraction';
import { attributeInput } from './propertyFields';
import { emptyNote } from './commonList';
import { el } from './valueLabelGrid';

/** The node attribute J1939 DBCs keep a node's source address in (Vector's J1939 template). */
export const SOURCE_ADDRESS = NODE_SOURCE_ADDRESS;
/** How the source address is defined when a DBC has no definition yet: a byte, 0xFE (no address) by default. */
function sourceAddressDefinition(page: LabelPage): DbcAttributeDefinition {
  const shared = page.attributeDefinitions.find(def => sameDefault(def, { name: SOURCE_ADDRESS, objectType: 'BU_' }))?.default;
  return { name: SOURCE_ADDRESS, objectType: 'BU_', valueType: 'HEX', minimum: 0, maximum: 255, default: shared ?? 254 };
}

export interface NodeTableActions {
  changed(): void;
  /** then: run once the page shows the change (it is drawn again). */
  changeIdentity(message: Extract<LabelMessage, { type: 'changeIdentity' }>, trigger: HTMLElement, then?: () => void): void;
  /** Opens a Frame that refers to a node. */
  openFrame(use: NodeUse): void;
}

/**
 * The nodes: name, the source address when the network is J1939, and comment. A saved node's name renames it
 * (with its references) once Enter is pressed or the cell is left; the trash button deletes it after the extension asks.
 */
export function nodeTable(page: LabelPage, j1939: boolean, actions: NodeTableActions) {
  const defined = page.attributeDefinitions.find(def => def.objectType === 'BU_' && def.name === SOURCE_ADDRESS);
  const address = defined ?? sourceAddressDefinition(page);
  /** The page as last saved: the source address may have been defined since it was drawn. */
  let latest = page;
  const labels = j1939 ? ['NAME', 'SA', 'COMMENT', 'FRAMES', ''] : ['NAME', 'COMMENT', 'FRAMES', ''];
  const sheet = frameTable(labels, j1939 ? [1, 3] : [2], {
    addLabel: t('+ Add node', '＋ ノードを追加'), append: () => add(),
    // A saved node is renamed only by typing its name, never by a paste.
    set: (_control, _text, row, column) => column === 0 && entries.find(entry => entry.row === row)?.saved() ? false : undefined,
    restore: input => input.dispatchEvent(new Event('input', { bubbles: true })),
    rows: row => {
      const entry = entries.find(item => item.row === row);
      return !entry ? {} : { insertAbove: { run: () => add(row, false) }, insertBelow: { run: () => add(row, true) }, duplicate: { run: () => add(row, true, entry) },
        extras: [entry.frames.action()] };
    },
    // A pasted row's name and source address, when taken by another node, become free ones as a duplicate's do.
    free: (row, column, text) => {
      const others = entries.filter(item => item.row !== row);
      if (column === 0) return freeName(text, name => page.nodes.some(node => node.name === name) || others.some(item => item.name.value.trim() === name));
      if (!j1939 || column !== 1 || !text.trim()) return text;
      const used = new Set(others.map(item => item.address()));
      if (!used.has(Number(text.trim()))) return text;
      let value = 0x31; while (used.has(value) && value < 0xFD) value++;
      return used.has(value) ? text : '0x' + value.toString(16).toUpperCase();
    },
  }, { remaining: labels.indexOf('COMMENT') });
  const records = sheet.viewport; records.classList.add('common-records');
  sheet.table.setAttribute('aria-label', t('Nodes', 'ノード'));
  sheet.table.classList.add('node-table');
  if (j1939) sheet.table.dataset.sourceAddress = '';
  emptyNote(sheet.table, sheet.body, labels.length, t('No nodes are defined.', 'ノードが定義されていません。'));
  interface Entry {
    readonly row: HTMLTableRowElement; readonly name: HTMLInputElement; readonly sa: HTMLInputElement | HTMLSelectElement; readonly comment: HTMLTextAreaElement;
    readonly frames: ReturnType<typeof referenceCount>;
    /** Shows the Frames that refer to the node as saved. */
    updateUses(): void;
    /** The node's attributes besides the source address, put on a duplicate. */
    copyAttributes(source: Entry): void;
    address(): unknown;
    attributes(): DbcAttributes | undefined;
    saved(): boolean; dirty(): boolean; blank(): boolean; edit(): CommonRowEdit; setsAddress(): boolean;
    prepare(): { edit: CommonRowEdit; saved(next: LabelPage): void };
    problem(): string | undefined;
  }
  const entries: Entry[] = [];

  function append(initial?: DbcNode): Entry {
    let before = initial;
    let attributes: DbcAttributes | undefined = before?.attributes;
    let revision = 0, savedRevision = 0;
    const name = textCell(t('Node name', 'ノード名'), before?.name ?? '');
    name.required = true; name.spellcheck = false;
    const sa = attributeInput(address, attributes?.[SOURCE_ADDRESS], next => { attributes = withAttribute(attributes, SOURCE_ADDRESS, next); }, true, true);
    sa.setAttribute('aria-label', t('Source address', 'ソースアドレス'));
    const comment = el('textarea'); comment.value = before?.comment ?? '';
    comment.setAttribute('aria-label', t('Comment', 'コメント'));
    const remove = deleteRowButton(t('Delete node', 'ノードを削除'), () => {
      if (before) actions.changeIdentity({ type: 'changeIdentity', target: { kind: 'node', name: before.name }, action: 'delete' }, remove);
      else { detach(entry); }
    });
    const frames = referenceCount(t('Used by Frames', '使用しているフレーム'), 'symbol-structure', records);
    const row = sheet.appendRow(name, ...(j1939 ? [sa] : []), growingCell(comment), frames.button, remove);
    const change = () => { revision++; actions.changed(); };
    row.addEventListener('input', change);
    // A saved node's name is renamed as a whole, with its references: typing it is no edit of the row.
    const stop = (event: Event) => { if (before) event.stopPropagation(); };
    name.addEventListener('input', stop); name.addEventListener('change', stop, true);
    // The name sent for a rename: leaving the cell as the page is drawn again must not send it twice.
    let sent: string | undefined;
    name.addEventListener('input', () => { sent = undefined; });
    /** step: after Enter, the row to enter once renamed, as Enter moves on in any cell. */
    const commitName = (step?: number) => {
      if (!before) return;
      const replacement = name.value.trim();
      if (!replacement || replacement === before.name) { name.value = before.name; return; }
      if (replacement === sent) return;
      sent = replacement;
      const index = entries.indexOf(entry);
      actions.changeIdentity({ type: 'changeIdentity', target: { kind: 'node', name: before.name }, action: 'rename', replacement }, name,
        step === undefined ? undefined : () => enterRow(index + step));
    };
    name.addEventListener('keydown', event => {
      if (event.isComposing || !before || event.ctrlKey || event.metaKey || event.altKey) return;
      // An unchanged name moves on and puts back nothing like any cell; a changed one is renamed first.
      if (event.key === 'Enter' && name.value.trim() !== before.name) { event.preventDefault(); event.stopPropagation(); commitName(event.shiftKey ? -1 : 1); }
      else if (event.key === 'Escape' && name.value !== before.name) { event.preventDefault(); event.stopPropagation(); name.value = before.name; name.select(); }
    });
    name.addEventListener('blur', () => commitName());
    const entry: Entry = {
      row, name, sa, comment, frames,
      updateUses: () => frames.set((latest.nodeUses ?? []).filter(use => before && use.node === before.name).map(use => ({ label: use.label, open: () => actions.openFrame(use) }))),
      copyAttributes(source) {
        const { [SOURCE_ADDRESS]: _address, ...others } = source.attributes() ?? {};
        attributes = Object.keys(others).length ? { ...attributes, ...others } : attributes;
      },
      attributes: () => attributes,
      address: () => attributes?.[SOURCE_ADDRESS],
      saved: () => !!before,
      dirty: () => revision !== savedRevision,
      blank: () => !before && !name.value && !comment.value && !attributes,
      /** The node's edit, and whether it sets a source address that has no definition yet. */
      edit(): CommonRowEdit {
        return { type: 'saveNode', before, value: { name: before?.name ?? name.value.trim(), comment: comment.value || undefined, attributes } };
      },
      setsAddress: () => attributes?.[SOURCE_ADDRESS] !== undefined,
      prepare() {
        const sent = revision, edit = entry.edit();
        return { edit, saved(next: LabelPage) {
          if (edit.type !== 'saveNode') return;
          before = next.nodes.find(node => node.name === edit.value.name);
          attributes = before?.attributes;
          savedRevision = sent;
        } };
      },
      problem(): string | undefined {
        if (before || entry.blank()) return undefined;
        const typed = name.value.trim();
        if (!typed) return t('Enter a node name.', 'ノード名を入力してください。');
        if (page.nodes.some(node => node.name === typed) || entries.some(other => other !== entry && other.name.value.trim() === typed))
          return t('This node already exists.', '同じ名前のノードがあります。');
        return undefined;
      },
    };
    row.addEventListener('focusout', event => {
      if (!row.contains(event.relatedTarget as Node | null)) queueMicrotask(() => {
        if (entry.blank() && !row.contains(document.activeElement)) detach(entry);
      });
    });
    entry.updateUses();
    entries.push(entry);
    return entry;
  }
  /** The name of the row at index on the page as drawn now; past the last row, the add button decides. */
  function enterRow(index: number): void {
    const table = document.querySelector<HTMLTableElement>('table.node-table');
    if (!table || index < 0) return;
    const row = table.tBodies[0]?.rows[index];
    const input = row?.cells[0]?.querySelector('input');
    if (input) { focusTableInput(input); return; }
    if (index === table.tBodies[0]?.rows.length) appendOrStop(table.querySelector<HTMLButtonElement>('tfoot button.add-row-button'));
  }
  function detach(entry: Entry): void {
    const index = entries.indexOf(entry);
    if (index < 0) return;
    entries.splice(index, 1); entry.row.remove(); sheet.fitColumns();
  }
  /**
   * A new node starts named ECU_<n> and, on J1939, with the first free source address from 0x31. It is added after the
   * last row, or inserted above or below a row; a duplicate copies the row's comment and attributes under a free name.
   */
  function add(at?: HTMLTableRowElement, below = false, source?: Entry): void {
    const entry = (at ? undefined : entries.find(item => item.blank())) ?? append();
    if (at) sheet.body.insertBefore(entry.row, below ? at.nextSibling : at);
    if (entry.blank()) {
      const names = new Set([...page.nodes.map(node => node.name), ...entries.map(item => item.name.value.trim())]);
      const base = source ? source.name.value.trim() + '_' : 'ECU_';
      let n = source ? 2 : 1; while (names.has(base + n)) n++;
      entry.name.value = base + n;
      if (source) { entry.comment.value = source.comment.value; entry.comment.dispatchEvent(new Event('input')); entry.copyAttributes(source); }
      entry.name.dispatchEvent(new Event('input', { bubbles: true }));
      if (j1939) {
        const used = new Set(entries.map(item => item.address()));
        let value = 0x31; while (used.has(value) && value < 0xFD) value++;
        if (!used.has(value)) {
          entry.sa.value = '0x' + value.toString(16).toUpperCase();
          entry.sa.dispatchEvent(new Event('input', { bubbles: true }));
        }
      }
    }
    focusTableInput(entry.name);
    entry.row.scrollIntoView({ block: 'nearest' });
  }

  page.nodes.forEach(node => append(node));
  const pending = () => entries.filter(entry => entry.dirty() && !entry.blank());
  return {
    records,
    problem: () => pending().map(entry => entry.problem()).find(Boolean),
    valid: () => pending().every(entry => entry.problem() === undefined) && !records.querySelector(':invalid'),
    /** A new node still being typed is saved once it is complete. */
    editing: () => entries.some(entry => entry.dirty() && entry.row.contains(document.activeElement) && entry.problem() !== undefined),
    prepare() {
      // In the order shown: a node inserted between others is saved there (at: the saved nodes above it).
      const shown = Array.from(sheet.body.rows);
      const order = (entry: Entry) => shown.indexOf(entry.row);
      const batch = pending().sort((a, b) => order(a) - order(b)).map(entry => ({ entry, ...entry.prepare() }));
      for (const item of batch) {
        if (item.edit.type !== 'saveNode' || item.edit.before) continue;
        const above = shown.slice(0, order(item.entry));
        const at = entries.filter(other => above.includes(other.row) && (other.saved() || batch.some(sent => sent.entry === other))).length;
        item.edit = { ...item.edit, at };
      }
      // The first source address entered defines the attribute, before the nodes that set it.
      const missing = !latest.attributeDefinitions.some(def => def.objectType === 'BU_' && def.name === SOURCE_ADDRESS);
      const definition: CommonRowEdit[] = missing && batch.some(item => item.entry.setsAddress())
        ? [{ type: 'saveDefinition', create: true, before: latest.attributeDefinitions.filter(def => sameDefault(def, address)), value: address }] : [];
      return { edits: [...definition, ...batch.map(item => item.edit)], saved(next: LabelPage) { latest = next; batch.forEach(item => item.saved(next)); entries.forEach(entry => entry.updateUses()); } };
    },
  };
}

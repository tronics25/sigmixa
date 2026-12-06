import { field } from '../shared/definitionField';
import { initialAttributeValue, parseAttributeValue, shownAttributeDefinitions, shownAttributes, withAttribute, withNodeAttributes } from '../../core/dbc/attributeEditing';
import { DBC_ATTRIBUTE_VALUE_TYPES, type DbcAttributeDefinition, type DbcAttributes, type DbcAttributeObjectType, type DbcAttributeValue, type DbcAttributeValueType, type DbcNodeAttributes, type DbcRelationObjectType } from '../../core/dbc/database';
import { parseValueLabelText } from '../../core/manual/valueLabelText';
import { parseValueLabelRaw } from '../../core/manual/manualDefinition';
import { NO_NODE } from '../../core/dbc/dbcText';
import type { PropertyCatalog } from '../../extension/frame-editor/frameDefinitionProtocol';
import { iconButton } from '../shared/iconButton';
import { t } from '../shared/i18n';
import { button, el } from './valueLabelGrid';

export function commentField(value: string | undefined, update: (text: string | undefined) => void): HTMLElement {
  const input = el('textarea'); input.rows = 2; input.value = value ?? '';
  input.oninput = () => update(input.value || undefined);
  return field(t('Comment', 'コメント'), input);
}

export function nodeField(caption: string, names: readonly string[], available: readonly string[], update: (names: string[]) => void): HTMLElement {
  const group = el('div'), chips = el('div');
  for (const name of names) {
    const remove = iconButton(button('', () => update(names.filter(item => item !== name))), 'close', t('Remove ' + name, name + ' を外す'));
    const chip = el('span', name); chip.className = 'property-chip'; chip.append(remove); chips.append(chip);
  }
  const list = el('datalist'); list.id = 'frame-node-choices';
  for (const name of available) if (!names.includes(name)) list.append(new Option(name));
  const entry = el('input'); entry.setAttribute('list', list.id);
  const add = () => { const name = entry.value.trim(); if (name && !names.includes(name)) update([...names, name]); };
  entry.onkeydown = event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); add(); } };
  const action = button(t('Add', '追加'), add);
  const row = el('div'); row.className = 'property-row';
  row.append(field(caption, entry), action); group.append(chips, row, list);
  return group;
}

/** HEX attributes are shown and typed as 0x…; parseAttributeValue reads both forms. */
export function attributeText(definition: DbcAttributeDefinition | undefined, value: DbcAttributeValue | undefined): string {
  if (value === undefined) return '';
  return definition?.valueType === 'HEX' && typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? '0x' + value.toString(16).toUpperCase() : String(value);
}

export function attributeInput(definition: DbcAttributeDefinition | undefined, value: DbcAttributeValue | undefined, update: (next: DbcAttributeValue | undefined) => void, optional = false, live = false): HTMLInputElement | HTMLSelectElement {
  const control = definition?.valueType === 'ENUM' ? el('select') : el('input');
  const fallback = attributeText(definition, definition?.default);
  if (control instanceof HTMLSelectElement) {
    if (optional) control.add(new Option(fallback ? t('Default: ', '既定値: ') + fallback : '—', ''));
    for (const name of new Set([...(definition?.values ?? []), ...(value === undefined ? [] : [String(value)])])) control.add(new Option(name));
  } else if (optional) control.placeholder = fallback;
  control.value = attributeText(definition, value);
  control.oninput = () => control.setCustomValidity('');
  const commit = () => {
    if (optional && !control.value) { control.setCustomValidity(''); update(undefined); return; }
    const result = definition ? parseAttributeValue(definition, control.value) : { value: typeof value === 'number' ? Number(control.value) : control.value };
    if ('error' in result || (typeof result.value === 'number' && !Number.isFinite(result.value))) {
      control.setCustomValidity(t('Check the attribute type and range.', '属性の型と範囲を確認してください。')); if (!live) control.reportValidity(); return;
    }
    control.setCustomValidity(''); update(result.value);
  };
  if (live) control.oninput = commit; else control.onchange = commit;
  return control;
}

let requested: { readonly type: DbcAttributeObjectType; readonly name: string; readonly value: string } | undefined;
/**
 * Runs render with a newly defined attribute pending: the attribute list of that object type built during it sets the
 * attribute to the value typed with its definition (or, if none fits, its initial value).
 */
export function withNewAttribute(type: DbcAttributeObjectType, name: string, value: string, render: () => void): void {
  requested = { type, name, value };
  try { render(); } finally { requested = undefined; }
}

/** What "Define new attribute…" asks for; ENUM choices are typed like value labels, 0:No, 1:Yes. */
export interface NewAttribute { readonly name: string; readonly valueType: DbcAttributeValueType; readonly values?: string[]; readonly value: string }
export interface AttributeFieldOptions {
  /** Adds "Define new attribute…" to the "Set attribute" list: the definition is typed in a row that opens there. */
  readonly define?: (attribute: NewAttribute) => void;
}

/** ENUM choices typed as 0:No, 1:Yes. The DBC index of a choice is its position, so the numbers must be 0, 1, 2 … */
export function parseChoices(text: string): string[] | undefined {
  const parsed = parseValueLabelText(text);
  if ('error' in parsed) return undefined;
  const entries = Object.entries(parsed.values).map(([raw, label]) => [parseValueLabelRaw(raw), label] as const);
  entries.sort((a, b) => (a[0] ?? 0n) < (b[0] ?? 0n) ? -1 : 1);
  return entries.length && entries.every(([raw], index) => raw === BigInt(index)) ? entries.map(([, label]) => label) : undefined;
}

/** One row for a new attribute: name, type and value (choices for ENUM). Enter or leaving it defines it; Esc cancels. */
function newAttributeRow(existing: readonly string[], done: (attribute?: NewAttribute) => void): HTMLElement {
  const row = el('div'); row.className = 'property-row new-attribute';
  const name = el('input'); name.placeholder = t('Name', '名前'); name.setAttribute('aria-label', t('New attribute name', '新しい属性の名前'));
  const type = el('select'); type.setAttribute('aria-label', t('Type', '型'));
  for (const item of DBC_ATTRIBUTE_VALUE_TYPES) type.add(new Option(item, item));
  const value = el('input'); value.setAttribute('aria-label', t('Value', '値'));
  const status = el('small'); status.setAttribute('role', 'status'); status.className = 'new-attribute-status';
  function check(): NewAttribute | undefined {
    const valueType = type.value as DbcAttributeValueType;
    value.placeholder = valueType === 'ENUM' ? '0:No, 1:Yes' : t('Value', '値');
    value.setAttribute('aria-label', valueType === 'ENUM' ? t('Choices', '選択肢') : t('Value', '値'));
    const nameError = !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name.value) ? (name.value ? t('Use letters, digits and _ (not starting with a digit).', '英数字と _ で入力してください（先頭は数字以外）。') : ' ')
      : existing.includes(name.value) ? t('This attribute is already defined.', 'この属性はすでに定義されています。') : '';
    const choices = valueType === 'ENUM' ? parseChoices(value.value) : undefined;
    const definition: DbcAttributeDefinition = { name: name.value, objectType: '', valueType, ...(choices ? { values: choices } : {}) };
    const valueError = valueType === 'ENUM' ? (choices ? '' : t('Enter the choices as 0:No, 1:Yes.', '選択肢を 0:No, 1:Yes の形で入力してください。'))
      : value.value && 'error' in parseAttributeValue(definition, value.value) ? t('Check the attribute type and range.', '属性の型と範囲を確認してください。') : '';
    // Marked, not made :invalid: an unfinished row is not an unsaved edit of the object.
    name.setAttribute('aria-invalid', String(!!nameError.trim())); value.setAttribute('aria-invalid', String(!!valueError && (!!value.value || valueType !== 'ENUM')));
    status.textContent = nameError.trim() || (value.value || valueType !== 'ENUM' ? valueError : '');
    if (nameError || valueError) return undefined;
    return { name: name.value, valueType, ...(choices ? { values: choices } : {}), value: valueType === 'ENUM' ? choices![0] : value.value };
  }
  let finished = false;
  function finish(attribute?: NewAttribute): void { if (finished) return; finished = true; done(attribute); }
  // The row's own typing is not an edit of the object until the attribute is defined.
  for (const event of ['input', 'change']) row.addEventListener(event, item => { item.stopPropagation(); check(); });
  row.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(); }
    else if (event.key === 'Enter') {
      event.preventDefault(); event.stopPropagation();
      const attribute = check();
      if (attribute) finish(attribute); else { value.setAttribute('aria-invalid', String(name.getAttribute('aria-invalid') !== 'true')); (name.getAttribute('aria-invalid') === 'true' || !name.value ? name : value).focus(); }
    }
  });
  row.addEventListener('focusout', event => {
    if (row.contains(event.relatedTarget as Node | null)) return;
    queueMicrotask(() => {
      if (row.contains(document.activeElement) || !row.isConnected) return;
      // Leaving a row with only a name typed still defines it; an empty row is dropped.
      if (!name.value) { finish(); return; }
      const attribute = check();
      if (attribute) finish(attribute);
    });
  });
  const fields = el('div'); fields.className = 'new-attribute-fields';
  fields.append(name, type, value);
  row.append(fields, status);
  check();
  queueMicrotask(() => name.focus());
  return row;
}

export function attributeFields(catalog: PropertyCatalog, type: DbcAttributeObjectType, values: DbcAttributes | undefined,
  update: (next: DbcAttributes | undefined) => void, editValue?: (next: DbcAttributes | undefined) => void, live = !!editValue,
  options: AttributeFieldOptions = {}): HTMLElement {
  const body = el('div'), definitions = shownAttributeDefinitions(catalog, type);
  const updateOne = (key: string, value?: string | number) => update(withAttribute(values, key, value));
  for (const [key, value] of shownAttributes(values, type)) {
    const def = definitions.find(item => item.name === key);
    const control = attributeInput(def, value, next => {
      values = withAttribute(values, key, next);
      (editValue ?? update)(values);
    }, false, live);
    const remove = iconButton(button('', () => updateOne(key)), 'close', t('Remove ' + key, key + ' を外す'));
    const row = el('div'); row.className = 'property-row'; row.dataset.attributeName = key;
    row.append(field(key, control), remove); body.append(row);
  }
  const add = el('select'); add.add(new Option(t('+ Set attribute…', '＋ 属性を設定…'), ''));
  add.dataset.addAttribute = '';
  for (const def of definitions) if (!Object.hasOwn(values ?? {}, def.name)) add.add(new Option(def.name));
  const define = '\u0000define';
  if (options.define) {
    if (add.length > 1) { const line = new Option('──────────', ''); line.disabled = true; add.add(line); }
    add.add(new Option(t('Define new attribute…', '新しい属性を定義…'), define));
  }
  add.disabled = add.length === 1; add.setAttribute('aria-label', t('Set attribute', '属性を設定'));
  // Choosing "Define new attribute…" changes nothing on the object yet.
  for (const type of ['input', 'change']) add.addEventListener(type, event => { if (add.value === define) event.stopPropagation(); });
  add.onchange = () => {
    if (add.value === define) {
      add.value = ''; add.hidden = true;
      const existing = (catalog.attributeDefinitions ?? []).filter(def => def.objectType === type).map(def => def.name);
      const row = newAttributeRow(existing, attribute => {
        row.remove(); add.hidden = false;
        if (attribute) options.define!(attribute); else add.focus();
      });
      add.before(row);
      return;
    }
    const def = definitions.find(item => item.name === add.value); if (def) updateOne(def.name, initialAttributeValue(def));
  };
  if (add.length > 1) body.append(add);
  if (!body.childElementCount) body.hidden = true;
  const pending = requested?.type === type ? definitions.find(item => item.name === requested!.name) : undefined;
  if (pending && !Object.hasOwn(values ?? {}, pending.name)) {
    const typed = requested!.value;
    requested = undefined;
    const parsed = typed ? parseAttributeValue(pending, typed) : undefined;
    // After the caller has placed the list: setting the value may render it again.
    queueMicrotask(() => updateOne(pending.name, parsed && 'value' in parsed ? parsed.value : initialAttributeValue(pending)));
  }
  return body;
}

export function relationAttributeFields(catalog: PropertyCatalog, type: DbcRelationObjectType, values: DbcNodeAttributes | undefined,
  relatedNodes: readonly string[], selection: { node?: string }, update: (next: DbcNodeAttributes | undefined) => void): HTMLElement {
  const body = el('div');
  const assigned = Object.keys(values ?? {});
  const candidates = [...relatedNodes, ...(catalog.nodes ?? []).map(node => node.name)];
  const nodes = [...new Set([...assigned, ...candidates.filter(name => name && name !== NO_NODE)])];
  if (!nodes.length || (!assigned.length && !shownAttributeDefinitions(catalog, type).length)) {
    body.hidden = true;
    return body;
  }
  const picker = el('select');
  picker.add(new Option(t('Select node…', 'ノードを選択…'), ''));
  for (const node of nodes) picker.add(new Option(node, node));
  picker.value = selection.node !== undefined && (selection.node === '' || nodes.includes(selection.node)) ? selection.node : assigned[0] ?? '';
  selection.node = picker.value;
  const controls = el('div');
  function showAttributes(): void {
    const node = picker.value;
    if (!node) { controls.replaceChildren(); return; }
    const set = (attributes: DbcAttributes | undefined) => {
      values = withNodeAttributes(values, node, attributes);
      update(values);
    };
    const current = values && Object.hasOwn(values, node) ? values[node] : undefined;
    controls.replaceChildren(attributeFields(catalog, type, current, attributes => {
      const focused = controls.contains(document.activeElement);
      const added = Object.keys(attributes ?? {}).find(name => !Object.hasOwn(current ?? {}, name));
      set(attributes);
      showAttributes();
      if (focused) {
        const target = added === undefined ? '[data-add-attribute]'
          : `[data-attribute-name="${CSS.escape(added)}"] :is(input,select)`;
        (controls.querySelector<HTMLElement>(target) ?? picker).focus();
      }
    }, set, false));
  }
  picker.onchange = () => { selection.node = picker.value; showAttributes(); };
  showAttributes();
  body.append(field(t('Node relation attributes', 'ノード関係属性'), picker), controls);
  return body;
}

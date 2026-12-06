import { field } from '../shared/definitionField';
import { initialAttributeValue, isManagedAttribute, parseAttributeValue, shownAttributeDefinitions, shownAttributes, withAttribute, withNodeAttributes } from '../../core/dbc/attributeEditing';
import type { DbcAttributeDefinition, DbcAttributes, DbcAttributeObjectType, DbcAttributeValue, DbcNodeAttributes, DbcRelationObjectType } from '../../core/dbc/database';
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

let requested: { readonly type: DbcAttributeObjectType; readonly name: string } | undefined;
/**
 * Runs render with a newly defined attribute pending: the attribute list of that object type built during it sets the
 * attribute to its initial value, as choosing it from "Set attribute" does.
 */
export function withNewAttribute(type: DbcAttributeObjectType, name: string, render: () => void): void {
  requested = { type, name };
  try { render(); } finally { requested = undefined; }
}

export interface AttributeFieldOptions {
  /** Adds "Define new attribute…" to the "Set attribute" list. */
  readonly define?: () => void;
  /** Shows every defined attribute, those not set with their default as a placeholder (the network's attributes). */
  readonly showUnset?: boolean;
  /** Attributes SigMixa reserves for its own fields on this object type, shown here anyway. */
  readonly include?: readonly string[];
}

export function attributeFields(catalog: PropertyCatalog, type: DbcAttributeObjectType, values: DbcAttributes | undefined,
  update: (next: DbcAttributes | undefined) => void, editValue?: (next: DbcAttributes | undefined) => void, live = !!editValue,
  options: AttributeFieldOptions = {}): HTMLElement {
  const include = options.include ?? [];
  const body = el('div'), definitions = [...shownAttributeDefinitions(catalog, type),
    ...(catalog.attributeDefinitions ?? []).filter(def => def.objectType === type && include.includes(def.name))];
  const updateOne = (key: string, value?: string | number) => update(withAttribute(values, key, value));
  const row = (key: string, control: HTMLElement, remove?: HTMLElement) => {
    const item = el('div'); item.className = 'property-row'; item.dataset.attributeName = key;
    item.append(field(key, control)); if (remove) item.append(remove); body.append(item);
  };
  const setValue = (key: string) => (next: DbcAttributeValue | undefined) => {
    values = withAttribute(values, key, next);
    (editValue ?? update)(values);
  };
  for (const [key, value] of [...shownAttributes(values, type), ...Object.entries(values ?? {}).filter(([key]) => include.includes(key) && isManagedAttribute(type, key))]) {
    const def = definitions.find(item => item.name === key);
    row(key, attributeInput(def, value, setValue(key), false, live),
      iconButton(button('', () => updateOne(key)), 'close', t('Remove ' + key, key + ' を外す')));
  }
  if (options.showUnset) for (const def of definitions) {
    if (!Object.hasOwn(values ?? {}, def.name)) row(def.name, attributeInput(def, undefined, setValue(def.name), true, live));
  }
  const add = el('select'); add.add(new Option(t('+ Set attribute…', '＋ 属性を設定…'), ''));
  add.dataset.addAttribute = '';
  for (const def of definitions) if (!Object.hasOwn(values ?? {}, def.name) && !options.showUnset) add.add(new Option(def.name));
  const define = '\u0000define';
  if (options.define) {
    if (add.length > 1) { const line = new Option('──────────', ''); line.disabled = true; add.add(line); }
    add.add(new Option(t('Define new attribute…', '新しい属性を定義…'), define));
  }
  add.disabled = add.length === 1; add.setAttribute('aria-label', t('Set attribute', '属性を設定'));
  add.onchange = () => {
    if (add.value === define) { add.value = ''; options.define!(); return; }
    const def = definitions.find(item => item.name === add.value); if (def) updateOne(def.name, initialAttributeValue(def));
  };
  if (add.length > 1) body.append(add);
  if (!body.childElementCount) body.hidden = true;
  const pending = requested?.type === type ? definitions.find(item => item.name === requested!.name) : undefined;
  if (pending && !Object.hasOwn(values ?? {}, pending.name)) {
    requested = undefined;
    // After the caller has placed the list: setting the value may render it again.
    queueMicrotask(() => updateOne(pending.name, initialAttributeValue(pending)));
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

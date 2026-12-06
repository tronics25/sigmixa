import { field } from '../shared/definitionField';
import { initialAttributeValue, parseAttributeValue, shownAttributeDefinitions, shownAttributes, withAttribute, withNodeAttributes } from '../../core/dbc/attributeEditing';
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

export function attributeInput(definition: DbcAttributeDefinition | undefined, value: DbcAttributeValue | undefined, update: (next: DbcAttributeValue | undefined) => void, optional = false, live = false): HTMLInputElement | HTMLSelectElement {
  const control = definition?.valueType === 'ENUM' ? el('select') : el('input');
  if (control instanceof HTMLSelectElement) {
    if (optional) control.add(new Option(t('Use default', '既定値を使用'), ''));
    for (const name of new Set([...(definition?.values ?? []), ...(value === undefined ? [] : [String(value)])])) control.add(new Option(name));
  }
  control.value = value === undefined ? '' : String(value);
  control.oninput = () => control.setCustomValidity('');
  const commit = () => {
    if (optional && !control.value) { update(undefined); return; }
    const result = definition ? parseAttributeValue(definition, control.value) : { value: typeof value === 'number' ? Number(control.value) : control.value };
    if ('error' in result || (typeof result.value === 'number' && !Number.isFinite(result.value))) {
      control.setCustomValidity(t('Check the attribute type and range.', '属性の型と範囲を確認してください。')); if (!live) control.reportValidity(); return;
    }
    control.setCustomValidity(''); update(result.value);
  };
  if (live) control.oninput = commit; else control.onchange = commit;
  return control;
}

export function attributeFields(catalog: PropertyCatalog, type: DbcAttributeObjectType, values: DbcAttributes | undefined,
  update: (next: DbcAttributes | undefined) => void, editValue?: (next: DbcAttributes | undefined) => void, live = !!editValue): HTMLElement {
  const body = el('div'), definitions = shownAttributeDefinitions(catalog, type);
  const updateOne = (key: string, value?: string | number) => update(withAttribute(values, key, value));
  for (const [key, value] of shownAttributes(values, type)) {
    const def = definitions.find(item => item.name === key);
    const control = attributeInput(def, value, next => {
      values = withAttribute(values,key,next);
      (editValue ?? update)(values);
    }, false, live);
    const remove = iconButton(button('', () => updateOne(key)), 'close', t('Remove ' + key, key + ' を外す'));
    const row = el('div'); row.className = 'property-row'; row.dataset.attributeName = key;
    row.append(field(key, control), remove); body.append(row);
  }
  const add = el('select'); add.add(new Option(t('+ Set attribute…', '＋ 属性を設定…'), ''));
  add.dataset.addAttribute = '';
  for (const def of definitions) if (!Object.hasOwn(values ?? {}, def.name)) add.add(new Option(def.name));
  add.disabled = add.length === 1; add.setAttribute('aria-label', t('Set attribute', '属性を設定'));
  add.onchange = () => { const def = definitions.find(item => item.name === add.value); if (def) updateOne(def.name, initialAttributeValue(def)); };
  if (add.length > 1) body.append(add);
  if (!body.childElementCount) body.hidden = true;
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

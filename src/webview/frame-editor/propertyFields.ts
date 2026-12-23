import { field } from '../shared/definitionField';
import { initialAttributeValue, parseAttributeValue, shownAttributeDefinitions, shownAttributes, withAttribute, withNodeAttributes } from '../../core/dbc/attributeEditing';
import { DBC_ATTRIBUTE_VALUE_TYPES, type DbcAttributeDefinition, type DbcAttributes, type DbcAttributeObjectType, type DbcAttributeValue, type DbcAttributeValueType, type DbcNodeAttributes, type DbcRelationObjectType } from '../../core/dbc/database';
import { parseValueLabelText } from '../../core/manual/valueLabelText';
import { parseValueLabelRaw } from '../../core/manual/manualDefinition';
import { NO_NODE } from '../../core/dbc/dbcText';
import type { PropertyCatalog } from '../../extension/frame-editor/frameDefinitionProtocol';
import { iconButton } from '../shared/iconButton';
import { addRowButton } from './frameTable';
import { t } from '../shared/i18n';
import { tagChip } from '../shared/frameTagChips';
import { parseTag, TAG_LENGTH_LIMIT, TAGS_PER_FRAME_LIMIT } from '../../core/frame/frameTags';
import { button, el } from './valueLabelGrid';
import { definitionPanel } from './definitionPanel';
import { definitionKey } from './attributeDefinitionFields';
import type { AttributeDefinitionEdit } from '../../core/dbc/attributeDefinitionEdit';

export function commentField(value: string | undefined, update: (text: string | undefined) => void): HTMLElement {
  const input = el('textarea'); input.rows = 2; input.value = value ?? '';
  input.oninput = () => update(input.value || undefined);
  return field(t('Comment', 'コメント'), input);
}

let listId = 0;
/** Names as chips (sending or receiving nodes, or the Frame's own tags), each with a ✕, and a text box that adds one. */
export function chipField(type: 'node' | 'tag', caption: string, names: readonly string[], available: () => readonly string[], update: (names: string[]) => void): HTMLElement {
  const group = el('div'); group.className = 'field'; const chips = el('div'); chips.className = 'frame-tags'; chips.hidden = !names.length;
  const entry = el('input'); entry.setAttribute('aria-label', caption); entry.dataset.chipEntry = caption;
  // The box keeps the keyboard, also when the panel is drawn again (keepChipEntries): several are added in a row.
  const change = (next: string[]) => { entry.focus({ preventScroll: true }); update(next); };
  for (const name of names) {
    const chip = tagChip(type, name);
    const remove = iconButton(button('', () => change(names.filter(item => item !== name))), 'close', t('Remove ' + name, name + ' を外す'));
    remove.classList.add('frame-tag-remove'); chip.append(remove); chips.append(chip);
  }
  const list = el('datalist'); list.id = 'chip-choices-' + ++listId; entry.setAttribute('list', list.id);
  const offer = () => list.replaceChildren(...available().filter(name => !names.includes(name)).map(name => new Option(name)));
  offer(); entry.onfocus = offer;
  const status = el('small'); status.setAttribute('role', 'status'); status.className = 'new-attribute-status'; status.hidden = true;
  const problem = (text?: string) => { status.textContent = text ?? ''; status.hidden = !text; if (text) entry.setAttribute('aria-invalid', 'true'); else entry.removeAttribute('aria-invalid'); };
  entry.oninput = () => problem();
  const add = () => {
    const typed = entry.value.trim(); if (!typed) return;
    if (type === 'tag' && typed.includes(',')) { problem(t('A tag cannot contain a comma.', 'タグにカンマは使えません。')); return; }
    const name = type === 'tag' ? parseTag(typed) : typed;
    if (!name) { problem(t('This cannot be used as a tag.', 'タグに使えない文字です。')); return; }
    entry.value = ''; if (!names.includes(name)) change([...names, name]);
  };
  // Enter while an IME converts only confirms the conversion.
  entry.onkeydown = event => { if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) { event.preventDefault(); add(); } };
  const action = button(t('Add', '追加'), add);
  if (type === 'tag') { entry.maxLength = TAG_LENGTH_LIMIT; entry.disabled = action.disabled = names.length >= TAGS_PER_FRAME_LIMIT; }
  const row = el('div'); row.className = 'property-row'; row.append(entry, action);
  group.append(el('span', caption), chips, row, status, list);
  return group;
}
/** Remembers what is typed in the chip fields and which has the keyboard; the result puts both back after a redraw. */
export function keepChipEntries(host: HTMLElement): () => void {
  const entries = () => Array.from(host.querySelectorAll<HTMLInputElement>('[data-chip-entry]'));
  const kept = entries().filter(entry => entry.value || entry === document.activeElement).map(entry => ({ name: entry.dataset.chipEntry, value: entry.value, focused: entry === document.activeElement }));
  return () => { for (const item of kept) { const entry = entries().find(next => next.dataset.chipEntry === item.name); if (entry) { entry.value = item.value; if (item.focused) entry.focus({ preventScroll: true }); } } };
}

/**
 * HEX attributes are shown and typed as 0x…, padded to the digits of their maximum (0x03 for a byte);
 * parseAttributeValue reads both forms.
 */
export function attributeText(definition: DbcAttributeDefinition | undefined, value: DbcAttributeValue | undefined): string {
  if (value === undefined) return '';
  if (definition?.valueType !== 'HEX' || typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return String(value);
  const maximum = definition.maximum;
  const digits = typeof maximum === 'number' && Number.isSafeInteger(maximum) && maximum > 0 ? maximum.toString(16).length : 0;
  return '0x' + value.toString(16).toUpperCase().padStart(digits, '0');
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

/** A new attribute typed in the "+ Add attribute" row; ENUM choices are typed like value labels, 0:No, 1:Yes. */
export interface NewAttribute { readonly name: string; readonly valueType: DbcAttributeValueType; readonly values?: string[]; readonly value: string }
export interface AttributeFieldOptions {
  /** Lets the row "+ Add attribute" opens define a name that is not defined yet. */
  readonly define?: (attribute: NewAttribute) => void;
  /** Lets an attribute's name open its definition below it, saved with this once it is complete and left. */
  readonly editDefinition?: (edit: AttributeDefinitionEdit) => void;
}
/** The definition open below its attribute, by definitionKey: it stays open while the properties are drawn again. */
let openDefinition: string | undefined;

/** The definition of an attribute set on the object, opened from its name: type, range, default and choices. */
function inlineDefinition(catalog: PropertyCatalog, def: DbcAttributeDefinition, save: (edit: AttributeDefinitionEdit) => void,
  close: () => void): HTMLElement {
  const box = el('div'); box.className = 'attribute-definition';
  const panel = definitionPanel(catalog.attributeDefinitions ?? [], def, def.objectType, { changed: () => {} }, true);
  box.append(panel.host);
  // Typing here edits the definition, not the object.
  for (const kind of ['input', 'change']) box.addEventListener(kind, event => event.stopPropagation());
  function commit(): boolean {
    if (!panel.edits().length) return true;
    // The field to correct is outlined with the reason; nothing is saved until it is.
    if (panel.problem() !== undefined || !panel.valid()) return false;
    const [edit] = panel.edits();
    panel.saved(panel.revision());
    save(edit as AttributeDefinitionEdit);
    return true;
  }
  box.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
    else if (event.key === 'Enter' && !(event.target instanceof HTMLTextAreaElement)) { event.preventDefault(); event.stopPropagation(); commit(); }
  });
  box.addEventListener('focusout', event => {
    if (box.contains(event.relatedTarget as Node | null)) return;
    queueMicrotask(() => { if (box.isConnected && !box.contains(document.activeElement)) commit(); });
  });
  return box;
}

/** ENUM choices typed as 0:No, 1:Yes. The DBC index of a choice is its position, so the numbers must be 0, 1, 2 … */
export function parseChoices(text: string): string[] | undefined {
  const parsed = parseValueLabelText(text);
  if ('error' in parsed) return undefined;
  const entries = Object.entries(parsed.values).map(([raw, label]) => [parseValueLabelRaw(raw), label] as const);
  entries.sort((a, b) => (a[0] ?? 0n) < (b[0] ?? 0n) ? -1 : 1);
  return entries.length && entries.every(([raw], index) => raw === BigInt(index)) ? entries.map(([, label]) => label) : undefined;
}

/** What the add row gives back: a defined attribute with its value, or a new one to define. */
type AddedAttribute = { readonly definition: DbcAttributeDefinition; readonly value: DbcAttributeValue } | { readonly define: NewAttribute };
/**
 * The row "+ Add attribute" opens: a name with the scope's unset definitions as suggestions, then its value.
 * A name not defined yet also asks for its type (and choices for ENUM). Enter or leaving the row adds it; Esc cancels.
 */
function addAttributeRow(catalog: PropertyCatalog, type: DbcAttributeObjectType, values: DbcAttributes | undefined, canDefine: boolean,
  done: (added?: AddedAttribute) => void): HTMLElement {
  const unset = shownAttributeDefinitions(catalog, type).filter(def => !Object.hasOwn(values ?? {}, def.name));
  const defined = (catalog.attributeDefinitions ?? []).filter(def => def.objectType === type);
  const row = el('div'); row.className = 'property-row new-attribute';
  const list = el('datalist'); list.id = 'attribute-choices-' + ++listId;
  for (const def of unset) list.append(new Option(def.name));
  const name = el('input'); name.setAttribute('list', list.id);
  name.placeholder = t('Attribute name', '属性名'); name.setAttribute('aria-label', t('Attribute name', '属性名'));
  const kind = el('select'); kind.setAttribute('aria-label', t('Type', '型'));
  for (const item of DBC_ATTRIBUTE_VALUE_TYPES) kind.add(new Option(item, item));
  const status = el('small'); status.setAttribute('role', 'status'); status.className = 'new-attribute-status';
  const fields = el('div'); fields.className = 'new-attribute-fields';
  let value: HTMLInputElement | HTMLSelectElement = el('input');
  let shownFor: DbcAttributeDefinition | null | undefined;
  /** The value control fits the chosen definition, or the type of a new one. */
  function layout(): void {
    const def = unset.find(item => item.name === name.value.trim()) ?? null;
    // The type is asked only for a name that is not defined for this scope yet.
    kind.hidden = !!def || !canDefine || defined.some(item => item.name === name.value.trim());
    if (def !== shownFor) {
      shownFor = def;
      const next = def ? attributeInput(def, undefined, () => {}, true) : el('input');
      // Checked when the row is confirmed, never as a browser validity bubble.
      next.oninput = null; next.onchange = null;
      // Only the value is swapped: moving the focused name would count as leaving the row.
      if (value.isConnected) value.replaceWith(next); else fields.append(name, kind, next);
      value = next;
    }
    if (!def) {
      if (value instanceof HTMLInputElement) value.placeholder = kind.value === 'ENUM' ? '0:No, 1:Yes' : t('Value', '値');
      value.setAttribute('aria-label', kind.value === 'ENUM' ? t('Choices', '選択肢') : t('Value', '値'));
    } else value.setAttribute('aria-label', t('Value', '値'));
  }
  function mark(target: HTMLElement | undefined, message: string): undefined {
    for (const item of [name, kind, value]) item.removeAttribute('aria-invalid');
    target?.setAttribute('aria-invalid', 'true');
    status.textContent = message;
    return undefined;
  }
  /** The attribute to add, or undefined with the cell to correct marked. */
  function check(): AddedAttribute | undefined {
    const typed = name.value.trim();
    if (!typed) return mark(name, t('Enter a name.', '名前を入力してください。'));
    const def = unset.find(item => item.name === typed);
    if (def) {
      if (!value.value) return mark(undefined, '') ?? { definition: def, value: initialAttributeValue(def) };
      const parsed = parseAttributeValue(def, value.value);
      return 'error' in parsed ? mark(value, t('The value does not fit the type or range.', '値が型または範囲に合いません。'))
        : mark(undefined, '') ?? { definition: def, value: parsed.value };
    }
    if (Object.hasOwn(values ?? {}, typed)) return mark(name, t('This attribute is already set.', 'この属性はすでに設定されています。'));
    if (defined.some(item => item.name === typed)) return mark(name, t('This attribute is set in a dedicated field.', 'この属性は専用の項目で設定します。'));
    if (!canDefine) return mark(name, t('This attribute is not defined.', 'この属性は定義されていません。'));
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(typed)) return mark(name, t('Use letters, digits and _ (not starting with a digit).', '英数字と _ で入力してください（先頭は数字以外）。'));
    const valueType = kind.value as DbcAttributeValueType;
    if (valueType === 'ENUM') {
      const choices = parseChoices(value.value);
      return choices ? mark(undefined, '') ?? { define: { name: typed, valueType, values: choices, value: choices[0] } }
        : mark(value, value.value ? t('Enter the choices as 0:No, 1:Yes.', '選択肢を 0:No, 1:Yes の形で入力してください。') : t('Enter the choices.', '選択肢を入力してください。'));
    }
    if (value.value && 'error' in parseAttributeValue({ name: typed, objectType: type, valueType }, value.value))
      return mark(value, t('The value does not fit the type.', '値が型に合いません。'));
    return mark(undefined, '') ?? { define: { name: typed, valueType, value: value.value } };
  }
  let finished = false, shown = false;
  function finish(added?: AddedAttribute): void { if (finished) return; finished = true; done(added); }
  // Typing here is not an edit of the object until the attribute is added; problems show once it is confirmed or left.
  for (const event of ['input', 'change']) row.addEventListener(event, item => { item.stopPropagation(); layout(); if (shown) check(); });
  row.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(); }
    else if (event.key === 'Enter') {
      event.preventDefault(); event.stopPropagation();
      shown = true;
      const added = check();
      if (added) finish(added); else row.querySelector<HTMLElement>('[aria-invalid=true]')?.focus();
    }
  });
  row.addEventListener('focusout', event => {
    if (row.contains(event.relatedTarget as Node | null)) return;
    queueMicrotask(() => {
      if (row.contains(document.activeElement) || !row.isConnected) return;
      // Leaving an empty row drops it; an incomplete one stays with its problem shown.
      if (!name.value.trim() && !value.value) { finish(); return; }
      shown = true;
      const added = check();
      if (added) finish(added);
    });
  });
  layout();
  row.append(fields, status, list);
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
    const save = options.editDefinition;
    if (!def || !save) { row.append(field(key, control), remove); body.append(row); continue; }
    // The name opens the definition: a button, so the box is no label and the value keeps the name as its own.
    const id = definitionKey(def), open = openDefinition === id;
    const toggle = button(key, () => {
      openDefinition = open ? undefined : id;
      const next = attributeFields(catalog, type, values, update, editValue, live, options);
      body.replaceWith(next);
      next.querySelector<HTMLElement>(`[data-definition-toggle="${CSS.escape(id)}"]`)?.focus();
    });
    toggle.className = 'attribute-caption'; toggle.dataset.definitionToggle = id;
    toggle.setAttribute('aria-expanded', String(open)); toggle.title = t('Edit the definition', '定義を編集');
    control.setAttribute('aria-label', key);
    const box = el('div'); box.className = 'field'; const caption = el('span'); caption.append(toggle); box.append(caption, control);
    row.append(box, remove); body.append(row);
    if (open) body.append(inlineDefinition(catalog, def, save, () => toggle.click()));
  }
  const add = addRowButton(t('+ Add attribute', '＋ 属性を追加'), () => {
    add.hidden = true;
    const row = addAttributeRow(catalog, type, values, !!options.define, added => {
      row.remove(); add.hidden = false;
      if (!added) add.focus();
      else if ('define' in added) options.define!(added.define);
      else updateOne(added.definition.name, added.value);
    });
    add.before(row);
  });
  add.dataset.addAttribute = '';
  if (options.define || definitions.some(def => !Object.hasOwn(values ?? {}, def.name))) body.append(add);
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

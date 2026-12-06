import { DEFINITION_PROBLEM_TEXT, definitionProblem, sameDefault, type AttributeDefinitionEdit, type DefinitionProblem } from '../../core/dbc/attributeDefinitionEdit';
import { isManagedAttribute, parseAttributeValue } from '../../core/dbc/attributeEditing';
import { DBC_ATTRIBUTE_OBJECT_TYPES, DBC_ATTRIBUTE_VALUE_TYPES, type DbcAttributeDefinition, type DbcAttributeObjectType, type DbcAttributeValueType } from '../../core/dbc/database';
import { t } from '../shared/i18n';
import { valueTableValues } from './valueTableValues';
import { parseValueLabelText } from '../../core/manual/valueLabelText';
import { parseValueLabelRaw } from '../../core/manual/manualDefinition';
import type { Labels } from '../../extension/frame-editor/labelProtocol';
import { choiceCell, numberCell, textCell, type DefinitionRow } from './definitionRow';
import { el } from './valueLabelGrid';
import { attributeInput } from './propertyFields';
import type { DbcAttributeValue } from '../../core/dbc/database';

/**
 * What the VALUE column shows: the network's own value, edited in place, or how many objects of the scope set the attribute.
 * Network values are saved with the page, not with the definition row.
 */
export interface AttributeValues {
  network(name: string): DbcAttributeValue | undefined;
  setNetwork(name: string, value: DbcAttributeValue | undefined, previousName?: string): void;
  count(key: string): number | undefined;
}

export const scopeNames: Record<DbcAttributeObjectType, string> = {
  '': t('Network', 'ネットワーク'), BU_: t('Node', 'ノード'), BO_: t('Frame', 'フレーム'), SG_: t('Signal', 'シグナル'),
  EV_: t('Environment variable', '環境変数'), BU_SG_REL_: t('Node / Signal', 'ノード／シグナル'),
  BU_BO_REL_: t('Node / Frame', 'ノード／フレーム'), BU_EV_REL_: t('Node / Environment variable', 'ノード／環境変数'),
};
export const definitionKey = (item: DbcAttributeDefinition) => JSON.stringify([item.objectType, item.name]);

/** ENUM choices as value labels: the DBC index of a choice is its position, so the RAW values must be 0, 1, 2 … */
function choiceLabels(choices: readonly string[]): Labels {
  return Object.fromEntries(choices.map((label, index) => [String(index), label]));
}
function labelChoices(labels: Labels): string[] | undefined {
  const entries = Object.entries(labels).map(([raw, label]) => [parseValueLabelRaw(raw), label] as const);
  entries.sort((a, b) => (a[0] ?? 0n) < (b[0] ?? 0n) ? -1 : 1);
  return entries.every(([raw], index) => raw === BigInt(index)) ? entries.map(([, label]) => label) : undefined;
}

export function attributeRow(definitions: readonly DbcAttributeDefinition[], original: DbcAttributeDefinition | undefined, changed: () => void, values?: AttributeValues): DefinitionRow {
  const name = textCell(t('Attribute name','属性名'), original?.name ?? '', !!original); name.required = true;
  const scope = choiceCell(t('Applies to','対象'), DBC_ATTRIBUTE_OBJECT_TYPES.map(key => [key,scopeNames[key]]), original?.objectType ?? '');
  scope.disabled = !!original;
  const type = choiceCell(t('Type','型'), DBC_ATTRIBUTE_VALUE_TYPES.map(key => [key,key]), original?.valueType ?? 'INT');
  const minimum = numberCell(t('Minimum','最小値'), original?.minimum), maximum = numberCell(t('Maximum','最大値'), original?.maximum);
  let choices = [...(original?.values ?? [])];
  const label = t('Default value','既定値');
  const defaultCell = el('div');
  // Shown like a value table: one line, and "0:Cyclic, 1:NotUsed" in a text box while edited.
  const choicesCell = el('div');
  const editor = valueTableValues(choiceLabels(choices), () => {
    const next = editor.valid() ? labelChoices(editor.values()) : undefined;
    choiceStatus.textContent = editor.valid() && !next ? t('Number the choices 0, 1, 2 … in order.', '選択肢は 0, 1, 2 … の順に番号を付けてください。') : '';
    editor.input.setAttribute('aria-invalid', String(!editor.valid() || !next));
    if (next) updateChoices(next);
  });
  editor.input.placeholder = '0:No, 1:Yes';
  editor.preview.setAttribute('aria-label', t('Edit choices', '選択肢を編集'));
  editor.input.setAttribute('aria-label', t('Choices', '選択肢'));
  const choiceStatus = el('div'); choiceStatus.setAttribute('role', 'status');
  const none = el('span', '—');
  choicesCell.append(editor.host, choiceStatus, none);
  let value: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  const valueCell = el('div'); valueCell.className = 'attribute-value';
  // The value belongs to the page's network attributes, so its edits do not make the definition row unsaved.
  valueCell.addEventListener('input', event => event.stopPropagation());
  valueCell.addEventListener('change', event => event.stopPropagation());
  /** The name the network value is kept under, so a new row's value follows its name while typed. */
  let valueName = original?.name ?? '';
  function refreshValue(): void {
    if (!values) return;
    if (valueCell.contains(document.activeElement)) return;
    const def = definition();
    if (def.objectType !== '' && isManagedAttribute(def.objectType, def.name)) {
      // Kept in a dedicated field of each object (a Frame's cycle time, for example), not among its attributes.
      valueCell.replaceChildren(el('span', t('Dedicated field', '専用の項目')));
      valueCell.title = t('Set in a dedicated field of each object.', '各対象の専用の項目で設定します。');
      return;
    }
    if (def.objectType !== '') {
      const count = original && original.objectType === def.objectType ? values.count(definitionKey(original)) ?? 0 : 0;
      valueCell.replaceChildren(el('span', count ? t(`${scopeNames[def.objectType]}: ${count}`, `${scopeNames[def.objectType]} ${count}件`) : '—'));
      valueCell.title = count ? t('Set in the properties of each object.', '各対象のプロパティで設定します。') : '';
      return;
    }
    valueCell.title = '';
    if (!def.name) { valueCell.replaceChildren(el('span', '—')); return; }
    if (valueName && valueName !== def.name && !original) { values.setNetwork(def.name, values.network(valueName), valueName); }
    valueName = def.name;
    const parsed = value.value === '' ? undefined : parseAttributeValue(def, value.value);
    const withDefault = parsed && 'value' in parsed ? { ...def, default: parsed.value } : def;
    const input = attributeInput(withDefault, values.network(def.name), next => values.setNetwork(def.name, next), true, true);
    input.setAttribute('aria-label', t('Network value', 'ネットワークの値'));
    valueCell.replaceChildren(input);
  }
  /** An empty default means the definition has none. */
  function configure(text: string): void {
    minimum.disabled = maximum.disabled = type.value === 'STRING' || type.value === 'ENUM';
    if (type.value === 'ENUM') {
      value = choiceCell(label, [['', ''], ...choices.map(item => [item,item] as const)], '');
      (value as HTMLSelectElement).selectedIndex = text === '' ? 0 : Math.max(0, choices.indexOf(text) + 1);
    }
    else if (type.value === 'STRING') { value = el('textarea'); value.rows = 1; value.value = text; }
    else value = textCell(label, text);
    value.setAttribute('aria-label', label);
    defaultCell.replaceChildren(value);
    const isEnum = type.value === 'ENUM';
    editor.host.hidden = !isEnum; none.hidden = isEnum;
    if (!isEnum) choiceStatus.textContent = '';
    refreshValue();
  }
  function updateChoices(next: string[]): void {
    const previous = value instanceof HTMLSelectElement ? value.selectedIndex - 1 : -1;
    const previousLabel = value.value;
    // A rename keeps the default on the same index; removing its last matching label clears it.
    let nextDefault = previousLabel;
    if (previous >= 0 && !next.includes(previousLabel)) nextDefault = next.length === choices.length ? next[previous] ?? '' : '';
    choices = next;
    configure(nextDefault); changed();
  }
  configure(String(original?.default ?? ''));
  function identityChanged(): void {
    // A saved definition is renamed as a whole (see the sheet's Rename), never by retyping its family's default here.
    if (original) return;
    const family = definitions.find(d => sameDefault(d, { name: name.value, objectType: scope.value as DbcAttributeObjectType }));
    configure(String(family?.default ?? ''));
  }
  name.oninput = identityChanged; scope.onchange = identityChanged;
  type.onchange = () => configure(value.value);
  defaultCell.addEventListener('input', refreshValue);
  defaultCell.addEventListener('change', refreshValue);
  minimum.addEventListener('input', refreshValue); maximum.addEventListener('input', refreshValue);
  function definition(): DbcAttributeDefinition {
    const valueType = type.value as DbcAttributeValueType;
    return { name: name.value, objectType: scope.value as DbcAttributeObjectType, valueType,
      ...(!minimum.disabled && minimum.value ? { minimum: minimum.valueAsNumber } : {}),
      ...(!maximum.disabled && maximum.value ? { maximum: maximum.valueAsNumber } : {}),
      ...(valueType === 'ENUM' ? { values: [...choices] } : {}) };
  }
  function acceptFamily(next: readonly DbcAttributeDefinition[], submittedDefault: DbcAttributeDefinition['default']): void {
    const current = row.edit().value;
    definitions = [...definitions.filter(d => !sameDefault(d, current)), ...next.filter(d => sameDefault(d, current))];
    original = definitions.find(d => definitionKey(d) === definitionKey(current));
    const stored = original?.default;
    if (current.default === submittedDefault && stored !== current.default) configure(String(stored ?? ''));
  }
  /** The cells each problem points at. */
  function problemCells(problem: DefinitionProblem): HTMLElement[] {
    switch (problem) {
      case 'name': case 'nameCharacters': return [name];
      case 'type': return [scope, type];
      case 'choices': return [editor.preview, editor.input];
      case 'range': case 'minimum': case 'number': case 'integer': return problem === 'minimum' || !maximum.value ? [minimum] : !minimum.value ? [maximum] : [minimum, maximum];
      case 'maximum': return [maximum];
      case 'order': return [minimum, maximum];
      case 'default': return [value];
    }
  }
  const row = { cells: [name, scope, type, minimum, maximum, defaultCell, values ? valueCell : '', choicesCell],
    detail() {},
    valid: () => type.value !== 'ENUM' || (editor.valid() && labelChoices(editor.values()) !== undefined),
    problem(mark: boolean) {
      const found = definitionProblem(row.edit().value);
      if (mark) {
        for (const cell of [name, scope, type, minimum, maximum, value, editor.preview, editor.input]) {
          if (!cell.dataset.problem) continue;
          delete cell.dataset.problem; cell.removeAttribute('aria-invalid'); cell.removeAttribute('title');
        }
      }
      if (!found) return undefined;
      const [en, ja] = DEFINITION_PROBLEM_TEXT[found];
      const text = t(en, ja);
      if (mark) for (const cell of problemCells(found)) { cell.dataset.problem = found; cell.setAttribute('aria-invalid', 'true'); cell.title = text; }
      return text;
    },
    pasteChoices(text: string) {
      if (type.value !== 'ENUM') return;
      const parsed = parseValueLabelText(text);
      const next = 'error' in parsed ? undefined : labelChoices(parsed.values);
      updateChoices(next ?? text.split(/\r?\n/));
      editor.replace(choiceLabels(choices));
    },
    saved(next, edit) {
      if (edit.type !== 'saveDefinition') return;
      acceptFamily(next.attributeDefinitions, edit.value.default);
      name.readOnly = true; scope.disabled = true;
    },
    sharedDefault(next, previous) {
      if (!original || previous.type !== 'saveDefinition' || !sameDefault(previous.value, row.edit().value)) return;
      acceptFamily(next.attributeDefinitions, original?.default);
    },
    edit(): AttributeDefinitionEdit {
      const def = definition();
      const parsed = parseAttributeValue(def, value.value);
      return { type: 'saveDefinition', create: !original, before: definitions.filter(item => sameDefault(item, def)),
        value: value.value !== '' ? { ...def, default: 'value' in parsed ? parsed.value : value.value } : def };
    } } satisfies DefinitionRow;
  return row;
}

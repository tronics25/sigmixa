import { sameDefault, type AttributeDefinitionEdit } from '../../core/dbc/attributeDefinitionEdit';
import { parseAttributeValue } from '../../core/dbc/attributeEditing';
import { DBC_ATTRIBUTE_OBJECT_TYPES, DBC_ATTRIBUTE_VALUE_TYPES, type DbcAttributeDefinition, type DbcAttributeObjectType, type DbcAttributeValueType } from '../../core/dbc/database';
import { t } from '../shared/i18n';
import { enumChoiceGrid } from './enumChoiceGrid';
import { choiceCell, numberCell, textCell, type DefinitionRow } from './definitionRow';
import { el } from './valueLabelGrid';

export const scopeNames: Record<DbcAttributeObjectType, string> = {
  '': t('Network', 'ネットワーク'), BU_: t('Node', 'ノード'), BO_: t('Frame', 'フレーム'), SG_: t('Signal', 'シグナル'),
  EV_: t('Environment variable', '環境変数'), BU_SG_REL_: t('Node / Signal', 'ノード／シグナル'),
  BU_BO_REL_: t('Node / Frame', 'ノード／フレーム'), BU_EV_REL_: t('Node / Environment variable', 'ノード／環境変数'),
};
export const definitionKey = (item: DbcAttributeDefinition) => JSON.stringify([item.objectType, item.name]);

export function attributeRow(definitions: readonly DbcAttributeDefinition[], original: DbcAttributeDefinition | undefined, changed: () => void): DefinitionRow {
  const name = textCell(t('Attribute name','属性名'), original?.name ?? '', !!original); name.required = true;
  const scope = choiceCell(t('Applies to','対象'), DBC_ATTRIBUTE_OBJECT_TYPES.map(key => [key,scopeNames[key]]), original?.objectType ?? '');
  scope.disabled = !!original;
  const type = choiceCell(t('Type','型'), DBC_ATTRIBUTE_VALUE_TYPES.map(key => [key,key]), original?.valueType ?? 'INT');
  const minimum = numberCell(t('Minimum','最小値'), original?.minimum), maximum = numberCell(t('Maximum','最大値'), original?.maximum);
  let choices = [...(original?.values ?? [])];
  const summary = el('span'); summary.className = 'common-enum';
  const label = t('Default value','既定値');
  const toggle = el('input'); toggle.type = 'checkbox'; toggle.checked = original?.default !== undefined;
  toggle.setAttribute('aria-label', label); toggle.title = label;
  const defaultCell = el('div'); defaultCell.className = 'property-row';
  let detail: HTMLElement | undefined;
  let value: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  function configure(text: string): void {
    minimum.disabled = maximum.disabled = type.value === 'STRING' || type.value === 'ENUM';
    if (type.value === 'ENUM') value = choiceCell(label, choices.map(item => [item,item]), text);
    else if (type.value === 'STRING') { value = el('textarea'); value.rows = 1; value.value = text; }
    else value = textCell(label, text);
    if (value instanceof HTMLSelectElement && !toggle.checked) value.selectedIndex = -1;
    value.setAttribute('aria-label', label);
    value.oninput = () => { toggle.checked = value instanceof HTMLSelectElement ? value.selectedIndex >= 0 : value.value !== ''; };
    defaultCell.replaceChildren(value, toggle);
  }
  function describe(): void {
    summary.dataset.copyValue = type.value === 'ENUM' ? choices.join('\n') : '';
    if (type.value !== 'ENUM') { summary.textContent = '—'; return; }
    const first = choices.slice(0,2).map((name,i) => {
      const compact = name.replace(/\s+/g, ' ');
      const chars = Array.from(compact);
      return i + ' ' + (chars.length <= 14 ? compact : chars.slice(0,13).join('') + '…');
    });
    if (choices.length > 2) first.push('+' + (choices.length - 2));
    summary.textContent = first.join(' · ') || '0';
  }
  function updateChoices(next: string[], removed?: number): void {
    const previous = value instanceof HTMLSelectElement ? value.selectedIndex : -1;
    const previousLabel = value.value;
    choices = next;
    // A rename keeps the default on the same index. Removing its last matching label clears it.
    let nextDefault = previousLabel;
    if (removed === previous && !next.includes(previousLabel)) toggle.checked = false;
    else if (previous >= 0 && removed === undefined) nextDefault = next[previous] ?? previousLabel;
    configure(nextDefault); describe(); changed();
  }
  function renderDetail(): void {
    describe();
    if (!detail) return;
    detail.hidden = type.value !== 'ENUM';
    detail.replaceChildren();
    if (!detail.hidden) detail.append(enumChoiceGrid(choices, updateChoices));
  }
  configure(String(original?.default ?? '')); describe();
  function identityChanged(): void {
    const family = definitions.find(d => sameDefault(d, { name: name.value, objectType: scope.value as DbcAttributeObjectType }));
    toggle.checked = family?.default !== undefined; configure(String(family?.default ?? ''));
  }
  name.oninput = identityChanged; scope.onchange = identityChanged;
  type.onchange = () => { configure(value.value); renderDetail(); };
  toggle.onchange = () => {
    if (value instanceof HTMLSelectElement) value.selectedIndex = toggle.checked ? Math.max(0, value.selectedIndex) : -1;
    else if (!toggle.checked) value.value = '';
  };
  function acceptFamily(next: readonly DbcAttributeDefinition[], submittedDefault: DbcAttributeDefinition['default']): void {
    const current = row.edit().value;
    definitions = [...definitions.filter(d => !sameDefault(d, current)), ...next.filter(d => sameDefault(d, current))];
    original = definitions.find(d => definitionKey(d) === definitionKey(current));
    const stored = original?.default;
    if (current.default === submittedDefault && stored !== current.default) {
      toggle.checked = stored !== undefined; configure(String(stored ?? ''));
    }
  }
  const row = { cells: [name, scope, type, minimum, maximum, defaultCell, summary],
    detail(host: HTMLElement) { detail = el('div'); detail.className = 'enum-options'; host.append(detail); renderDetail(); },
    pasteChoices(text: string) {
      if (type.value !== 'ENUM') return;
      updateChoices(text.split(/\r?\n/)); renderDetail();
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
      const valueType = type.value as DbcAttributeValueType;
      const def: DbcAttributeDefinition = { name: name.value, objectType: scope.value as DbcAttributeObjectType, valueType,
        ...(!minimum.disabled && minimum.value ? { minimum: minimum.valueAsNumber } : {}),
        ...(!maximum.disabled && maximum.value ? { maximum: maximum.valueAsNumber } : {}),
        ...(valueType === 'ENUM' ? { values: [...choices] } : {}) };
      const parsed = parseAttributeValue(def, value.value);
      return { type: 'saveDefinition', create: !original, before: definitions.filter(item => sameDefault(item, def)),
        value: toggle.checked ? { ...def, default: 'value' in parsed ? parsed.value : value.value } : def };
    } } satisfies DefinitionRow;
  return row;
}

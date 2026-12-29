import { parseAttributeValue } from '../../core/dbc/attributeEditing';
import type { DbcAttributeDefinition, DbcAttributeValue } from '../../core/dbc/database';
import { iconButton } from '../shared/iconButton';
import { t } from '../shared/i18n';
import { tagChip, type FrameTagType } from '../shared/frameTagChips';
import { button, el } from './valueLabelGrid';

/** A chip with a ✕ that takes it off. */
export function removableChip(type: FrameTagType, name: string, remove: () => void): HTMLElement {
  const chip = tagChip(type, name); const cross = iconButton(button('', remove), 'close', t('Remove ' + name, name + ' を外す'));
  cross.classList.add('frame-tag-remove'); chip.append(cross); return chip;
}
let listId = 0;
/** The names a text box offers while typing: as they are when it gets the focus, or when `offer` is called. */
export function chipChoices(entry: HTMLInputElement, names: () => readonly string[]): { readonly list: HTMLDataListElement; readonly offer: () => void } {
  const list = el('datalist'); list.id = 'chip-choices-' + ++listId; entry.setAttribute('list', list.id);
  const offer = () => list.replaceChildren(...names().map((name) => new Option(name)));
  offer(); entry.addEventListener('focus', offer); return { list, offer };
}
/** Enter, but not the one that only confirms an IME's conversion. */
export const entersText = (event: KeyboardEvent): boolean => event.key === 'Enter' && !event.isComposing && event.keyCode !== 229;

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

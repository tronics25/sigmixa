import type { DbcAttributeDefinition, DbcAttributeObjectType } from '../../core/dbc/database';
import { field, headerFields } from '../shared/definitionField';
import { t } from '../shared/i18n';
import { attributeRow, scopeNames } from './attributeDefinitionFields';
import type { CommonRowEdit } from '../../extension/frame-editor/labelProtocol';
import { el } from './valueLabelGrid';

export interface DefinitionPanelActions {
  /** An edit of the definition: it is saved once focus leaves the panel. */
  changed(): void;
  /** The name typed in place of a saved definition's name; without it the name is read-only. */
  rename?(target: DbcAttributeDefinition, replacement: string, input: HTMLInputElement): void;
}

/** A field whose control is not a single form control, so its caption is no label. */
function group(caption: string, control: HTMLElement): HTMLElement {
  const box = el('div'); box.className = 'field';
  box.append(el('span', caption), control);
  return box;
}

/**
 * The definition of one attribute column in the Properties panel: name (renamed in place), type, range, default and choices.
 * A new definition is typed here in its column's scope. Inline (in an object's attribute list) it has no heading.
 */
export function definitionPanel(definitions: readonly DbcAttributeDefinition[], original: DbcAttributeDefinition | undefined, scope: DbcAttributeObjectType,
  actions: DefinitionPanelActions, inline = false) {
  const host = el('div'); host.className = 'definition-form';
  let revision = 0, saved = 0;
  const row = attributeRow(definitions, original, () => {}, scope);
  const [name, , type, minimum, maximum, defaultCell, choicesCell] = row.cells as [HTMLInputElement, HTMLSelectElement, HTMLSelectElement,
    HTMLInputElement, HTMLInputElement, HTMLElement, HTMLElement];
  const title = el('h2', original ? original.name : t('New attribute', '新しい属性'));
  const subtitle = el('p', t(`${scopeNames[scope]} attribute`, `${scopeNames[scope]}の属性`)); subtitle.className = 'definition-scope';
  const range = headerFields(field(t('MIN', 'MIN'), minimum), field(t('MAX', 'MAX'), maximum));
  const choices = group(t('Choices', '選択肢'), choicesCell);
  const status = el('p'); status.className = 'definition-status'; status.setAttribute('role', 'status');
  function layout(): void {
    range.hidden = type.value === 'STRING' || type.value === 'ENUM';
    choices.hidden = type.value !== 'ENUM';
  }
  type.addEventListener('change', layout);
  layout();
  if (inline) host.classList.add('inline-definition'); else host.append(title, subtitle, field(t('Name', '名前'), name));
  host.append(field(t('Type', '型'), type), range,
    group(t('Default', '既定値'), defaultCell), choices, status);
  let shown = false;
  for (const kind of ['input', 'change']) host.addEventListener(kind, () => {
    revision++;
    if (shown) show(row.problem!(true));
    actions.changed();
  });
  function show(problem: string | undefined): void { status.textContent = problem ?? ''; }

  if (original && actions.rename) {
    const rename = actions.rename;
    // A saved definition is renamed as a whole, with its values everywhere: typing the name is no edit of the fields.
    const saved = original;
    name.readOnly = false;
    const stop = (event: Event) => event.stopPropagation();
    name.addEventListener('input', stop); name.addEventListener('change', stop);
    const commit = () => {
      const replacement = name.value.trim();
      if (!replacement || replacement === saved.name) { name.value = saved.name; return; }
      rename(saved, replacement, name);
    };
    name.addEventListener('keydown', event => {
      if (event.isComposing) return;
      if (event.key === 'Enter') { event.preventDefault(); commit(); }
      else if (event.key === 'Escape') { event.preventDefault(); name.value = saved.name; }
    });
    name.addEventListener('blur', commit);
  }

  return {
    host,
    focusName(): void { name.focus(); name.select(); },
    /** The edit to save, while the fields differ from what was saved. */
    edits(): CommonRowEdit[] { return revision !== saved ? [row.edit()] : []; },
    valid: () => row.valid!() && row.problem!(false) === undefined,
    /** Marks the field to correct and says why. */
    problem(): string | undefined { shown = true; const found = row.problem!(true); show(found); return found; },
    /** Focus in the panel: its edits wait until it is left. */
    editing: () => revision !== saved && host.contains(document.activeElement),
    saved(at: number): void { saved = at; },
    revision: () => revision,
    showError(message: string): void { status.textContent = message; },
  };
}
export type DefinitionPanel = ReturnType<typeof definitionPanel>;

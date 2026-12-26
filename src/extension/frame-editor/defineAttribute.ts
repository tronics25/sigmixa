import { applyAttributeDefinition, DEFINITION_PROBLEM_TEXT, sameDefault, type AttributeDefinitionEdit } from '../../core/dbc/attributeDefinitionEdit';
import type { DbcAttributeDefinition } from '../../core/dbc/database';
import { projectNetworks } from '../../core/project/networks';
import type { ProjectStore } from '../storage/projectStore';
import { t } from '../i18n';
import type { DefineAttributeRequest } from './labelProtocol';

/** Defines the attribute typed in the row "+ Add attribute" opens. The caller then sets its value where it was typed. */
export async function defineAttribute(store: ProjectStore, request: DefineAttributeRequest): Promise<void> {
  const { name, objectType, valueType, values } = request;
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(t('Use letters, digits and _ (not starting with a digit).', '英数字と _ で入力してください（先頭は数字以外）。'));
  await store.update(project => {
    const database = project.database ?? {};
    const before = (database.attributeDefinitions ?? []).filter(item => sameDefault(item, { name, objectType }));
    const value: DbcAttributeDefinition = { name, objectType, valueType, ...(valueType === 'ENUM' ? { values: [...(values ?? [])] } : {}) };
    // DBC keeps one default per name: a new definition takes the one its namesakes already share.
    const shared = before[0]?.default;
    const result = applyAttributeDefinition(database, [...project.frames, ...(project.analysisGroups ?? []).flatMap(group => group.frames)],
      { type: 'saveDefinition', create: true, before, value: shared === undefined ? value : { ...value, default: shared } }, projectNetworks(project));
    if ('error' in result) {
      if (result.error === 'definition' && 'problem' in result) { const [en, ja] = DEFINITION_PROBLEM_TEXT[result.problem]; throw new Error(t(en, ja)); }
      throw new Error(result.error === 'conflict' ? t('This attribute is already defined.', 'この属性はすでに定義されています。')
        : t(`“${name}” is defined elsewhere with a default that does not fit ${valueType}.`, `「${name}」は別の対象で定義済みで、その既定値が ${valueType} に合いません。`));
    }
    return { ...project, database: result.database };
  });
}

/** Saves a definition edited in an object's attribute list. Its name and scope stay; a refusal says why. */
export async function saveAttributeDefinition(store: ProjectStore, edit: AttributeDefinitionEdit): Promise<void> {
  if (edit.create) throw new Error(t('This attribute is not defined.', 'この属性は定義されていません。'));
  await store.update(project => {
    const result = applyAttributeDefinition(project.database ?? {}, [...project.frames, ...(project.analysisGroups ?? []).flatMap(group => group.frames)], edit, projectNetworks(project));
    if ('error' in result) {
      if (result.error === 'definition' && 'problem' in result) { const [en, ja] = DEFINITION_PROBLEM_TEXT[result.problem]; throw new Error(t(en, ja)); }
      throw new Error(result.error === 'assigned' ? t('An assigned value does not fit this definition.', '設定済みの属性値がこの定義に一致しません。')
        : result.error === 'default' ? t('This default must fit all object types sharing this attribute name.', 'この既定値は同名の属性を持つ各対象の型・範囲に合わせてください。')
        : t('This definition has changed. Open the properties again.', '定義が変更されました。プロパティを開き直してください。'));
    }
    return { ...project, database: result.database };
  });
}

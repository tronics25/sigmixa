import * as vscode from 'vscode';
import { applyAttributeDefinition, sameDefault } from '../../core/dbc/attributeDefinitionEdit';
import { DBC_ATTRIBUTE_VALUE_TYPES, type DbcAttributeDefinition, type DbcAttributeObjectType, type DbcAttributeValueType } from '../../core/dbc/database';
import type { ProjectStore } from '../storage/projectStore';
import { t } from '../i18n';

const scopes: Partial<Record<DbcAttributeObjectType, string>> = {
  '': t('network', 'ネットワーク'), BU_: t('node', 'ノード'), EV_: t('environment variable', '環境変数'), BO_: t('frame', 'フレーム'), SG_: t('Signal', 'シグナル'),
};

/**
 * Asks for a new attribute's name and type (and, for ENUM, its choices) in VS Code's input boxes, then defines it for
 * objectType. Returns its name, or undefined when cancelled. The caller sets the value where it was asked from.
 */
export async function defineAttribute(store: ProjectStore, objectType: DbcAttributeObjectType): Promise<string | undefined> {
  const scope = scopes[objectType] ?? objectType;
  const title = t(`New ${scope} attribute`, `新しい${scope}属性`);
  const existing = () => (store.current.database?.attributeDefinitions ?? []).filter(item => item.objectType === objectType);
  const name = await vscode.window.showInputBox({
    title: title + ' (1/2)', placeHolder: t('e.g. NmStationAddress', '例: NmStationAddress'),
    prompt: t('Enter a name (next, choose its type: INT / HEX / FLOAT / STRING / ENUM)', '名前を入力して Enter（次に型を選びます: INT / HEX / FLOAT / STRING / ENUM）'),
    validateInput: value => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)
      ? t('Use letters, digits and _ (not starting with a digit).', '英数字と _ で入力してください（先頭は数字以外）。')
      : existing().some(item => item.name === value) ? t('This attribute is already defined.', 'この属性はすでに定義されています。') : undefined,
  });
  if (!name) return undefined;
  const picked = await vscode.window.showQuickPick(DBC_ATTRIBUTE_VALUE_TYPES.map(label => ({ label })), { title: title + ' (2/2)', placeHolder: t('Type', '型') });
  if (!picked) return undefined;
  const valueType = picked.label as DbcAttributeValueType;
  let values: string[] | undefined;
  if (valueType === 'ENUM') {
    const text = await vscode.window.showInputBox({
      title: title + ' — ' + t('Choices', '選択肢'), placeHolder: t('e.g. No, Yes', '例: No, Yes'),
      prompt: t('Enter the choices in order, separated by commas.', '選択肢を順にカンマ区切りで入力してください。'),
      validateInput: value => split(value).length ? undefined : t('Enter at least one choice.', '選択肢を1つ以上入力してください。'),
    });
    if (text === undefined) return undefined;
    values = split(text);
  }
  await store.update(project => {
    const database = project.database ?? {};
    const before = (database.attributeDefinitions ?? []).filter(item => sameDefault(item, { name, objectType }));
    const value: DbcAttributeDefinition = { name, objectType, valueType, ...(values ? { values } : {}) };
    // DBC keeps one default per name: a new definition takes the one its namesakes already share.
    const shared = before[0]?.default;
    const result = applyAttributeDefinition(database, [...project.frames, ...(project.analysisGroups ?? []).flatMap(group => group.frames)],
      { type: 'saveDefinition', create: true, before, value: shared === undefined ? value : { ...value, default: shared } });
    if ('error' in result) {
      throw new Error(result.error === 'conflict' ? t('This attribute is already defined.', 'この属性はすでに定義されています。')
        : t(`“${name}” is defined elsewhere with a default that does not fit ${valueType}.`, `「${name}」は別の対象で定義済みで、その既定値が ${valueType} に合いません。`));
    }
    return { ...project, database: result.database };
  });
  return name;
}

function split(text: string): string[] {
  return text.split(',').map(item => item.trim()).filter(Boolean);
}

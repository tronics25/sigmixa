import type { ManualFrameDefinition } from '../manual/manualDefinition';
import { parseAttributeValue } from './attributeEditing';
import { DBC_ATTRIBUTE_OBJECT_TYPES, DBC_ATTRIBUTE_VALUE_TYPES, isRelationObjectType, type DbcAttributeDefinition, type DbcAttributes, type DbcAttributeValue, type DbcDatabase } from './database';

export interface AttributeDefinitionEdit {
  readonly type: 'saveDefinition';
  readonly create: boolean;
  readonly value: DbcAttributeDefinition;
  /** DBC defaults are keyed by name across object types, separately for relation attributes. */
  readonly before: readonly DbcAttributeDefinition[];
}

type AttributeIdentity = Pick<DbcAttributeDefinition, 'name' | 'objectType'>;
export function sameDefault(a: AttributeIdentity, b: AttributeIdentity): boolean {
  return a.name === b.name && isRelationObjectType(a.objectType) === isRelationObjectType(b.objectType);
}

function accepts(definition: DbcAttributeDefinition, value: DbcAttributeValue): boolean {
  const parsed = parseAttributeValue(definition, String(value));
  return 'value' in parsed && parsed.value === value;
}

/** Why a definition cannot be saved, so the editor can point at the cell to correct. */
export type DefinitionProblem = 'name' | 'nameCharacters' | 'type' | 'choices' | 'range' | 'minimum' | 'maximum' | 'number' | 'order' | 'integer' | 'default';
/** The message for each problem, in English and Japanese, for both the extension and the webview. */
export const DEFINITION_PROBLEM_TEXT: Readonly<Record<DefinitionProblem, readonly [string, string]>> = {
  name: ['Enter a name.', '名前を入力してください。'],
  nameCharacters: ['A name cannot contain ", \\ or line breaks.', '名前に " や \\ や改行は使えません。'],
  type: ['Choose a scope and type.', '対象と型を選んでください。'],
  choices: ['Enter the choices.', '選択肢を入力してください。'],
  range: ['This type has no MIN and MAX.', 'この型には MIN・MAX を指定できません。'],
  minimum: ['Enter MIN as well.', 'MIN も入力してください。'],
  maximum: ['Enter MAX as well.', 'MAX も入力してください。'],
  number: ['Enter a finite number.', '有限の数値を入力してください。'],
  order: ['MIN is greater than MAX.', 'MIN が MAX より大きいです。'],
  integer: ['Enter whole numbers for an INT or HEX range.', 'INT・HEX の範囲は整数で入力してください。'],
  default: ['The default does not fit the type or range.', '既定値が型または範囲に合いません。'],
};
export function definitionProblem(definition: DbcAttributeDefinition): DefinitionProblem | undefined {
  const { name, objectType, valueType, minimum, maximum, values } = definition;
  if (!name.trim()) return 'name';
  if (/["\r\n\\]/.test(name)) return 'nameCharacters';
  if (!DBC_ATTRIBUTE_OBJECT_TYPES.includes(objectType) || !DBC_ATTRIBUTE_VALUE_TYPES.includes(valueType)) return 'type';
  if (valueType === 'ENUM') {
    if (!values?.length || !values.every(value => typeof value === 'string')) return 'choices';
    if (minimum !== undefined || maximum !== undefined) return 'range';
  } else if (values !== undefined) return 'type';
  else if (minimum !== undefined || maximum !== undefined) {
    if (valueType === 'STRING') return 'range';
    if (minimum === undefined) return 'minimum';
    if (maximum === undefined) return 'maximum';
    if (!Number.isFinite(minimum) || !Number.isFinite(maximum)) return 'number';
    if (minimum > maximum) return 'order';
    if (valueType !== 'FLOAT' && !(Number.isSafeInteger(minimum) && Number.isSafeInteger(maximum))) return 'integer';
  }
  if (definition.default !== undefined && !accepts(definition, definition.default)) return 'default';
  return undefined;
}

function* assignedAttributes(database: DbcDatabase, frames: readonly ManualFrameDefinition[], networks: readonly Pick<DbcDatabase, 'attributes'>[], type: DbcAttributeDefinition['objectType']): Generator<DbcAttributes | undefined> {
  if (type === '') for (const network of networks) yield network.attributes;
  if (type === 'BU_') for (const node of database.nodes ?? []) yield node.attributes;
  for (const variable of database.environmentVariables ?? []) {
    if (type === 'EV_') yield variable.attributes;
    if (type === 'BU_EV_REL_') yield* Object.values(variable.nodeAttributes ?? {});
  }
  function* signals(items: ManualFrameDefinition['signals']) {
    for (const signal of items) {
      if (type === 'SG_') yield signal.attributes;
      if (type === 'BU_SG_REL_') yield* Object.values(signal.nodeAttributes ?? {});
    }
  }
  yield* signals(database.independentSignals ?? []);
  for (const frame of frames) {
    if (type === 'BO_') {
      yield frame.attributes;
      if (frame.expectedPeriodMs !== undefined) yield { GenMsgCycleTime: frame.expectedPeriodMs };
    }
    if (type === 'BU_BO_REL_') yield* Object.values(frame.nodeAttributes ?? {});
    yield* signals(frame.signals);
  }
}

export function applyAttributeDefinition(database: DbcDatabase, frames: readonly ManualFrameDefinition[], edit: AttributeDefinitionEdit, networks: readonly Pick<DbcDatabase, 'attributes'>[] = []):
  { database: DbcDatabase } | { error: 'conflict' | 'assigned' | 'default' } | { error: 'definition'; problem: DefinitionProblem } {
  const { value } = edit;
  const problem = definitionProblem(value);
  if (problem) return { error: 'definition', problem };
  const definitions = database.attributeDefinitions ?? [];
  const family = definitions.filter(item => sameDefault(item, value));
  const current = family.find(item => item.objectType === value.objectType);
  if ((edit.create ? current !== undefined : current === undefined) || JSON.stringify(family) !== JSON.stringify(edit.before)) return { error: 'conflict' };
  const defaultValue = value.default;
  if (defaultValue !== undefined && family.some(item => item !== current && !accepts(item, defaultValue))) return { error: 'default' };
  for (const attributes of assignedAttributes(database, frames, networks, value.objectType)) {
    if (attributes && Object.hasOwn(attributes, value.name) && !accepts(value, attributes[value.name])) return { error: 'assigned' };
  }
  const next = definitions.map(item => {
    if (item === current) return value;
    if (!sameDefault(item, value) || item.default === value.default) return item;
    const { default: _old, ...rest } = item;
    return value.default === undefined ? rest : { ...rest, default: value.default };
  });
  if (!current) next.push(value);
  return { database: { ...database, attributeDefinitions: next } };
}

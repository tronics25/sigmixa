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

function validDefinition(definition: DbcAttributeDefinition): boolean {
  const { name, objectType, valueType, minimum, maximum, values } = definition;
  if (!name.trim() || /["\r\n\\]/.test(name) || !DBC_ATTRIBUTE_OBJECT_TYPES.includes(objectType) || !DBC_ATTRIBUTE_VALUE_TYPES.includes(valueType)) return false;
  if (definition.default !== undefined && !accepts(definition, definition.default)) return false;
  if (valueType === 'ENUM') return !!values?.length && values.every(value => typeof value === 'string') && minimum === undefined && maximum === undefined;
  if (values !== undefined) return false;
  if (minimum === undefined && maximum === undefined) return true;
  if (valueType === 'STRING' || minimum === undefined || maximum === undefined || !Number.isFinite(minimum) || !Number.isFinite(maximum) || minimum > maximum) return false;
  return valueType === 'FLOAT' || (Number.isSafeInteger(minimum) && Number.isSafeInteger(maximum));
}

function* assignedAttributes(database: DbcDatabase, frames: readonly ManualFrameDefinition[], type: DbcAttributeDefinition['objectType']): Generator<DbcAttributes | undefined> {
  if (type === '') yield database.attributes;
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

export function applyAttributeDefinition(database: DbcDatabase, frames: readonly ManualFrameDefinition[], edit: AttributeDefinitionEdit):
  { database: DbcDatabase } | { error: 'conflict' | 'definition' | 'assigned' | 'default' } {
  const { value } = edit;
  if (!validDefinition(value)) return { error: 'definition' };
  const definitions = database.attributeDefinitions ?? [];
  const family = definitions.filter(item => sameDefault(item, value));
  const current = family.find(item => item.objectType === value.objectType);
  if ((edit.create ? current !== undefined : current === undefined) || JSON.stringify(family) !== JSON.stringify(edit.before)) return { error: 'conflict' };
  const defaultValue = value.default;
  if (defaultValue !== undefined && family.some(item => item !== current && !accepts(item, defaultValue))) return { error: 'default' };
  for (const attributes of assignedAttributes(database, frames, value.objectType)) {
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

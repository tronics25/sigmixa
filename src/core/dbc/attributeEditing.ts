import { FRAME_TAGS, J1939_DESTINATION, J1939_SOURCE, J1939_SOURCES, LONG_SYMBOL, ORIGINAL_NAME, SIGNAL_ACTIVE_WHEN } from './dbcText';
import type { DbcAttributeDefinition, DbcAttributeObjectType, DbcAttributes, DbcAttributeValue, DbcDatabase, DbcNodeAttributes, DbcRelationObjectType } from './database';

/** Fields consumed by the editor or name conversion are reserved only on their own object type. */
const fieldAttributes: Partial<Record<DbcAttributeObjectType, readonly string[]>> = {
  '': ['ProtocolType'], BO_: ['GenMsgCycleTime', 'GenMsgSendType', 'VFrameFormat', LONG_SYMBOL.frame, ORIGINAL_NAME, J1939_SOURCE, J1939_SOURCES, J1939_DESTINATION, FRAME_TAGS],
  BU_: [LONG_SYMBOL.node, ORIGINAL_NAME], SG_: [LONG_SYMBOL.signal, ORIGINAL_NAME, SIGNAL_ACTIVE_WHEN], EV_: [LONG_SYMBOL.environmentVariable, ORIGINAL_NAME],
};

export function shownAttributes(attributes: DbcAttributes | undefined, type: DbcAttributeObjectType): [string, DbcAttributeValue][] {
  return Object.entries(attributes ?? {}).filter(([name]) => !fieldAttributes[type]?.includes(name));
}

export function shownAttributeDefinitions(database: DbcDatabase | undefined, type: DbcAttributeObjectType): DbcAttributeDefinition[] {
  return (database?.attributeDefinitions ?? []).filter(definition => definition.objectType === type && !fieldAttributes[type]?.includes(definition.name));
}

export function isManagedAttribute(type: DbcAttributeObjectType, name: string): boolean {
  return fieldAttributes[type]?.includes(name) ?? false;
}

/** The value an attribute starts with when set: its default, else the least value its type allows. */
export function initialAttributeValue(definition: DbcAttributeDefinition): DbcAttributeValue {
  if (definition.default !== undefined) return definition.default;
  if (definition.valueType === 'ENUM') return definition.values?.[0] ?? '';
  if (definition.valueType === 'STRING') return '';
  return definition.minimum ?? 0;
}

/** A typed attribute value checked against its definition; `error` says why it is not allowed. */
export function parseAttributeValue(definition: DbcAttributeDefinition, text: string): { readonly value: DbcAttributeValue } | { readonly error: 'integer' | 'number' | 'range' | 'enum' } {
  if (definition.valueType === 'STRING') return { value: text };
  if (definition.valueType === 'ENUM') return definition.values?.includes(text) ? { value: text } : { error: 'enum' };
  const trimmed = text.trim(); const value = definition.valueType === 'HEX' && /^0x[0-9a-f]+$/i.test(trimmed) ? parseInt(trimmed.slice(2), 16) : Number(trimmed);
  if (!trimmed || !Number.isFinite(value)) return { error: 'number' };
  if (definition.valueType !== 'FLOAT' && !Number.isInteger(value)) return { error: 'integer' };
  // A definition whose range is 0..0 allows any value (as Vector tools read it).
  const ranged = definition.minimum !== undefined && definition.maximum !== undefined && !(definition.minimum === 0 && definition.maximum === 0);
  if (ranged && (value < definition.minimum! || value > definition.maximum!)) return { error: 'range' };
  return { value };
}

/** `attributes` with one set (or, with `value` undefined, removed); undefined when none are left. */
export function withAttribute(attributes: DbcAttributes | undefined, name: string, value: DbcAttributeValue | undefined): DbcAttributes | undefined {
  const next: Record<string, DbcAttributeValue> = Object.assign(Object.create(null), attributes);
  if (value === undefined) delete next[name]; else next[name] = value;
  return Object.keys(next).length ? next : undefined;
}

export function withNodeAttributes(values: DbcNodeAttributes | undefined, node: string, attributes: DbcAttributes | undefined): DbcNodeAttributes | undefined {
  if (attributes) return { ...values, [node]: attributes };
  const next = { ...values };
  delete next[node];
  return Object.keys(next).length ? next : undefined;
}

/** Check new values against the definition at save time, preserving imported values left as they were. */
export function validNodeAttributes(database: DbcDatabase | undefined, type: DbcRelationObjectType,
  before: DbcNodeAttributes | undefined, after: DbcNodeAttributes | undefined): boolean {
  if (!after || before === after) return true;
  const definitions = new Map(shownAttributeDefinitions(database, type).map(definition => [definition.name, definition]));
  for (const [node, attributes] of Object.entries(after)) {
    const previous = before && Object.hasOwn(before, node) ? before[node] : undefined;
    for (const [name, value] of Object.entries(attributes)) {
      const definition = definitions.get(name);
      if (!definition || value === previous?.[name]) continue;
      const parsed = parseAttributeValue(definition, String(value));
      if ('error' in parsed || parsed.value !== value) return false;
    }
  }
  return true;
}

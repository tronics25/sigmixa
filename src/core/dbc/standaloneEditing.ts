import { parseValueLabelRaw } from '../manual/manualDefinition';
import { parseAttributeValue, validNodeAttributes } from './attributeEditing';
import type { DbcDatabase, DbcEnvironmentVariable } from './database';
import { NO_NODE } from './dbcText';

export type StandaloneEdit = { type: 'saveEnvironment'; before?: DbcEnvironmentVariable; value: DbcEnvironmentVariable };

export function applyStandaloneEdit(db: DbcDatabase, edit: StandaloneEdit): { database: DbcDatabase } | { error: 'conflict' | 'name' | 'variable' | 'attribute' | 'nodeName' } {
  const value = edit.value; const items = db.environmentVariables;
  const current = items?.find(item => item.name === (edit.before?.name ?? value.name));
  if (JSON.stringify(current) !== JSON.stringify(edit.before)) return { error: 'conflict' };
  if (!value.name.trim() || value.name.trim() !== value.name || /[\r\n]/.test(value.name) || items?.some(item => item !== current && item.name === value.name)) return { error: 'name' };
  for (const [key, entry] of Object.entries(value.attributes ?? {})) {
    const def = db.attributeDefinitions?.find(item => item.objectType === 'EV_' && item.name === key);
    if (!def || current?.attributes?.[key] === entry) continue;
    const parsed = parseAttributeValue(def, String(entry));
    if ('error' in parsed || parsed.value !== entry) return { error: 'attribute' };
  }
  if (!validNodeAttributes(db, 'BU_EV_REL_', current?.nodeAttributes, value.nodeAttributes)) {
    return { error: 'attribute' };
  }
  const names = value.accessNodes;
  if (names.some(name => !name.trim() || name !== name.trim() || name === NO_NODE || /[\r\n]/.test(name))) return { error: 'nodeName' };
  const known = new Set(db.nodes?.map(node => node.name));
  const added = [...new Set(names)].filter(name => !known.has(name));
  const database = added.length ? { ...db, nodes: [...db.nodes ?? [], ...added.map(name => ({ name }))] } : db;
  const raw = Object.keys(value.valueLabels ?? {}).map(parseValueLabelRaw);
  if (![0, 1, 2].includes(value.type) || ![value.minimum, value.maximum, value.initialValue].every(Number.isFinite) || value.minimum > value.maximum ||
      !Number.isSafeInteger(value.id) || value.id < 0 || !/^[A-Za-z_][A-Za-z_0-9]*$/.test(value.accessType) ||
      (value.dataSize !== undefined && (!Number.isSafeInteger(value.dataSize) || value.dataSize < 0)) ||
      raw.includes(undefined) || new Set(raw).size !== raw.length) return { error: 'variable' };
  const list = items ?? [];
  return { database: { ...database, environmentVariables: current ? list.map(item => item === current ? value : item) : [...list, value] } };
}

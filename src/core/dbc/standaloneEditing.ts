import { parseValueLabelRaw, validateSignalFields, type ManualSignalDefinition } from '../manual/manualDefinition';
import { parseAttributeValue, validNodeAttributes } from './attributeEditing';
import type { DbcDatabase, DbcEnvironmentVariable } from './database';
import { NO_NODE } from './dbcText';

export type StandaloneEdit =
  | { type: 'saveEnvironment'; before?: DbcEnvironmentVariable; value: DbcEnvironmentVariable }
  | { type: 'saveIndependent'; before?: ManualSignalDefinition; value: ManualSignalDefinition };

export function applyStandaloneEdit(db: DbcDatabase, edit: StandaloneEdit): { database: DbcDatabase } | { error: 'conflict' | 'name' | 'variable' | 'signal' | 'attribute' | 'nodeName' } {
  const value = edit.value;
  const current = edit.type === 'saveEnvironment'
    ? db.environmentVariables?.find(item => item.name === (edit.before?.name ?? edit.value.name))
    : db.independentSignals?.find(item => item.id === edit.value.id);
  if (JSON.stringify(current) !== JSON.stringify(edit.before)) return { error: 'conflict' };
  const items = edit.type === 'saveEnvironment' ? db.environmentVariables : db.independentSignals;
  if (!value.name.trim() || value.name.trim() !== value.name || /[\r\n]/.test(value.name) || items?.some(item => item !== current && item.name === value.name)) return { error: 'name' };
  const object = edit.type === 'saveEnvironment' ? 'EV_' : 'SG_';
  for (const [key, entry] of Object.entries(value.attributes ?? {})) {
    const def = db.attributeDefinitions?.find(item => item.objectType === object && item.name === key);
    if (!def || current?.attributes?.[key] === entry) continue;
    const parsed = parseAttributeValue(def, String(entry));
    if ('error' in parsed || parsed.value !== entry) return { error: 'attribute' };
  }
  if (!validNodeAttributes(db, edit.type === 'saveEnvironment' ? 'BU_EV_REL_' : 'BU_SG_REL_', current?.nodeAttributes, value.nodeAttributes)) {
    return { error: 'attribute' };
  }
  const names = edit.type === 'saveEnvironment' ? edit.value.accessNodes : edit.value.receivers ?? [];
  if (names.some(name => !name.trim() || name !== name.trim() || name === NO_NODE || /[\r\n]/.test(name))) return { error: 'nodeName' };
  const known = new Set(db.nodes?.map(node => node.name));
  const added = [...new Set(names)].filter(name => !known.has(name));
  const database = added.length ? { ...db, nodes: [...db.nodes ?? [], ...added.map(name => ({ name }))] } : db;
  if (edit.type === 'saveEnvironment') {
    const v = edit.value;
    const raw = Object.keys(v.valueLabels ?? {}).map(parseValueLabelRaw);
    if (![0, 1, 2].includes(v.type) || ![v.minimum, v.maximum, v.initialValue].every(Number.isFinite) || v.minimum > v.maximum ||
        !Number.isSafeInteger(v.id) || v.id < 0 || !/^[A-Za-z_][A-Za-z_0-9]*$/.test(v.accessType) ||
        (v.dataSize !== undefined && (!Number.isSafeInteger(v.dataSize) || v.dataSize < 0)) ||
        raw.includes(undefined) || new Set(raw).size !== raw.length) return { error: 'variable' };
    const list = db.environmentVariables ?? [];
    return { database: { ...database, environmentVariables: current ? list.map(item => item === current ? v : item) : [...list, v] } };
  }
  let sig = edit.value;
  if (sig.labelSource) {
    const table = db.valueTables?.find(item => item.name === sig.labelSource!.table);
    if (!table || JSON.stringify(table.values) !== JSON.stringify(sig.valueLabels)) return { error: 'conflict' };
    sig = { ...sig, valueLabels: table.values };
  }
  let invalid = false;
  validateSignalFields(sig, () => { invalid = true; });
  if (invalid || !sig.id.trim() || !Number.isSafeInteger(sig.byteOffset * 8 + sig.bitOffset) || !['little', 'big'].includes(sig.byteOrder) ||
      !['unsigned', 'signed', 'float'].includes(sig.signedness)) return { error: 'signal' };
  const list = db.independentSignals ?? [];
  return { database: { ...database, independentSignals: current ? list.map(item => item === current ? sig : item) : [...list, sig] } };
}

/** Independent Signals may occupy the same bits. Their identifiers and names must remain unique in the DBC container. */
export function applyIndependentList(db: DbcDatabase, before: readonly ManualSignalDefinition[], values: readonly ManualSignalDefinition[]): ReturnType<typeof applyStandaloneEdit> {
  const previous = db.independentSignals ?? [];
  if (JSON.stringify(previous) !== JSON.stringify(before)) return { error: 'conflict' };
  if (new Set(values.map(signal => signal.id)).size !== values.length || new Set(values.map(signal => signal.name)).size !== values.length) return { error: 'name' };
  const originals = new Map(previous.map(signal => [signal.id, signal]));
  let database = db;
  for (const value of values) {
    const original = originals.get(value.id);
    if (JSON.stringify(value) === JSON.stringify(original)) continue;
    const edited = applyStandaloneEdit({ ...database, independentSignals: original ? [original] : [] }, { type: 'saveIndependent', before: original, value });
    if ('error' in edited) return edited;
    database = edited.database;
  }
  return { database: { ...database, independentSignals: values } };
}

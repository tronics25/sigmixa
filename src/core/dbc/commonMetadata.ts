import { parseAttributeValue } from './attributeEditing';
import { compactDbcDatabase, DBC_SOURCE_ENCODINGS, type DbcAttributes, type DbcDatabase, type DbcNode } from './database';
import { NO_NODE } from './dbcText';

/** The network as Common Definitions edits it; sourceEncoding is also the encoding a DBC is exported in. */
export type NetworkFields = Pick<DbcDatabase, 'version' | 'comment' | 'attributes' | 'sourceEncoding'>;
export type CommonMetadataEdit =
  | { readonly type: 'saveNetwork'; readonly before: NetworkFields; readonly value: NetworkFields }
  | { readonly type: 'saveNode'; readonly before?: DbcNode; readonly value: DbcNode };

export function networkFields(database: DbcDatabase = {}): NetworkFields {
  return { version: database.version, comment: database.comment, attributes: database.attributes, sourceEncoding: database.sourceEncoding };
}

export function applyCommonMetadata(database: DbcDatabase = {}, edit: CommonMetadataEdit):
  { database?: DbcDatabase } | { error: 'conflict' | 'nodeName' | 'attribute' | 'version' } {
  const node = edit.type === 'saveNode' ? database.nodes?.find(item => item.name === edit.value.name) : undefined;
  const current = edit.type === 'saveNetwork' ? networkFields(database) : node;
  if (JSON.stringify(current) !== JSON.stringify(edit.before)) return { error: 'conflict' };
  const attributes: DbcAttributes = edit.value.attributes ?? {};
  for (const [key, value] of Object.entries(attributes)) {
    if (value === current?.attributes?.[key]) continue;
    const def = database.attributeDefinitions?.find(item => item.name === key && item.objectType === (edit.type === 'saveNode' ? 'BU_' : ''));
    if (def) {
      const parsed = parseAttributeValue(def, String(value));
      if ('error' in parsed || parsed.value !== value) return { error: 'attribute' };
    }
  }
  if (edit.type === 'saveNetwork') {
    const { version, comment, sourceEncoding } = edit.value;
    if (version && /[\r\n]/.test(version)) return { error: 'version' };
    if (sourceEncoding !== undefined && !DBC_SOURCE_ENCODINGS.includes(sourceEncoding)) return { error: 'attribute' };
    return { database: compactDbcDatabase({ ...database, version, comment, attributes, sourceEncoding }) };
  }
  const { name, comment } = edit.value;
  if (!node && (!name.trim() || name.trim() !== name || /[\r\n]/.test(name) || name === NO_NODE)) return { error: 'nodeName' };
  const next: DbcNode = { name, comment, attributes: edit.value.attributes };
  const nodes = database.nodes ?? [];
  return { database: { ...database, nodes: node ? nodes.map(item => item === node ? next : item) : [...nodes, next] } };
}

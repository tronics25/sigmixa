import { parseAttributeValue } from './attributeEditing';
import type { SharedDatabase } from '../project/networks';
import type { DbcAttributes, DbcNode } from './database';
import { NO_NODE } from './dbcText';

export type CommonMetadataEdit =
  /** at: where a new node was inserted among the nodes, when not after the last one. */
  | { readonly type: 'saveNode'; readonly before?: DbcNode; readonly value: DbcNode; readonly at?: number };

export function applyCommonMetadata(database: SharedDatabase = {}, edit: CommonMetadataEdit): { database: SharedDatabase } | { error: 'conflict' | 'nodeName' | 'attribute' } {
  const node = database.nodes?.find(item => item.name === edit.value.name);
  if (JSON.stringify(node) !== JSON.stringify(edit.before)) return { error: 'conflict' };
  const attributes: DbcAttributes = edit.value.attributes ?? {};
  for (const [key, value] of Object.entries(attributes)) {
    if (value === node?.attributes?.[key]) continue;
    const def = database.attributeDefinitions?.find(item => item.name === key && item.objectType === 'BU_');
    if (def) {
      const parsed = parseAttributeValue(def, String(value));
      if ('error' in parsed || parsed.value !== value) return { error: 'attribute' };
    }
  }
  const { name, comment } = edit.value;
  if (!node && (!name.trim() || name.trim() !== name || /[\r\n]/.test(name) || name === NO_NODE)) return { error: 'nodeName' };
  const next: DbcNode = { name, comment, attributes: edit.value.attributes };
  const nodes = database.nodes ?? [];
  return { database: { ...database, nodes: node ? nodes.map(item => item === node ? next : item) : insertAt(nodes, next, edit.at) } };
}
/** A new row goes where it was inserted in its table (at), or else after the last one. */
export function insertAt<T>(items: readonly T[], item: T, at?: number): T[] {
  const index = at === undefined ? items.length : Math.max(0, Math.min(items.length, Math.trunc(at)));
  return [...items.slice(0, index), item, ...items.slice(index)];
}

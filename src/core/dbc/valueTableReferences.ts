import type { DbcValueTable } from './database';
import type { ManualFrameDefinition, ManualSignalDefinition } from '../manual/manualDefinition';

/** Imported table names are export hints. Only labelSource links a Signal's values. */
export function renameSignalTable(signal: ManualSignalDefinition, from: string, to: string): ManualSignalDefinition {
  const linked = signal.labelSource?.table === from;
  if (!linked && signal.valueTableName !== from) return signal;
  return { ...signal, ...(linked && {labelSource:{...signal.labelSource!,table:to}}),
    ...(signal.valueTableName === from && {valueTableName:to}) };
}

/** A frame save may already be in flight when its shared value table is renamed. */
export function reconcileFrameTableReferences(candidate: ManualFrameDefinition, saved: ManualFrameDefinition,
  tables: readonly DbcValueTable[]): ManualFrameDefinition {
  const names = new Set(tables.map(table => table.name));
  if (candidate.signals.every(signal => !signal.labelSource || names.has(signal.labelSource.table))) return candidate;
  const savedById = new Map(saved.signals.map(signal => [signal.id, signal]));
  const signals = candidate.signals.map(signal => {
    const from = signal.labelSource?.table;
    const to = savedById.get(signal.id)?.labelSource?.table;
    return from && !names.has(from) && to && names.has(to) ? renameSignalTable(signal, from, to) : signal;
  });
  return { ...candidate, signals };
}

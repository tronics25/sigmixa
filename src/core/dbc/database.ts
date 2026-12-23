import { createDiagnostic, type Diagnostic } from '../diagnostics/diagnostic';
import type { DbcAttributes, DbcAttributeValue, DbcNodeAttributes, ManualFrameDefinition, ManualSignalDefinition } from '../manual/manualDefinition';
import { limitTags, withTags } from '../frame/frameTags';
import { dbcDiagnostic, tagsLimitMessage } from './dbcText';

export type { DbcAttributes, DbcAttributeValue, DbcNodeAttributes } from '../manual/manualDefinition';

/** The objects a DBC attribute can be defined for: '' is the network (the DBC file as a whole). */
export type DbcAttributeObjectType = '' | 'BU_' | 'BO_' | 'SG_' | 'EV_' | DbcRelationObjectType;
export type DbcRelationObjectType = 'BU_SG_REL_' | 'BU_BO_REL_' | 'BU_EV_REL_';
export type DbcAttributeValueType = 'INT' | 'HEX' | 'FLOAT' | 'STRING' | 'ENUM';
export const DBC_ATTRIBUTE_OBJECT_TYPES: readonly DbcAttributeObjectType[] = ['', 'BU_', 'BO_', 'SG_', 'EV_', 'BU_SG_REL_', 'BU_BO_REL_', 'BU_EV_REL_'];
export const DBC_ATTRIBUTE_VALUE_TYPES: readonly DbcAttributeValueType[] = ['INT', 'HEX', 'FLOAT', 'STRING', 'ENUM'];
/** Relation attributes (BA_DEF_REL_): an attribute of a node together with a Signal, Frame or environment variable. */
export function isRelationObjectType(type: DbcAttributeObjectType): boolean { return type.endsWith('_REL_'); }

export interface DbcAttributeDefinition {
  readonly name: string;
  readonly objectType: DbcAttributeObjectType;
  readonly valueType: DbcAttributeValueType;
  readonly minimum?: number;
  readonly maximum?: number;
  /** ENUM values, in order (a value is written as its index). */
  readonly values?: readonly string[];
  /** BA_DEF_DEF_ / BA_DEF_DEF_REL_; an ENUM default is its value name. */
  readonly default?: DbcAttributeValue;
}

export interface DbcNode {
  readonly name: string;
  readonly comment?: string;
  readonly attributes?: DbcAttributes;
}

export interface DbcValueTable {
  readonly name: string;
  readonly values: Readonly<Record<string, string>>;
}

export interface DbcEnvironmentVariable {
  readonly name: string;
  /** 0 integer, 1 float, 2 string. */
  readonly type: 0 | 1 | 2;
  readonly minimum: number;
  readonly maximum: number;
  readonly unit: string;
  readonly initialValue: number;
  readonly id: number;
  /** As written, such as DUMMY_NODE_VECTOR0 (unrestricted), …1 (read), …2 (write), …3 (read/write), with 0x8000 for data. */
  readonly accessType: string;
  readonly accessNodes: readonly string[];
  /** ENVVAR_DATA_: the size in bytes of a data environment variable. */
  readonly dataSize?: number;
  readonly comment?: string;
  readonly attributes?: DbcAttributes;
  readonly nodeAttributes?: DbcNodeAttributes;
  readonly valueLabels?: Readonly<Record<string, string>>;
}

export type DbcSourceEncoding = 'utf-8' | 'shift_jis' | 'windows-1252';
export const DBC_SOURCE_ENCODINGS: readonly DbcSourceEncoding[] = ['utf-8', 'shift_jis', 'windows-1252'];

/**
 * What a DBC holds besides its Frames: kept per definition level so that importing and exporting a DBC loses nothing.
 * Every field is optional; a level without DBC data has no database at all.
 */
export interface DbcDatabase {
  readonly version?: string;
  readonly newSymbols?: readonly string[];
  /** BS_: the text after the colon. */
  readonly bitTiming?: string;
  readonly comment?: string;
  readonly attributes?: DbcAttributes;
  readonly nodes?: readonly DbcNode[];
  readonly valueTables?: readonly DbcValueTable[];
  readonly attributeDefinitions?: readonly DbcAttributeDefinition[];
  readonly environmentVariables?: readonly DbcEnvironmentVariable[];
  /** Signals of VECTOR__INDEPENDENT_SIG_MSG (BO_ 3221225472): defined, but sent in no Frame. */
  readonly independentSignals?: readonly ManualSignalDefinition[];
  /** Statements SigMixa does not read (SGTYPE_, CAT_DEF_, FILTER, BU_SG_REL_ …), verbatim, written back on export. */
  readonly unknownStatements?: readonly string[];
  /** The encoding the DBC was read in, for a later export-encoding choice. */
  readonly sourceEncoding?: DbcSourceEncoding;
}

/** A DBC with shared definitions is useful even when it defines no CAN Frames. */
export function hasCommonDbcDefinitions(database: DbcDatabase | undefined): boolean {
  if (!database) return false;
  const { sourceEncoding: _encoding, unknownStatements: _unknown, ...definitions } = database;
  return !!compactDbcDatabase(definitions);
}

export function isEmptyDbcDatabase(database: DbcDatabase | undefined): boolean {
  return !database || Object.values(database).every((value) => value === undefined);
}

/** Removes the fields that hold nothing, so a level without DBC data stores no `database` key. */
export function compactDbcDatabase(database: DbcDatabase): DbcDatabase | undefined {
  const result = Object.fromEntries(Object.entries(database).filter(([, value]) => value !== undefined && value !== '' && !(Array.isArray(value) && !value.length) && !(typeof value === 'object' && !Array.isArray(value) && !Object.keys(value).length)));
  return Object.keys(result).length ? result as DbcDatabase : undefined;
}

/**
 * A Frame of a DBC in the place of an existing one: it takes over the ID and keeps the user's tags, followed by those of
 * the DBC. Tags beyond the limit are left out from the DBC's and reported.
 */
export function replaceDbcFrame(existing: ManualFrameDefinition, imported: ManualFrameDefinition, sourceId = 'database.dbc'): { readonly frame: ManualFrameDefinition; readonly diagnostics: readonly Diagnostic[] } {
  const { tags, dropped } = limitTags([...(existing.tags ?? []), ...(imported.tags ?? [])]);
  return { frame: withTags({ ...imported, id: existing.id }, tags),
    diagnostics: dropped.length ? [dbcDiagnostic(sourceId, undefined, 'DBC_FRAME_TAGS_LIMIT', tagsLimitMessage(imported.name, dropped), 'warning')] : [] };
}

export type DbcMergeMode = 'replace' | 'skip';

/**
 * A DBC imported into a level that already holds one: entries are matched by name (attribute definitions by object
 * type and name). New ones are added; for one with the same name the imported one wins on "Replace" and the existing
 * one stays on "Skip duplicates" (a differing one that stays is reported). Single values stay unless empty; unknown
 * statements are appended without exact duplicates.
 */
export function mergeDbcDatabase(existing: DbcDatabase | undefined, imported: DbcDatabase, mode: DbcMergeMode, sourceId = 'database.dbc'): { readonly database: DbcDatabase | undefined; readonly diagnostics: readonly Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  if (!existing || isEmptyDbcDatabase(existing)) return { database: compactDbcDatabase(imported), diagnostics };
  const conflict = (kind: string, name: string) => diagnostics.push(createDiagnostic({
    id: `dbc-merge:${kind}:${name}:${diagnostics.length}`, source: 'definition', code: 'DBC_DATABASE_MERGE_CONFLICT', severity: 'warning',
    message: `The ${kind} “${name}” already exists with a different definition; the existing one was kept.`, location: { sourceId },
  }));
  const byKey = <T>(kind: string, before: readonly T[] | undefined, after: readonly T[] | undefined, key: (item: T) => string, label: (item: T) => string = key): T[] | undefined => {
    if (!after?.length) return before ? [...before] : undefined;
    const result = [...(before ?? [])]; const index = new Map(result.map((item, position) => [key(item), position]));
    for (const item of after) {
      const position = index.get(key(item));
      if (position === undefined) { index.set(key(item), result.length); result.push(item); continue; }
      if (mode === 'replace') result[position] = item;
      else if (JSON.stringify(result[position]) !== JSON.stringify(item)) conflict(kind, label(item));
    }
    return result;
  };
  const attributes = (() => {
    if (!imported.attributes) return existing.attributes;
    const result: Record<string, DbcAttributeValue> = { ...existing.attributes };
    for (const [name, value] of Object.entries(imported.attributes)) {
      if (!(name in result) || mode === 'replace') result[name] = value;
      else if (result[name] !== value) conflict('network attribute', name);
    }
    return result;
  })();
  const keep = <T>(before: T | undefined, after: T | undefined) => before === undefined || before === '' || (Array.isArray(before) && !before.length) ? after : before;
  const unknownStatements = existing.unknownStatements || imported.unknownStatements ? [...new Set([...(existing.unknownStatements ?? []), ...(imported.unknownStatements ?? [])])] : undefined;
  return {
    database: compactDbcDatabase({
      version: keep(existing.version, imported.version),
      newSymbols: keep(existing.newSymbols, imported.newSymbols),
      bitTiming: keep(existing.bitTiming, imported.bitTiming),
      comment: keep(existing.comment, imported.comment),
      attributes,
      nodes: byKey('node', existing.nodes, imported.nodes, (node) => node.name),
      valueTables: byKey('value table', existing.valueTables, imported.valueTables, (table) => table.name),
      attributeDefinitions: byKey('attribute definition', existing.attributeDefinitions, imported.attributeDefinitions, (definition) => `${definition.objectType} ${definition.name}`, (definition) => definition.name),
      environmentVariables: byKey('environment variable', existing.environmentVariables, imported.environmentVariables, (variable) => variable.name),
      independentSignals: byKey('independent Signal', existing.independentSignals, imported.independentSignals, (signal) => signal.name),
      unknownStatements,
      sourceEncoding: keep(existing.sourceEncoding, imported.sourceEncoding),
    }),
    diagnostics,
  };
}

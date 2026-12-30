import { normalizeTags } from '../frame/frameTags';
import { SEND_MODES } from '../timing/sendingPattern';
import type { FrameSource, ManualDerivedSignalDefinition, ManualFrameDefinition, ManualSignalDefinition } from '../manual/manualDefinition';
import { formatCanId, parseCanId } from '../frame/canId';
import { E2E_PROFILES, type E2EConfig, type E2EDataIdMode } from '../e2e/e2e';
import type { DbcAttributes, DbcAttributeValue, ManualSignalGroup } from '../manual/manualDefinition';
import { DBC_ATTRIBUTE_OBJECT_TYPES, DBC_ATTRIBUTE_VALUE_TYPES, DBC_SOURCE_ENCODINGS, compactDbcDatabase, type DbcAttributeDefinition, type DbcDatabase, type DbcEnvironmentVariable, type DbcNode, type DbcValueTable } from '../dbc/database';
import { compactNetwork, DEFAULT_NETWORK, freeNetworkName, MAX_CHANNEL, splitDatabase, storedNetworks, type NetworkChannels, type ProjectNetwork, type SharedDatabase } from './networks';

export const CURRENT_PROJECT_SCHEMA_VERSION = 4 as const;

export interface AnalysisGroup {
  readonly id: string;
  readonly name: string;
  /** Folder-based levels: the workspace-relative folder holding this level's `.sigmixa`, and the level directly above (none = common). */
  readonly folder?: string;
  readonly parentId?: string;
  /** Logs outside the workspace listed by this level (absolute paths). */
  readonly addedLogs?: readonly string[];
  readonly sourcePaths: readonly string[];
  readonly viewState?: unknown;
  readonly definitionDependencies?: Pick<SigMixaProject, 'plugins' | 'pluginBindings' | 'externalCsvSources' | 'lookupTables' | 'calculations'>;
  readonly frames: readonly ManualFrameDefinition[];
  /** What the DBC imported into this level holds besides its Frames. */
  readonly database?: DbcDatabase;
  /** The channels this group's logs have the workspace's networks on; a network not listed is as in the level above. */
  readonly networkChannels?: NetworkChannels;
  /** Networks a level's own file holds (it was a workspace of its own): kept, not used while it is a group. */
  readonly networks?: readonly ProjectNetwork[];
}

export type FrameDefinitionStub = ManualFrameDefinition;

export interface PluginRegistration {
  readonly id: string;
  readonly version: string;
  readonly source: string;
  readonly enabled: boolean;
  readonly config?: unknown;
  readonly configSchemaVersion?: string;
}

export type PluginRegistrationStub = PluginRegistration;

export interface PluginBinding {
  readonly id: string;
  readonly pluginId: string;
  readonly frameId: string;
  readonly enabled: boolean;
  readonly automatic: boolean;
}

export interface ExternalCsvValueColumn {
  readonly column: string;
  readonly name: string;
  readonly unit?: string;
}

/**
 * What the times of an External CSV are, so they are placed on the log's time axis:
 * `log`: the log's own timestamps (what SigMixa did before this choice existed; the default for older projects);
 * `relative`: seconds from the log's measurement start; `unix`: Unix seconds; `datetime`: written dates and times.
 */
export type ExternalCsvTimeBase = 'log' | 'relative' | 'unix' | 'datetime';

export function isExternalCsvTimeBase(value: unknown): value is ExternalCsvTimeBase {
  return value === 'log' || value === 'relative' || value === 'unix' || value === 'datetime';
}

export interface ExternalCsvSourceDefinition {
  readonly id: string;
  readonly path: string;
  readonly fileName: string;
  readonly timestampColumn: string;
  readonly timestampUnit: 'seconds' | 'milliseconds' | 'microseconds';
  /** Absent: `log`. */
  readonly timeBase?: ExternalCsvTimeBase;
  readonly valueColumns: readonly ExternalCsvValueColumn[];
}

/** A Clip is a time range of a log: a name with a start and an end. It follows the log and has no view settings of its own. */
export interface ClipDefinition {
  readonly id: string;
  readonly name: string;
  readonly sourcePath: string;
  readonly sourceFileName: string;
  readonly startTimestamp?: number;
  readonly endTimestamp?: number;
}

export interface LookupTableDefinition {
  readonly id: string;
  readonly name: string;
  readonly points: readonly { readonly input: number; readonly output: number }[];
  readonly outOfRange: 'clamp' | 'error';
}

export type CalculationOperation =
  | { readonly type: 'expression'; readonly expression: string }
  | { readonly type: 'lookup'; readonly tableId: string; readonly input: string };

export interface CalculationDefinition {
  readonly id: string;
  readonly name: string;
  readonly unit?: string;
  readonly enabled: boolean;
  readonly inputs: Readonly<Record<string, string>>;
  readonly timestampSignalId: string;
  readonly interpolation: 'exact' | 'linear';
  readonly operation: CalculationOperation;
}

export interface SigMixaProjectV1 {
  readonly schemaVersion: typeof CURRENT_PROJECT_SCHEMA_VERSION;
  readonly frames: readonly ManualFrameDefinition[];
  readonly analysisGroups?: readonly AnalysisGroup[];
  readonly logPaths?: readonly string[];
  /** Logs outside the workspace that belong to this level (absolute paths). */
  readonly addedLogs?: readonly string[];
  readonly plugins: readonly PluginRegistration[];
  readonly pluginBindings: readonly PluginBinding[];
  readonly externalCsvSources: readonly ExternalCsvSourceDefinition[];
  readonly clips: readonly ClipDefinition[];
  readonly lookupTables: readonly LookupTableDefinition[];
  readonly calculations: readonly CalculationDefinition[];
  readonly viewStates: Readonly<Record<string, unknown>>;
  /** The CAN networks, when there is more than one left as it starts (`projectNetworks`). */
  readonly networks?: readonly ProjectNetwork[];
  /** Set only in the file of a group's level: see `AnalysisGroup.networkChannels`. */
  readonly networkChannels?: NetworkChannels;
  /** What the DBCs imported into the workspace level hold besides their Frames and networks. Absent when there is none. */
  readonly database?: SharedDatabase;
}

export type SigMixaProject = SigMixaProjectV1;

export function emptyProject(): SigMixaProject {
  return { schemaVersion: CURRENT_PROJECT_SCHEMA_VERSION, frames: [], plugins: [], pluginBindings: [], externalCsvSources: [], clips: [], lookupTables: [], calculations: [], viewStates: {} };
}

/** Converts the runtime model into the source-neutral on-disk representation. */
export function serializeProject(project: SigMixaProject): unknown {
  return {
    ...project,
    schemaVersion: CURRENT_PROJECT_SCHEMA_VERSION,
    frames: project.frames.map(serializeFrame),
    clips: project.clips.map(({ startTimestamp, endTimestamp, ...clip }) => ({ ...clip, ...(startTimestamp !== undefined && endTimestamp !== undefined ? { range: { start: startTimestamp, end: endTimestamp } } : {}) })),
    analysisGroups: (project.analysisGroups ?? []).map((group) => ({ ...group, frames: group.frames.map(serializeFrame) })),
  };
}

function serializeFrame({ canId, extended, ...frame }: ManualFrameDefinition): unknown {
  const signals = frame.signals.map((signal) => {
    if (!signal.labelSource) return signal;
    const { valueLabels: _resolved, ...stored } = signal;
    return stored;
  });
  return { ...frame, signals, canId: formatCanId(canId, extended) };
}

/** Unregisters an External CSV source without touching its file or unrelated project definitions. */
export function removeExternalCsvSource(project: SigMixaProject, sourceId: string): SigMixaProject {
  return { ...project, externalCsvSources: project.externalCsvSources.filter((source) => source.id !== sourceId) };
}

/** Removes one imported value Signal. The source registration disappears when its last value column is removed. */
export function removeExternalCsvSignal(project: SigMixaProject, sourceId: string, column: string): SigMixaProject {
  return {
    ...project,
    externalCsvSources: project.externalCsvSources.flatMap((source) => {
      if (source.id !== sourceId) return [source];
      const valueColumns = source.valueColumns.filter((value) => value.column !== column);
      return valueColumns.length ? [{ ...source, valueColumns }] : [];
    }),
  };
}

export function upsertCalculation(project: SigMixaProject, calculation: CalculationDefinition): SigMixaProject {
  return { ...project, calculations: [...project.calculations.filter((item) => item.id !== calculation.id), calculation] };
}

export function removeCalculation(project: SigMixaProject, calculationId: string): SigMixaProject {
  return { ...project, calculations: project.calculations.filter((item) => item.id !== calculationId) };
}

/**
 * Invalid Clips and analysis groups are skipped (and reported through `issues`) so one
 * broken entry cannot hide the rest of the project.
 */
export function migrateProject(value: unknown, issues?: string[]): SigMixaProject {
  if (!value || typeof value !== 'object') throw new Error('Project file must contain a JSON object.');
  const candidate = value as Record<string, unknown>;
  if (candidate.schemaVersion !== 1 && candidate.schemaVersion !== 2 && candidate.schemaVersion !== 3 && candidate.schemaVersion !== CURRENT_PROJECT_SCHEMA_VERSION) {
    throw new Error(`Unsupported project schema version: ${String(candidate.schemaVersion)}`);
  }
  const frames = Array.isArray(candidate.frames) ? candidate.frames.map(coerceFrame) : [];
  return resolveWorkspaceLabels({
    schemaVersion: CURRENT_PROJECT_SCHEMA_VERSION,
    frames,
    analysisGroups: Array.isArray(candidate.analysisGroups) ? skipInvalid(candidate.analysisGroups, (value) => {
      const group = record(value);
      if (typeof group.id !== 'string' || !group.id || typeof group.name !== 'string') throw new Error('Invalid analysis group.');
      return { id: group.id, name: group.name, ...(typeof group.folder === 'string' ? { folder: group.folder } : {}), ...(typeof group.parentId === 'string' ? { parentId: group.parentId } : {}), ...(Array.isArray(group.addedLogs) ? { addedLogs: group.addedLogs.map(String) } : {}), sourcePaths: Array.isArray(group.sourcePaths) ? group.sourcePaths.map(String) : [], frames: Array.isArray(group.frames) ? group.frames.map(coerceFrame) : [], viewState: group.viewState, definitionDependencies: group.definitionDependencies ? dependencySettings(group.definitionDependencies) : undefined, ...databaseField(group.database), ...optional('networks', coerceNetworks(group.networks)), ...channelsField(group.networkChannels) };
    }, issues) : [],
    logPaths: Array.isArray(candidate.logPaths) ? [...new Set(candidate.logPaths.map(String))] : [],
    ...(Array.isArray(candidate.addedLogs) ? { addedLogs: [...new Set(candidate.addedLogs.map(String).filter(Boolean))] } : {}),
    plugins: Array.isArray(candidate.plugins) ? candidate.plugins.map(coercePlugin) : [],
    pluginBindings: Array.isArray(candidate.pluginBindings) ? candidate.pluginBindings.map(coerceBinding) : [],
    externalCsvSources: Array.isArray(candidate.externalCsvSources) ? candidate.externalCsvSources.map(coerceExternalSource) : [],
    clips: Array.isArray(candidate.clips) ? skipInvalid(candidate.clips, coerceClip, issues).filter((clip) => clip.id && clip.sourcePath) : [],
    lookupTables: Array.isArray(candidate.lookupTables) ? candidate.lookupTables.map(coerceLookupTable) : [],
    calculations: Array.isArray(candidate.calculations) ? candidate.calculations.map(coerceCalculation) : [],
    viewStates: candidate.viewStates && typeof candidate.viewStates === 'object' ? candidate.viewStates as Readonly<Record<string, unknown>> : {},
    ...networksField(candidate.networks, candidate.database),
    ...channelsField(candidate.networkChannels),
  });
}

/** Only an explicit selection links a Signal. Legacy valueTableName is an export hint. */
export function resolveWorkspaceLabels(project: SigMixaProject): SigMixaProject {
  const tables = new Map(project.database?.valueTables?.map((table) => [table.name, table.values]));
  const resolveSignal = (signal: ManualSignalDefinition): ManualSignalDefinition => signal.labelSource
    ? { ...signal, valueLabels: tables.get(signal.labelSource.table) } : signal;
  const resolve = (frame: ManualFrameDefinition): ManualFrameDefinition => {
    if (!frame.signals.some((signal) => signal.labelSource)) return frame;
    return { ...frame, signals: frame.signals.map(resolveSignal) };
  };
  const db = project.database;
  const resolved = db?.independentSignals?.some(signal => signal.labelSource)
    ? { database: { ...db, independentSignals: db.independentSignals.map(resolveSignal) } } : {};
  return { ...project, ...resolved, frames: project.frames.map(resolve), analysisGroups: project.analysisGroups?.map((group) => ({ ...group, frames: group.frames.map(resolve) })) };
}

function skipInvalid<T>(values: readonly unknown[], coerce: (value: unknown) => T, issues?: string[]): T[] {
  return values.flatMap((value, index) => {
    try { return [coerce(value)]; }
    catch (error) { issues?.push(`${(error as Error).message} (entry ${index + 1}, id: ${String(record(value).id ?? '?')})`); return []; }
  });
}

function coerceClip(value: unknown): ClipDefinition {
  const clip = record(value);
  const range = clip.range === undefined ? undefined : record(clip.range);
  const rawStart = range ? range.start : clip.startTimestamp; const rawEnd = range ? range.end : clip.endTimestamp;
  const hasRange = clip.range !== undefined || rawStart !== undefined || rawEnd !== undefined;
  if (hasRange && (typeof rawStart !== 'number' || !Number.isFinite(rawStart) || typeof rawEnd !== 'number' || !Number.isFinite(rawEnd))) throw new Error('Invalid Clip range: both finite endpoints are required.');
  const start = Number(rawStart); const end = Number(rawEnd);
  if (range && start > end) throw new Error('Invalid Clip range: start must not exceed end.');
  return {
    id: String(clip.id ?? ''), name: String(clip.name ?? ''), sourcePath: String(clip.sourcePath ?? ''), sourceFileName: String(clip.sourceFileName ?? ''),
    ...(hasRange ? { startTimestamp: Math.min(start, end), endTimestamp: Math.max(start, end) } : {}),
  };
}

/** Parses persisted JSON separately so callers can preserve corrupt source bytes before recovery. */
export function parseProjectJson(text: string, issues?: string[]): SigMixaProject {
  let value: unknown;
  try { value = JSON.parse(text); }
  catch (error) { throw new Error(`Project JSON is invalid: ${(error as Error).message}`); }
  return migrateProject(value, issues);
}

function coerceExternalSource(value: unknown): ExternalCsvSourceDefinition {
  const source = record(value);
  return {
    id: String(source.id ?? ''), path: String(source.path ?? ''), fileName: String(source.fileName ?? ''),
    timestampColumn: String(source.timestampColumn ?? ''),
    timestampUnit: source.timestampUnit === 'milliseconds' || source.timestampUnit === 'microseconds' ? source.timestampUnit : 'seconds',
    ...(isExternalCsvTimeBase(source.timeBase) && source.timeBase !== 'log' ? { timeBase: source.timeBase } : {}),
    valueColumns: Array.isArray(source.valueColumns) ? source.valueColumns.map((item) => {
      const column = record(item); return { column: String(column.column ?? ''), name: String(column.name ?? column.column ?? ''), unit: column.unit === undefined ? undefined : String(column.unit) };
    }) : [],
  };
}

function coerceLookupTable(value: unknown): LookupTableDefinition {
  const table = record(value);
  return {
    id: String(table.id ?? ''), name: String(table.name ?? ''), outOfRange: table.outOfRange === 'error' ? 'error' : 'clamp',
    points: Array.isArray(table.points) ? table.points.map((item) => { const point = record(item); return { input: Number(point.input), output: Number(point.output) }; }) : [],
  };
}

function coerceCalculation(value: unknown): CalculationDefinition {
  const calculation = record(value); const operationValue = record(calculation.operation);
  const operation: CalculationOperation = operationValue.type === 'lookup'
    ? { type: 'lookup', tableId: String(operationValue.tableId ?? ''), input: String(operationValue.input ?? '') }
    : { type: 'expression', expression: String(operationValue.expression ?? '') };
  const inputsValue = record(calculation.inputs);
  return {
    id: String(calculation.id ?? ''), name: String(calculation.name ?? ''), unit: calculation.unit === undefined ? undefined : String(calculation.unit),
    enabled: calculation.enabled !== false,
    inputs: Object.fromEntries(Object.entries(inputsValue).map(([key, input]) => [key, String(input)])),
    timestampSignalId: String(calculation.timestampSignalId ?? ''),
    interpolation: calculation.interpolation === 'linear' ? 'linear' : 'exact',
    operation,
  };
}

function coercePlugin(value: unknown): PluginRegistration {
  const plugin = record(value);
  return { id: String(plugin.id ?? ''), version: String(plugin.version ?? ''), source: String(plugin.source ?? ''), enabled: plugin.enabled !== false, config: plugin.config, configSchemaVersion: plugin.configSchemaVersion === undefined ? undefined : String(plugin.configSchemaVersion) };
}

function coerceBinding(value: unknown): PluginBinding {
  const binding = record(value);
  return { id: String(binding.id ?? ''), pluginId: String(binding.pluginId ?? ''), frameId: String(binding.frameId ?? ''), enabled: binding.enabled !== false, automatic: binding.automatic === true };
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function coerceSignal(value: unknown): ManualSignalDefinition {
  const signal = record(value);
  const multiplexingValue = record(signal.multiplexing);
  const multiplexing: ManualSignalDefinition['multiplexing'] = multiplexingValue.type === 'multiplexer' ? { type: 'multiplexer' }
    : multiplexingValue.type === 'conditional' ? { type: 'conditional',
      ranges: Array.isArray(multiplexingValue.ranges) ? multiplexingValue.ranges.map((item) => { const range = record(item); return { from: Number(range.from), to: Number(range.to) }; }) : [],
      ...optional('selectorId', typeof multiplexingValue.selectorId === 'string' ? multiplexingValue.selectorId : undefined),
      ...optional('isMultiplexer', multiplexingValue.isMultiplexer === true ? true : undefined) }
    : undefined;
  const conversionValue = record(signal.conversion);
  const isScaleOffset = conversionValue.type === 'scale-offset';
  const conversion = isScaleOffset
    ? { type: 'scale-offset' as const, lsb: Number(conversionValue.lsb), lsbText: String(conversionValue.lsbText ?? conversionValue.lsb ?? ''), offset: Number(conversionValue.offset ?? 0) }
    : { type: 'scale-offset' as const, lsb: 1, lsbText: '1', offset: 0 };
  return {
    id: String(signal.id ?? ''),
    name: String(signal.name ?? ''),
    unit: String(signal.unit ?? ''),
    byteOffset: Number(signal.byteOffset ?? 0),
    bitOffset: Number(signal.bitOffset ?? 0),
    lengthBits: Number(signal.lengthBits ?? 8),
    signedness: signal.signedness === 'signed' || signal.signedness === 'float' ? signal.signedness : 'unsigned',
    byteOrder: signal.byteOrder === 'big' ? 'big' : 'little',
    conversion,
    ...(signal.valueLabels === undefined ? {} : { valueLabels: Object.fromEntries(Object.entries(record(signal.valueLabels)).map(([key, label]) => [key, String(label)])) }),
    minimum: signal.minimum === undefined ? undefined : Number(signal.minimum),
    maximum: signal.maximum === undefined ? undefined : Number(signal.maximum),
    multiplexing,
    ...optional('activeWhen', typeof signal.activeWhen === 'string' && signal.activeWhen.trim() ? signal.activeWhen : undefined),
    ...optional('receivers', stringList(signal.receivers)),
    ...optional('comment', typeof signal.comment === 'string' ? signal.comment : undefined),
    ...optional('attributes', attributes(signal.attributes)),
    ...optional('nodeAttributes', nodeAttributes(signal.nodeAttributes)),
    ...(typeof record(signal.labelSource).table === 'string' ? { labelSource: { table: String(record(signal.labelSource).table), individual: labels(record(signal.labelSource).individual) } } : {}),
    ...optional('valueTableName', typeof signal.valueTableName === 'string' ? signal.valueTableName : undefined),
  };
}

function coerceDerivedSignal(value: unknown): ManualDerivedSignalDefinition {
  const signal = record(value);
  const operationValue = record(signal.operation);
  let operation: ManualDerivedSignalDefinition['operation'];
  if (operationValue.type === 'lookup') {
    operation = {
      type: 'lookup', input: String(operationValue.input ?? ''), outOfRange: operationValue.outOfRange === 'error' ? 'error' : 'clamp',
      points: Array.isArray(operationValue.points) ? operationValue.points.map((item) => { const point = record(item); return { input: Number(point.input), output: Number(point.output) }; }) : [],
    };
  } else if (operationValue.type === 'filter') {
    operation = { type: 'filter', input: String(operationValue.input ?? ''), filter: operationValue.filter === 'moving-average' ? 'moving-average' : 'low-pass', timeSeconds: Number(operationValue.timeSeconds ?? 1) };
  } else {
    operation = { type: 'expression', expression: String(operationValue.expression ?? signal.expression ?? '') };
  }
  return { id: String(signal.id ?? ''), name: String(signal.name ?? ''), unit: String(signal.unit ?? ''), operation };
}

function coerceFrame(value: unknown): ManualFrameDefinition {
  const frame = record(value);
  const parsedCanId = typeof frame.canId === 'string' ? parseCanId(frame.canId) : undefined;
  const originValue = record(frame.origin);
  const origin = originValue.type === 'plugin'
    ? { type: 'plugin' as const, pluginId: String(originValue.pluginId ?? '') }
    : { type: 'manual' as const };
  return {
    id: String(frame.id ?? ''),
    canId: parsedCanId?.canId ?? Number(frame.canId),
    extended: parsedCanId?.extended ?? frame.extended === true,
    name: String(frame.name ?? ''),
    frameLength: Number(frame.frameLength ?? 8),
    expectedPeriodMs: frame.expectedPeriodMs === undefined ? undefined : Number(frame.expectedPeriodMs),
    sendMode: SEND_MODES.find((mode) => mode === frame.sendMode),
    multiplexing: frame.multiplexing === true || undefined,
    signals: Array.isArray(frame.signals) ? frame.signals.map(coerceSignal) : [],
    derivedSignals: Array.isArray(frame.derivedSignals) ? frame.derivedSignals.map(coerceDerivedSignal) : [],
    origin,
    ...(frame.e2e !== undefined ? { e2e: coerceE2E(frame.e2e) } : {}),
    ...optional('transmitter', typeof frame.transmitter === 'string' && frame.transmitter ? frame.transmitter : undefined),
    ...optional('extraTransmitters', stringList(frame.extraTransmitters)),
    ...optional('sourceAddresses', frameSources(frame.sourceAddresses)),
    ...optional('destinationAddress', frame.destinationAddress === 0 ? 0 as const : undefined),
    ...optional('tags', normalizeTags(frame.tags)),
    ...optional('comment', typeof frame.comment === 'string' ? frame.comment : undefined),
    ...optional('attributes', attributes(frame.attributes)),
    ...optional('nodeAttributes', nodeAttributes(frame.nodeAttributes)),
    ...optional('networkId', typeof frame.networkId === 'string' && frame.networkId ? frame.networkId : undefined),
    ...optional('canFd', frame.canFd === true ? true : undefined),
    ...optional('j1939', frame.j1939 === true ? true : undefined),
    ...optional('signalGroups', Array.isArray(frame.signalGroups) ? frame.signalGroups.flatMap((item): ManualSignalGroup[] => {
      const group = record(item); const signalIds = stringList(group.signalIds);
      return typeof group.name === 'string' && signalIds ? [{ name: group.name, repetitions: finite(group.repetitions) ?? 1, signalIds }] : [];
    }) : undefined),
    ...optional('unsupportedStatements', stringList(frame.unsupportedStatements)),
  };
}

// DBC data: every field is optional and checked; malformed entries are dropped instead of failing the whole project.
/** `{ [key]: value }`, or nothing when the value is missing or empty, so data without DBC fields is stored as before. */
function optional<K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } {
  return value === undefined || (Array.isArray(value) && !value.length) ? {} : { [key]: value } as { [P in K]?: V };
}
function frameSources(value: unknown): FrameSource[] | undefined {
  return Array.isArray(value) ? value.flatMap((item): FrameSource[] => {
    const { address, node } = record(item);
    return typeof address === 'number' && Number.isInteger(address) && address >= 0 && address <= 0xff ? [{ address, ...(typeof node === 'string' && node ? { node } : {}) }] : [];
  }) : undefined;
}
function finite(value: unknown): number | undefined { return typeof value === 'number' && Number.isFinite(value) ? value : undefined; }
function stringList(value: unknown): string[] | undefined { return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : undefined; }
function attributeValue(value: unknown): DbcAttributeValue | undefined { return typeof value === 'string' ? value : finite(value); }
function attributes(value: unknown): DbcAttributes | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const entries = Object.entries(value).flatMap(([key, item]) => { const parsed = attributeValue(item); return parsed === undefined ? [] : [[key, parsed] as const]; });
  return entries.length ? Object.fromEntries(entries) : undefined;
}
function nodeAttributes(value: unknown): Readonly<Record<string, DbcAttributes>> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const entries = Object.entries(value).flatMap(([node, item]) => { const parsed = attributes(item); return parsed ? [[node, parsed] as const] : []; });
  return entries.length ? Object.fromEntries(entries) : undefined;
}
function labels(value: unknown): Readonly<Record<string, string>> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
}
function databaseField(value: unknown): { database?: DbcDatabase } { const database = coerceDbcDatabase(value); return database ? { database } : {}; }

/**
 * The networks and what they share. Earlier versions had one network, with its values in the database: they become the
 * first network's.
 */
function networksField(value: unknown, databaseValue: unknown): Pick<SigMixaProject, 'networks' | 'database'> {
  const { values, shared } = splitDatabase(coerceDbcDatabase(databaseValue) ?? {});
  const [first, ...others] = coerceNetworks(value) ?? [DEFAULT_NETWORK];
  const networks = storedNetworks([{ ...values, ...first }, ...others]);
  return { ...(networks ? { networks } : {}), ...(shared ? { database: shared } : {}) };
}
function coerceNetworks(value: unknown): ProjectNetwork[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const result: ProjectNetwork[] = [];
  for (const item of value) {
    const network = record(item); if (typeof network.id !== 'string' || !network.id || result.some((other) => other.id === network.id)) continue;
    const { values } = splitDatabase(coerceDbcDatabase(network) ?? {}); const channels = channelList(network.channels);
    result.push(compactNetwork({ id: network.id, name: freeNetworkName(result, typeof network.name === 'string' && network.name.trim() ? network.name : `Network ${result.length + 1}`), ...(channels ? { channels } : {}), ...values }));
  }
  return result.length ? result : undefined;
}
function channelList(value: unknown): readonly number[] | undefined {
  const channels = Array.isArray(value) ? [...new Set(value.filter((item): item is number => Number.isInteger(item) && item >= 0 && item <= MAX_CHANNEL))].sort((a, b) => a - b) : [];
  return channels.length ? channels : undefined;
}
function channelsField(value: unknown): { networkChannels?: NetworkChannels } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const entries = Object.entries(value).flatMap(([id, item]) => { const channels = channelList(item); return channels ? [[id, channels] as const] : []; });
  return entries.length ? { networkChannels: Object.fromEntries(entries) } : {};
}

export function coerceDbcDatabase(value: unknown): DbcDatabase | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const data = record(value);
  const list = <T>(items: unknown, coerce: (item: Record<string, unknown>) => T | undefined): T[] | undefined => Array.isArray(items) ? items.flatMap((item) => { if (!item || typeof item !== 'object') return []; const parsed = coerce(record(item)); return parsed === undefined ? [] : [parsed]; }) : undefined;
  const text = (item: unknown) => typeof item === 'string' ? item : undefined;
  return compactDbcDatabase({
    version: text(data.version), newSymbols: stringList(data.newSymbols), bitTiming: text(data.bitTiming), comment: text(data.comment), attributes: attributes(data.attributes),
    nodes: list(data.nodes, (node): DbcNode | undefined => typeof node.name === 'string' && node.name ? { name: node.name, ...optional('comment', text(node.comment)), ...optional('attributes', attributes(node.attributes)) } : undefined),
    valueTables: list(data.valueTables, (table): DbcValueTable | undefined => typeof table.name === 'string' && table.name ? { name: table.name, values: labels(table.values) ?? {} } : undefined),
    attributeDefinitions: list(data.attributeDefinitions, (definition): DbcAttributeDefinition | undefined => {
      const objectType = DBC_ATTRIBUTE_OBJECT_TYPES.find((type) => type === definition.objectType); const valueType = DBC_ATTRIBUTE_VALUE_TYPES.find((type) => type === definition.valueType);
      if (typeof definition.name !== 'string' || !definition.name || objectType === undefined || !valueType) return undefined;
      return { name: definition.name, objectType, valueType, ...optional('minimum', finite(definition.minimum)), ...optional('maximum', finite(definition.maximum)), ...(valueType === 'ENUM' ? { values: stringList(definition.values) ?? [] } : {}), ...optional('default', attributeValue(definition.default)) };
    }),
    environmentVariables: list(data.environmentVariables, (variable): DbcEnvironmentVariable | undefined => {
      if (typeof variable.name !== 'string' || !variable.name) return undefined;
      const type = variable.type === 1 || variable.type === 2 ? variable.type : 0;
      return {
        name: variable.name, type, minimum: finite(variable.minimum) ?? 0, maximum: finite(variable.maximum) ?? 0, unit: text(variable.unit) ?? '', initialValue: finite(variable.initialValue) ?? 0, id: finite(variable.id) ?? 0,
        accessType: text(variable.accessType) || 'DUMMY_NODE_VECTOR0', accessNodes: stringList(variable.accessNodes) ?? [],
        ...optional('dataSize', finite(variable.dataSize)), ...optional('comment', text(variable.comment)), ...optional('attributes', attributes(variable.attributes)),
        ...optional('nodeAttributes', nodeAttributes(variable.nodeAttributes)), ...optional('valueLabels', labels(variable.valueLabels)),
      };
    }),
    independentSignals: Array.isArray(data.independentSignals) ? data.independentSignals.filter((item) => item && typeof item === 'object').map(coerceSignal) : undefined,
    unknownStatements: stringList(data.unknownStatements),
    sourceEncoding: DBC_SOURCE_ENCODINGS.find((encoding) => encoding === data.sourceEncoding),
  });
}

/** E2E settings as saved. Values out of range are kept, so the Frame editor reports them instead of losing them. */
function coerceE2E(value: unknown): E2EConfig {
  const e2e = record(value); const number = (item: unknown) => typeof item === 'number' ? item : Number(item);
  const profile = E2E_PROFILES.find((item) => item === e2e.profile) ?? 'counter';
  return {
    profile, counterSignalId: String(e2e.counterSignalId ?? ''),
    ...(e2e.crcSignalId !== undefined ? { crcSignalId: String(e2e.crcSignalId) } : {}),
    ...(e2e.dataId !== undefined ? { dataId: number(e2e.dataId) } : {}),
    ...(Array.isArray(e2e.dataIdList) ? { dataIdList: e2e.dataIdList.map(number) } : {}),
    ...(['both', 'alt', 'low', 'nibble'].includes(String(e2e.dataIdMode)) ? { dataIdMode: e2e.dataIdMode as E2EDataIdMode } : {}),
  };
}

function dependencySettings(value: unknown): NonNullable<AnalysisGroup['definitionDependencies']> {
  const data = record(value);
  const parsed = migrateProject({ ...data, schemaVersion: CURRENT_PROJECT_SCHEMA_VERSION, analysisGroups: [], frames: [] });
  return { plugins: parsed.plugins, pluginBindings: parsed.pluginBindings, externalCsvSources: parsed.externalCsvSources, lookupTables: parsed.lookupTables, calculations: parsed.calculations };
}

export function clipRange(clip: Pick<ClipDefinition, 'startTimestamp' | 'endTimestamp'>): { start: number; end: number } | undefined {
  return clip.startTimestamp === undefined || clip.endTimestamp === undefined ? undefined : { start: clip.startTimestamp, end: clip.endTimestamp };
}
/** `wholeFile` is the caller's localized label for a Clip without a range. */
export function clipRangeLabel(clip: Pick<ClipDefinition, 'startTimestamp' | 'endTimestamp'>, wholeFile = 'Whole file'): string {
  const range = clipRange(clip); return range ? `${range.start.toFixed(3)}–${range.end.toFixed(3)} s` : wholeFile;
}

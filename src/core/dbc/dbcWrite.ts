import type { Diagnostic } from '../diagnostics/diagnostic';
import { frameSenders, otherClaims, sameSender, withDefaultSources } from '../frame/frameSenders';
import { chosenSources, J1939_ANY_SOURCE_ADDRESS, j1939Destination, matchesByPgn, sourceAddressText } from '../frame/j1939';
import { parseValueLabelRaw, validateFrameDefinition, type DbcAttributes, type DbcAttributeValue, type ManualFrameDefinition, type ManualSignalDefinition } from '../manual/manualDefinition';
import type { DbcAttributeDefinition, DbcAttributeObjectType, DbcDatabase } from './database';
import { busTypeAllowsFd } from '../project/networks';
import { activationModel } from '../manual/frameActivation';
import {
  DBC_NAME_LIMIT, FRAME_FORMATS, FRAME_TAGS, INDEPENDENT_SIGNALS_ID, INDEPENDENT_SIGNALS_NAME, J1939_DESTINATION, J1939_SOURCE, J1939_SOURCES, LONG_SYMBOL, NO_NODE, ORIGINAL_NAME, SEND_TYPES, SIGNAL_ACTIVE_WHEN, dbcFrameFormat, dbcDiagnostic, manualStartToDbc, numberText, quoteDbc, sendModeOfDbc, slug,
} from './dbcText';

export interface DbcExportResult {
  readonly frameCount: number;
  readonly text: string;
  readonly diagnostics: readonly Diagnostic[];
}

export interface DbcExportOptions {
  /**
   * Exporting selected Frames: the DBC holds only what they refer to (their nodes, attribute definitions and value
   * tables) and the header, without independent Signals, environment variables or unknown statements.
   */
  readonly selection?: boolean;
  /** Of a full export: the nodes and value tables written only when a Frame here uses them (others' Frames use them). */
  readonly onlyIfUsed?: { readonly nodes: ReadonlySet<string>; readonly tables: ReadonlySet<string> };
}

/** The nodes a Frame refers to. */
export function frameNodes(frame: ManualFrameDefinition): string[] {
  return [frame.transmitter ?? '', ...(frame.extraTransmitters ?? []), ...Object.keys(frame.nodeAttributes ?? {}),
    ...frame.signals.flatMap((signal) => [...(signal.receivers ?? []), ...Object.keys(signal.nodeAttributes ?? {})])].filter((name) => name && name !== NO_NODE);
}
/** The value tables a Frame's Signals take their labels from. */
export function frameTables(frame: ManualFrameDefinition): string[] { return frame.signals.flatMap((signal) => signal.labelSource?.table ?? signal.valueTableName ?? []); }

type Definition = { -readonly [K in keyof DbcAttributeDefinition]: DbcAttributeDefinition[K] } & { values?: string[] };
const SOURCE = 'export.dbc';
/** Attributes kept as Frame fields; written from those fields. */
const FRAME_FIELD_ATTRIBUTES = new Set(['GenMsgCycleTime', 'GenMsgSendType', 'VFrameFormat', LONG_SYMBOL.frame, ORIGINAL_NAME, J1939_SOURCE, J1939_SOURCES, J1939_DESTINATION, FRAME_TAGS]);
const NODE_NAME_ATTRIBUTES = new Set([LONG_SYMBOL.node, ORIGINAL_NAME]);
const SIGNAL_NAME_ATTRIBUTES = new Set([LONG_SYMBOL.signal, ORIGINAL_NAME]);
const VARIABLE_NAME_ATTRIBUTES = new Set([LONG_SYMBOL.environmentVariable, ORIGINAL_NAME]);

/** Writes Frames, and what the level's database holds, as a DBC in the order Vector tools write. */
export function exportDbc(frames: readonly ManualFrameDefinition[], database: DbcDatabase = {}, options: DbcExportOptions = {}): DbcExportResult {
  const diagnostics: Diagnostic[] = [];
  const warn = (code: string, message: string) => diagnostics.push(dbcDiagnostic(SOURCE, undefined, code, message, 'warning'));
  const full = !options.selection;
  const exported: { readonly dbcId: number; readonly frame: ManualFrameDefinition; readonly name: string; readonly signalNames: Map<string, string> }[] = [];

  // Names: unique DBC identifiers, shortened to 32 characters with the full name as a LongSymbol attribute.
  // A name that is no DBC identifier (such as a Japanese one) is written as an ASCII name, with the name itself in SigMixaOriginalName.
  const longNames: { readonly objectType: DbcAttributeObjectType; readonly target: string; readonly attribute: string; readonly name: string }[] = [];
  const nameAttribute = (objectType: DbcAttributeObjectType, target: string, longSymbol: string, result: DbcName) => {
    if (result.original !== undefined) longNames.push({ objectType, target, attribute: ORIGINAL_NAME, name: result.original });
    else if (result.long) longNames.push({ objectType, target, attribute: longSymbol, name: result.long });
  };
  // Names that are already identifiers keep them: a converted name never takes one of theirs.
  const namer = (names: readonly string[]) => { const reserved = new Set(names.map((name) => name.trim()).filter(isDbcIdentifier)); const fullNames = new Set<string>(); const shortNames = new Set<string>(); return (value: string, fallback: string) => dbcName(value, fullNames, shortNames, fallback, reserved); };
  const frameName = namer(frames.map((frame) => frame.name));
  // A DBC has each CAN ID once: beside a Frame of destination 00, one of its PGN for any destination is written with the null address.
  const forNode00 = new Set(frames.flatMap((frame) => matchesByPgn(frame) && j1939Destination(frame) === 0 ? [frame.canId] : []));
  for (const item of frames) {
    const frame = forNode00.has(item.canId) && matchesByPgn(item) && j1939Destination(item) === undefined ? { ...item, canId: (item.canId | J1939_ANY_SOURCE_ADDRESS << 8) >>> 0 } : item;
    const validation = validateFrameDefinition(frame);
    if (!validation.valid) { diagnostics.push(...validation.diagnostics); continue; }
    const dbcId = frame.extended ? frame.canId + 0x80000000 : frame.canId;
    const name = frameName(frame.name, `Frame_${frame.canId.toString(16).toUpperCase()}`);
    nameAttribute('BO_', `${dbcId}`, LONG_SYMBOL.frame, name);
    const signalName = namer(frame.signals.map((signal) => signal.name)); const signalNames = new Map<string, string>();
    frame.signals.forEach((signal, index) => {
      const result = signalName(signal.name, `Signal_${index + 1}`); signalNames.set(signal.id, result.short);
      if (result.original !== undefined) diagnostics.push(dbcDiagnostic(SOURCE, undefined, 'DBC_NAME_NORMALIZED', `“${signal.name}” was exported as DBC identifier “${result.short}”; the original name is kept in the ${ORIGINAL_NAME} attribute.`, 'info'));
      else if ((result.long ?? result.short) !== signal.name) warn('DBC_NAME_NORMALIZED', `“${signal.name}” was exported as DBC identifier “${result.long ?? result.short}”.`);
      nameAttribute('SG_', `${dbcId} ${result.short}`, LONG_SYMBOL.signal, result);
    });
    exported.push({ dbcId, frame, name: name.short, signalNames });
  }
  const independentSignals = full ? database.independentSignals ?? [] : [];
  const independentNames = new Map<string, string>(); { const name = namer(independentSignals.map((signal) => signal.name)); independentSignals.forEach((signal, index) => { const result = name(signal.name, `Signal_${index + 1}`); independentNames.set(signal.id, result.short); nameAttribute('SG_', `${INDEPENDENT_SIGNALS_ID} ${result.short}`, LONG_SYMBOL.signal, result); }); }
  const variables = full ? database.environmentVariables ?? [] : [];
  const variableNames = new Map<string, string>(); { const name = namer(variables.map((variable) => variable.name)); variables.forEach((variable, index) => { const result = name(variable.name, `EnvVar_${index + 1}`); variableNames.set(variable.name, result.short); nameAttribute('EV_', result.short, LONG_SYMBOL.environmentVariable, result); }); }

  // Nodes: the database's, and every node a Frame, Signal or environment variable uses.
  const usedNodes: string[] = [];
  const useNodes = (names: readonly string[] | undefined) => { for (const name of names ?? []) if (name && name !== NO_NODE) usedNodes.push(name); };
  for (const { frame } of exported) useNodes(frameNodes(frame));
  for (const signal of independentSignals) { useNodes(signal.receivers); useNodes(Object.keys(signal.nodeAttributes ?? {})); }
  for (const variable of variables) { useNodes(variable.accessNodes); useNodes(Object.keys(variable.nodeAttributes ?? {})); }
  const used = new Set(usedNodes);
  const nodes = [...(database.nodes ?? []).filter((node) => used.has(node.name) || (full && !options.onlyIfUsed?.nodes.has(node.name)))];
  for (const name of usedNodes) if (!nodes.some((node) => node.name === name)) nodes.push({ name });
  const nodeNames = new Map<string, string>(); { const name = namer(nodes.map((node) => node.name)); nodes.forEach((node, index) => { const result = name(node.name, `Node_${index + 1}`); nodeNames.set(node.name, result.short); nameAttribute('BU_', result.short, LONG_SYMBOL.node, result); }); }
  const nodeName = (name: string) => nodeNames.get(name) ?? name;
  const nodeListText = (names: readonly string[] | undefined) => names?.length ? names.map(nodeName).join(',') : NO_NODE;

  // Attribute definitions: the stored ones (always all of them on a full export), and ones made up for values without one.
  const definitions = new Map<string, Definition>(); const usedDefinitions = new Set<string>(); const madeUp: Definition[] = [];
  for (const definition of database.attributeDefinitions ?? []) { const { values, ...rest } = definition; definitions.set(`${definition.objectType} ${definition.name}`, { ...rest, ...(values ? { values: [...values] } : {}) }); }
  const definitionFor = (objectType: DbcAttributeObjectType, name: string, sample: DbcAttributeValue | undefined, standard?: () => Definition): Definition => {
    const key = `${objectType} ${name}`; usedDefinitions.add(key);
    const existing = definitions.get(key); if (existing) return existing;
    const definition: Definition = standard?.() ?? (typeof sample === 'string' ? { name, objectType, valueType: 'STRING' } : Number.isInteger(sample) ? { name, objectType, valueType: 'INT', minimum: -2147483648, maximum: 2147483647 } : { name, objectType, valueType: 'FLOAT', minimum: -Number.MAX_VALUE, maximum: Number.MAX_VALUE });
    if (!standard) warn('DBC_ATTRIBUTE_UNDEFINED', `Attribute ${name} had no definition; a ${definition.valueType} definition was written for it.`);
    definitions.set(key, definition); madeUp.push(definition); return definition;
  };
  const valueText = (definition: Definition, value: DbcAttributeValue): string => {
    if (definition.valueType === 'ENUM') {
      if (typeof value === 'number') return numberText(value);
      definition.values ??= [];
      let index = definition.values.indexOf(value);
      if (index < 0) { index = definition.values.push(value) - 1; warn('DBC_ATTRIBUTE_VALUE', `${definition.name}: “${value}” was added to the values of its ENUM.`); }
      return String(index);
    }
    if (definition.valueType === 'STRING') return quoteDbc(String(value));
    const number = typeof value === 'number' ? value : Number(value);
    if (Number.isFinite(number)) return numberText(number);
    warn('DBC_ATTRIBUTE_VALUE', `${definition.name}: “${value}” is not a number; it was written as text.`); return quoteDbc(String(value));
  };
  const valueLines: string[] = []; const relationLines: string[] = [];
  const attributeLine = (objectType: DbcAttributeObjectType, target: string, name: string, value: DbcAttributeValue, standard?: () => Definition) => {
    const definition = definitionFor(objectType, name, value, standard);
    valueLines.push(`BA_ "${name}" ${objectType ? `${objectType} ${target} ` : ''}${valueText(definition, value)};`);
  };
  const attributeLines = (objectType: DbcAttributeObjectType, target: string, attributes: DbcAttributes | undefined, skip?: ReadonlySet<string>) => {
    for (const [name, value] of Object.entries(attributes ?? {})) if (!skip?.has(name)) attributeLine(objectType, target, name, value);
  };
  const relationAttributeLines = (objectType: 'BU_SG_REL_' | 'BU_BO_REL_' | 'BU_EV_REL_', target: string, nodeAttributes: Readonly<Record<string, DbcAttributes>> | undefined) => {
    for (const [node, attributes] of Object.entries(nodeAttributes ?? {})) for (const [name, value] of Object.entries(attributes)) {
      const definition = definitionFor(objectType, name, value);
      const where = objectType === 'BU_SG_REL_' ? `${nodeName(node)} SG_ ${target}` : `${nodeName(node)} ${target}`;
      relationLines.push(`BA_REL_ "${name}" ${objectType} ${where} ${valueText(definition, value)};`);
    }
  };

  // Attributes kept as Frame fields: CAN FD (BusType, VFrameFormat), the expected period, the send mode.
  const isFd = (frame: ManualFrameDefinition) => frame.frameLength > 8 || frame.canFd === true;
  const fd = exported.some(({ frame }) => isFd(frame));
  const periodic = exported.filter(({ frame }) => frame.expectedPeriodMs !== undefined);
  const sent = exported.filter(({ frame }) => frame.sendMode !== undefined || frame.attributes?.GenMsgSendType !== undefined);
  // A J1939 network makes an extended Frame without a format a J1939 one when it is read again.
  const isJ1939 = database.attributes?.ProtocolType === 'J1939' || exported.some(({ frame }) => matchesByPgn(frame));
  const writeFormats = fd || (isJ1939 && exported.some(({ frame }) => frame.extended)) || exported.some(({ frame }) => frame.j1939 || frame.attributes?.VFrameFormat !== undefined) || (definitions.has('BO_ VFrameFormat') && exported.length > 0);
  // CAN FD Frames are not on a bus of type CAN, whatever was stored.
  const givenBusType = database.attributes?.BusType; const storedBusType = fd && givenBusType !== undefined && !busTypeAllowsFd(String(givenBusType)) ? 'CAN FD' : givenBusType;
  if (fd && storedBusType === undefined) definitionFor('', 'BusType', undefined, () => ({ name: 'BusType', objectType: '', valueType: 'STRING', default: 'CAN' }));
  if (writeFormats) definitionFor('BO_', 'VFrameFormat', undefined, () => ({ name: 'VFrameFormat', objectType: 'BO_', valueType: 'ENUM', values: [...FRAME_FORMATS], default: 'StandardCAN' }));
  const cycleTime = periodic.length || (exported.length && Number(definitions.get('BO_ GenMsgCycleTime')?.default) > 0) ? definitionFor('BO_', 'GenMsgCycleTime', undefined, () => ({ name: 'GenMsgCycleTime', objectType: 'BO_', valueType: 'INT', minimum: 0, maximum: 2147483647, default: 0 })) : undefined;
  if (cycleTime && cycleTime.valueType === 'INT' && !periodic.every(({ frame }) => Number.isInteger(frame.expectedPeriodMs))) cycleTime.valueType = 'FLOAT';
  const defaultSendType = definitions.get('BO_ GenMsgSendType')?.default;
  const sendType = sent.length || (exported.length && typeof defaultSendType === 'string' && sendModeOfDbc(defaultSendType)) ? definitionFor('BO_', 'GenMsgSendType', undefined, () => ({ name: 'GenMsgSendType', objectType: 'BO_', valueType: 'ENUM', values: [...SEND_TYPES], default: 'NoMsgSendType' })) : undefined;

  // Network: J1939 Frames make the protocol J1939 where none is given.
  const given = storedBusType === givenBusType ? database.attributes : { ...database.attributes, BusType: storedBusType! };
  const networkAttributes = exported.some(({ frame }) => matchesByPgn(frame)) && given?.ProtocolType === undefined ? { ...given, ProtocolType: 'J1939' } : given;
  if (networkAttributes?.ProtocolType !== undefined && typeof networkAttributes.ProtocolType === 'string') {
    definitionFor('', 'ProtocolType', undefined, () => ({ name: 'ProtocolType', objectType: '', valueType: 'STRING', default: '' }));
  }
  if (full) attributeLines('', '', networkAttributes);
  else {
    if (fd && storedBusType !== undefined) attributeLine('', '', 'BusType', storedBusType);
    if (networkAttributes?.ProtocolType !== undefined) attributeLine('', '', 'ProtocolType', networkAttributes.ProtocolType);
    else if (definitions.has(' ProtocolType')) usedDefinitions.add(' ProtocolType');
  }
  if (fd && storedBusType === undefined) attributeLine('', '', 'BusType', 'CAN FD');
  for (const node of nodes) attributeLines('BU_', nodeName(node.name), node.attributes, NODE_NAME_ATTRIBUTES);
  // Frames and their Signals
  const cycleDefault = cycleTime?.default === undefined ? 0 : Number(cycleTime.default);
  const claimsOf = otherClaims(exported.map(({ frame }) => frame), database.nodes);
  for (const { dbcId, frame, signalNames } of exported) {
    attributeLines('BO_', `${dbcId}`, frame.attributes, FRAME_FIELD_ATTRIBUTES);
    if (cycleTime) {
      // A Frame without a period where the default gives one is written as 0 (none).
      if (frame.expectedPeriodMs !== undefined) attributeLine('BO_', `${dbcId}`, 'GenMsgCycleTime', frame.expectedPeriodMs);
      else if (cycleDefault > 0) attributeLine('BO_', `${dbcId}`, 'GenMsgCycleTime', 0);
    }
    if (sendType) {
      const name = sendTypeName(frame, sendType);
      if (name !== undefined) attributeLine('BO_', `${dbcId}`, 'GenMsgSendType', name);
    }
    if (writeFormats) attributeLine('BO_', `${dbcId}`, 'VFrameFormat', dbcFrameFormat(frame));
    // Not where reading this DBC gives the same.
    const sources = chosenSources(frame); const read = sources && frameSenders(withDefaultSources(frame, claimsOf(frame), database.nodes), database.nodes); const now = sources && frameSenders(frame, database.nodes);
    if (sources && !(read!.length === now!.length && now!.every((sender) => read!.some((item) => sameSender(item, sender))))) attributeLine('BO_', `${dbcId}`, J1939_SOURCES, sources.map(({ address, node }) => sourceAddressText(address) + (node === undefined ? '' : ` ${nodeName(node)}`)).join(','), () => ({ name: J1939_SOURCES, objectType: 'BO_', valueType: 'STRING', default: '' }));
    if (matchesByPgn(frame) && j1939Destination(frame) === 0) attributeLine('BO_', `${dbcId}`, J1939_DESTINATION, '00', () => ({ name: J1939_DESTINATION, objectType: 'BO_', valueType: 'STRING', default: '' }));
    if (frame.tags?.length) attributeLine('BO_', `${dbcId}`, FRAME_TAGS, frame.tags.join(','), () => ({ name: FRAME_TAGS, objectType: 'BO_', valueType: 'STRING', default: '' }));
    for (const signal of frame.signals) {
      const target = `${dbcId} ${signalNames.get(signal.id)}`;
      attributeLines('SG_', target, signal.attributes, SIGNAL_NAME_ATTRIBUTES);
      if (signal.activeWhen) attributeLine('SG_', target, SIGNAL_ACTIVE_WHEN, signal.activeWhen,
        () => ({ name: SIGNAL_ACTIVE_WHEN, objectType: 'SG_', valueType: 'STRING', default: '' }));
    }
    if (frame.signals.some(signal => signal.activeWhen))
      warn('DBC_ACTIVE_WHEN_EXTENSION', `${frame.name}: compound ACTIVE WHEN conditions use the SigMixaActiveWhen attribute.`);
  }
  for (const signal of independentSignals) attributeLines('SG_', `${INDEPENDENT_SIGNALS_ID} ${independentNames.get(signal.id)}`, signal.attributes, SIGNAL_NAME_ATTRIBUTES);
  for (const variable of variables) attributeLines('EV_', variableNames.get(variable.name)!, variable.attributes, VARIABLE_NAME_ATTRIBUTES);
  for (const long of longNames) attributeLine(long.objectType, long.target, long.attribute, long.name, () => ({ name: long.attribute, objectType: long.objectType, valueType: 'STRING', default: '' }));
  for (const { dbcId, frame, signalNames } of exported) {
    relationAttributeLines('BU_BO_REL_', `${dbcId}`, frame.nodeAttributes);
    for (const signal of frame.signals) relationAttributeLines('BU_SG_REL_', `${dbcId} ${signalNames.get(signal.id)}`, signal.nodeAttributes);
  }
  for (const signal of independentSignals) relationAttributeLines('BU_SG_REL_', `${INDEPENDENT_SIGNALS_ID} ${independentNames.get(signal.id)}`, signal.nodeAttributes);
  for (const variable of variables) relationAttributeLines('BU_EV_REL_', variableNames.get(variable.name)!, variable.nodeAttributes);

  // Statements of nested multiplexing, kept with their Frames, go back to their sections, with the Frame's current DBC ID
  // and the current names of the kept Signals they mention.
  const unsupported = new Map<string, string[]>(); const keptStatements = new Map<ManualFrameDefinition, string[]>();
  for (const { dbcId, frame, signalNames } of exported) {
    const statements = (frame.unsupportedStatements ?? []).map((statement) => rewriteKeptStatement(statement, dbcId, frame, signalNames));
    keptStatements.set(frame, statements);
    for (const statement of statements) {
      const keyword = /^\s*([A-Za-z_][A-Za-z0-9_]*)/.exec(statement)?.[1] ?? '';
      unsupported.set(keyword, [...(unsupported.get(keyword) ?? []), statement]);
    }
  }
  const extra = (keyword: string) => { const lines = unsupported.get(keyword) ?? []; unsupported.delete(keyword); return lines; };

  const lines: string[] = [`VERSION ${quoteDbc(database.version ?? '')}`, '', 'NS_ :', ...(database.newSymbols ?? []).map((symbol) => `\t${symbol}`), '', `BS_:${database.bitTiming ? ` ${database.bitTiming}` : ''}`, '', `BU_: ${nodes.length ? nodes.map((node) => nodeName(node.name)).join(' ') : NO_NODE}`];
  const usedTables = new Set(exported.flatMap(({ frame }) => frameTables(frame))); for (const signal of independentSignals) if (signal.labelSource) usedTables.add(signal.labelSource.table);
  const tables = (database.valueTables ?? []).filter((table) => usedTables.has(table.name) || (full && !options.onlyIfUsed?.tables.has(table.name)));
  lines.push('');
  if (tables.length) lines.push(...tables.map((table) => `VAL_TABLE_ ${table.name} ${pairsText(table.values)} ;`), '');
  const valueTypeLines: string[] = []; const multiplexingLines: string[] = []; const valueLabelLines: string[] = [];
  const signalLine = (signal: ManualSignalDefinition, name: string, marker: string) => {
    const start = manualStartToDbc(signal.byteOffset, signal.bitOffset, signal.byteOrder);
    const byteOrder = signal.byteOrder === 'little' ? '1' : '0'; const sign = signal.signedness === 'unsigned' ? '+' : '-';
    const [minimum, maximum] = physicalRange(signal);
    return ` SG_ ${name}${marker} : ${start}|${signal.lengthBits}@${byteOrder}${sign} (${numberText(signal.conversion.lsb)},${numberText(signal.conversion.offset)}) [${numberText(minimum)}|${numberText(maximum)}] ${quoteDbc(signal.unit)} ${nodeListText(signal.receivers)}`;
  };
  const signalExtras = (dbcId: number, signal: ManualSignalDefinition, name: string) => {
    if (signal.signedness === 'float') valueTypeLines.push(`SIG_VALTYPE_ ${dbcId} ${name} : ${signal.lengthBits === 64 ? 2 : 1};`);
    const values = Object.entries(signal.valueLabels ?? {});
    if (values.length) valueLabelLines.push(`VAL_ ${dbcId} ${name} ${pairsText(signal.valueLabels!)};`);
  };
  const leftOutSignals = extra('SG_');
  for (const { dbcId, frame, name, signalNames } of exported) {
    lines.push(`BO_ ${dbcId} ${name}: ${frame.frameLength} ${frame.transmitter ? nodeName(frame.transmitter) : NO_NODE}`);
    const activation = activationModel(frame.signals);
    // A kept Signal that selects left-out Signals of nested multiplexing stays marked as a Multiplexer (m<n>M).
    const nestedSelectors = new Set((keptStatements.get(frame) ?? []).flatMap((statement) => { const match = /^\s*SG_MUL_VAL_\s+\S+\s+\S+\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(statement); return match ? [match[1]] : []; }));
    // Extended multiplexing (a range, or kept statements of nested multiplexing): readers then take every multiplexed
    // Signal's selector from SG_MUL_VAL_, so each one gets its own.
    const extendedMultiplexing = nestedSelectors.size > 0 || frame.signals.some((signal) => signal.multiplexing?.type === 'conditional' &&
      (signal.multiplexing.selectorId || signal.multiplexing.isMultiplexer || signal.multiplexing.ranges.length !== 1 || signal.multiplexing.ranges[0].from !== signal.multiplexing.ranges[0].to));
    for (const signal of frame.signals) {
      const signalName = signalNames.get(signal.id)!;
      const marker = signal.multiplexing?.type === 'multiplexer' ? ' M' : signal.multiplexing?.type === 'conditional' ? ` m${signal.multiplexing.ranges[0]?.from ?? 0}${signal.multiplexing.isMultiplexer || nestedSelectors.has(signalName) ? 'M' : ''}` : '';
      lines.push(signalLine(signal, signalName, marker));
      signalExtras(dbcId, signal, signalName);
      const selector = extendedMultiplexing ? activation.selector(signal) : undefined;
      if (signal.multiplexing?.type === 'conditional' && selector) multiplexingLines.push(`SG_MUL_VAL_ ${dbcId} ${signalName} ${signalNames.get(selector.id)} ${signal.multiplexing.ranges.map((range) => `${range.from}-${range.to}`).join(', ')};`);
    }
    for (const statement of keptStatements.get(frame) ?? []) if (leftOutSignals.includes(statement)) lines.push(` ${statement.trim()}`);
    if (frame.derivedSignals?.length) warn('DBC_DERIVED_SIGNALS_SKIPPED', `${frame.name}: ${frame.derivedSignals.length} Derived Signal definition(s) were not exported because standard DBC SG_ entries cannot preserve their operations.`);
    lines.push('');
  }
  if (independentSignals.length) {
    lines.push(`BO_ ${INDEPENDENT_SIGNALS_ID} ${INDEPENDENT_SIGNALS_NAME}: 0 ${NO_NODE}`);
    for (const signal of independentSignals) { const name = independentNames.get(signal.id)!; lines.push(signalLine(signal, name, '')); signalExtras(INDEPENDENT_SIGNALS_ID, signal, name); }
    lines.push('');
  }
  const section = (content: readonly string[]) => { if (content.length) lines.push(...content, ''); };
  section([...exported.flatMap(({ dbcId, frame }) => frame.extraTransmitters?.length ? [`BO_TX_BU_ ${dbcId} : ${frame.extraTransmitters.map(nodeName).join(',')};`] : []), ...extra('BO_TX_BU_')]);
  section(variables.map((variable) => `EV_ ${variableNames.get(variable.name)}: ${variable.type} [${numberText(variable.minimum)}|${numberText(variable.maximum)}] ${quoteDbc(variable.unit)} ${numberText(variable.initialValue)} ${numberText(variable.id)} ${variable.accessType} ${nodeListText(variable.accessNodes)};`));
  section(variables.flatMap((variable) => variable.dataSize === undefined ? [] : [`ENVVAR_DATA_ ${variableNames.get(variable.name)}: ${variable.dataSize};`]));
  section([
    ...(full && database.comment !== undefined ? [`CM_ ${quoteDbc(database.comment)};`] : []),
    ...nodes.flatMap((node) => node.comment === undefined ? [] : [`CM_ BU_ ${nodeName(node.name)} ${quoteDbc(node.comment)};`]),
    ...exported.flatMap(({ dbcId, frame, signalNames }) => [
      ...(frame.comment === undefined ? [] : [`CM_ BO_ ${dbcId} ${quoteDbc(frame.comment)};`]),
      ...frame.signals.flatMap((signal) => signal.comment === undefined ? [] : [`CM_ SG_ ${dbcId} ${signalNames.get(signal.id)} ${quoteDbc(signal.comment)};`]),
    ]),
    ...independentSignals.flatMap((signal) => signal.comment === undefined ? [] : [`CM_ SG_ ${INDEPENDENT_SIGNALS_ID} ${independentNames.get(signal.id)} ${quoteDbc(signal.comment)};`]),
    ...variables.flatMap((variable) => variable.comment === undefined ? [] : [`CM_ EV_ ${variableNames.get(variable.name)} ${quoteDbc(variable.comment)};`]),
    ...extra('CM_'),
  ]);
  // Definitions: all stored ones on a full export (their order and defaults kept), else those used; then the made-up ones.
  const written = [...[...definitions.entries()].filter(([key, definition]) => !madeUp.includes(definition) && (full || usedDefinitions.has(key))).map(([, definition]) => definition), ...madeUp];
  const isRelation = (definition: Definition) => definition.objectType.endsWith('_REL_');
  const defaults = (relation: boolean) => {
    const byName = new Map(written.filter(item => isRelation(item) === relation && item.default !== undefined).map(item => [item.name, item]));
    const keyword = relation ? 'BA_DEF_DEF_REL_' : 'BA_DEF_DEF_';
    return [...byName.values()].map(item => `${keyword}  "${item.name}" ${defaultText(item)};`);
  };
  section([
    ...written.filter((definition) => !isRelation(definition)).map((definition) => `BA_DEF_ ${definition.objectType ? `${definition.objectType} ` : ''} "${definition.name}" ${definitionText(definition)};`),
    ...written.filter(isRelation).map((definition) => `BA_DEF_REL_ ${definition.objectType}  "${definition.name}" ${definitionText(definition)};`),
    ...defaults(false), ...defaults(true),
    ...valueLines, ...extra('BA_'), ...relationLines, ...extra('BA_REL_'),
  ]);
  section([...valueLabelLines, ...variables.flatMap((variable) => Object.keys(variable.valueLabels ?? {}).length ? [`VAL_ ${variableNames.get(variable.name)} ${pairsText(variable.valueLabels!)};`] : []), ...extra('VAL_')]);
  section([...exported.flatMap(({ dbcId, frame, signalNames }) => (frame.signalGroups ?? []).flatMap((group) => {
    const names = group.signalIds.flatMap((id) => { const name = signalNames.get(id); if (!name) warn('DBC_SIGNAL_GROUP_REFERENCE', `${frame.name}: Signal group ${group.name} lists a Signal that no longer exists; it was left out.`); return name ? [name] : []; });
    if (group.signalIds.length && !names.length) { warn('DBC_SIGNAL_GROUP_REFERENCE', `${frame.name}: Signal group ${group.name} has no Signals and was not exported.`); return []; }
    return [`SIG_GROUP_ ${dbcId} ${group.name} ${group.repetitions} :${names.map(name => ' ' + name).join('')};`];
  })), ...extra('SIG_GROUP_')]);
  // SIG_VALTYPE_ records follow the messages, as DBC writers place them.
  section([...valueTypeLines, ...extra('SIG_VALTYPE_')]);
  section([...multiplexingLines, ...extra('SG_MUL_VAL_')]);
  section([...[...unsupported.values()].flat(), ...(full ? database.unknownStatements ?? [] : [])]);
  return { frameCount: exported.length, text: `${lines.join('\n').trimEnd()}\n`, diagnostics };
}

/** The GenMsgSendType value of a Frame: the name it was imported with while it still means the Frame's send mode, else a name of the ENUM that does. */
function sendTypeName(frame: ManualFrameDefinition, definition: Definition): string | undefined {
  const stored = frame.attributes?.GenMsgSendType;
  if (typeof stored === 'string' && sendModeOfDbc(stored) === frame.sendMode) return stored;
  const values = definition.values ?? [];
  // A Frame that takes its send mode from the default needs no value of its own.
  if (stored === undefined && typeof definition.default === 'string' && frame.sendMode !== undefined && sendModeOfDbc(definition.default) === frame.sendMode) return undefined;
  if (frame.sendMode === undefined) {
    if (stored === undefined && (typeof definition.default !== 'string' || sendModeOfDbc(definition.default) === undefined)) return undefined;
    return values.find((value) => sendModeOfDbc(value) === undefined) ?? 'NoMsgSendType';
  }
  const standard = SEND_TYPES.find((name) => sendModeOfDbc(name) === frame.sendMode)!;
  return values.includes(standard) ? standard : values.find((value) => sendModeOfDbc(value) === frame.sendMode) ?? standard;
}

function definitionText(definition: Definition): string {
  if (definition.valueType === 'STRING') return 'STRING ';
  if (definition.valueType === 'ENUM') return `ENUM  ${(definition.values ?? []).map((value) => quoteDbc(value)).join(',')}`;
  return definition.minimum === undefined || definition.maximum === undefined ? definition.valueType : `${definition.valueType} ${numberText(definition.minimum)} ${numberText(definition.maximum)}`;
}
function defaultText(definition: Definition): string {
  const value = definition.default!;
  return typeof value === 'string' ? quoteDbc(value) : numberText(value);
}
function pairsText(values: Readonly<Record<string, string>>): string {
  return Object.entries(values).map(([raw, label]) => `${parseValueLabelRaw(raw) ?? raw} ${quoteDbc(label)}`).join(' ');
}

function physicalRange(signal: ManualSignalDefinition): readonly [number, number] {
  if (signal.minimum !== undefined && signal.maximum !== undefined) return [signal.minimum, signal.maximum];
  // A Float Signal has no integer range; [0|0] is DBC's "not given".
  if (signal.signedness === 'float') return [signal.minimum ?? 0, signal.maximum ?? 0];
  const signed = signal.signedness === 'signed'; const rawMinimum = signed ? -(2 ** (signal.lengthBits - 1)) : 0; const rawMaximum = signed ? 2 ** (signal.lengthBits - 1) - 1 : 2 ** signal.lengthBits - 1;
  const first = rawMinimum * signal.conversion.lsb + signal.conversion.offset; const last = rawMaximum * signal.conversion.lsb + signal.conversion.offset;
  return [signal.minimum ?? Math.min(first, last), signal.maximum ?? Math.max(first, last)];
}

/**
 * A kept statement of a left-out Signal, written as read except for the Frame's DBC ID and the names of kept Signals it
 * mentions (a selector in SG_MUL_VAL_, members of SIG_GROUP_), which follow edits. A kept Signal is found by its ID,
 * which was made from the DBC name it had when imported.
 */
function rewriteKeptStatement(statement: string, dbcId: number, frame: ManualFrameDefinition, signalNames: ReadonlyMap<string, string>): string {
  const current = (name: string) => {
    const suffix = `-${slug(name)}`; const matches = frame.signals.filter((signal) => signal.id.startsWith('dbc-') && signal.id.endsWith(suffix));
    return matches.length === 1 ? signalNames.get(matches[0].id) ?? name : name;
  };
  const id = '(?:0x[0-9a-fA-F]+|\\d+)';
  let match: RegExpExecArray | null;
  if ((match = new RegExp(`^(\\s*SG_MUL_VAL_\\s+)${id}(\\s+\\S+\\s+)(\\S+)([\\s\\S]*)$`).exec(statement))) return `${match[1]}${dbcId}${match[2]}${current(match[3])}${match[4]}`;
  if ((match = new RegExp(`^(\\s*SIG_GROUP_\\s+)${id}(\\s+\\S+\\s+\\d+\\s*:)([^;]*)(;?\\s*)$`).exec(statement))) return `${match[1]}${dbcId}${match[2]}${match[3].replace(/[A-Za-z_][A-Za-z0-9_]*/g, current)}${match[4]}`;
  if ((match = new RegExp(`^(\\s*(?:VAL_|SIG_VALTYPE_)\\s+|\\s*CM_\\s+SG_\\s+|\\s*BA_\\s+"[^"]*"\\s+SG_\\s+|\\s*BA_REL_\\s+"[^"]*"\\s+BU_SG_REL_\\s+\\S+\\s+SG_\\s+)${id}(\\s[\\s\\S]*)$`).exec(statement))) return `${match[1]}${dbcId}${match[2]}`;
  return statement;
}

interface DbcName { readonly short: string; readonly long?: string; readonly original?: string }

/**
 * A DBC identifier for `value`, unique among `fullNames`. A name that is no identifier keeps its ASCII letters, digits
 * and underscores (or becomes `fallback` when none are left, or they start with a digit) and is returned as `original`.
 * One longer than 32 characters is shortened (unique among the written names), with the full one returned as `long`.
 */
function isDbcIdentifier(value: string): boolean { return /^[A-Za-z_][A-Za-z0-9_]*$/.test(value); }

function dbcName(value: string, fullNames: Set<string>, shortNames: Set<string>, fallback: string, reserved: ReadonlySet<string>): DbcName {
  const trimmed = value.trim(); const valid = isDbcIdentifier(trimmed);
  const ascii = trimmed.replace(/[^A-Za-z0-9_]/g, '');
  const base = valid ? trimmed : ascii && !/^\d/.test(ascii) ? ascii : fallback;
  let name = base; let suffix = 2;
  const taken = (candidate: string) => fullNames.has(candidate) || (!valid && reserved.has(candidate));
  while (taken(name)) name = `${base}_${suffix++}`; fullNames.add(name);
  let short = name.slice(0, DBC_NAME_LIMIT);
  for (let attempt = 2; shortNames.has(short); attempt++) short = `${name.slice(0, DBC_NAME_LIMIT - String(attempt).length - 1)}_${attempt}`;
  shortNames.add(short);
  return { short, ...(short === name ? {} : { long: name }), ...(valid || !trimmed ? {} : { original: value }) };
}

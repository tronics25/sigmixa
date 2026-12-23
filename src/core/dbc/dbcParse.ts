import type { Diagnostic } from '../diagnostics/diagnostic';
import { normalizeFrameDefinition, validateFrameDefinition, type DbcAttributes, type DbcAttributeValue, type ManualFrameDefinition, type ManualSignalDefinition, type MultiplexerRange } from '../manual/manualDefinition';
import { compactDbcDatabase, type DbcAttributeDefinition, type DbcAttributeObjectType, type DbcAttributeValueType, type DbcDatabase, type DbcEnvironmentVariable, type DbcNode, type DbcSourceEncoding, type DbcValueTable } from './database';
import { readDbcStatements, type DbcStatement } from './dbcStatements';
import { activationModel, isMultiplexer } from '../manual/frameActivation';
import { limitTags } from '../frame/frameTags';
import { j1939Pgn, j1939SourceAddress, matchesByPgn } from '../frame/j1939';
import {
  CONSUMED_FRAME_FORMATS, FRAME_TAGS, tagsLimitMessage, frameFormatName, INDEPENDENT_SIGNALS_ID, J1939_SOURCE, LONG_SYMBOL, NO_NODE, ORIGINAL_NAME, SIGNAL_ACTIVE_WHEN, dbcDiagnostic, dbcStartToManual, decodeDbcMessageId, frameKey, sendModeOfDbc, slug, unescapeDbc,
} from './dbcText';

export interface DbcImportResult {
  readonly frames: readonly ManualFrameDefinition[];
  /** Everything else the DBC holds; empty when it holds nothing besides Frames. */
  readonly database: DbcDatabase;
  readonly diagnostics: readonly Diagnostic[];
}

export interface DbcImportOptions {
  /** The encoding the text was read in (from `decodeDbcText`), kept in the database. */
  readonly encoding?: DbcSourceEncoding;
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
type SignalBuilder = Mutable<ManualSignalDefinition> & { attributes?: Record<string, DbcAttributeValue>; nodeAttributes?: Record<string, Record<string, DbcAttributeValue>> };
interface FrameBuilder {
  readonly line: number;
  readonly frame: Mutable<Omit<ManualFrameDefinition, 'signals'>> & { attributes?: Record<string, DbcAttributeValue>; nodeAttributes?: Record<string, Record<string, DbcAttributeValue>> };
  readonly signals: SignalBuilder[];
  readonly byName: Map<string, SignalBuilder>;
  /** The SG_ statement of each Signal, kept for a Signal that is left out. */
  readonly signalText: Map<SignalBuilder, DbcStatement>;
  /** Every Signal ID given in this Frame, left-out Signals included. */
  readonly ids: Set<string>;
  /** Signals with invalid selector dependencies, left out, by name. */
  readonly leftOut: Set<string>;
  readonly unsupported: DbcStatement[];
  readonly groups: { name: string; repetitions: number; signals: SignalBuilder[] }[];
  period?: number;
  sendType?: DbcAttributeValue;
  format?: string;
  /** SigMixaJ1939Source: the source address; null: any source (written as -1). */
  j1939Source?: number | null;
}

const NUMBER = '[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?';
const ID = '(0x[0-9a-fA-F]+|\\d+)';
const NAME = '([A-Za-z_][A-Za-z0-9_]*)';
const STRING = '"((?:\\\\.|[^"\\\\])*)"';
const VALUE = `("(?:\\\\.|[^"\\\\])*"|${NUMBER})`;
const SIGNAL = new RegExp(`^\\s*${NAME}\\s*(M|m\\d+(?:M)?)?\\s*:\\s*(\\d+)\\|(\\d+)@([01])([+-])\\s*\\(\\s*(${NUMBER})\\s*,\\s*(${NUMBER})\\s*\\)\\s*\\[\\s*(${NUMBER})\\s*\\|\\s*(${NUMBER})\\s*\\]\\s*${STRING}\\s*(.*)$`);
const MESSAGE = new RegExp(`^\\s*${ID}\\s+${NAME}\\s*:\\s*(\\d+)\\s+(\\S+)?`);
const ENVIRONMENT_VARIABLE = new RegExp(`^\\s*${NAME}\\s*:\\s*([012])\\s*\\[\\s*(${NUMBER})\\s*\\|\\s*(${NUMBER})\\s*\\]\\s*${STRING}\\s*(${NUMBER})\\s+(${NUMBER})\\s+(\\S+)\\s*([\\s\\S]*)$`);
const COMMENT = new RegExp(`^\\s*(?:(BU_)\\s+${NAME}|(BO_)\\s+${ID}|(SG_)\\s+${ID}\\s+${NAME}|(EV_)\\s+${NAME})?\\s*${STRING}\\s*$`);
const DEFINITION = /^\s*(?:(BU_|BO_|SG_|EV_)\s+)?"([^"]*)"\s+(INT|HEX|FLOAT|STRING|ENUM)\b([\s\S]*)$/;
const RELATION_DEFINITION = /^\s*(BU_SG_REL_|BU_BO_REL_|BU_EV_REL_)\s+"([^"]*)"\s+(INT|HEX|FLOAT|STRING|ENUM)\b([\s\S]*)$/;
const DEFAULT = new RegExp(`^\\s*"([^"]*)"\\s+${VALUE}\\s*$`);
const ATTRIBUTE = new RegExp(`^\\s*"([^"]*)"\\s+(?:(BU_)\\s+${NAME}\\s+|(BO_)\\s+${ID}\\s+|(SG_)\\s+${ID}\\s+${NAME}\\s+|(EV_)\\s+${NAME}\\s+)?${VALUE}\\s*$`);
const RELATION_ATTRIBUTE = new RegExp(`^\\s*"([^"]*)"\\s+(?:(BU_SG_REL_)\\s+${NAME}\\s+SG_\\s+${ID}\\s+${NAME}|(BU_BO_REL_)\\s+${NAME}\\s+${ID}|(BU_EV_REL_)\\s+${NAME}\\s+${NAME})\\s+${VALUE}\\s*$`);
const VALUE_LABELS = new RegExp(`^\\s*(?:${ID}\\s+${NAME}|${NAME})(?:\\s+([\\s\\S]*))?$`);
const SIGNAL_GROUP = new RegExp(`^\\s*${ID}\\s+${NAME}\\s+(\\d+)\\s*:\\s*([\\s\\S]*)$`);
const VALUE_TYPE = new RegExp(`^\\s*${ID}\\s+${NAME}\\s*:?\\s*(\\d+)\\s*$`);
const EXTENDED_MULTIPLEXING = new RegExp(`^\\s*${ID}\\s+${NAME}\\s+${NAME}\\s+([^;]+)$`);

/** Where each kind of statement is written on export: a Frame's left-out statements are sorted the same way. */
const SECTION_ORDER = ['SG_', 'BO_TX_BU_', 'CM_', 'BA_', 'BA_REL_', 'VAL_', 'SIG_GROUP_', 'SIG_VALTYPE_', 'SG_MUL_VAL_'];
const sectionRank = (keyword: string) => { const rank = SECTION_ORDER.indexOf(keyword); return rank < 0 ? SECTION_ORDER.length : rank; };
const DATABASE_KEYWORDS = new Set(['VERSION', 'NS_', 'BS_', 'BU_', 'VAL_TABLE_', 'BA_DEF_', 'BA_DEF_REL_', 'EV_', 'BO_', 'SG_']);
const LATER_KEYWORDS = new Set(['BO_TX_BU_', 'ENVVAR_DATA_', 'CM_', 'BA_', 'BA_REL_', 'VAL_', 'SIG_GROUP_', 'SIG_VALTYPE_']);

export function importDbc(source: string, sourceId = 'database.dbc', options: DbcImportOptions = {}): DbcImportResult {
  const diagnostics: Diagnostic[] = [];
  // Line breaks may be LF, CR LF or CR alone; line numbers below count the normalized text.
  const text = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const statements = readDbcStatements(text);
  const report = (statement: DbcStatement, code: string, message: string, severity: 'warning' | 'error' = 'warning') => diagnostics.push(dbcDiagnostic(sourceId, statement.line, code, message, severity));
  const unknown: DbcStatement[] = [];
  /** Kept verbatim (and reported) when it cannot be attached to what it refers to. */
  const keep = (statement: DbcStatement, code?: string, message?: string) => { unknown.push(statement); if (code && message) report(statement, code, message); };

  let version: string | undefined; let newSymbols: string[] | undefined; let bitTiming: string | undefined; let networkComment: string | undefined;
  const networkAttributes: Record<string, DbcAttributeValue> = {};
  const nodes: (Mutable<DbcNode> & { attributes?: Record<string, DbcAttributeValue> })[] = []; const nodeByName = new Map<string, typeof nodes[number]>();
  const valueTables: DbcValueTable[] = [];
  const definitions: Mutable<DbcAttributeDefinition>[] = []; const definitionByKey = new Map<string, Mutable<DbcAttributeDefinition>>();
  const variables: (Mutable<DbcEnvironmentVariable> & { attributes?: Record<string, DbcAttributeValue>; nodeAttributes?: Record<string, Record<string, DbcAttributeValue>> })[] = [];
  const variableByName = new Map<string, typeof variables[number]>();
  const builders: FrameBuilder[] = []; const builderByKey = new Map<string, FrameBuilder>();
  let independent: FrameBuilder | undefined;
  let current: FrameBuilder | undefined;
  const later: DbcStatement[] = []; const defaults: DbcStatement[] = []; const multiplexing: DbcStatement[] = [];

  // First the structure: nodes, tables, attribute definitions, environment variables, Frames and their Signals.
  for (const statement of statements) {
    const { keyword, body } = statement;
    if (keyword !== 'SG_' && keyword !== 'BO_' && !DATABASE_KEYWORDS.has(keyword)) {
      if (keyword === 'BA_DEF_DEF_' || keyword === 'BA_DEF_DEF_REL_') defaults.push(statement);
      else if (keyword === 'SG_MUL_VAL_') multiplexing.push(statement);
      else if (LATER_KEYWORDS.has(keyword)) later.push(statement);
      else keep(statement);
      continue;
    }
    if (!statement.terminated && keyword !== 'BO_' && keyword !== 'SG_') { keep(statement, 'DBC_STATEMENT_SYNTAX', `Unterminated ${keyword} statement; it was kept as written.`); continue; }
    switch (keyword) {
      case 'VERSION': { const match = new RegExp(`^\\s*${STRING}\\s*$`).exec(body); if (!match) keep(statement, 'DBC_STATEMENT_SYNTAX', 'Invalid VERSION; it was kept as written.'); else if (match[1]) version = unescapeDbc(match[1]); break; }
      case 'NS_': { const names = (body.includes(':') ? body.slice(body.indexOf(':') + 1) : body).match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []; if (names.length) newSymbols = names; break; }
      case 'BS_': { const value = body.replace(/^\s*:/, '').trim(); if (value) bitTiming = value; break; }
      case 'BU_': {
        for (const name of body.replace(/^\s*:/, '').trim().split(/\s+/).filter((item) => item && item !== NO_NODE)) {
          if (nodeByName.has(name)) continue;
          const node = { name }; nodes.push(node); nodeByName.set(name, node);
        }
        break;
      }
      case 'VAL_TABLE_': {
        const match = new RegExp(`^\\s*${NAME}\\s*([\\s\\S]*)$`).exec(body); const values = match ? parseValuePairs(match[2], {}) : undefined;
        if (!match || !values) { keep(statement, 'DBC_VALUE_TABLE_SYNTAX', 'Invalid VAL_TABLE_; it was kept as written.'); break; }
        if (valueTables.some((table) => table.name === match[1])) { keep(statement, 'DBC_VALUE_TABLE_DUPLICATE', `Value table ${match[1]} is defined twice; the second one was kept as written.`); break; }
        valueTables.push({ name: match[1], values });
        break;
      }
      case 'BA_DEF_': case 'BA_DEF_REL_': {
        const match = (keyword === 'BA_DEF_' ? DEFINITION : RELATION_DEFINITION).exec(body); const definition = match ? parseDefinition((match[1] ?? '') as DbcAttributeObjectType, match[2], match[3] as DbcAttributeValueType, match[4]) : undefined;
        if (!definition) { keep(statement, 'DBC_ATTRIBUTE_SYNTAX', `Invalid ${keyword}; it was kept as written.`); break; }
        const key = `${definition.objectType} ${definition.name}`;
        if (definitionByKey.has(key)) { keep(statement, 'DBC_ATTRIBUTE_DUPLICATE', `Attribute ${definition.name} is defined twice; the second definition was kept as written.`); break; }
        definitions.push(definition); definitionByKey.set(key, definition);
        break;
      }
      case 'EV_': {
        const match = ENVIRONMENT_VARIABLE.exec(body);
        if (!match) { keep(statement, 'DBC_ENVIRONMENT_VARIABLE_SYNTAX', 'Invalid EV_; it was kept as written.'); break; }
        if (variableByName.has(match[1])) { keep(statement, 'DBC_ENVIRONMENT_VARIABLE_DUPLICATE', `Environment variable ${match[1]} is defined twice; the second one was kept as written.`); break; }
        const variable = {
          name: match[1], type: Number(match[2]) as 0 | 1 | 2, minimum: Number(match[3]), maximum: Number(match[4]), unit: unescapeDbc(match[5]),
          initialValue: Number(match[6]), id: Number(match[7]), accessType: match[8], accessNodes: nodeList(match[9]),
        };
        variables.push(variable); variableByName.set(variable.name, variable);
        break;
      }
      case 'BO_': {
        current = undefined;
        const message = MESSAGE.exec(body);
        if (!message) { report(statement, 'DBC_MESSAGE_SYNTAX', 'Unsupported or invalid DBC message definition.', 'error'); break; }
        const rawId = Number(message[1]); const transmitter = message[4] && message[4] !== NO_NODE ? message[4] : undefined;
        const builder = (frame: FrameBuilder['frame']): FrameBuilder => ({ line: statement.line, frame, signals: [], byName: new Map(), signalText: new Map(), ids: new Set(), leftOut: new Set(), unsupported: [], groups: [] });
        if (rawId === INDEPENDENT_SIGNALS_ID) {
          independent ??= builder({ id: 'dbc-independent', canId: 0, extended: true, name: message[2], frameLength: Number(message[3]) });
          current = independent; break;
        }
        const decoded = decodeDbcMessageId(rawId);
        if (!decoded) { report(statement, 'DBC_MESSAGE_ID', `Message ${message[2]} has an invalid DBC CAN ID.`, 'error'); break; }
        if (rawId > 0x7ff && rawId < 0x80000000) report(statement, 'DBC_EXTENDED_ID_INFERRED', `Message ${message[2]} omits the DBC extended-ID flag; it was inferred from its CAN ID.`);
        current = builder({ id: frameId(decoded.canId, decoded.extended), canId: decoded.canId, extended: decoded.extended, name: message[2], frameLength: Number(message[3]), ...(transmitter ? { transmitter } : {}) });
        builders.push(current);
        const key = frameKey(decoded.canId, decoded.extended); if (!builderByKey.has(key)) builderByKey.set(key, current);
        break;
      }
      case 'SG_': {
        if (!current) { report(statement, 'DBC_SIGNAL_WITHOUT_MESSAGE', 'Signal definition appears before a message definition.', 'error'); break; }
        const signal = SIGNAL.exec(body);
        if (!signal) { report(statement, 'DBC_SIGNAL_SYNTAX', 'Unsupported or invalid DBC Signal definition.', 'error'); break; }
        const marker = signal[2];
        const startBit = Number(signal[3]); const lengthBits = Number(signal[4]); const byteOrder = signal[5] === '1' ? 'little' : 'big';
        const scale = Number(signal[7]); const offset = Number(signal[8]); const minimum = Number(signal[9]); const maximum = Number(signal[10]);
        if (scale === 0 || ![scale, offset, minimum, maximum].every(Number.isFinite)) { report(statement, 'DBC_SIGNAL_CONVERSION', `Signal ${signal[1]} has an invalid conversion. Scale must be non-zero and all values finite.`, 'error'); break; }
        const idBase = current === independent ? `dbc-independent-${slug(signal[1])}` : `dbc-${current.frame.extended ? 'e' : 's'}-${current.frame.canId.toString(16)}-${slug(signal[1])}`;
        let id = idBase; let suffix = 2; while (current.ids.has(id)) id = `${idBase}-${suffix++}`; current.ids.add(id);
        const selector = marker ? /^m(\d+)/.exec(marker)?.[1] : undefined;
        const receivers = nodeList(signal[12]);
        const definition: SignalBuilder = {
          id, name: signal[1], unit: unescapeDbc(signal[11]), ...dbcStartToManual(startBit, byteOrder), lengthBits,
          signedness: signal[6] === '-' ? 'signed' : 'unsigned', byteOrder,
          conversion: { type: 'scale-offset', lsb: scale, lsbText: signal[7], offset }, minimum, maximum,
          multiplexing: marker === 'M' ? { type: 'multiplexer' } : selector !== undefined ? { type: 'conditional',
            ranges: [{ from: Number(selector), to: Number(selector) }], ...(marker?.endsWith('M') ? { isMultiplexer: true } : {}) } : undefined,
          ...(receivers.length ? { receivers } : {}),
        };
        if (marker) current.frame.multiplexing = true; else current.frame.multiplexing ||= false;
        current.signals.push(definition); current.signalText.set(definition, statement);
        if (!current.byName.has(definition.name)) current.byName.set(definition.name, definition);
        break;
      }
    }
  }

  const findFrame = (idText: string): FrameBuilder | undefined => {
    const raw = Number(idText); if (raw === INDEPENDENT_SIGNALS_ID) return independent;
    const decoded = decodeDbcMessageId(raw); return decoded ? builderByKey.get(frameKey(decoded.canId, decoded.extended)) : undefined;
  };
  /** A Signal reference: the Signal, or 'left-out' when it is one of nested multiplexing (the statement then stays with its Frame). */
  const findSignal = (statement: DbcStatement, idText: string, name: string): SignalBuilder | 'left-out' | undefined => {
    const frame = findFrame(idText); if (!frame) return undefined;
    if (frame.leftOut.has(name)) { frame.unsupported.push(statement); return 'left-out'; }
    return frame.byName.get(name);
  };
  const definitionOf = (objectType: DbcAttributeObjectType, name: string) => definitionByKey.get(`${objectType} ${name}`);
  /** An attribute value as written, in its definition's type: an ENUM index becomes the value's name. */
  const attributeValue = (statement: DbcStatement, definition: DbcAttributeDefinition | undefined, written: string): DbcAttributeValue => {
    const value = parseValue(written);
    if (definition?.valueType !== 'ENUM' || typeof value !== 'number') return value;
    const name = definition.values?.[value];
    if (name === undefined) report(statement, 'DBC_ATTRIBUTE_VALUE', `${definition.name}: ${value} is not a value of its ENUM; it was kept as written.`);
    return name ?? value;
  };

  // Attribute defaults, which need the definitions.
  let defaultPeriod: number | undefined; let defaultSendType: DbcAttributeValue | undefined; let defaultFormat: DbcAttributeValue | undefined;
  for (const statement of defaults) {
    const match = DEFAULT.exec(statement.body);
    if (!match) { keep(statement, 'DBC_ATTRIBUTE_SYNTAX', `Invalid ${statement.keyword}; it was kept as written.`); continue; }
    const relation = statement.keyword === 'BA_DEF_DEF_REL_';
    const targets = definitions.filter((definition) => definition.name === match[1] && (definition.objectType.endsWith('_REL_') === relation));
    const value = attributeValue(statement, targets[0], match[2]);
    const frameDefault = !relation && (!targets.length || targets.some(target => target.objectType === 'BO_'));
    if (frameDefault && match[1] === 'GenMsgCycleTime') defaultPeriod = Number(value);
    if (frameDefault && match[1] === 'GenMsgSendType') defaultSendType = value;
    if (frameDefault && match[1] === 'VFrameFormat') defaultFormat = value;
    if (!targets.length) {
      if (!relation && ['GenMsgCycleTime', 'GenMsgSendType', 'VFrameFormat'].includes(match[1])) continue;
      keep(statement, 'DBC_ATTRIBUTE_UNDEFINED', `The default of attribute ${match[1]} has no BA_DEF_; it was kept as written.`); continue;
    }
    for (const definition of targets) definition.default = value;
  }

  // SG_MUL_VAL_ ties a Signal to its direct Multiplexer, which can itself depend on an outer selector.
  const selections = new Map<FrameBuilder, { readonly statement: DbcStatement; readonly target: SignalBuilder; readonly selector: SignalBuilder; readonly ranges: readonly MultiplexerRange[] }[]>();
  for (const statement of multiplexing) {
    const match = EXTENDED_MULTIPLEXING.exec(statement.body);
    const frame = match ? findFrame(match[1]) : undefined;
    if (!match || !frame || frame === independent) { keep(statement, 'DBC_MULTIPLEXING_FRAME', 'Extended multiplexing references an unknown Frame.'); continue; }
    const target = frame.byName.get(match[2]); const selector = frame.byName.get(match[3]); const ranges = parseDbcMuxRanges(match[4]);
    if (!target || !selector || !ranges) { keep(statement, 'DBC_MULTIPLEXING_REFERENCE', 'Extended multiplexing contains an invalid Signal reference or value range.'); continue; }
    selections.set(frame, [...(selections.get(frame) ?? []), { statement, target, selector, ranges }]);
  }
  for (const [frame, entries] of selections) {
    const selectors = new Set(entries.map(entry => entry.selector));
    // A selector referenced by SG_MUL_VAL_ acts as a Multiplexer even if a writer omitted its M marker.
    for (const signal of selectors) {
      if (!signal.multiplexing) signal.multiplexing = { type: 'multiplexer' };
      else if (signal.multiplexing.type === 'conditional') signal.multiplexing = { ...signal.multiplexing, isMultiplexer: true };
    }
    const targets = new Set(entries.map(entry => entry.target));
    const roots = frame.signals.filter(signal => signal.multiplexing?.type === 'multiplexer' && !targets.has(signal));
    const first = new Map<SignalBuilder, SignalBuilder>();
    const invalid = new Set<SignalBuilder>();
    for (const { statement, target, selector, ranges } of entries) {
      const previous = first.get(target);
      if (previous && previous !== selector) {
        invalid.add(target);
        report(statement, 'DBC_MULTIPLEXING_REFERENCE', `${frame.frame.name}: Signal ${target.name} has multiple direct Multiplexers.`);
        continue;
      }
      const nested = selectors.has(target) || isMultiplexer(target);
      const previousRanges = previous && target.multiplexing?.type === 'conditional' ? target.multiplexing.ranges : [];
      target.multiplexing = { type: 'conditional', ranges: [...previousRanges, ...ranges],
        ...(roots.length !== 1 || selector !== roots[0] || nested ? { selectorId: selector.id } : {}),
        ...(nested ? { isMultiplexer: true } : {}) };
      first.set(target, selector);
      frame.frame.multiplexing = true;
    }
    const activation = activationModel(frame.signals);
    for (const signal of frame.signals) if (activation.hasCycle(signal)) {
      invalid.add(signal);
      report(frame.signalText.get(signal)!, 'DBC_MULTIPLEXING_REFERENCE', `${frame.frame.name}: Signal ${signal.name} has a cyclic Multiplexer dependency.`);
    }
    // Preserve malformed branches verbatim. Excluding descendants avoids selecting them using a missing switch.
    for (let changed = true; changed;) {
      changed = false;
      for (const { target, selector } of entries) if (!invalid.has(target) && invalid.has(selector)) { invalid.add(target); changed = true; }
    }
    for (const signal of invalid) {
      frame.leftOut.add(signal.name); frame.unsupported.push(frame.signalText.get(signal)!); frame.byName.delete(signal.name);
    }
    for (const entry of entries) if (invalid.has(entry.target)) frame.unsupported.push(entry.statement);
    if (invalid.size) frame.signals.splice(0, frame.signals.length, ...frame.signals.filter(signal => !invalid.has(signal)));
  }

  // Everything that refers to Frames, Signals, nodes and environment variables.
  const nodeAttributesOf = (owner: { nodeAttributes?: Record<string, Record<string, DbcAttributeValue>> }, node: string) =>
    ((owner.nodeAttributes ??= Object.create(null))[node] ??= Object.create(null));
  // Full names: System…LongSymbol, and SigMixaOriginalName (which wins: it holds a name that is no DBC identifier at all).
  const renames = { node: new Map<string, string>(), variable: new Map<string, string>(), originalNode: new Map<string, string>(), originalVariable: new Map<string, string>() };
  const signalRenames: [SignalBuilder, string, boolean][] = []; const frameRenames: [FrameBuilder, string, boolean][] = [];
  const isName = (name: string, longSymbol: string, value: DbcAttributeValue): value is string => (name === longSymbol || name === ORIGINAL_NAME) && typeof value === 'string' && value !== '';
  for (const statement of later) {
    const { keyword, body } = statement;
    if (!statement.terminated && keyword !== 'VAL_') { keep(statement, 'DBC_STATEMENT_SYNTAX', `Unterminated ${keyword} statement; it was kept as written.`); continue; }
    switch (keyword) {
      case 'BO_TX_BU_': {
        const match = new RegExp(`^\\s*${ID}\\s*:\\s*([\\s\\S]*)$`).exec(body); const frame = match ? findFrame(match[1]) : undefined;
        if (!match || !frame || frame === independent) { keep(statement, 'DBC_TRANSMITTER_REFERENCE', 'BO_TX_BU_ references an unknown Frame; it was kept as written.'); break; }
        const extra = nodeList(match[2]); if (extra.length) frame.frame.extraTransmitters = [...(frame.frame.extraTransmitters ?? []), ...extra];
        break;
      }
      case 'ENVVAR_DATA_': {
        const match = new RegExp(`^\\s*${NAME}\\s*:\\s*(\\d+)\\s*$`).exec(body); const variable = match ? variableByName.get(match[1]) : undefined;
        if (!match || !variable) { keep(statement, 'DBC_ENVIRONMENT_VARIABLE_REFERENCE', 'ENVVAR_DATA_ references an unknown environment variable; it was kept as written.'); break; }
        variable.dataSize = Number(match[2]);
        break;
      }
      case 'CM_': {
        const match = COMMENT.exec(body);
        if (!match) { keep(statement, 'DBC_COMMENT_SYNTAX', 'Invalid CM_; it was kept as written.'); break; }
        const comment = unescapeDbc(match[10]);
        if (match[1]) { const node = nodeByName.get(match[2]); if (node) node.comment = comment; else keep(statement, 'DBC_COMMENT_REFERENCE', `A comment references an unknown node ${match[2]}; it was kept as written.`); }
        else if (match[3]) { const frame = findFrame(match[4]); if (frame && frame !== independent) frame.frame.comment = comment; else keep(statement, 'DBC_COMMENT_REFERENCE', 'A comment references an unknown Frame; it was kept as written.'); }
        else if (match[5]) { const signal = findSignal(statement, match[6], match[7]); if (signal === 'left-out') break; if (signal) signal.comment = comment; else keep(statement, 'DBC_COMMENT_REFERENCE', `A comment references an unknown Signal ${match[7]}; it was kept as written.`); }
        else if (match[8]) { const variable = variableByName.get(match[9]); if (variable) variable.comment = comment; else keep(statement, 'DBC_COMMENT_REFERENCE', `A comment references an unknown environment variable ${match[9]}; it was kept as written.`); }
        else networkComment = comment;
        break;
      }
      case 'BA_': {
        const match = ATTRIBUTE.exec(body);
        if (!match) { keep(statement, 'DBC_ATTRIBUTE_SYNTAX', 'Invalid BA_; it was kept as written.'); break; }
        const name = match[1]; const objectType = (match[2] ?? match[4] ?? match[6] ?? match[9] ?? '') as DbcAttributeObjectType;
        const definition = definitionOf(objectType, name); const value = attributeValue(statement, definition, match[11]);
        const undefinedAttribute = () => { if (!definition) report(statement, 'DBC_ATTRIBUTE_UNDEFINED', `Attribute ${name} has no BA_DEF_; its value was kept as written.`); };
        if (objectType === 'BO_') {
          const frame = findFrame(match[5]);
          if (!frame || frame === independent) { keep(statement, 'DBC_ATTRIBUTE_REFERENCE', `Attribute ${name} references an unknown Frame; it was kept as written.`); break; }
          if (name === 'GenMsgCycleTime') { frame.period = Number(value); break; }
          if (name === 'GenMsgSendType') { frame.sendType = value; if (typeof value !== 'string') undefinedAttribute(); break; }
          if (name === J1939_SOURCE && definition) { const source = Number(value); frame.j1939Source = Number.isInteger(source) && source >= 0 && source <= 0xff ? source : null; break; }
          if (name === FRAME_TAGS && typeof value === 'string') { const { tags, dropped } = limitTags(value.split(',')); if (dropped.length) report(statement, 'DBC_FRAME_TAGS_LIMIT', tagsLimitMessage(frame.frame.name, dropped)); if (tags.length) frame.frame.tags = tags; else delete frame.frame.tags; break; }
          if (name === 'VFrameFormat') { const format = frameFormatName(value, definition); if (format && CONSUMED_FRAME_FORMATS[format]) { frame.format = format; break; } }
          if (isName(name, LONG_SYMBOL.frame, value)) { frameRenames.push([frame, value, name === ORIGINAL_NAME]); break; }
          undefinedAttribute(); (frame.frame.attributes ??= {})[name] = value;
        } else if (objectType === 'SG_') {
          const signal = findSignal(statement, match[7], match[8]); if (signal === 'left-out') break;
          if (!signal) { keep(statement, 'DBC_ATTRIBUTE_REFERENCE', `Attribute ${name} references an unknown Signal ${match[8]}; it was kept as written.`); break; }
          if (name === SIGNAL_ACTIVE_WHEN && typeof value === 'string' && findFrame(match[7]) !== independent) {
            if (value.trim()) { signal.activeWhen = value; findFrame(match[7])!.frame.multiplexing = true; }
            break;
          }
          if (isName(name, LONG_SYMBOL.signal, value)) { signalRenames.push([signal, value, name === ORIGINAL_NAME]); break; }
          undefinedAttribute(); (signal.attributes ??= {})[name] = value;
        } else if (objectType === 'BU_') {
          const node = nodeByName.get(match[3]);
          if (!node) { keep(statement, 'DBC_ATTRIBUTE_REFERENCE', `Attribute ${name} references an unknown node ${match[3]}; it was kept as written.`); break; }
          if (isName(name, LONG_SYMBOL.node, value)) { (name === ORIGINAL_NAME ? renames.originalNode : renames.node).set(node.name, value); break; }
          undefinedAttribute(); (node.attributes ??= {})[name] = value;
        } else if (objectType === 'EV_') {
          const variable = variableByName.get(match[10]);
          if (!variable) { keep(statement, 'DBC_ATTRIBUTE_REFERENCE', `Attribute ${name} references an unknown environment variable ${match[10]}; it was kept as written.`); break; }
          if (isName(name, LONG_SYMBOL.environmentVariable, value)) { (name === ORIGINAL_NAME ? renames.originalVariable : renames.variable).set(variable.name, value); break; }
          undefinedAttribute(); (variable.attributes ??= {})[name] = value;
        } else { undefinedAttribute(); networkAttributes[name] = value; }
        break;
      }
      case 'BA_REL_': {
        const match = RELATION_ATTRIBUTE.exec(body);
        if (!match) { keep(statement, 'DBC_ATTRIBUTE_SYNTAX', 'Invalid BA_REL_; it was kept as written.'); break; }
        const name = match[1]; const objectType = (match[2] ?? match[6] ?? match[9]) as DbcAttributeObjectType;
        const definition = definitionOf(objectType, name); const value = attributeValue(statement, definition, match[12]);
        let owner: { nodeAttributes?: Record<string, Record<string, DbcAttributeValue>> } | undefined; let node: string;
        if (match[2]) { node = match[3]; const signal = findSignal(statement, match[4], match[5]); if (signal === 'left-out') break; owner = signal; }
        else if (match[6]) { node = match[7]; const frame = findFrame(match[8]); owner = frame && frame !== independent ? frame.frame : undefined; }
        else { node = match[10]; owner = variableByName.get(match[11]); }
        if (!owner) { keep(statement, 'DBC_ATTRIBUTE_REFERENCE', `Attribute ${name} references an unknown object; it was kept as written.`); break; }
        if (!definition) report(statement, 'DBC_ATTRIBUTE_UNDEFINED', `Attribute ${name} has no BA_DEF_REL_; its value was kept as written.`);
        nodeAttributesOf(owner, node)[name] = value;
        break;
      }
      case 'VAL_': {
        // A semicolon inside a quoted label is not a terminator; records may span lines.
        const match = statement.terminated ? VALUE_LABELS.exec(body) : undefined;
        if (!match) { report(statement, 'DBC_VALUE_LABEL_SYNTAX', 'Invalid or unterminated VAL_ record.', 'error'); break; }
        if (match[3]) {
          const variable = variableByName.get(match[3]); const values = variable ? parseValuePairs(match[4] ?? '', { ...variable.valueLabels }) : undefined;
          if (!variable) { keep(statement, 'DBC_VALUE_LABEL_REFERENCE', `Value labels reference an unknown environment variable ${match[3]}.`); break; }
          if (!values) { report(statement, 'DBC_VALUE_LABEL_SYNTAX', `${variable.name}: invalid or duplicate value in VAL_.`, 'error'); break; }
          variable.valueLabels = values; break;
        }
        const target = findSignal(statement, match[1], match[2]); if (target === 'left-out') break;
        if (!target) { keep(statement, 'DBC_VALUE_LABEL_REFERENCE', `Value labels reference an unknown Signal ${match[2]}.`); break; }
        const values = parseValuePairs(match[4] ?? '', { ...target.valueLabels });
        if (!values) { report(statement, 'DBC_VALUE_LABEL_SYNTAX', `${target.name}: invalid or duplicate RAW value in VAL_.`, 'error'); break; }
        target.valueLabels = values;
        break;
      }
      case 'SIG_GROUP_': {
        const match = SIGNAL_GROUP.exec(body); const frame = match ? findFrame(match[1]) : undefined;
        if (!match || !frame || frame === independent) { keep(statement, 'DBC_SIGNAL_GROUP_REFERENCE', 'SIG_GROUP_ references an unknown Frame; it was kept as written.'); break; }
        const names = match[4].split(/[\s,]+/).filter(Boolean);
        if (names.some((name) => frame.leftOut.has(name))) { frame.unsupported.push(statement); break; }
        const signals = names.flatMap((name) => { const signal = frame.byName.get(name); if (!signal) report(statement, 'DBC_SIGNAL_GROUP_REFERENCE', `Signal group ${match[2]} references an unknown Signal ${name}; it was left out of the group.`); return signal ? [signal] : []; });
        frame.groups.push({ name: match[2], repetitions: Number(match[3]), signals });
        break;
      }
      case 'SIG_VALTYPE_': {
        // SIG_VALTYPE_ <message> <signal> : 1 (float, 32 bits) | 2 (double, 64 bits); a Signal without one is an integer.
        const match = VALUE_TYPE.exec(body); const target = match ? findSignal(statement, match[1], match[2]) : undefined;
        if (target === 'left-out') break;
        if (!match || !target) { keep(statement, 'DBC_VALUE_TYPE_REFERENCE', `SIG_VALTYPE_ references an unknown Signal ${match?.[2] ?? ''}.`); break; }
        const type = Number(match[3]); if (type === 0) break;
        if ((type !== 1 && type !== 2) || target.lengthBits !== (type === 1 ? 32 : 64)) { report(statement, 'DBC_VALUE_TYPE_INVALID', `${target.name}: SIG_VALTYPE_ ${type} does not match its ${target.lengthBits}-bit length.`, 'error'); break; }
        target.signedness = 'float';
        break;
      }
    }
  }

  // The full names of System…LongSymbol replace the shortened DBC names (Signal IDs keep the DBC name, as before).
  for (const original of [false, true]) {
    for (const [signal, name, isOriginal] of signalRenames) if (isOriginal === original) signal.name = name;
    for (const [frame, name, isOriginal] of frameRenames) if (isOriginal === original) frame.frame.name = name;
  }
  const nodeName = (name: string) => renames.originalNode.get(name) ?? renames.node.get(name) ?? name;
  const renameNodes = (record: Record<string, Record<string, DbcAttributeValue>> | undefined) =>
    record && Object.fromEntries(Object.entries(record).map(([key, value]) => [nodeName(key), { ...value }]));
  for (const node of nodes) node.name = nodeName(node.name);
  for (const variable of variables) { variable.name = renames.originalVariable.get(variable.name) ?? renames.variable.get(variable.name) ?? variable.name; variable.accessNodes = variable.accessNodes.map(nodeName); variable.nodeAttributes = renameNodes(variable.nodeAttributes); }

  // Values in tables: a Signal whose labels are exactly a VAL_TABLE_ took them from it.
  const tableOf = new Map<string, string>(); for (const table of valueTables) { const key = labelsKey(table.values); if (!tableOf.has(key)) tableOf.set(key, table.name); }
  const finishSignal = (signal: SignalBuilder): ManualSignalDefinition => {
    if (signal.receivers) signal.receivers = signal.receivers.map(nodeName);
    if (signal.nodeAttributes) signal.nodeAttributes = renameNodes(signal.nodeAttributes);
    const table = signal.valueLabels && tableOf.size ? tableOf.get(labelsKey(signal.valueLabels)) : undefined; if (table) signal.valueTableName = table;
    return signal;
  };

  const frames: ManualFrameDefinition[] = [];
  for (const builder of builders) {
    const { frame } = builder;
    // VFrameFormat describes the wire format and whether a Frame also matches by J1939 PGN.
    const storedFormat = frame.attributes?.VFrameFormat;
    const format = builder.format ?? frameFormatName(storedFormat ?? defaultFormat, definitionOf('BO_', 'VFrameFormat'));
    const consumed = format ? CONSUMED_FRAME_FORMATS[format] : undefined;
    if (!consumed && storedFormat === undefined && defaultFormat !== undefined) {
      (frame.attributes ??= {}).VFrameFormat = defaultFormat;
    }
    // A J1939 network (ProtocolType) makes its extended Frames J1939 unless a Frame format says otherwise.
    if (format === 'J1939PG' || (format === undefined && networkAttributes.ProtocolType === 'J1939' && frame.extended)) frame.j1939 = true;
    if (consumed?.fd && frame.frameLength <= 8) frame.canFd = true;
    if ((consumed?.extended || frame.j1939) && !frame.extended) {
      const hex = frame.canId.toString(16); const before = `dbc-s-${hex}-`; frame.extended = true; frame.id = frameId(frame.canId, true);
      for (const signal of builder.signals) {
        if (signal.id.startsWith(before)) signal.id = `dbc-e-${hex}-${signal.id.slice(before.length)}`;
        const mux = signal.multiplexing;
        if (mux?.type === 'conditional' && mux.selectorId?.startsWith(before))
          signal.multiplexing = { ...mux, selectorId: `dbc-e-${hex}-${mux.selectorId.slice(before.length)}` };
      }
    }
    // GenMsgCycleTime (ms) is the Frame's expected period; the attribute's default applies to Frames without their own value.
    const period = builder.period ?? defaultPeriod;
    if (period !== undefined && Number.isFinite(period) && period > 0) frame.expectedPeriodMs = period;
    // GenMsgSendType is the Frame's send mode. Its values are indexes into the attribute's ENUM (or, by some tools, the names).
    // The name is kept only to be written back as it was.
    const sendType = builder.sendType ?? defaultSendType;
    const mode = typeof sendType === 'string' ? sendModeOfDbc(sendType) : undefined; if (mode) frame.sendMode = mode;
    if (builder.sendType !== undefined) (frame.attributes ??= {}).GenMsgSendType = builder.sendType;
    if (frame.transmitter) frame.transmitter = nodeName(frame.transmitter);
    if (frame.extraTransmitters) frame.extraTransmitters = frame.extraTransmitters.map(nodeName);
    if (frame.nodeAttributes) frame.nodeAttributes = renameNodes(frame.nodeAttributes);
    const signals = builder.signals.map(finishSignal);
    if (builder.groups.length) frame.signalGroups = builder.groups.map((group) => ({ name: group.name, repetitions: group.repetitions, signalIds: group.signals.map((signal) => signal.id) }));
    if (builder.unsupported.length) frame.unsupportedStatements = [...builder.unsupported].sort((left, right) => sectionRank(left.keyword) - sectionRank(right.keyword) || left.index - right.index).map((statement) => statement.text);
    frames.push(normalizeFrameDefinition({ ...frame, signals }));
  }
  // The source of J1939 Frames: SigMixaJ1939Source, else each its own where Frames of one PGN come from different sources.
  const byPgn = new Map<number, number[]>();
  frames.forEach((frame, index) => { if (matchesByPgn(frame)) { const pgn = j1939Pgn(frame.canId); byPgn.set(pgn, [...byPgn.get(pgn) ?? [], index]); } });
  for (const indexes of byPgn.values()) {
    const several = new Set(indexes.map((index) => j1939SourceAddress(frames[index].canId))).size > 1;
    for (const index of indexes) {
      const stored = builders[index].j1939Source; const frame = frames[index];
      const source = stored !== undefined ? stored ?? undefined : several ? j1939SourceAddress(frame.canId) : undefined;
      if (source !== undefined) frames[index] = { ...frame, j1939Source: source };
    }
  }
  const validFrames = frames.filter((frame) => {
    const validation = validateFrameDefinition(frame);
    if (validation.valid) return true;
    diagnostics.push(...validation.diagnostics.map((item, index) => ({ ...item, id: `dbc:${frame.id}:${item.code}:${index}`, location: { sourceId } })));
    return false;
  });
  const database = compactDbcDatabase({
    version, newSymbols, bitTiming, comment: networkComment,
    attributes: Object.keys(networkAttributes).length ? networkAttributes : undefined,
    nodes: nodes.length ? nodes : undefined,
    valueTables: valueTables.length ? valueTables : undefined,
    attributeDefinitions: definitions.length ? definitions : undefined,
    environmentVariables: variables.length ? variables : undefined,
    independentSignals: independent?.signals.length ? independent.signals.map(finishSignal) : undefined,
    unknownStatements: unknown.length ? unknown.sort((left, right) => left.index - right.index).map((statement) => statement.text) : undefined,
    sourceEncoding: options.encoding,
  }) ?? {};
  return { frames: validFrames, database, diagnostics };
}

function frameId(canId: number, extended: boolean): string { return `dbc-${extended ? 'e' : 's'}-${canId.toString(16)}`; }
function nodeList(text: string | undefined): string[] { return (text ?? '').split(/[\s,]+/).filter((name) => name && name !== NO_NODE); }
function parseValue(written: string): DbcAttributeValue { return written.startsWith('"') ? unescapeDbc(written.slice(1, -1)) : Number(written); }
function labelsKey(labels: Readonly<Record<string, string>>): string { return JSON.stringify(Object.entries(labels).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)); }

/** RAW value / label pairs added to `values`; undefined when the text is not pairs or repeats a value. */
const VALUE_PAIR = /\s*([+-]?\d+)\s+"((?:\\.|[^"\\])*)"\s*/y;
function parseValuePairs(text: string, values: Record<string, string>): Record<string, string> | undefined {
  const end = text.trimEnd().length; VALUE_PAIR.lastIndex = 0;
  while (VALUE_PAIR.lastIndex < end) {
    const pair = VALUE_PAIR.exec(text);
    if (!pair) return undefined;
    const key = pair[1].length < 16 ? String(Number(pair[1])) : BigInt(pair[1]).toString();
    if (Object.prototype.hasOwnProperty.call(values, key)) return undefined;
    values[key] = pair[2].includes('\\') ? unescapeDbc(pair[2]) : pair[2];
  }
  return values;
}

function parseDefinition(objectType: DbcAttributeObjectType, name: string, valueType: DbcAttributeValueType, parameters: string): Mutable<DbcAttributeDefinition> | undefined {
  if (valueType === 'STRING') return parameters.trim() ? undefined : { name, objectType, valueType };
  if (valueType === 'ENUM') {
    const values = [...parameters.matchAll(/"((?:\\.|[^"\\])*)"/g)].map((item) => unescapeDbc(item[1]));
    if (parameters.replace(/"((?:\\.|[^"\\])*)"/g, '').replace(/[\s,]/g, '')) return undefined;
    return { name, objectType, valueType, values };
  }
  const match = new RegExp(`^\\s*(?:(${NUMBER})\\s+(${NUMBER}))?\\s*$`).exec(parameters);
  if (!match) return undefined;
  return { name, objectType, valueType, ...(match[1] === undefined ? {} : { minimum: Number(match[1]), maximum: Number(match[2]) }) };
}

function parseDbcMuxRanges(text: string): readonly { from: number; to: number }[] | undefined {
  const ranges: Array<{ from: number; to: number }> = [];
  for (const part of text.split(',')) { const match = /^\s*(\d+)\s*(?:-\s*(\d+))?\s*$/.exec(part); if (!match) return undefined; const from = Number(match[1]); const to = Number(match[2] ?? match[1]); if (from > to) return undefined; ranges.push({ from, to }); }
  return ranges.length ? ranges : undefined;
}

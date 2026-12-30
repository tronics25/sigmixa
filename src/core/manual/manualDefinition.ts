import type { SendMode } from '../timing/sendingPattern';
import type { Diagnostic } from '../diagnostics/diagnostic';
import { createDiagnostic } from '../diagnostics/diagnostic';
import type { SignalDefinition } from '../signal/signal';
import { parseResolution } from './resolution';
import { compileExpression } from '../calculation/expression';
import { validateE2E, type E2EConfig } from '../e2e/e2e';
import { hasDestination, matchesByPgn, usesJ1939 } from '../frame/j1939';
import { activationModel, isMultiplexer } from './frameActivation';

export type ByteOrder = 'little' | 'big';
/** `float`: an IEEE 754 value of 32 or 64 bits (DBC SIG_VALTYPE_ 1 / 2). */
export type SignalSignedness = 'unsigned' | 'signed' | 'float';

/** A DBC attribute value: an ENUM value is kept as its value name (not its index); INT, HEX and FLOAT as numbers. */
export type DbcAttributeValue = string | number;
export type DbcAttributes = Readonly<Record<string, DbcAttributeValue>>;
export type DbcNodeAttributes = Readonly<Record<string, DbcAttributes>>;

export interface ManualConversion {
  readonly type: 'scale-offset';
  readonly lsb: number;
  readonly lsbText: string;
  readonly offset: number;
}

export interface ManualSignalDefinition {
  readonly id: string;
  readonly name: string;
  readonly unit: string;
  readonly byteOffset: number;
  readonly bitOffset: number;
  readonly lengthBits: number;
  readonly signedness: SignalSignedness;
  readonly byteOrder: ByteOrder;
  readonly conversion: ManualConversion;
  /** Decimal RAW integer keys (before Scale/Offset), preserved losslessly. */
  readonly valueLabels?: Readonly<Record<string, string>>;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly multiplexing?: { readonly type: 'multiplexer' } | {
    readonly type: 'conditional'; readonly ranges: readonly MultiplexerRange[];
    /** Direct selector by internal Signal ID. Older definitions use the frame's sole top-level selector. */
    readonly selectorId?: string;
    readonly isMultiplexer?: boolean;
  };
  /** Additional condition evaluated against values extracted from this same received frame. */
  readonly activeWhen?: string;
  /** DBC: the nodes that receive the Signal (SG_ receivers, without Vector__XXX). */
  readonly receivers?: readonly string[];
  /** DBC: CM_ SG_. */
  readonly comment?: string;
  /** DBC: BA_ … SG_. */
  readonly attributes?: DbcAttributes;
  /** DBC: BA_REL_ … BU_SG_REL_, by node. */
  readonly nodeAttributes?: DbcNodeAttributes;
  /** DBC: the VAL_TABLE_ the value labels came from; the labels themselves are `valueLabels`. */
  readonly valueTableName?: string;
  /** Explicit workspace table selection. Preserve individual labels for switching back. */
  readonly labelSource?: { readonly table: string; readonly individual?: Readonly<Record<string, string>> };
}

export interface MultiplexerRange { readonly from: number; readonly to: number }

export interface ManualDerivedSignalDefinition {
  readonly id: string;
  readonly name: string;
  readonly unit: string;
  readonly operation: ManualDerivedOperation;
}

export interface ManualLookupPoint { readonly input: number; readonly output: number }
export type ManualDerivedOperation =
  | { readonly type: 'expression'; readonly expression: string }
  | { readonly type: 'lookup'; readonly input: string; readonly outOfRange: 'clamp' | 'error'; readonly points: readonly ManualLookupPoint[] }
  | { readonly type: 'filter'; readonly input: string; readonly filter: 'low-pass' | 'moving-average'; readonly timeSeconds: number };

export interface ManualFrameDefinition {
  readonly id: string;
  readonly canId: number;
  readonly extended: boolean;
  readonly name: string;
  readonly frameLength: number;
  readonly expectedPeriodMs?: number;
  /** How the Frame is sent, as set by the user or a DBC (GenMsgSendType); absent: estimated from each log. */
  readonly sendMode?: SendMode;
  readonly multiplexing?: boolean;
  readonly signals: readonly ManualSignalDefinition[];
  readonly derivedSignals?: readonly ManualDerivedSignalDefinition[];
  readonly origin?: { readonly type: 'manual' } | { readonly type: 'plugin'; readonly pluginId: string };
  /** AUTOSAR E2E protection to check in logs: profile, CRC and counter Signals, Data ID. Absent: not checked. */
  readonly e2e?: E2EConfig;
  /** DBC: the sending node (BO_ …; absent for Vector__XXX). */
  readonly transmitter?: string;
  /** DBC: further sending nodes (BO_TX_BU_). */
  readonly extraTransmitters?: readonly string[];
  /** The source addresses a PGN is matched by, where its nodes and its CAN ID do not say them (`j1939Sources`); one of them is in the CAN ID (DBC: the attribute SigMixaJ1939Sources). */
  readonly sourceAddresses?: readonly FrameSource[];
  /** A PGN taken for destination address 00 alone: 00 in the CAN ID is any destination, every other address is in the CAN ID (`j1939Destination`; DBC: the attribute SigMixaJ1939Destination). */
  readonly destinationAddress?: 0;
  /** Never stored: the source addresses a group's own Frame has instead, in the definitions as that group's logs use them. */
  readonly overriddenSources?: readonly number[];
  /** DBC: CM_ BO_. */
  readonly comment?: string;
  /** DBC: BA_ … BO_, without the attributes kept as fields (GenMsgCycleTime, VFrameFormat …). */
  readonly attributes?: DbcAttributes;
  /** DBC: BA_REL_ … BU_BO_REL_, by node. */
  readonly nodeAttributes?: DbcNodeAttributes;
  /** A CAN FD Frame of 8 bytes or less (DBC VFrameFormat StandardCAN_FD / ExtendedCAN_FD); a longer Frame is always CAN FD. */
  readonly canFd?: boolean;
  /** The network it belongs to; absent: the workspace's first one. */
  readonly networkId?: string;
  /** Match a 29-bit identifier by J1939 parameter group, from the sources its nodes or its CAN ID give (`j1939Sources`). */
  readonly j1939?: boolean;
  /** DBC: SIG_GROUP_, by Signal ID so that renamed Signals stay in their group. */
  readonly signalGroups?: readonly ManualSignalGroup[];
  /** The user's own tags, for sorting Frames in lists (DBC: the attribute SigMixaTags). */
  readonly tags?: readonly string[];
  /** DBC statements of this Frame that SigMixa cannot decode (the Signals of nested multiplexing), verbatim, written back on export. */
  readonly unsupportedStatements?: readonly string[];
}

/** A source address of a Frame, and the node that sends from it. */
export interface FrameSource { readonly address: number; readonly node?: string }
export interface ManualSignalGroup { readonly name: string; readonly repetitions: number; readonly signalIds: readonly string[] }

/** The Frame with other Signal IDs, everywhere in it that names them. */
export function mapSignalIds(frame: ManualFrameDefinition, id: (signalId: string) => string): ManualFrameDefinition {
  return {
    ...frame,
    signals: frame.signals.map((signal) => ({ ...signal, id: id(signal.id),
      ...(signal.multiplexing?.type === 'conditional' && signal.multiplexing.selectorId ? { multiplexing: { ...signal.multiplexing, selectorId: id(signal.multiplexing.selectorId) } } : {}) })),
    ...(frame.derivedSignals ? { derivedSignals: frame.derivedSignals.map((signal) => ({ ...signal, id: id(signal.id) })) } : {}),
    ...(frame.signalGroups ? { signalGroups: frame.signalGroups.map((group) => ({ ...group, signalIds: group.signalIds.map(id) })) } : {}),
    ...(frame.e2e ? { e2e: { ...frame.e2e, counterSignalId: id(frame.e2e.counterSignalId), ...(frame.e2e.crcSignalId ? { crcSignalId: id(frame.e2e.crcSignalId) } : {}) } } : {}),
  };
}

/**
 * The part of a Frame definition that decoding depends on: without comments, attributes, nodes, tags and Signal groups, so
 * editing those does not decode the logs again.
 */
export function decodeProjection(frame: ManualFrameDefinition): ManualFrameDefinition {
  const { comment: _comment, attributes: _attributes, nodeAttributes: _nodeAttributes, transmitter: _transmitter, extraTransmitters: _extraTransmitters, sourceAddresses: _sourceAddresses, tags: _tags, signalGroups: _signalGroups, unsupportedStatements: _unsupported, ...rest } = frame;
  return { ...rest, j1939: usesJ1939(frame) || undefined, signals: rest.signals.map(({ comment: _c, attributes: _a, nodeAttributes: _n, receivers: _r, valueTableName: _v, labelSource: _source, ...signal }) => signal) };
}

export interface ValidationResult {
  readonly valid: boolean;
  readonly diagnostics: readonly Diagnostic[];
}

export const VALID_FRAME_LENGTHS = new Set([0, 1, 2, 3, 4, 5, 6, 7, 8, 12, 16, 20, 24, 32, 48, 64]);

const signalDefinitions = new WeakMap<ManualSignalDefinition | ManualDerivedSignalDefinition, { readonly frame: ManualFrameDefinition; readonly definition: SignalDefinition }>();

/** Definitions are kept as they are once made (callers never change them), so decoding a frame does not build them again. */
export function signalDefinitionFor(frame: ManualFrameDefinition, signal: ManualSignalDefinition | ManualDerivedSignalDefinition): SignalDefinition {
  const cached = signalDefinitions.get(signal);
  if (cached?.frame === frame) return cached.definition;
  const definition = buildSignalDefinition(frame, signal); signalDefinitions.set(signal, { frame, definition }); return definition;
}

function buildSignalDefinition(frame: ManualFrameDefinition, signal: ManualSignalDefinition | ManualDerivedSignalDefinition): SignalDefinition {
  return {
    id: signal.id,
    name: signal.name,
    unit: signal.unit || undefined,
    ...('valueLabels' in signal && Object.keys(signal.valueLabels ?? {}).length ? { hasValueLabels: true } : {}),
    source: { type: 'manual-can', frameDefinitionId: frame.id },
    frameRef: { canId: frame.canId, extended: frame.extended },
  };
}

export function occupiedBits(signal: Pick<ManualSignalDefinition, 'byteOffset' | 'bitOffset' | 'lengthBits' | 'byteOrder'>): number[] {
  const result: number[] = [];
  for (let index = 0; index < signal.lengthBits; index++) {
    const sequential = signal.bitOffset + index;
    const byte = signal.byteOffset + Math.floor(sequential / 8);
    const bit = signal.byteOrder === 'big' ? 7 - (sequential % 8) : sequential % 8;
    result.push(byte * 8 + bit);
  }
  return result;
}

export function formatMultiplexerActivation(signal: ManualSignalDefinition, signals?: readonly ManualSignalDefinition[]): string {
  const append = (mux: string) => signal.activeWhen ? `${mux}; ${signal.activeWhen}` : mux;
  if (signal.multiplexing?.type === 'multiplexer') return append('Multiplexer');
  if (signal.multiplexing?.type !== 'conditional') return signal.activeWhen ?? 'Always';
  const ranges = signal.multiplexing.ranges.map((range) => range.from === range.to ? String(range.from) : `${range.from}-${range.to}`).join(', ');
  const selector = signal.multiplexing.selectorId;
  return append(selector ? `${signal.multiplexing.isMultiplexer ? 'Multiplexer ' : ''}[${signals?.find(item => item.id === selector)?.name ?? selector}] = ${ranges}` : ranges);
}

export function parseMultiplexerActivation(text: string): ManualSignalDefinition['multiplexing'] | undefined {
  const value = text.trim();
  if (!value || /^always$/i.test(value)) return undefined;
  if (/^(multiplexer|mux)$/i.test(value)) return { type: 'multiplexer' };
  const ranges: MultiplexerRange[] = [];
  for (const part of value.split(',')) {
    const match = /^\s*(\d+)\s*(?:[-–]\s*(\d+)\s*)?$/.exec(part);
    if (!match) return undefined;
    const from = Number(match[1]); const to = Number(match[2] ?? match[1]);
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from > to) return undefined;
    ranges.push({ from, to });
  }
  return ranges.length ? { type: 'conditional', ranges } : undefined;
}

export function isSignalActive(signal: ManualSignalDefinition, multiplexerValue: number | undefined): boolean {
  if (signal.multiplexing?.type !== 'conditional') return true;
  return multiplexerValue !== undefined && signal.multiplexing.ranges.some((range) => multiplexerValue >= range.from && multiplexerValue <= range.to);
}

export function normalizeFrameDefinition(frame: ManualFrameDefinition): ManualFrameDefinition {
  const { destinationAddress, ...rest } = frame;
  return {
    ...rest,
    // Only where the CAN ID leaves it open: another one says the destination itself, or has none.
    ...(destinationAddress === 0 && matchesByPgn(frame) && hasDestination(frame.canId >>> 8) && !((frame.canId >>> 8) & 0xff) ? { destinationAddress } : {}),
    name: frame.name.trim(),
    origin: frame.origin ?? { type: 'manual' },
    signals: frame.signals.map((signal) => ({
      ...signal,
      name: signal.name.trim(),
      unit: signal.unit.trim(),
      conversion: { ...signal.conversion, lsbText: signal.conversion.lsbText.trim() },
    })),
    derivedSignals: (frame.derivedSignals ?? []).map((signal) => ({
      ...signal, name: signal.name.trim(), unit: signal.unit.trim(),
      operation: signal.operation.type === 'expression' ? { ...signal.operation, expression: signal.operation.expression.trim() }
        : { ...signal.operation, input: signal.operation.input.trim() },
    })),
  };
}

export function orderSignalsByDataPosition(signals: readonly ManualSignalDefinition[]): ManualSignalDefinition[] {
  return signals
    .map((signal, index) => ({ signal, index }))
    .sort((left, right) => {
      const byteDifference = sortablePosition(left.signal.byteOffset) - sortablePosition(right.signal.byteOffset);
      if (byteDifference !== 0) return byteDifference;
      const bitDifference = sortablePosition(left.signal.bitOffset) - sortablePosition(right.signal.bitOffset);
      return bitDifference !== 0 ? bitDifference : left.index - right.index;
    })
    .map(({ signal }) => signal);
}

function sortablePosition(value: number): number { return Number.isFinite(value) ? value : Number.MAX_SAFE_INTEGER; }

export function createManualSignal(
  id: string,
  previous?: ManualSignalDefinition,
  frameLength = 8
): ManualSignalDefinition {
  const previousEnd = previous ? previous.byteOffset * 8 + previous.bitOffset + previous.lengthBits : 0;
  // A new Signal takes over everything from the one above it except its name and its position: Signals next to each other
  // are usually of the same kind. There can be only one Multiplexer, so that role is not taken over; nor are the DBC
  // comment and attributes, which describe that one Signal.
  const { multiplexing, comment: _comment, attributes: _attributes, nodeAttributes: _nodeAttributes, ...inherited } = previous ?? { unit: '', lengthBits: 8, signedness: 'unsigned' as const, byteOrder: 'little' as const, conversion: { type: 'scale-offset' as const, lsb: 1, lsbText: '1', offset: 0 }, multiplexing: undefined };
  return {
    ...structuredClone(inherited),
    ...(multiplexing?.type === 'conditional' ? { multiplexing: structuredClone(multiplexing) } : {}),
    id,
    name: 'New Signal',
    byteOffset: Math.min(Math.max(0, frameLength - 1), Math.floor(previousEnd / 8)),
    bitOffset: previousEnd % 8,
  };
}

export function createManualDerivedSignal(id: string): ManualDerivedSignalDefinition {
  return { id, name: 'New Derived Signal', unit: '', operation: { type: 'expression', expression: '' } };
}

/** A value label's RAW key as written by the user: a decimal integer, or hexadecimal with a 0x prefix. */
export function parseValueLabelRaw(key: string): bigint | undefined {
  const text = key.trim();
  if (/^-?(?:0|[1-9]\d*)$/.test(text) && text !== '-0') return BigInt(text);
  const hex = /^(-?)0[xX]([0-9a-fA-F]+)$/.exec(text);
  if (!hex) return undefined;
  const value = BigInt(`0x${hex[2]}`); return hex[1] ? (value === 0n ? undefined : -value) : value;
}
/** Whether a RAW label can be represented by this Signal. */
export function supportsLabelRaw(signal: Pick<ManualSignalDefinition, 'lengthBits' | 'signedness'>, raw: bigint): boolean {
  if (signal.signedness === 'float' || !Number.isInteger(signal.lengthBits) || signal.lengthBits < 1 || signal.lengthBits > 64) return false;
  const signed = signal.signedness === 'signed';
  const limit = 1n << BigInt(signal.lengthBits - (signed ? 1 : 0));
  return raw >= (signed ? -limit : 0n) && raw < limit;
}
const valueLabelLookups = new WeakMap<object, ReadonlyMap<string, string>>();
/** The label for a decoded RAW value; keys may be written in decimal or hexadecimal. */
export function valueLabelFor(labels: Readonly<Record<string, string>> | undefined, raw: bigint | number): string | undefined {
  if (!labels) return undefined;
  let lookup = valueLabelLookups.get(labels);
  if (!lookup) { lookup = new Map(Object.entries(labels).flatMap(([key, label]) => { const value = parseValueLabelRaw(key); return value === undefined ? [] : [[value.toString(), label] as const]; })); valueLabelLookups.set(labels, lookup); }
  return lookup.get(raw.toString());
}

/** Field constraints also used for DBC Signals without an enclosing Frame. */
export function validateSignalFields(signal: ManualSignalDefinition, add: (code: string, message: string) => void): void {
  const labelKeys = new Set<string>();
  for (const [key, label] of Object.entries(signal.valueLabels ?? {})) {
    const raw = parseValueLabelRaw(key);
    if (raw === undefined || typeof label !== 'string') { add('SIGNAL_VALUE_LABEL_INVALID', `${signal.name}: value labels require decimal or hexadecimal (0x…) RAW integers and text labels.`); continue; }
    const canonical = raw.toString();
    if (labelKeys.has(canonical)) add('SIGNAL_VALUE_LABEL_DUPLICATE', `${signal.name}: duplicate RAW value ${key}.`);
    labelKeys.add(canonical);
    if (Number.isInteger(signal.lengthBits) && signal.lengthBits >= 1 && signal.lengthBits <= 64) {
      if (signal.signedness !== 'float' && !supportsLabelRaw(signal, raw)) add('SIGNAL_VALUE_LABEL_RANGE', `${signal.name}: RAW value ${key} is outside the Signal bit range.`);
    }
  }
  if (!Number.isInteger(signal.byteOffset) || signal.byteOffset < 0) add('SIGNAL_BYTE_RANGE', `${signal.name || signal.id}: byte position must be a non-negative integer.`);
  if (!Number.isInteger(signal.bitOffset) || signal.bitOffset < 0 || signal.bitOffset > 7) add('SIGNAL_BIT_RANGE', `${signal.name || signal.id}: bit position must be between 0 and 7.`);
  if (!Number.isInteger(signal.lengthBits) || signal.lengthBits < 1 || signal.lengthBits > 64) add('SIGNAL_LENGTH_RANGE', `${signal.name || signal.id}: length must be between 1 and 64 bits.`);
  else if (signal.signedness === 'float' && signal.lengthBits !== 32 && signal.lengthBits !== 64) add('SIGNAL_FLOAT_LENGTH', `${signal.name || signal.id}: a Float Signal must be 32 or 64 bits.`);
  if (signal.signedness === 'float' && Object.keys(signal.valueLabels ?? {}).length) add('SIGNAL_FLOAT_VALUE_LABELS', `${signal.name || signal.id}: a Float Signal cannot have value labels.`);
  if (!Number.isFinite(signal.conversion.lsb) || signal.conversion.lsb === 0) add('SIGNAL_LSB_INVALID', `${signal.name || signal.id}: Scale must be a non-zero finite number.`);
  const parsed = parseResolution(signal.conversion.lsbText);
  if (!parsed.valid) add('SIGNAL_LSB_TEXT_INVALID', `${signal.name || signal.id}: ${parsed.error}`);
  else if (Math.abs(parsed.resolution.value - signal.conversion.lsb) > Math.max(1e-15, Math.abs(signal.conversion.lsb) * 1e-12)) add('SIGNAL_LSB_MISMATCH', `${signal.name || signal.id}: stored Scale value does not match its display text.`);
  if (!Number.isFinite(signal.conversion.offset)) add('SIGNAL_OFFSET_INVALID', `${signal.name || signal.id}: offset must be finite.`);
  if (signal.minimum !== undefined && !Number.isFinite(signal.minimum)) add('SIGNAL_MINIMUM_INVALID', `${signal.name || signal.id}: minimum must be finite or blank.`);
  if (signal.maximum !== undefined && !Number.isFinite(signal.maximum)) add('SIGNAL_MAXIMUM_INVALID', `${signal.name || signal.id}: maximum must be finite or blank.`);
  if (signal.minimum !== undefined && signal.maximum !== undefined && signal.minimum > signal.maximum) add('SIGNAL_RANGE_INVALID', `${signal.name || signal.id}: minimum cannot exceed maximum.`);
}

export function validateFrameDefinition(frame: ManualFrameDefinition): ValidationResult {
  const diagnostics: Diagnostic[] = [];
  let diagnosticSequence = 0;
  const add = (code: string, message: string, details?: Record<string, string | number | boolean>) => diagnostics.push(createDiagnostic({
    id: `definition:${code}:${String(details?.signalId ?? 'frame')}:${diagnosticSequence++}`,
    source: 'definition', code, severity: 'error', message, details,
  }));
  const maxCanId = frame.extended ? 0x1fffffff : 0x7ff;
  if (!frame.id.trim()) add('FRAME_ID_REQUIRED', 'Frame ID is required.');
  if (!frame.name.trim()) add('FRAME_NAME_REQUIRED', 'Frame name is required.');
  if (!Number.isInteger(frame.canId) || frame.canId < 0 || frame.canId > maxCanId) add('FRAME_CAN_ID_RANGE', `CAN ID must fit the ${frame.extended ? '29' : '11'}-bit range.`);
  if (usesJ1939(frame) && !frame.extended) add('FRAME_J1939_ID', 'J1939 PGN matching requires a 29-bit CAN ID.');
  if (usesJ1939(frame) && frame.canFd && frame.frameLength <= 8) add('FRAME_J1939_FORMAT', 'DBC cannot preserve J1939PG and short CAN FD as one Frame format.');
  if (!Number.isInteger(frame.frameLength) || !VALID_FRAME_LENGTHS.has(frame.frameLength)) add('FRAME_LENGTH_RANGE', 'Frame length must be a valid Classic CAN or CAN FD payload length.');

  if (frame.expectedPeriodMs !== undefined && (!Number.isFinite(frame.expectedPeriodMs) || frame.expectedPeriodMs <= 0)) add('FRAME_EXPECTED_PERIOD', 'Expected period must be a positive finite number of milliseconds.');
  const ids = new Set<string>(); const names = new Set<string>();
  const bits = new Map<number, ManualSignalDefinition[]>();
  const overlapPairs = new Set<string>();
  const activation = activationModel(frame.signals);
  if (frame.multiplexing && !frame.signals.some(signal => isMultiplexer(signal) || signal.activeWhen)) add('FRAME_MULTIPLEXER_REQUIRED', 'Select a Multiplexer or enter an ACTIVE WHEN condition.');
  if (!frame.multiplexing && frame.signals.some((signal) => signal.multiplexing || signal.activeWhen)) add('FRAME_MULTIPLEXING_DISABLED', 'Signal multiplexing and ACTIVE WHEN require Multiplexing to be enabled for the Frame.');
  for (const signal of frame.signals) {
    const detail = { signalId: signal.id };
    validateSignalFields(signal, (code, message) => add(code, message, detail));
    if (!signal.id.trim()) add('SIGNAL_ID_REQUIRED', 'Signal ID is required.', detail);
    else if (ids.has(signal.id)) add('SIGNAL_ID_DUPLICATE', `Signal ID “${signal.id}” is duplicated.`, detail);
    ids.add(signal.id);
    if (!signal.name.trim()) add('SIGNAL_NAME_REQUIRED', 'Signal name is required.', detail);
    else if (names.has(signal.name.trim())) add('SIGNAL_NAME_DUPLICATE', `Signal name “${signal.name.trim()}” is duplicated in this Frame.`, detail);
    names.add(signal.name.trim());
    const occupied = occupiedBits(signal);
    if (occupied.some((bit) => bit < 0 || bit >= frame.frameLength * 8)) add('SIGNAL_OUTSIDE_FRAME', `${signal.name || signal.id}: bit range exceeds the frame length.`, detail);
    if (isMultiplexer(signal) && (signal.signedness !== 'unsigned' || signal.lengthBits > 32)) add('SIGNAL_MULTIPLEXER_FORMAT', `${signal.name || signal.id}: Multiplexer must be an unsigned Signal of 1 to 32 bits.`, detail);
    if (signal.multiplexing?.type === 'conditional') {
      const selector = activation.selector(signal);
      if (!selector) add('SIGNAL_MULTIPLEXER_REFERENCE', `${signal.name}: Choose an existing Multiplexer for ACTIVE WHEN.`, detail);
      const multiplexerMaximum = selector && selector.lengthBits <= 32 ? 2 ** selector.lengthBits - 1 : undefined;
      if (!signal.multiplexing.ranges.length) add('SIGNAL_MULTIPLEXER_RANGE_REQUIRED', `${signal.name || signal.id}: ACTIVE WHEN requires at least one value.`, detail);
      for (const range of signal.multiplexing.ranges) if (range.from < 0 || range.to < range.from || !Number.isSafeInteger(range.from) || !Number.isSafeInteger(range.to) || (multiplexerMaximum !== undefined && range.to > multiplexerMaximum)) add('SIGNAL_MULTIPLEXER_RANGE_INVALID', `${signal.name || signal.id}: ACTIVE WHEN range is outside the Multiplexer value range.`, detail);
    }
    if (signal.activeWhen && !activation.condition(signal)) add('SIGNAL_ACTIVE_WHEN', `${signal.name}: Use comparisons of Signals from this Frame in ACTIVE WHEN.`, detail);
    const constraints = activation.constraints(signal);
    if (activation.hasCycle(signal)) add('SIGNAL_ACTIVE_WHEN_CYCLE', `${signal.name}: Signal activation cannot depend on itself.`, detail);
    for (const bit of occupied) {
      const previousSignals = bits.get(bit) ?? [];
      for (const previous of previousSignals) if (![...constraints].some(([selector, ranges]) => {
        const other = activation.constraints(previous).get(selector);
        return other && !ranges.some(a => other.some(b => a.from <= b.to && b.from <= a.to));
      })) {
        const pair = [previous.id, signal.id].sort().join(':');
        if (!overlapPairs.has(pair)) { overlapPairs.add(pair); add('SIGNAL_OVERLAP', `${signal.name || signal.id} overlaps another signal at byte ${Math.floor(bit / 8)}, bit ${bit % 8}.`, detail); }
      }
      previousSignals.push(signal); bits.set(bit, previousSignals);
    }

  }
  const availableNames = new Set(frame.signals.map((signal) => signal.name.trim()).filter(Boolean));
  for (const signal of frame.derivedSignals ?? []) {
    const detail = { signalId: signal.id };
    if (!signal.id.trim()) add('DERIVED_SIGNAL_ID_REQUIRED', 'Derived Signal ID is required.', detail);
    else if (ids.has(signal.id)) add('SIGNAL_ID_DUPLICATE', `Signal ID “${signal.id}” is duplicated.`, detail);
    ids.add(signal.id);
    const name = signal.name.trim();
    if (!name) add('DERIVED_SIGNAL_NAME_REQUIRED', 'Derived Signal name is required.', detail);
    else if (names.has(name)) add('SIGNAL_NAME_DUPLICATE', `Signal name “${name}” is duplicated in this Frame.`, detail);
    names.add(name);
    if (signal.operation.type === 'expression') {
      if (!signal.operation.expression.trim()) add('DERIVED_EXPRESSION_EMPTY', `${name || signal.id}: expression is empty.`, detail);
      else {
      try {
        const expression = compileExpression(signal.operation.expression);
        if (!expression.variables.size) add('DERIVED_EXPRESSION_INPUT_REQUIRED', `${name || signal.id}: expression must reference at least one earlier Signal.`, detail);
        for (const variable of expression.variables) if (!availableNames.has(variable)) add('DERIVED_SIGNAL_FORWARD_REFERENCE', `${name || signal.id}: “${variable}” is not an earlier Signal or Derived Signal.`, detail);
      } catch (error) { add('DERIVED_EXPRESSION_INVALID', `${name || signal.id}: ${(error as Error).message}`, detail); }
      }
    } else {
      if (!signal.operation.input.trim()) add('DERIVED_INPUT_REQUIRED', `${name || signal.id}: an input Signal is required.`, detail);
      else if (!availableNames.has(signal.operation.input.trim())) add('DERIVED_SIGNAL_FORWARD_REFERENCE', `${name || signal.id}: “${signal.operation.input.trim()}” is not an earlier Signal or Derived Signal.`, detail);
      if (signal.operation.type === 'lookup') {
        if (signal.operation.points.length < 2) add('DERIVED_LOOKUP_POINTS_REQUIRED', `${name || signal.id}: Lookup Table requires at least two points.`, detail);
        const inputs = new Set<number>();
        for (const point of signal.operation.points) {
          if (!Number.isFinite(point.input) || !Number.isFinite(point.output)) add('DERIVED_LOOKUP_POINT_INVALID', `${name || signal.id}: Lookup Table points must be finite numbers.`, detail);
          else if (inputs.has(point.input)) add('DERIVED_LOOKUP_INPUT_DUPLICATE', `${name || signal.id}: Lookup Table INPUT ${point.input} is duplicated.`, detail);
          inputs.add(point.input);
        }
      } else if (!Number.isFinite(signal.operation.timeSeconds) || signal.operation.timeSeconds <= 0) {
        add('DERIVED_FILTER_TIME_INVALID', `${name || signal.id}: Filter time must be a positive finite number of seconds.`, detail);
      }
    }
    if (name) availableNames.add(name);
  }
  diagnostics.push(...validateE2E(frame));
  return { valid: diagnostics.length === 0, diagnostics };
}

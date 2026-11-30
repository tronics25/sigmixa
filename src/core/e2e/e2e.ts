import type { Diagnostic } from '../diagnostics/diagnostic';
import { createDiagnostic } from '../diagnostics/diagnostic';
import type { ManualFrameDefinition, ManualSignalDefinition } from '../manual/manualDefinition';

/**
 * AUTOSAR E2E protection of a Frame: which profile, and which of its Signals hold the CRC and the alive counter.
 * `counter` is a plain alive counter without a CRC (any length, counting from 0 up to its largest value).
 */
export type E2EProfile = 'P01' | 'P02' | 'P05' | 'P11' | 'P22' | 'counter';
/** How a P01/P11 Data ID goes into the CRC: both bytes, alternating by counter, only the low byte, or low byte + a nibble sent in the data. */
export type E2EDataIdMode = 'both' | 'alt' | 'low' | 'nibble';
export interface E2EConfig {
  readonly profile: E2EProfile;
  readonly crcSignalId?: string;
  readonly counterSignalId: string;
  /** P01, P05, P11: 16 bits (12 with `nibble`). */
  readonly dataId?: number;
  /** P02, P22: one 8-bit Data ID for each counter value 0–15. */
  readonly dataIdList?: readonly number[];
  /** P01 (all four) and P11 (`both`, `nibble`); `both` when absent. */
  readonly dataIdMode?: E2EDataIdMode;
}

export const E2E_PROFILES: readonly E2EProfile[] = ['P01', 'P02', 'P05', 'P11', 'P22', 'counter'];
export function hasCrc(profile: E2EProfile): boolean { return profile !== 'counter'; }
export function usesDataIdList(profile: E2EProfile): boolean { return profile === 'P02' || profile === 'P22'; }
export function dataIdModes(profile: E2EProfile): readonly E2EDataIdMode[] { return profile === 'P01' ? ['both', 'alt', 'low', 'nibble'] : profile === 'P11' ? ['both', 'nibble'] : []; }
/** CRC length in bits, and counter length in bits (undefined: any). */
export function profileFields(profile: E2EProfile): { readonly crcBits?: number; readonly counterBits?: number } {
  if (profile === 'P05') return { crcBits: 16, counterBits: 8 };
  if (profile === 'counter') return {};
  return { crcBits: 8, counterBits: 4 };
}
/** The largest counter value: P01 and P11 count 0–14 (15 is not used). */
export function counterMaximum(profile: E2EProfile, counterBits: number): number {
  if (profile === 'P01' || profile === 'P11') return 14;
  return 2 ** Math.min(counterBits, 32) - 1;
}

// ---- CRC routines (AUTOSAR CRC library) ----

function table8(poly: number): Uint8Array {
  const table = new Uint8Array(256);
  for (let value = 0; value < 256; value++) { let crc = value; for (let bit = 0; bit < 8; bit++) crc = crc & 0x80 ? ((crc << 1) ^ poly) & 0xff : (crc << 1) & 0xff; table[value] = crc; }
  return table;
}
const CRC8_SAE_J1850 = table8(0x1d);
const CRC8_H2F = table8(0x2f);
const CRC16_CCITT = (() => {
  const table = new Uint16Array(256);
  for (let value = 0; value < 256; value++) { let crc = value << 8; for (let bit = 0; bit < 8; bit++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff; table[value] = crc; }
  return table;
})();

/** Feeds `bytes[from..to)` into a CRC register (no start value or final XOR applied here). */
function feed8(table: Uint8Array, crc: number, bytes: ArrayLike<number>, from = 0, to = bytes.length): number { for (let index = from; index < to; index++) crc = table[crc ^ bytes[index]]; return crc; }
function feed16(crc: number, bytes: ArrayLike<number>, from = 0, to = bytes.length): number { for (let index = from; index < to; index++) crc = ((crc << 8) & 0xffff) ^ CRC16_CCITT[((crc >> 8) ^ bytes[index]) & 0xff]; return crc; }

/** Crc_CalculateCRC8 (SAE J1850: start 0xFF, final XOR 0xFF), for tests and the sample generator. */
export function crc8SaeJ1850(bytes: ArrayLike<number>): number { return feed8(CRC8_SAE_J1850, 0xff, bytes) ^ 0xff; }
/** Crc_CalculateCRC8H2F (polynomial 0x2F, start 0xFF, final XOR 0xFF). */
export function crc8H2F(bytes: ArrayLike<number>): number { return feed8(CRC8_H2F, 0xff, bytes) ^ 0xff; }
/** Crc_CalculateCRC16 (CCITT-FALSE: polynomial 0x1021, start 0xFFFF, no final XOR). */
export function crc16Ccitt(bytes: ArrayLike<number>): number { return feed16(0xffff, bytes); }

/**
 * The CRC a sender writes into `data`, the CRC itself at byte `crcByte` (two bytes, low byte first, for P05). Every
 * other byte of the payload is covered, in order. P01/P11 put the Data ID first: their chained CRC8 calls start from
 * 0xFF passed as a previous result, so the register starts at 0x00, and the final XOR cancels; P02/P22/P05 add it last.
 */
export function computeE2ECrc(profile: Exclude<E2EProfile, 'counter'>, data: ArrayLike<number>, crcByte: number, counter: number, config: Pick<E2EConfig, 'dataId' | 'dataIdList' | 'dataIdMode'>): number {
  const crcEnd = crcByte + (profile === 'P05' ? 2 : 1); const length = data.length;
  if (profile === 'P05') {
    const dataId = config.dataId ?? 0; let crc = 0xffff;
    for (let index = 0; index < length; index++) if (index < crcByte || index >= crcEnd) crc = ((crc << 8) & 0xffff) ^ CRC16_CCITT[((crc >> 8) ^ data[index]) & 0xff];
    crc = ((crc << 8) & 0xffff) ^ CRC16_CCITT[((crc >> 8) ^ (dataId & 0xff)) & 0xff];
    return ((crc << 8) & 0xffff) ^ CRC16_CCITT[((crc >> 8) ^ ((dataId >> 8) & 0xff)) & 0xff];
  }
  if (profile === 'P02' || profile === 'P22') {
    let crc = 0xff; for (let index = 0; index < length; index++) if (index < crcByte || index >= crcEnd) crc = CRC8_H2F[crc ^ data[index]];
    return CRC8_H2F[crc ^ ((config.dataIdList?.[counter & 0x0f] ?? 0) & 0xff)] ^ 0xff;
  }
  const dataId = config.dataId ?? 0; const low = dataId & 0xff; const high = (dataId >> 8) & 0xff; const mode = config.dataIdMode;
  let crc = 0;
  if (mode === 'low') crc = CRC8_SAE_J1850[low];
  else if (mode === 'alt') crc = CRC8_SAE_J1850[counter % 2 === 0 ? low : high];
  else crc = CRC8_SAE_J1850[CRC8_SAE_J1850[low] ^ (mode === 'nibble' ? 0 : high)];
  for (let index = 0; index < length; index++) if (index < crcByte || index >= crcEnd) crc = CRC8_SAE_J1850[crc ^ data[index]];
  return crc;
}

// ---- Configuration ----

/** Where a Frame's E2E fields are: worked out once from its definition. */
export interface E2ELayout {
  readonly config: E2EConfig;
  /** First byte of the CRC (undefined for `counter`). */
  readonly crcByte?: number;
  readonly counter: Pick<ManualSignalDefinition, 'byteOffset' | 'bitOffset' | 'lengthBits' | 'byteOrder'>;
  readonly counterMax: number;
  /** P01/P11 `nibble`: the payload bit where the Data ID's high nibble is sent (just above the 4-bit counter). */
  readonly nibbleBit?: { readonly byte: number; readonly shift: number };
}

/** The bytes a Signal covers when it is a whole number of bytes, in order; else undefined. */
function wholeBytes(signal: ManualSignalDefinition): number | undefined {
  if (signal.lengthBits % 8 !== 0 || signal.bitOffset !== 0) return undefined;
  return signal.byteOffset;
}

/** The E2E problems of a Frame's settings (empty when it has none or they are usable). */
export function validateE2E(frame: ManualFrameDefinition): Diagnostic[] {
  const e2e = frame.e2e; if (!e2e) return [];
  const result: Diagnostic[] = [];
  const add = (code: string, message: string) => result.push(createDiagnostic({ source: 'definition', code, severity: 'error', message, location: { sourceId: frame.id, frameId: frame.id }, id: `definition:${code}:${frame.id}` }));
  if (!E2E_PROFILES.includes(e2e.profile)) { add('E2E_PROFILE', `Unknown E2E profile ${String(e2e.profile)}.`); return result; }
  const fields = profileFields(e2e.profile);
  const counter = frame.signals.find((signal) => signal.id === e2e.counterSignalId);
  if (!counter) add('E2E_COUNTER_SIGNAL', 'Choose the E2E counter signal.');
  else if (fields.counterBits !== undefined && counter.lengthBits !== fields.counterBits) add('E2E_COUNTER_LENGTH', `E2E ${e2e.profile}: the counter signal must be ${fields.counterBits} bits.`);
  else if (counter.lengthBits > 32) add('E2E_COUNTER_LENGTH', 'The E2E counter signal must be at most 32 bits.');
  if (hasCrc(e2e.profile)) {
    const crc = frame.signals.find((signal) => signal.id === e2e.crcSignalId);
    if (!crc) add('E2E_CRC_SIGNAL', 'Choose the E2E CRC signal.');
    else if (crc.lengthBits !== fields.crcBits || wholeBytes(crc) === undefined) add('E2E_CRC_LENGTH', `E2E ${e2e.profile}: the CRC signal must be ${fields.crcBits} bits starting at bit 0 of a byte.`);
    else if (crc.byteOffset + crc.lengthBits / 8 > frame.frameLength) add('E2E_CRC_LENGTH', 'The E2E CRC signal does not fit in the frame.');
    if (crc && counter && crc.id === counter.id) add('E2E_SAME_SIGNAL', 'The E2E CRC and counter must be different signals.');
  }
  if (usesDataIdList(e2e.profile)) {
    const list = e2e.dataIdList ?? [];
    if (list.length !== 16 || list.some((value) => !Number.isInteger(value) || value < 0 || value > 0xff)) add('E2E_DATA_ID_LIST', `E2E ${e2e.profile}: the Data ID List needs 16 values from 00 to FF.`);
  } else if (hasCrc(e2e.profile)) {
    const maximum = e2e.dataIdMode === 'nibble' ? 0xfff : 0xffff; const value = e2e.dataId;
    if (value === undefined || !Number.isInteger(value) || value < 0 || value > maximum) add('E2E_DATA_ID', `E2E ${e2e.profile}: the Data ID must be from 0 to ${maximum.toString(16).toUpperCase()} (hexadecimal).`);
    if (e2e.dataIdMode && !dataIdModes(e2e.profile).includes(e2e.dataIdMode)) add('E2E_DATA_ID_MODE', `E2E ${e2e.profile} has no Data ID mode ${e2e.dataIdMode}.`);
    if (e2e.dataIdMode === 'nibble' && counter && !(counter.lengthBits === 4 && (counter.byteOrder === 'little' ? counter.bitOffset === 0 : counter.bitOffset === 4))) add('E2E_NIBBLE', 'With the nibble Data ID mode, the counter must be the low 4 bits of its byte.');
  }
  return result;
}

/** The layout of a Frame's E2E fields, or undefined when it has no usable E2E settings. */
export function e2eLayout(frame: ManualFrameDefinition): E2ELayout | undefined {
  const config = frame.e2e; if (!config || validateE2E(frame).length) return undefined;
  const counter = frame.signals.find((signal) => signal.id === config.counterSignalId)!;
  const crc = hasCrc(config.profile) ? frame.signals.find((signal) => signal.id === config.crcSignalId) : undefined;
  const nibble = config.dataIdMode === 'nibble' && (config.profile === 'P01' || config.profile === 'P11');
  return { config, crcByte: crc?.byteOffset, counter, counterMax: counterMaximum(config.profile, counter.lengthBits), nibbleBit: nibble ? { byte: counter.byteOffset, shift: 4 } : undefined };
}

// ---- Checking frames ----

export const E2E_CRC = 1; export const E2E_REPEATED = 2; export const E2E_JUMP = 4; export const E2E_COUNTER_RANGE = 8; export const E2E_DATA_ID = 16;

/** What is wrong with one frame (`kinds`: a mask of the E2E_ flags above; 0 when it passed). */
export interface E2EFrameResult {
  readonly kinds: number;
  readonly counter: number;
  readonly crc?: number; readonly expectedCrc?: number;
  /** The counter of the previous frame on the same channel, when there was one. */
  readonly previous?: number;
  readonly nibble?: number; readonly expectedNibble?: number;
}

/**
 * Checks one frame against its layout and the previous counter on its channel (undefined for the first). A frame too
 * short for its fields is not checked (undefined); the decoder reports it already.
 */
export function checkE2EFrame(data: Uint8Array, layout: E2ELayout, previous: number | undefined): E2EFrameResult | undefined {
  const { config, counter: field } = layout;
  if (field.byteOffset + Math.ceil((field.bitOffset + field.lengthBits) / 8) > data.length) return undefined;
  const counter = readCounter(data, field);
  let kinds = 0; let crc: number | undefined; let expectedCrc: number | undefined; let nibble: number | undefined; let expectedNibble: number | undefined;
  if (config.profile !== 'counter' && layout.crcByte !== undefined) {
    const width = config.profile === 'P05' ? 2 : 1; if (layout.crcByte + width > data.length) return undefined;
    crc = width === 2 ? data[layout.crcByte] | (data[layout.crcByte + 1] << 8) : data[layout.crcByte];
    expectedCrc = computeE2ECrc(config.profile, data, layout.crcByte, counter, config);
    if (crc !== expectedCrc) kinds |= E2E_CRC;
  }
  if (layout.nibbleBit && layout.nibbleBit.byte < data.length) {
    nibble = (data[layout.nibbleBit.byte] >> layout.nibbleBit.shift) & 0x0f; expectedNibble = ((config.dataId ?? 0) >> 8) & 0x0f;
    if (nibble !== expectedNibble) kinds |= E2E_DATA_ID;
  }
  if (counter > layout.counterMax) kinds |= E2E_COUNTER_RANGE;
  else if (previous !== undefined && previous <= layout.counterMax) {
    const delta = (counter - previous + layout.counterMax + 1) % (layout.counterMax + 1);
    if (delta === 0) kinds |= E2E_REPEATED; else if (delta > 1) kinds |= E2E_JUMP;
  }
  return { kinds, counter, crc, expectedCrc, previous, nibble, expectedNibble };
}

/** A counter of at most 32 bits, read with numbers (as `extractUnsignedBits` reads it, without BigInt: this runs for every frame). */
function readCounter(data: Uint8Array, field: E2ELayout['counter']): number {
  const { byteOffset, bitOffset, lengthBits } = field; let value = 0;
  if (field.byteOrder === 'little') {
    const bytes = (bitOffset + lengthBits + 7) >> 3;
    if (bytes <= 4) {
      for (let index = bytes - 1; index >= 0; index--) value = (value << 8) | data[byteOffset + index];
      const shifted = (value >>> 0) >>> bitOffset; return lengthBits >= 32 ? shifted : shifted & ((1 << lengthBits) - 1);
    }
    for (let index = bytes - 1; index >= 0; index--) value = value * 256 + data[byteOffset + index];
    return Math.floor(value / 2 ** bitOffset) % 2 ** lengthBits;
  }
  for (let index = 0; index < lengthBits; index++) { const sequential = bitOffset + index; value = value * 2 + ((data[byteOffset + (sequential >> 3)] >> (7 - (sequential & 7))) & 1); }
  return value;
}

/** How many frames were lost between two counters (for a jump). */
export function missingFrames(previous: number, counter: number, counterMax: number): number { return (counter - previous + counterMax + 1) % (counterMax + 1) - 1; }

// ---- Choosing the fields ----

const CRC_NAME = /crc|checksum|chksum|chks/i;
const COUNTER_NAME = /counter|alive|\bcnt\b|_cnt|cnt_|sqc|seq|\bac\b|_ac\b|rolling/i;

/**
 * Settings for `profile` on a Frame, keeping what still fits of `previous`: a Signal of the right length named like a
 * CRC / counter, else the one at the profile's usual place (CRC at byte 0, counter just after it).
 */
export function suggestE2E(frame: ManualFrameDefinition, profile: E2EProfile, previous?: E2EConfig): E2EConfig {
  const fields = profileFields(profile);
  const fits = (signal: ManualSignalDefinition | undefined, bits: number | undefined, crc: boolean) => !!signal && (bits === undefined || signal.lengthBits === bits) && (!crc || wholeBytes(signal) !== undefined);
  const pick = (current: string | undefined, bits: number | undefined, crc: boolean, name: RegExp, byte: number, exclude?: string): string | undefined => {
    const kept = frame.signals.find((signal) => signal.id === current && signal.id !== exclude); if (fits(kept, bits, crc)) return kept!.id;
    const candidates = frame.signals.filter((signal) => signal.id !== exclude && fits(signal, bits, crc) && (bits !== undefined || signal.lengthBits <= 32));
    return (candidates.find((signal) => name.test(signal.name)) ?? candidates.find((signal) => signal.byteOffset === byte && signal.bitOffset === 0))?.id;
  };
  const crcSignalId = hasCrc(profile) ? pick(previous?.crcSignalId, fields.crcBits, true, CRC_NAME, 0) : undefined;
  const counterSignalId = pick(previous?.counterSignalId, fields.counterBits, false, COUNTER_NAME, profile === 'P05' ? 2 : 1, crcSignalId) ?? '';
  const modes = dataIdModes(profile); const mode = previous?.dataIdMode && modes.includes(previous.dataIdMode) ? previous.dataIdMode : undefined;
  return {
    profile, counterSignalId, ...(crcSignalId ? { crcSignalId } : {}),
    ...(usesDataIdList(profile) ? { dataIdList: previous?.dataIdList ?? [] } : hasCrc(profile) && previous?.dataId !== undefined ? { dataId: previous.dataId } : {}),
    ...(mode ? { dataIdMode: mode } : {}),
  };
}

/** A Data ID List as written in the Frame editor: 16 hexadecimal bytes separated by spaces. */
export function formatDataIdList(list: readonly number[]): string { return list.map((value) => Number.isInteger(value) && value >= 0 ? value.toString(16).toUpperCase().padStart(2, '0') : String(value)).join(' '); }
/** Reads a Data ID List typed as hexadecimal bytes (spaces, commas or `0x` allowed); a value that is not hexadecimal becomes NaN, so the editor reports it. */
export function parseDataIdList(text: string): number[] { return text.split(/[\s,;]+/).filter(Boolean).map((part) => /^(0x)?[0-9a-f]{1,2}$/i.test(part) ? parseInt(part.replace(/^0x/i, ''), 16) : Number.NaN); }
/** Reads a hexadecimal Data ID (with or without `0x`); undefined when empty, NaN when it is not hexadecimal. */
export function parseDataId(text: string): number | undefined { const value = text.trim(); if (!value) return undefined; return /^(0x)?[0-9a-f]{1,4}$/i.test(value) ? parseInt(value.replace(/^0x/i, ''), 16) : Number.NaN; }

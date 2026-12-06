import { extractBits, extractRaw, floatFromBits } from './bits';
import { isSignalActive, valueLabelFor, type ManualFrameDefinition, type ManualSignalDefinition, type MultiplexerRange } from './manualDefinition';
import { convertScaleOffset } from './scaleOffset';
import { activationModel, frameActivation } from './frameActivation';

/** One Signal of the editor's decode preview. */
export type PreviewRow =
  | { readonly status: 'decoded'; readonly signal: ManualSignalDefinition; readonly raw: string; readonly value: number; readonly label?: string; readonly scale: string; readonly offset: number }
  /** A multiplexed Signal the data does not select: `multiplexer` is the selecting Signal's name, `ranges` the values that would. */
  | { readonly status: 'inactive'; readonly signal: ManualSignalDefinition; readonly multiplexer: string; readonly ranges: readonly MultiplexerRange[] }
  /** The Signal's bits lie beyond the data. */
  | { readonly status: 'outside'; readonly signal: ManualSignalDefinition }
  /** The value is not a finite number (such as a NaN float) or not exact (an integer beyond 2^53). */
  | { readonly status: 'invalid'; readonly signal: ManualSignalDefinition; readonly raw: string };

/** Hex bytes as typed: "01 02 2C", "01022C", "0x01,0x02" … Undefined when it is not whole bytes of hex or longer than 64. */
export function parseHexBytes(text: string): Uint8Array | undefined {
  const cleaned = text.replace(/0x/gi, '').replace(/[\s,;:-]+/g, ' ').trim();
  if (!cleaned) return new Uint8Array(0);
  const parts = cleaned.includes(' ') ? cleaned.split(' ') : cleaned.match(/.{1,2}/g) ?? [];
  if (parts.some((part) => !/^[0-9a-f]{1,2}$/i.test(part)) || (!cleaned.includes(' ') && cleaned.length % 2) || parts.length > 64) return undefined;
  return Uint8Array.from(parts.map((part) => parseInt(part, 16)));
}

export function formatHexBytes(data: Uint8Array): string { return Array.from(data, (byte) => byte.toString(16).toUpperCase().padStart(2, '0')).join(' '); }

/** The data to preview a Frame with when none is given: its length of zero bytes. */
export function emptyPreviewData(frame: ManualFrameDefinition): Uint8Array { return new Uint8Array(Math.max(0, Math.min(64, frame.frameLength))); }

/** The Multiplexer Signal of a Frame (the selector of its multiplexed Signals). */
export function multiplexerSignal(frame: ManualFrameDefinition): ManualSignalDefinition | undefined {
  return frame.multiplexing ? frame.signals.find((signal) => signal.multiplexing?.type === 'multiplexer') : undefined;
}

/** The value of the Frame's Multiplexer in `data`; undefined without one, or when its bits lie beyond the data. */
export function previewMultiplexerValue(frame: ManualFrameDefinition, data: Uint8Array): number | undefined {
  const selector = multiplexerSignal(frame); if (!selector) return undefined;
  try { return Number(extractBits(data, selector.byteOffset, selector.bitOffset, selector.lengthBits, selector.byteOrder, 'unsigned')); } catch { return undefined; }
}

/**
 * Decodes `data` with a Frame definition as the logs would, Signal by Signal, with what the editor shows of each: RAW,
 * value, label and the calculation; Signals the Multiplexer does not select come last, with the values that would.
 */
export function previewDecode(frame: ManualFrameDefinition, data: Uint8Array): PreviewRow[] {
  const selector = multiplexerSignal(frame); const selected = previewMultiplexerValue(frame, data);
  const activeInData = frameActivation(frame, data);
  const model = activeInData && activationModel(frame.signals);
  const active: PreviewRow[] = []; const inactive: PreviewRow[] = [];
  for (const signal of frame.signals) {
    if (activeInData ? !activeInData(signal) : frame.multiplexing && !isSignalActive(signal, selected)) {
      inactive.push({ status: 'inactive', signal, multiplexer: (model ? model.selector(signal) : selector)?.name ?? '', ranges: signal.multiplexing?.type === 'conditional' ? signal.multiplexing.ranges : [] });
      continue;
    }
    active.push(decodeOne(signal, data));
  }
  return [...active, ...inactive];
}

function decodeOne(signal: ManualSignalDefinition, data: Uint8Array): PreviewRow {
  let raw: bigint | number;
  try { raw = extractRaw(data, signal.byteOffset, signal.bitOffset, signal.lengthBits, signal.byteOrder, signal.signedness); }
  catch { return { status: 'outside', signal }; }
  const scale = signal.conversion.lsbText; const offset = signal.conversion.offset;
  if (signal.signedness === 'float') {
    const number = floatFromBits(BigInt(raw), signal.lengthBits); const value = number * signal.conversion.lsb + offset;
    return Number.isFinite(value) ? { status: 'decoded', signal, raw: String(number), value, scale, offset } : { status: 'invalid', signal, raw: String(number) };
  }
  if (!Number.isSafeInteger(Number(raw))) return { status: 'invalid', signal, raw: raw.toString() };
  const value = convertScaleOffset(raw, signal.conversion);
  if (!Number.isFinite(value)) return { status: 'invalid', signal, raw: raw.toString() };
  const label = valueLabelFor(signal.valueLabels, raw);
  return { status: 'decoded', signal, raw: raw.toString(), value, ...(label === undefined ? {} : { label }), scale, offset };
}

/** "0", "1, 3–5": multiplexer values as the editor shows them. */
export function formatRanges(ranges: readonly MultiplexerRange[]): string {
  return ranges.map((range) => range.from === range.to ? String(range.from) : `${range.from}–${range.to}`).join(', ');
}

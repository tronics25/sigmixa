import type { CanFrame } from '../../core/frame/canFrame';
import { createManualDecodeContext, decodeManualDerived, decodeManualFrame, decodeManualSignals, derivedBeforeFilter } from '../../core/manual/manualDecoder';
import type { ManualFrameDefinition } from '../../core/manual/manualDefinition';
import type { DefinitionLayer } from '../../core/frame/definitionSet';
import { indexJ1939, matchesOwnId, matchJ1939, type J1939Index } from '../../core/frame/j1939';
import { unpackFrame, type PackedFrames, type PackedSignals } from './packedFrames';

/**
 * What a worker decodes: the Frame definitions (one per CAN key), the Signals it may hand back (by number), and the CAN
 * keys (`e:`/`s:` + CAN ID) of frames a Plugin may process, which the main thread finishes.
 */
export interface DecodeSpec {
  readonly definitions: readonly ManualFrameDefinition[];
  readonly signalIds: readonly string[];
  readonly pluginKeys: readonly string[];
  /** Definitions made for one CAN ID from a J1939 definition (by their place in `definitions`): not matched by PGN. */
  readonly concrete?: readonly number[];
  /** The source addresses of J1939 definitions (by their place in `definitions`) that do not match any source. */
  readonly sources?: readonly (readonly [place: number, sources: readonly number[]])[];
  /** Which definitions apply on which channels, when networks name channels; absent: all of them on every channel. */
  readonly layers?: readonly DefinitionLayer[];
}

interface Layer { readonly definitions: ReadonlyMap<number, ManualFrameDefinition>; readonly pgns: J1939Index }

/** How far a worker decoded a row's frame (`PackedSignals.rowKinds`). */
export const ROW_DONE = 0;
/** Its own Signals and the derived ones before the first filter (`derivedBeforeFilter`): the rest (which may keep state from frame to frame) and Plugins are left. */
export const ROW_SIGNALS = 1;
/** Every Signal of its definition: Plugins are left. */
export const ROW_MANUAL = 2;

/** Frame definitions a worker may decode on its own: their values follow from each frame alone. */
export function decodesAlone(definition: ManualFrameDefinition): boolean {
  return !(definition.derivedSignals ?? []).some((signal) => signal.operation.type === 'filter');
}

export class ChunkDecoder {
  /** The definitions for every channel, after those of the frame's own channel (if networks name channels). */
  private readonly rest: Layer;
  private readonly byChannel?: ReadonlyMap<number, Layer>;
  private readonly pluginKeys = new Set<number>();
  private readonly alone = new Map<ManualFrameDefinition, boolean>();
  private readonly signalNumbers = new Map<string, number>();
  // Filters are never decoded here (`decodesAlone`), so no state is kept between frames.
  private readonly context = createManualDecodeContext();

  constructor(spec: DecodeSpec) {
    for (const definition of spec.definitions) this.alone.set(definition, decodesAlone(definition));
    const concrete = new Set(spec.concrete ?? []);
    const sources = new Map((spec.sources ?? []).map(([place, list]) => [spec.definitions[place], list]));
    const layer = (places: readonly number[]): Layer => {
      const pgns = indexJ1939(places.filter((place) => !concrete.has(place)).map((place) => spec.definitions[place]), (definition) => sources.get(definition));
      return { pgns, definitions: new Map(places.flatMap((place) => { const definition = spec.definitions[place]; return concrete.has(place) || matchesOwnId(definition, sources.get(definition), pgns) ? [[key(definition.canId, definition.extended), definition] as const] : []; })) };
    };
    const common = spec.layers?.find((item) => !item.channels);
    this.rest = layer(common ? common.definitions : spec.definitions.map((_, index) => index));
    if (spec.layers) this.byChannel = new Map(spec.layers.flatMap((item) => { if (!item.channels) return []; const made = layer(item.definitions); return item.channels.map((channel) => [channel, made] as const); }));
    for (const text of spec.pluginKeys) this.pluginKeys.add(key(Number(text.slice(2)), text.startsWith('e')));
    spec.signalIds.forEach((id, index) => this.signalNumbers.set(id, index));
  }

  private decodeBeforeFilter(frame: CanFrame, definition: ManualFrameDefinition) {
    const signals = decodeManualSignals(frame, definition);
    if (signals.diagnostics.length) return signals;
    const derived = decodeManualDerived(frame, definition, this.context, signals.values, 0, derivedBeforeFilter(definition));
    return { decoded: [...signals.decoded, ...derived.decoded], diagnostics: derived.diagnostics };
  }

  decode(packed: PackedFrames): PackedSignals {
    const rowFrames: number[] = []; const rowStarts: number[] = [0]; const rowKinds: number[] = []; const mainFrames: number[] = [];
    let signals = new Uint32Array(Math.max(16, packed.count * 4)); let values = new Float64Array(signals.length); let labels = new Uint32Array(signals.length);
    const labelTexts: string[] = []; const labelNumbers = new Map<string, number>();
    let used = 0;
    for (let index = 0; index < packed.count; index++) {
      const canId = packed.canIds[index], extended = (packed.flags[index] & 1) !== 0;
      const frameKey = key(canId, extended);
      const plugin = this.pluginKeys.has(frameKey);
      const named = this.byChannel?.get(packed.channels[index]);
      let definition = named?.definitions.get(frameKey);
      // A CAN ID first met here that a J1939 definition matches by PGN gets a definition of its own on the main thread
      // (its Signal IDs name the CAN ID); later pieces are decoded with it.
      if (!definition && named && extended && named.pgns.size && matchJ1939(named.pgns, canId)) { mainFrames.push(index); continue; }
      definition ??= this.rest.definitions.get(frameKey);
      if (!definition && extended && this.rest.pgns.size && matchJ1939(this.rest.pgns, canId)) { mainFrames.push(index); continue; }
      if (!definition && !plugin) continue;
      const alone = !definition || this.alone.get(definition)!;
      const frame = unpackFrame(packed, index) as CanFrame;
      const result = !definition ? undefined : alone ? decodeManualFrame(frame, definition, this.context) : this.decodeBeforeFilter(frame, definition);
      // A diagnostic names the frame by its ID, which only the main thread knows: such a frame is decoded there.
      if (result?.diagnostics.length) { mainFrames.push(index); continue; }
      const kind = !alone ? ROW_SIGNALS : plugin ? ROW_MANUAL : ROW_DONE;
      const decoded = result?.decoded ?? [];
      if (!decoded.length && kind === ROW_DONE) continue;
      if (used + decoded.length > signals.length) {
        const size = Math.max(signals.length * 2, used + decoded.length);
        const grow = <T extends Uint32Array | Float64Array>(array: T): T => { const next = new (array.constructor as new (length: number) => T)(size); next.set(array); return next; };
        signals = grow(signals); values = grow(values); labels = grow(labels);
      }
      let complete = true; const start = used;
      for (const item of decoded) {
        const number = this.signalNumbers.get(item.definition.id);
        if (number === undefined || item.sample.quality !== 'valid' || !Object.is(item.sample.timestamp, frame.timestamp) || item.sample.filterEvidence !== undefined || item.sample.originalTimestamp !== undefined) { complete = false; break; }
        signals[used] = number; values[used] = item.sample.value;
        const label = item.sample.valueLabel;
        if (label === undefined) labels[used] = 0;
        else { let text = labelNumbers.get(label); if (text === undefined) { text = labelTexts.length; labelTexts.push(label); labelNumbers.set(label, text); } labels[used] = text + 1; }
        used++;
      }
      if (!complete) { used = start; mainFrames.push(index); continue; }
      rowFrames.push(index); rowStarts.push(used); rowKinds.push(kind);
    }
    return {
      rows: rowFrames.length, rowFrames: Uint32Array.from(rowFrames), rowStarts: Uint32Array.from(rowStarts), rowKinds: Uint8Array.from(rowKinds),
      signals: signals.slice(0, used), values: values.slice(0, used), labels: labels.slice(0, used), labelTexts, mainFrames: Uint32Array.from(mainFrames),
    };
  }
}

function key(canId: number, extended: boolean): number { return canId * 2 + (extended ? 1 : 0); }

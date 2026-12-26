import type { ManualFrameDefinition } from '../manual/manualDefinition';
import { checkE2EFrame, e2eLayout, type E2EFrameResult, type E2ELayout } from './e2e';

/** What the E2E check reads frames from (the frame store). */
export interface E2EFrameSource {
  readonly size: number;
  canRefOrdinals(canId: number, extended: boolean): { readonly length: number; at(index: number): number } | undefined;
  payloadAt(ordinal: number): { readonly data: Uint8Array; readonly channel: number; readonly timestamp: number } | undefined;
}

/** One frame that failed, with what was found (see `E2EFrameResult`); `crcBytes` tells how wide its CRC is. */
export interface E2EIssue extends E2EFrameResult { readonly ordinal: number; readonly time: number; readonly channel: number; readonly crcBytes: number; readonly counterMax: number }

class Growable<T extends Float64Array | Uint32Array | Uint8Array> {
  length = 0;
  constructor(public values: T, private readonly make: (size: number) => T) {}
  push(value: number): void {
    if (this.length === this.values.length) { const next = this.make(Math.max(64, this.values.length * 2)); next.set(this.values); this.values = next; }
    this.values[this.length++] = value;
  }
}
const floats = () => new Growable(new Float64Array(0), (size) => new Float64Array(size));
const ordinalList = () => new Growable(new Uint32Array(0), (size) => new Uint32Array(size));
const byteList = () => new Growable(new Uint8Array(0), (size) => new Uint8Array(size));

/** The failed frames of one channel, by time: for counting them up to a time position. */
class ChannelErrors {
  readonly times = floats(); private sortedCopy?: Float64Array; private sorted = true;
  add(time: number): void { if (this.times.length && time < this.times.values[this.times.length - 1]) this.sorted = false; this.times.push(time); this.sortedCopy = undefined; }
  /** Failed frames with a time in [start, end]. */
  count(start: number, end: number): number {
    const values = this.sorted ? this.times.values.subarray(0, this.times.length) : (this.sortedCopy ??= this.times.values.slice(0, this.times.length).sort());
    return upper(values, end) - lower(values, start);
  }
}
function lower(values: ArrayLike<number>, value: number): number { let low = 0; let high = values.length; while (low < high) { const middle = (low + high) >>> 1; if (values[middle] < value) low = middle + 1; else high = middle; } return low; }
function upper(values: ArrayLike<number>, value: number): number { let low = 0; let high = values.length; while (low < high) { const middle = (low + high) >>> 1; if (values[middle] <= value) low = middle + 1; else high = middle; } return low; }

class KeyState {
  /** Frames of this CAN ID checked so far (an index into its ordinals). */
  cursor = 0;
  readonly last = new Map<number, number>();
  /** Failed frames in file order: ordinal, kinds and time. */
  readonly ordinals = ordinalList(); readonly kinds = byteList(); readonly times = floats(); readonly on = ordinalList();
  readonly channels = new Map<number, ChannelErrors>();
  constructor(readonly canId: number, readonly extended: boolean, private readonly layouts: readonly E2ELayout[], private readonly frames: readonly ManualFrameDefinition[], private readonly definitions?: E2EDefinitions) {}
  private readonly byChannel = new Map<number, E2ELayout | undefined>();
  /** The settings for frames on a channel: the CAN ID may be another Frame, or none, on another network. */
  layout(channel: number): E2ELayout | undefined {
    if (!this.definitions) return this.layouts[this.layouts.length - 1];
    if (!this.byChannel.has(channel)) { const frame = this.definitions.exact(this.canId, this.extended, channel); const at = frame ? this.frames.indexOf(frame) : -1; this.byChannel.set(channel, at < 0 ? undefined : this.layouts[at]); }
    return this.byChannel.get(channel);
  }
  restarted(): KeyState { return new KeyState(this.canId, this.extended, this.layouts, this.frames, this.definitions); }
}

/** Which Frame applies on a channel, when that depends on the channel. */
export interface E2EDefinitions { readonly signature: string; exact(canId: number, extended: boolean, channel: number): ManualFrameDefinition | undefined }

/** Frames checked per step before other work in the extension host gets a turn. */
const STEP_FRAMES = 20_000;

/**
 * The E2E check of a log: every frame of each CAN ID with E2E settings, in file order, per channel. It is incremental:
 * frames read later are checked from where it stopped; changed settings start it again. Only failed frames are kept.
 */
export class E2EScan {
  private states = new Map<string, KeyState>();
  private signature = '';
  private failed = 0;
  private checkedSize = 0;

  /** Takes the E2E settings of `frames`; true when they changed (the check starts again). */
  configure(frames: readonly ManualFrameDefinition[], definitions?: E2EDefinitions): boolean {
    const layouts = frames.flatMap((frame) => { const layout = e2eLayout(frame); return layout ? [{ frame, layout }] : []; });
    const signature = JSON.stringify(layouts.map(({ frame, layout }) => [frame.canId, frame.extended, layout, ...(definitions ? [frame.networkId] : [])])) + (layouts.length && definitions ? definitions.signature : '');
    if (signature === this.signature) return false;
    this.signature = signature; this.failed = 0; this.checkedSize = 0;
    const byKey = new Map<string, typeof layouts>();
    for (const item of layouts) { const name = key(item.frame.canId, item.frame.extended); byKey.set(name, [...byKey.get(name) ?? [], item]); }
    this.states = new Map([...byKey].map(([name, items]) => [name, new KeyState(items[0].frame.canId, items[0].frame.extended, items.map((item) => item.layout), items.map((item) => item.frame), definitions)]));
    return true;
  }

  get configured(): boolean { return this.states.size > 0; }
  /** Failed frames found so far. */
  get failureCount(): number { return this.failed; }
  /** True when every frame of `source` has been checked. */
  isCurrent(source: E2EFrameSource): boolean { return !this.states.size || this.checkedSize === source.size; }
  hasSettings(canId: number, extended: boolean, channel: number): boolean { return this.states.get(key(canId, extended))?.layout(channel) !== undefined; }

  /** Checks the frames not checked yet, a step at a time. */
  *steps(source: E2EFrameSource): Generator<void, void> {
    // The frames were read again from the start (the store was cleared): checked again from the first.
    if (source.size < this.checkedSize) { this.states = new Map([...this.states].map(([name, state]) => [name, state.restarted()])); this.failed = 0; this.checkedSize = 0; }
    const size = source.size; let done = 0;
    for (const state of this.states.values()) {
      const ordinals = source.canRefOrdinals(state.canId, state.extended); if (!ordinals) continue;
      for (; state.cursor < ordinals.length; state.cursor++) {
        const ordinal = ordinals.at(state.cursor); if (ordinal >= size) break;
        const frame = source.payloadAt(ordinal); if (!frame) continue;
        const layout = state.layout(frame.channel);
        const result = layout && checkE2EFrame(frame.data, layout, state.last.get(frame.channel));
        if (result) {
          state.last.set(frame.channel, result.counter);
          if (result.kinds) {
            state.ordinals.push(ordinal); state.kinds.push(result.kinds); state.times.push(frame.timestamp); state.on.push(frame.channel); this.failed++;
            let channel = state.channels.get(frame.channel); if (!channel) { channel = new ChannelErrors(); state.channels.set(frame.channel, channel); }
            channel.add(frame.timestamp);
          }
        }
        if (++done % STEP_FRAMES === 0) yield;
      }
    }
    this.checkedSize = size;
  }

  /** The kinds of failure of the frame at `ordinal` (0 when it passed or was not checked). */
  kindsAt(ordinal: number, canId: number, extended: boolean): number {
    const state = this.states.get(key(canId, extended)); if (!state) return 0;
    const at = lower(state.ordinals.values.subarray(0, state.ordinals.length), ordinal);
    return at < state.ordinals.length && state.ordinals.values[at] === ordinal ? state.kinds.values[at] : 0;
  }

  /** What failed in the frame at `ordinal`, worked out again from it and the frame before it on its channel. */
  issueAt(ordinal: number, canId: number, extended: boolean, source: E2EFrameSource): E2EIssue | undefined {
    const state = this.states.get(key(canId, extended)); if (!state || !this.kindsAt(ordinal, canId, extended)) return undefined;
    const frame = source.payloadAt(ordinal); const ordinals = source.canRefOrdinals(canId, extended); if (!frame || !ordinals) return undefined;
    const layout = state.layout(frame.channel); if (!layout) return undefined;
    let previous: number | undefined;
    // The previous frame of the CAN ID on the same channel that could be checked, as in `steps`: a frame too short for
    // the settings is passed over (at most a few thousand frames back on a busy multi-channel log).
    let index = lowerIn(ordinals, ordinal) - 1;
    for (let looked = 0; index >= 0 && looked < 100_000; index--, looked++) {
      const before = source.payloadAt(ordinals.at(index)); if (!before || before.channel !== frame.channel) continue;
      const checked = checkE2EFrame(before.data, layout, undefined); if (!checked) continue;
      previous = checked.counter; break;
    }
    const result = checkE2EFrame(frame.data, layout, previous); if (!result) return undefined;
    return { ...result, ordinal, time: frame.timestamp, channel: frame.channel, crcBytes: layout.config.profile === 'P05' ? 2 : 1, counterMax: layout.counterMax };
  }

  /** The failed frames of a CAN ID (on one channel, if given) received in [start, end]: the first `limit` of them by time, and how many there are. */
  failures(canId: number, extended: boolean, start = -Infinity, end = Infinity, limit = 500, channel?: number): { readonly items: { readonly ordinal: number; readonly time: number }[]; readonly count: number } | undefined {
    const state = this.states.get(key(canId, extended)); if (!state || channel !== undefined && !state.layout(channel)) return undefined;
    const items: { ordinal: number; time: number }[] = []; let count = 0;
    for (let index = 0; index < state.times.length; index++) { const time = state.times.values[index]; if (time < start || time > end || channel !== undefined && state.on.values[index] !== channel) continue; count++; if (items.length < limit) items.push({ ordinal: state.ordinals.values[index], time }); }
    return { items: items.sort((left, right) => left.time - right.time), count };
  }

  /** Failed frames of a CAN ID on one channel received in [start, end]; undefined when the CAN ID has no E2E settings there. */
  failuresUntil(canId: number, extended: boolean, channel: number, start: number, end: number): number | undefined {
    const state = this.states.get(key(canId, extended)); if (!state?.layout(channel)) return undefined;
    return state.channels.get(channel)?.count(start, end) ?? 0;
  }
}

function key(canId: number, extended: boolean): string { return `${extended ? 'e' : 's'}:${canId}`; }
function lowerIn(values: { readonly length: number; at(index: number): number }, value: number): number { let low = 0; let high = values.length; while (low < high) { const middle = (low + high) >>> 1; if (values.at(middle) < value) low = middle + 1; else high = middle; } return low; }

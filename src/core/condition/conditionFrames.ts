import type { ConditionFrame, ConditionRunner } from './conditionEngine';
import { frameKeyOf, signalFrameKey, type ConditionSignalName } from './conditionExpression';

/** A condition read with one combination of frames: it keeps what `for` and `changes` need for itself. */
export interface ConditionLane { readonly runner: ConditionRunner; readonly signals: readonly ConditionSignalName[] }

/**
 * Which combinations decide a row: those with a Signal of the row's own frame, so a value another frame still holds
 * never brings in the row of a frame that does not meet the condition itself. A row of a frame with none of the
 * condition's Signals is decided by all of them.
 */
export class ConditionLanes {
  private readonly byFrame = new Map<string, ConditionLane[]>();
  private readonly byId = new Map<string, ConditionLane[]>();
  private readonly idsByFrame = new Map<string, string[]>();
  /** Signals of a group (Plugin, MF4): which rows are theirs shows only in what the rows carry. */
  private readonly groupIds: readonly string[];
  private readonly merged = new Map<string, readonly ConditionLane[]>();

  constructor(readonly lanes: readonly ConditionLane[], private readonly carries: (row: number, signalId: string) => boolean) {
    const add = <T>(map: Map<string, T[]>, key: string, item: T) => { const list = map.get(key); if (!list) map.set(key, [item]); else if (!list.includes(item)) list.push(item); };
    const groups = new Set<string>();
    for (const lane of lanes) for (const signal of lane.signals) {
      add(this.byId, signal.id, lane);
      if (!signal.frameRef) { groups.add(signal.id); continue; }
      add(this.byFrame, signalFrameKey(signal), lane); add(this.idsByFrame, signalFrameKey(signal), signal.id);
    }
    this.groupIds = [...groups];
  }

  /** Any row (its frame decides, whichever of its Signals it carries). */
  ofRow(frame: { readonly canId: number; readonly extended?: boolean } | undefined, row: number): readonly ConditionLane[] {
    if (this.lanes.length === 1) return this.lanes;
    const own = frame && this.byFrame.get(frameKeyOf(frame));
    if (!this.groupIds.length) return own ?? this.lanes;
    const carried = this.carried(this.groupIds, row);
    if (!carried.length) return own ?? this.lanes;
    return own ? [...new Set([...own, ...this.ofIds(carried)])] : this.ofIds(carried);
  }

  /** A row listed for the Signals it carries. */
  ofCarried(frame: { readonly canId: number; readonly extended?: boolean }, row: number): readonly ConditionLane[] {
    if (this.lanes.length === 1) return this.lanes;
    const own = this.idsByFrame.get(frameKeyOf(frame));
    return this.ofIds(this.carried(own ? this.groupIds.length ? [...own, ...this.groupIds] : own : this.groupIds, row));
  }

  private carried(ids: readonly string[], row: number): readonly string[] { return ids.filter((id) => this.carries(row, id)); }

  private ofIds(ids: readonly string[]): readonly ConditionLane[] {
    if (ids.length === 1) return this.byId.get(ids[0])!;
    const key = JSON.stringify(ids); let lanes = this.merged.get(key);
    if (!lanes) { lanes = [...new Set(ids.flatMap((id) => this.byId.get(id)!))]; this.merged.set(key, lanes); }
    return lanes;
  }
}

/** Where a lane is: its last row, whose frame fields it keeps between rows. */
interface LaneState { readonly advanceClock: boolean; frame?: ConditionFrame; ordinal?: number }

/**
 * Which RAW Log rows a condition matches. Rows are decided in order of their ordinals, from the first on, however the
 * screen asks for them, so `changes` and `for` see every candidate row once and the same row always gives the same answer.
 *
 * A hold with a clock boundary is evaluated between frames using the previous frame's fields.
 * Candidates: rows of frames carrying a Signal the condition reads, or every row when it reads a frame field.
 */
export class ConditionFrameMatcher {
  private readonly found: Uint8Array;
  /** Candidates before `next` are evaluated; every ordinal up to `decidedThrough` is decided. */
  private next = 0; private decidedThrough = -1;
  private readonly states = new Map<ConditionLane, LaneState>();

  constructor(
    private readonly lanes: ConditionLanes,
    private readonly candidateList: ArrayLike<number> | undefined,
    readonly count: number,
    private readonly frameAt: (ordinal: number) => ConditionFrame | undefined,
    private readonly logStart?: number,
  ) {
    this.found = new Uint8Array((count + 7) >> 3);
  }

  /** The candidate ordinals, ascending; undefined when every row is one. */
  get candidates(): ArrayLike<number> | undefined { return this.candidateList; }

  matches(ordinal: number): boolean {
    if (!(ordinal >= 0 && ordinal < this.count)) return false;
    if (ordinal > this.decidedThrough) this.decideThrough(ordinal);
    return (this.found[ordinal >> 3] & (1 << (ordinal & 7))) !== 0;
  }

  private decideThrough(ordinal: number): void {
    const list = this.candidateList; const total = list ? list.length : this.count;
    while (this.next < total) {
      const candidate = list ? list[this.next] : this.next;
      if (candidate > ordinal) break;
      this.next++;
      const frame = this.frameAt(candidate);
      if (!frame) continue;
      // Every one is evaluated, also after one matched: each keeps its own state.
      for (const lane of list ? this.lanes.ofCarried(frame, candidate) : this.lanes.ofRow(frame, candidate)) {
        if (this.evaluate(lane, frame, candidate)) this.found[candidate >> 3] |= 1 << (candidate & 7);
      }
    }
    this.decidedThrough = ordinal;
  }

  private evaluate(lane: ConditionLane, frame: ConditionFrame, ordinal: number): boolean {
    const { runner } = lane; let state = this.states.get(lane);
    if (!state) { state = { advanceClock: runner.scheduleClockFrom(Math.min(this.logStart ?? frame.timestamp, frame.timestamp), frame) }; this.states.set(lane, state); }
    if (state.advanceClock) { runner.advanceBefore(frame.timestamp, state.frame, state.ordinal); state.frame = frame; state.ordinal = ordinal; }
    return runner.evaluate(frame.timestamp, frame, ordinal);
  }
}

/** The ordinals frames carrying any of these Signals have, ascending and once each. */
export function conditionCandidates(series: readonly { readonly length: number; frameOrdinal(index: number): number }[], count: number): Uint32Array {
  const marks = new Uint8Array((count + 7) >> 3); let total = 0;
  for (const item of series) for (let index = 0; index < item.length; index++) {
    const ordinal = item.frameOrdinal(index); if (ordinal < 0 || ordinal >= count) continue;
    const bit = 1 << (ordinal & 7); if (!(marks[ordinal >> 3] & bit)) { marks[ordinal >> 3] |= bit; total++; }
  }
  const result = new Uint32Array(total); let at = 0;
  for (let byte = 0; byte < marks.length; byte++) { const value = marks[byte]; if (!value) continue; for (let bit = 0; bit < 8; bit++) if (value & (1 << bit)) result[at++] = byte * 8 + bit; }
  return result;
}

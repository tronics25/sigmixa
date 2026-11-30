import type { ConditionFrame, ConditionRunner } from './conditionEngine';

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
  private advanceClock?: boolean;
  private previousFrame?: ConditionFrame;
  private previousOrdinal?: number;

  constructor(
    private readonly runner: ConditionRunner,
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
      this.advanceClock ??= this.runner.scheduleClockFrom(Math.min(this.logStart ?? frame.timestamp, frame.timestamp), frame);
      if (this.advanceClock) {
        this.runner.advanceBefore(frame.timestamp, this.previousFrame, this.previousOrdinal);
        this.previousFrame = frame; this.previousOrdinal = candidate;
      }
      if (this.runner.evaluate(frame.timestamp, frame, candidate)) this.found[candidate >> 3] |= 1 << (candidate & 7);
    }
    this.decidedThrough = ordinal;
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

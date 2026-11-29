import type { CanFrame } from './canFrame';

/** A test of one frame (see `frameMatcher`); `frame` makes the frame only when it is needed. */
export type FrameTest = (ordinal: number, frame: () => CanFrame | undefined) => boolean;

/** A list of row numbers that only grows, four bytes each. */
class RowList {
  private data = new Uint32Array(1024);
  length = 0;
  push(value: number): void {
    if (this.length === this.data.length) { const next = new Uint32Array(this.data.length * 2); next.set(this.data); this.data = next; }
    this.data[this.length++] = value;
  }
  at(index: number): number { return this.data[index]; }
  /** The first index whose value is at least `value`. */
  lowerBound(value: number): number {
    let low = 0; let high = this.length;
    while (low < high) { const middle = (low + high) >>> 1; if (this.data[middle] < value) low = middle + 1; else high = middle; }
    return low;
  }
}

/**
 * Finding inside the RAW Log's filter: every frame is read once, in the order the filter lists them, counting the frames
 * the filter shows (a frame's count before it is its row among them) and keeping those rows of the frames the search also
 * matches. Read in steps (`step`), so a large log keeps the extension free; frames read later (a log still being read)
 * are read on the next steps.
 *
 * `eventTimes`: the times of the bus events the filter lists among the frames (in their order); each is placed after the
 * frames the filter shows at or before its time, as the RAW Log places them (`mergedSlice`).
 */
export class FrameFindScan {
  private next = 0;
  private shown = 0;
  private readonly rows = new RowList();
  private readonly eventRanks: Int32Array;
  /** Events before this one are placed. */
  private placed = 0;

  /** `filter`: undefined when the filter shows every frame. */
  constructor(private readonly source: { readonly size: number; frame(ordinal: number): CanFrame | undefined }, private readonly filter: FrameTest | undefined, private readonly search: FrameTest, private readonly eventTimes: ArrayLike<number> = []) {
    this.eventRanks = new Int32Array(eventTimes.length);
  }

  /** The frames the filter shows before event `index` (those read so far, until the scan passes its time), never fewer than before an earlier event. */
  eventRank(index: number): number { return index < this.placed ? this.eventRanks[index] : this.shown; }

  /** Every frame there is now was read. */
  get complete(): boolean { return this.next >= this.source.size; }
  /** Matches found so far. */
  get count(): number { return this.rows.length; }
  /** Frames the filter showed among those read. */
  get filtered(): number { return this.shown; }
  /** The frame row (among the filter's frames) of match `index`. */
  rowAt(index: number): number { return this.rows.at(index); }
  /** Matches on frame rows before `row`. */
  lowerBound(row: number): number { return this.rows.lowerBound(row); }

  /** Reads frames for about `budgetMs` (at least a few hundred); true once every frame there is now was read. */
  step(budgetMs: number): boolean {
    const deadline = performance.now() + budgetMs; const size = this.source.size; let read = 0;
    while (this.next < size) {
      const ordinal = this.next++; let made: CanFrame | undefined; let tried = false;
      const frame = () => { if (!tried) { tried = true; made = this.source.frame(ordinal); } return made; };
      if (!this.filter || this.filter(ordinal, frame)) {
        if (this.placed < this.eventTimes.length) this.placeEvents(frame()?.timestamp ?? -Infinity);
        if (this.search(ordinal, frame)) this.rows.push(this.shown);
        this.shown++;
      }
      if (++read % 256 === 0 && performance.now() >= deadline) break;
    }
    return this.complete;
  }

  /** Events before a frame at `timestamp` follow the frames counted so far. */
  private placeEvents(timestamp: number): void {
    while (this.placed < this.eventTimes.length && this.eventTimes[this.placed] < timestamp) this.eventRanks[this.placed++] = this.shown;
  }
}

/** The rows a search matched, ascending: how many lie before a row, and (when it is quick) the row of a match. */
export interface FindMatches {
  readonly length: number;
  lowerBound(row: number): number;
  row?(index: number): number;
}

/** Matches as an ascending array of rows. */
export function arrayMatches(rows: ArrayLike<number>): FindMatches {
  return {
    length: rows.length,
    lowerBound(row) { let low = 0; let high = rows.length; while (low < high) { const middle = (low + high) >>> 1; if (rows[middle] < row) low = middle + 1; else high = middle; } return low; },
    row: (index) => rows[index],
  };
}

/** The row of match `index` among `rowCount` rows (by halving when `matches` cannot say it directly). */
export function matchRow(matches: FindMatches, index: number, rowCount: number): number {
  if (matches.row) return matches.row(index);
  // The first row with more than `index` matches up to and including it.
  let low = 0; let high = Math.max(0, rowCount - 1);
  while (low < high) { const middle = Math.floor((low + high) / 2); if (matches.lowerBound(middle + 1) > index) high = middle; else low = middle + 1; }
  return low;
}

/** `first`: the first match at or after the row (where a new search starts); `next` / `previous`: the next match after or before it. */
export type FindDirection = 'first' | 'next' | 'previous';

/**
 * The match to go to from `from` (the current row; undefined: none), wrapping around past either end like VS Code's
 * find. `complete`: every row was searched; while some are not, a match past the end may yet be found, so no wrap is
 * made (undefined: wait for more matches). Undefined also when there is no match.
 */
export function findTarget(matches: FindMatches, from: number | undefined, direction: FindDirection, complete: boolean): number | undefined {
  const count = matches.length;
  if (direction === 'previous') {
    const before = from === undefined ? count : matches.lowerBound(from);
    if (before > 0) return before - 1;
    return complete && count ? count - 1 : undefined;
  }
  const at = from === undefined ? 0 : matches.lowerBound(direction === 'first' ? from : from + 1);
  if (at < count) return at;
  return complete && count ? 0 : undefined;
}

/** The match index of `row`, or undefined when the row is no match. */
export function matchIndexOf(matches: FindMatches, row: number | undefined, rowCount: number): number | undefined {
  if (row === undefined) return undefined;
  const index = matches.lowerBound(row);
  return index < matches.length && matchRow(matches, index, rowCount) === row ? index : undefined;
}

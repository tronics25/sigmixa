/** Shortest time between two updates of one view while the log loads. */
const VIEW_INTERVAL_MS = 1000;
/** After an update, as many times what it took to calculate goes by before the next one: loading keeps about 90% of the time. */
const REST_FACTOR = 9;
/** Views are updated together while their calculations take no longer than this in all; slower ones take turns. */
const TOGETHER_MS = 100;

/**
 * Whose turn it is to draw what has been read so far while the log loads: the views updated longest ago first, as many
 * together as are quick to calculate, and later when calculating takes longer. `wake` is called when the next may be asked for.
 */
export class LiveViews<T> {
  private readonly running = new Set<T>(); private resumeAt = 0; private spent = 0;
  private readonly updatedAt = new Map<T, number>(); private readonly cost = new Map<T, number>();
  constructor(private readonly wake: (afterMs: number) => void, private readonly now: () => number = () => performance.now()) {}

  /** Asks those of `views` (the ones on screen) whose turn it is for an update; `ask` returns false when a view has nothing to ask now. */
  next(views: readonly T[], ask: (view: T) => boolean): void {
    const now = this.now(); if (this.running.size || now < this.resumeAt) return;
    const at = (view: T) => this.updatedAt.get(view) ?? -Infinity; let expected = 0;
    for (const view of [...views].sort((left, right) => at(left) === at(right) ? 0 : at(left) - at(right))) {
      if (now - at(view) < VIEW_INTERVAL_MS) return;
      const cost = this.cost.get(view) ?? 0; if (this.running.size && expected + cost > TOGETHER_MS) return;
      if (ask(view)) { this.running.add(view); this.updatedAt.set(view, now); expected += cost; }
    }
  }
  /** A view got an answer; `elapsedMs` is what calculating it took. */
  answered(view: T, elapsedMs = 0): void { if (!this.running.delete(view)) return; this.cost.set(view, elapsedMs); this.spent += elapsedMs; this.rest(); }
  /** The view is gone. */
  remove(view: T): void { this.updatedAt.delete(view); this.cost.delete(view); if (this.running.delete(view)) this.rest(); }
  /** The answers awaited will not come. */
  clear(): void { this.running.clear(); this.spent = 0; }
  private rest(): void { if (this.running.size) return; const rest = this.spent * REST_FACTOR; this.spent = 0; this.resumeAt = this.now() + rest; this.wake(rest); }
}

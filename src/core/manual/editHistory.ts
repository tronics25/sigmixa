/**
 * Undo and redo of a definition editor, kept as the states its edits produced (each edit is saved at once, so undoing
 * puts the earlier state back and saves that). Shared by the Frame editor and Common Definitions.
 */
export class EditHistory<T> {
  private readonly undoStack: T[] = [];
  private readonly redoStack: T[] = [];
  private state: T | undefined;
  constructor(private readonly limit = 200) {}

  /** The state the last edit, undo or redo left. */
  get current(): T | undefined { return this.state; }
  get canUndo(): boolean { return this.undoStack.length > 0 && this.state !== undefined; }
  get canRedo(): boolean { return this.redoStack.length > 0 && this.state !== undefined; }

  /** Starts over from a state, as when the definition is opened or changed elsewhere. */
  reset(state: T | undefined): void { this.undoStack.length = 0; this.redoStack.length = 0; this.state = state; }

  /** next: the state an edit produced. A joining edit (typing on in the same text box) is part of the step before it. */
  record(next: T, join = false): void {
    if (this.state !== undefined && !join) {
      this.undoStack.push(this.state);
      if (this.undoStack.length > this.limit) this.undoStack.shift();
    }
    this.redoStack.length = 0;
    this.state = next;
  }

  /** The state to go back (or forward) to, now current; undefined when there is none. */
  step(redo: boolean): T | undefined {
    const target = (redo ? this.redoStack : this.undoStack).pop();
    if (target === undefined || this.state === undefined) return undefined;
    (redo ? this.undoStack : this.redoStack).push(this.state);
    this.state = target;
    return target;
  }

  /** Puts in the state as saved, when saving rewrote it (the same definition, a new object). */
  replaceCurrent(state: T): void { this.state = state; }

  /** Rewrites every kept state, as a rename elsewhere rewrites the definition. */
  map(rewrite: (state: T) => T): void {
    if (this.state !== undefined) this.state = rewrite(this.state);
    for (const stack of [this.undoStack, this.redoStack]) stack.forEach((item, index) => { stack[index] = rewrite(item); });
  }
}

/**
 * Typing without a pause of a second in one text box is one step, as in a text editor; any other edit starts a step.
 * joins: whether the edit made now belongs to the step before it.
 */
export class TypingSteps {
  private last: { source: unknown; at: number } | undefined;
  joins(source: unknown, typing: boolean, now: number): boolean {
    const last = this.last; const joined = typing && last !== undefined && last.source === source && now - last.at < 1000;
    this.last = { source, at: now };
    return joined;
  }
  /** After an undo or redo the next edit starts a step of its own. */
  clear(): void { this.last = undefined; }
}

import { renameExpressionSignal } from '../calculation/expression';
import type { ManualDerivedOperation, ManualDerivedSignalDefinition, ManualFrameDefinition } from './manualDefinition';

/** What an operation names its input Signals with: the expression, or the name of its one input. */
const referenceText = (operation: ManualDerivedOperation) => operation.type === 'expression' ? operation.expression : operation.input;

function renameReference(operation: ManualDerivedOperation, text: string, before: string, after: string): ManualDerivedOperation {
  if (operation.type === 'expression') return { ...operation, expression: renameExpressionSignal(text, before, after) };
  return { ...operation, input: text.trim() === before ? after : text };
}

/**
 * Lets the Derived Signals of a Frame follow the name of one of its Signals while that name is typed. A name that is
 * empty, taken or has a "]" is not followed: the references keep the last name that was, and follow the next one.
 */
export class SignalRename {
  private name: string;
  /** Per Derived Signal, its text before the typing: a name only passed through must not take over what already used it. */
  private readonly typed = new Map<string, { readonly source: string; readonly before: string; readonly written: string }>();
  constructor(private readonly id: string, name: string) { this.name = name.trim(); }

  /** Typing starts anew: what the references say now is what they mean. */
  restart(): void { this.typed.clear(); }

  /** The Derived Signals of `frame` (as it was before the edit) with their references following the name `next`. */
  derivedSignals(frame: ManualFrameDefinition, next: string): readonly ManualDerivedSignalDefinition[] | undefined {
    const before = this.name; const after = next.trim(); const derived = frame.derivedSignals;
    const taken = (name: string) => [...frame.signals, ...(derived ?? [])].some((signal) => signal.id !== this.id && signal.name.trim() === name);
    if (!after || after === before || after.includes(']') || taken(after)) return derived;
    this.name = after;
    // While two Signals had the name, the references are left to the other one.
    if (taken(before)) return derived;
    return derived?.map((signal) => {
      const current = referenceText(signal.operation); const known = this.typed.get(signal.id);
      const base = known?.written === current ? known : { source: current, before };
      const operation = renameReference(signal.operation, base.source, base.before, after); const written = referenceText(operation);
      this.typed.set(signal.id, { source: base.source, before: base.before, written });
      return written === current ? signal : { ...signal, operation };
    });
  }
}

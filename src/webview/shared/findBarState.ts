/** Where the find bar's search stands, as the extension last said. */
export interface FindCount {
  /** Matches found so far (all of them once `complete`). */
  readonly total: number;
  readonly complete: boolean;
  /** The match the current row is (0 = first); undefined when it is none. */
  readonly index?: number;
}

/**
 * The count the find bar shows: "n / total", "? / total" while the current row is no match, "0 / 0" with none, and the
 * total followed by "…" while more of a large log is still being searched. Empty without a search (no text, or an invalid one).
 */
export function findCountText(count: FindCount | undefined): string {
  if (!count) return '';
  const total = `${count.total.toLocaleString()}${count.complete ? '' : '…'}`;
  if (!count.complete && count.total === 0) return '…';
  return `${count.index === undefined ? (count.total ? '?' : '0') : (count.index + 1).toLocaleString()} / ${total}`;
}

/** What a key does while the find bar is open (as VS Code's find widget: Enter / F3 next, Shift for the previous one, Esc closes). */
export type FindKeyAction = 'next' | 'previous' | 'close';

/**
 * The action of a key pressed in the find bar's box (`inBox`) or anywhere on the view while the bar is open.
 * `choicesOpen`: the box's suggestions or its form take Enter and Esc first.
 */
export function findKeyAction(event: { readonly key: string; readonly shiftKey: boolean; readonly metaKey: boolean; readonly ctrlKey: boolean; readonly altKey: boolean; readonly isComposing?: boolean }, inBox: boolean, choicesOpen: boolean): FindKeyAction | undefined {
  if (event.isComposing) return undefined;
  const modifier = event.metaKey || event.ctrlKey;
  if (event.key === 'F3' && !modifier && !event.altKey) return event.shiftKey ? 'previous' : 'next';
  // ⌘G / Ctrl+G and with Shift, as VS Code's Find Next / Previous on macOS.
  if (modifier && !event.altKey && event.key.toLowerCase() === 'g') return event.shiftKey ? 'previous' : 'next';
  if (!inBox || choicesOpen || modifier || event.altKey) return undefined;
  if (event.key === 'Enter') return event.shiftKey ? 'previous' : 'next';
  if (event.key === 'Escape') return 'close';
  return undefined;
}

import { showActionMenu } from '../shared/contextMenu';
import type { ViewContextAction } from '../shared/viewContextAction';
import { button } from './valueLabelGrid';

/** One definition that refers to a row: shown in the list the count opens, and opened when chosen. */
export interface Reference { readonly label: string; open(): void }

/**
 * The count of what refers to a row (VALUE TABLES: the Signals using a table; NODES: the Frames a node sends or
 * receives), the same in both tables: the number in its column opens the list, and the row menu shows the same command.
 */
export function referenceCount(label: string, icon: string, scroller: HTMLElement) {
  let references: readonly Reference[] = [];
  const count = button('', show);
  count.className = 'value-ref-count'; count.setAttribute('aria-haspopup', 'menu'); count.tabIndex = -1;
  function show(): void {
    if (!references.length) return;
    const rect = count.getBoundingClientRect();
    showActionMenu(references.map(reference => ({ label: reference.label, icon, run: reference.open })),
      count.getAttribute('aria-label')!, rect.left, rect.bottom, count, { trigger: count, scroller });
  }
  return {
    button: count,
    set(next: readonly Reference[]): void {
      references = next;
      count.textContent = String(next.length); count.disabled = !next.length;
      count.setAttribute('aria-label', label + ' (' + next.length + ')');
    },
    /** The row menu's command, greyed while nothing refers to the row. */
    action: (): ViewContextAction => ({ label, icon: 'references', enabled: references.length > 0, run: show }),
  };
}

import { showActionMenu } from '../shared/contextMenu';
import type { ViewContextAction } from '../shared/viewContextAction';
import { button } from './valueLabelGrid';
import { t } from '../shared/i18n';

/** One definition that refers to a row: shown in the list the count opens, and opened when chosen; one without a page of its own is only named. */
export interface Reference { readonly label: string; readonly open?: () => void }
const referenceItem = ({ label, open }: Reference, icon: string): ViewContextAction => open ? { label, icon, run: open } : { label, icon, enabled: false, run: () => {} };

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
    showActionMenu(references.map(reference => referenceItem(reference, icon)),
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
    action: (): ViewContextAction => ({ label, icon: 'references', enabled: references.length > 0, run: show,
      submenu: () => referenceItems(references, icon, show) }),
  };
}

/** The most references the row menu lists itself; past them it ends with "Show All…", which opens the whole list. */
export const SUBMENU_REFERENCES = 15;
/** The row menu's submenu: each reference, opened when chosen, up to SUBMENU_REFERENCES of them. */
export function referenceItems(references: readonly Reference[], icon: string, showAll: () => void): (ViewContextAction | null)[] {
  const items: (ViewContextAction | null)[] = references.slice(0, SUBMENU_REFERENCES).map(reference => referenceItem(reference, icon));
  if (references.length > SUBMENU_REFERENCES) items.push(null, { label: t('Show All…', 'すべて表示…') + ' (' + references.length + ')', icon: 'list-flat', run: showAll });
  return items;
}

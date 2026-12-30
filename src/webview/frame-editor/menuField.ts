import { field } from '../shared/definitionField';
import { setGlyph } from '../shared/glyph';
import { button, el } from './valueLabelGrid';

/** A field that looks like the selects beside it and opens a menu, also with the arrow keys. */
export function menuField(caption: string, controlKey: string, menu: () => void): { readonly element: HTMLElement; readonly open: HTMLButtonElement; readonly text: HTMLElement } {
  const open = button('', () => { if (open.getAttribute('aria-expanded') === 'true') return; menu(); }); open.className = 'menu-select'; open.dataset.controlKey = controlKey; open.setAttribute('aria-haspopup', 'menu'); open.setAttribute('aria-expanded', 'false');
  const text = el('span'); const arrow = el('span'); setGlyph(arrow, 'chevron-down'); arrow.setAttribute('aria-hidden', 'true'); open.append(text, arrow);
  open.addEventListener('keydown', (event) => { if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); open.click(); } });
  return { element: field(caption, open), open, text };
}

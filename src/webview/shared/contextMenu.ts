import { setGlyph } from './glyph';
import type { ViewContextAction } from './viewContextAction';

let closeOpenMenu: (() => void) | undefined;

/** Closes the menu that is open, if any. */
export function closeActionMenu(): void { closeOpenMenu?.(); }

/**
 * The one context menu used by every view: icon + label rows, ↑/↓/Home/End to move, Esc to close
 * (focus returns to `returnFocus`), and it closes on outside click, blur, resize or scrolling `scroller`.
 * An item with a submenu opens it beside itself on hover, click, → or Enter; ← or Esc closes it again.
 */
export function showActionMenu(actions: readonly (ViewContextAction | null)[], label: string, x: number, y: number, returnFocus: HTMLElement, options: { trigger?: HTMLButtonElement; scroller?: HTMLElement } = {}): void {
  closeOpenMenu?.();
  const { trigger, scroller } = options;
  trigger?.setAttribute('aria-expanded', 'true');
  const lifetime = new AbortController();
  /** The open menus, the first one and then each submenu opened from the one before it. */
  const levels: { menu: HTMLDivElement; buttons: HTMLButtonElement[]; opener?: HTMLButtonElement }[] = [];
  let hover: ReturnType<typeof setTimeout> | undefined;
  const closeFrom = (depth: number) => {
    while (levels.length > depth) { const level = levels.pop()!; level.menu.remove(); level.opener?.setAttribute('aria-expanded', 'false'); }
  };
  const close = () => { clearTimeout(hover); closeFrom(0); lifetime.abort(); trigger?.setAttribute('aria-expanded', 'false'); closeOpenMenu = undefined; };
  closeOpenMenu = close;
  const place = (menu: HTMLElement, left: number, top: number) => {
    const rect = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(4, Math.min(left, window.innerWidth - rect.width - 4))}px`;
    menu.style.top = `${Math.max(4, Math.min(top, window.innerHeight - rect.height - 4))}px`;
  };
  function openSubmenu(depth: number, opener: HTMLButtonElement, item: ViewContextAction, focus: boolean): void {
    clearTimeout(hover);
    if (levels[depth + 1]?.opener === opener) { if (focus) levels[depth + 1].buttons.find((button) => !button.disabled)?.focus({ preventScroll: true }); return; }
    closeFrom(depth + 1);
    const level = build(item.submenu!(), item.label, depth + 1); level.opener = opener;
    opener.setAttribute('aria-expanded', 'true');
    // Beside the item, its first entry level with it; on the other side when the screen ends there.
    const box = opener.getBoundingClientRect(), width = level.menu.getBoundingClientRect().width;
    const padding = parseFloat(getComputedStyle(level.menu).paddingTop) || 0;
    const right = box.right + 2, left = box.left - width - 2;
    place(level.menu, right + width <= window.innerWidth - 4 || left < 4 ? right : left, box.top - padding - 1);
    if (focus) level.buttons.find((button) => !button.disabled)?.focus({ preventScroll: true });
  }
  function build(items: readonly (ViewContextAction | null)[], title: string, depth: number) {
    const menu = document.createElement('div'); menu.className = 'context-menu visualize-context-menu'; menu.setAttribute('role', 'menu'); menu.setAttribute('aria-label', title);
    const level = { menu, buttons: [] as HTMLButtonElement[], opener: undefined as HTMLButtonElement | undefined };
    levels.push(level);
    for (const item of items) {
      if (!item) { const separator = document.createElement('div'); separator.setAttribute('role', 'separator'); menu.appendChild(separator); continue; }
      const button = document.createElement('button'); button.type = 'button'; button.tabIndex = -1;
      button.setAttribute('role', item.checked === undefined ? 'menuitem' : 'menuitemcheckbox');
      if (item.checked !== undefined) button.setAttribute('aria-checked', String(item.checked));
      button.disabled = item.enabled === false;
      if (item.warning) { button.classList.add('is-full'); button.title = item.warning; }
      const icon = document.createElement('span'); setGlyph(icon, item.checked ? 'check' : item.icon); icon.setAttribute('aria-hidden', 'true');
      const text = document.createElement('span'); text.textContent = item.label; button.append(icon, text);
      const sub = item.submenu && !button.disabled;
      if (sub) {
        button.setAttribute('aria-haspopup', 'menu'); button.setAttribute('aria-expanded', 'false');
        const arrow = document.createElement('span'); setGlyph(arrow, 'chevron-right', 'submenu-arrow'); arrow.setAttribute('aria-hidden', 'true'); button.append(arrow);
      }
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        if (sub) { openSubmenu(depth, button, item, true); return; }
        close(); item.run();
      });
      // Resting on an item opens its submenu, or closes the one another item opened, as VS Code's menus do.
      button.addEventListener('pointerenter', () => {
        clearTimeout(hover); if (!button.disabled) button.focus({ preventScroll: true });
        hover = setTimeout(() => { if (sub) openSubmenu(depth, button, item, false); else closeFrom(depth + 1); }, 200);
      });
      level.buttons.push(button); menu.appendChild(button);
    }
    menu.addEventListener('pointerenter', () => { if (levels[depth + 1]) clearTimeout(hover); });
    document.body.appendChild(menu);
    return level;
  }
  build(actions, label, 0);
  place(levels[0].menu, x, y);
  const outside = (target: Node) => !levels.some((level) => level.menu.contains(target)) && !trigger?.contains(target);
  document.addEventListener('pointerdown', (event) => { if (outside(event.target as Node)) close(); }, { capture: true, signal: lifetime.signal });
  document.addEventListener('keydown', (event) => {
    const depth = Math.max(0, levels.findIndex((level) => level.menu.contains(document.activeElement)));
    const level = levels[depth];
    const back = () => { const opener = level.opener; closeFrom(depth); opener?.focus({ preventScroll: true }); };
    if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation();
      if (depth > 0) back(); else { close(); returnFocus.focus({ preventScroll: true }); }
    } else if (event.key === 'Tab') close();
    else if (event.key === 'ArrowLeft' && depth > 0) { event.preventDefault(); event.stopPropagation(); back(); }
    else if (event.key === 'ArrowRight') {
      const button = document.activeElement as HTMLButtonElement;
      if (level.buttons.includes(button) && button.getAttribute('aria-haspopup') === 'menu') { event.preventDefault(); event.stopPropagation(); button.click(); }
    } else if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
      event.preventDefault(); event.stopPropagation(); const enabled = level.buttons.filter((button) => !button.disabled);
      const current = enabled.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? enabled.length - 1 : (current + (event.key === 'ArrowUp' ? -1 : 1) + enabled.length) % enabled.length;
      enabled[next]?.focus();
    }
  }, { capture: true, signal: lifetime.signal });
  window.addEventListener('blur', close, { signal: lifetime.signal });
  window.addEventListener('resize', close, { signal: lifetime.signal });
  scroller?.addEventListener('scroll', close, { signal: lifetime.signal });
  levels[0].buttons.find((button) => !button.disabled)?.focus({ preventScroll: true });
}

/** Inputs whose text VS Code's Cut / Copy / Paste act on. */
const TEXT_INPUTS = new Set(['', 'text', 'search', 'number', 'email', 'url', 'tel', 'password']);
const keepsTextMenu = (target: EventTarget | null): target is HTMLElement =>
  target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && TEXT_INPUTS.has(target.getAttribute('type') ?? ''))
  || (target instanceof HTMLElement && target.isContentEditable);

/**
 * VS Code puts Cut / Copy / Paste on every right-click in a webview, where they do nothing on an empty area. The page
 * turns them off and keeps them only in a text field, where they act on its text; a table row shows its own menu.
 */
export function limitDefaultContextMenu(): void {
  document.documentElement.dataset.vscodeContext = JSON.stringify({ preventDefaultContextMenuItems: true });
  // VS Code reads the attribute from the clicked element up, after the page's own handlers: mark the field first.
  document.addEventListener('contextmenu', event => {
    if (keepsTextMenu(event.target) && !event.target.dataset.vscodeContext)
      event.target.dataset.vscodeContext = JSON.stringify({ preventDefaultContextMenuItems: false });
  }, true);
}

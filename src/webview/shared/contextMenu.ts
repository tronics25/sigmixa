import { setGlyph } from './glyph';
import type { ViewContextAction } from './viewContextAction';

let closeOpenMenu: (() => void) | undefined;

/** Entries shown after the actions of a menu, below a heading: `items` scroll by themselves, `last` is always in view. */
export interface ActionMenuSection {
  readonly title: string;
  readonly items: () => readonly ViewContextAction[];
  readonly last: () => ViewContextAction;
}
/** Entries below a heading of their own, after the actions and before the section. */
export interface ActionMenuGroup { readonly title: string; readonly items: readonly ViewContextAction[] }
/** The height of one entry of a section, and how many show at most: a half one tells that there are more. */
const ENTRY_HEIGHT = 28; const ENTRIES_SHOWN = 7; const ENTRIES_BEFORE_MORE = 6.5; const ENTRIES_AT_LEAST = 1.5;

/** Closes the menu that is open, if any. */
export function closeActionMenu(): void { closeOpenMenu?.(); }

/**
 * The one context menu used by every view: icon + label rows, ↑/↓/Home/End to move, Esc to close
 * (focus returns to `returnFocus`), and it closes on outside click, blur, resize or scrolling `scroller`.
 * An item with a submenu opens it beside itself on hover, click, → or Enter; ← or Esc closes it again.
 * In a `section`, an item with `keepOpen` leaves the menu open, and one with `input` becomes a text box in its place (Enter submits, Esc puts the item back).
 */
export function showActionMenu(actions: readonly (ViewContextAction | null)[], label: string, x: number, y: number, returnFocus: HTMLElement, options: { trigger?: HTMLButtonElement; scroller?: HTMLElement; onClose?: () => void; groups?: readonly ActionMenuGroup[]; section?: ActionMenuSection } = {}): void {
  closeOpenMenu?.();
  const { trigger, scroller, onClose, groups = [], section } = options;
  trigger?.setAttribute('aria-expanded', 'true');
  const lifetime = new AbortController();
  /** The open menus, the first one and then each submenu opened from the one before it. */
  const levels: { menu: HTMLDivElement; buttons: HTMLButtonElement[]; opener?: HTMLButtonElement }[] = [];
  /** The scrolling part of the section, and where its buttons start among those of the first menu. */
  let entries: { readonly host: HTMLElement; readonly list: HTMLElement; readonly start: number } | undefined;
  /** The text box an item turned into; `leave` puts the item back. */
  let typing: { readonly input: HTMLInputElement; readonly leave: () => HTMLButtonElement } | undefined;
  let hover: ReturnType<typeof setTimeout> | undefined;
  /** The items were made again or scrolled by a key under a pointer that has not moved since: the one now below it was not chosen. */
  let resting = false;
  const closeFrom = (depth: number) => {
    while (levels.length > depth) { const level = levels.pop()!; level.menu.remove(); level.opener?.setAttribute('aria-expanded', 'false'); }
  };
  const close = () => { clearTimeout(hover); typing = undefined; closeFrom(0); lifetime.abort(); trigger?.setAttribute('aria-expanded', 'false'); closeOpenMenu = undefined; onClose?.(); };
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
    levels.push(level); fill(level, depth, items, menu);
    menu.addEventListener('pointerenter', () => { if (levels[depth + 1]) clearTimeout(hover); });
    document.body.appendChild(menu);
    return level;
  }
  /** A separator, the heading, and the place for the entries below it. */
  function headed(menu: HTMLElement, title: string): HTMLElement {
    const separator = document.createElement('div'); separator.setAttribute('role', 'separator');
    const heading = document.createElement('div'); heading.className = 'context-menu-heading'; heading.textContent = title; heading.setAttribute('aria-hidden', 'true');
    // Entries that are all there is need no heading: the menu itself has the name.
    const only = !menu.childElementCount; const host = document.createElement('div'); host.setAttribute('role', 'group'); host.setAttribute('aria-label', title);
    menu.append(...(only ? [] : [separator, heading]), host); return host;
  }
  function addSection({ title }: ActionMenuSection): void {
    const { menu, buttons } = levels[0]; const host = headed(menu, title);
    const list = document.createElement('div'); list.className = 'context-menu-entries'; list.setAttribute('role', 'none');
    host.append(list); entries = { host, list, start: buttons.length }; fillSection();
  }
  function fillSection(): void {
    const { host, list, start } = entries!; const level = levels[0];
    level.buttons.length = start; list.replaceChildren(); host.replaceChildren(list);
    fill(level, 0, section!.items(), list); fill(level, 0, [section!.last()], host);
  }
  /** Gives the entries the height the window leaves them, down to a least one; below that the whole menu scrolls. */
  function fit(): void {
    if (!entries) return;
    const { list } = entries; const { menu } = levels[0]; const count = list.childElementCount; const [top, inner] = [menu.scrollTop, list.scrollTop];
    list.style.height = '0'; const rest = menu.scrollHeight + menu.offsetHeight - menu.clientHeight;
    const room = (window.innerHeight - 8 - rest) / ENTRY_HEIGHT;
    const wanted = count <= ENTRIES_SHOWN ? count : ENTRIES_BEFORE_MORE;
    const shown = wanted <= room ? wanted : Math.min(count, Math.max(ENTRIES_AT_LEAST, Math.floor(room - .5) + .5));
    list.style.height = `${shown * ENTRY_HEIGHT}px`; list.scrollTop = inner; menu.scrollTop = top;
  }
  /** Keeps the first menu where it is, but inside the window. */
  function settle(): void { const { menu } = levels[0]; const box = menu.getBoundingClientRect(); place(menu, box.left, box.top); }
  /** Shows the section as it is now, keeping its scroll position and the entry in focus (or bringing the one named `focus` into view). */
  function refresh(focus?: string): void {
    if (!entries) return;
    const { buttons } = levels[0]; const { list, start } = entries;
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement); const name = focus ?? buttons[index]?.dataset.label; const top = list.scrollTop;
    resting = true; clearTimeout(hover); closeFrom(1); fillSection(); fit(); list.scrollTop = top; settle();
    const next = buttons.slice(start).find((button) => button.dataset.label === name) ?? buttons[Math.max(0, Math.min(index, buttons.length - 1))];
    next?.focus({ preventScroll: true }); if (focus !== undefined) next?.scrollIntoView({ block: 'nearest' });
  }
  /** Turns an item into a text box on the same row, with its icon kept. */
  function openInput(button: HTMLButtonElement, item: ViewContextAction): void {
    clearTimeout(hover); closeFrom(1);
    const row = document.createElement('div'); row.className = 'context-menu-input';
    const input = document.createElement('input'); input.type = 'text'; input.setAttribute('aria-label', item.label); if (item.input!.maxLength) input.maxLength = item.input!.maxLength;
    const problem = document.createElement('div'); problem.className = 'context-menu-problem'; problem.setAttribute('role', 'alert');
    row.append(button.firstElementChild!.cloneNode(true), input, problem); button.replaceWith(row); input.focus();
    typing = { input, leave: () => { typing = undefined; row.replaceWith(button); button.focus({ preventScroll: true }); return button; } };
    const tell = (text: string) => { if (problem.textContent === text) return; problem.textContent = text; fit(); settle(); if (text) row.scrollIntoView({ block: 'nearest' }); };
    input.addEventListener('input', () => { tell(''); input.removeAttribute('aria-invalid'); });
    input.addEventListener('keydown', (event) => {
      // Enter while an IME converts only confirms the conversion.
      if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
      event.preventDefault(); event.stopPropagation();
      const text = input.value.trim(); if (!text) { typing?.leave(); return; }
      const refused = item.input!.submit(text);
      if (refused) { tell(refused); input.setAttribute('aria-invalid', 'true'); return; }
      typing?.leave(); refresh(text.normalize('NFC').replace(/\s+/g, ' '));
    });
  }
  function fill(level: (typeof levels)[number], depth: number, items: readonly (ViewContextAction | null)[], host: HTMLElement): void {
    for (const item of items) {
      if (!item) { const separator = document.createElement('div'); separator.setAttribute('role', 'separator'); host.appendChild(separator); continue; }
      const button = document.createElement('button'); button.type = 'button'; button.tabIndex = -1; button.dataset.label = item.label;
      if (item.keepOpen) { button.classList.add('is-kept-open'); button.title = item.label; }
      button.setAttribute('role', item.checked === undefined ? 'menuitem' : 'menuitemcheckbox');
      if (item.checked !== undefined) button.setAttribute('aria-checked', String(item.checked));
      button.disabled = item.enabled === false;
      if (item.warning) { button.classList.add('is-full'); button.title = item.warning; }
      const icon = document.createElement('span'); setGlyph(icon, item.checked === 'mixed' ? 'dash' : item.checked ? 'check' : item.icon); icon.setAttribute('aria-hidden', 'true');
      const text = document.createElement('span'); text.textContent = item.label; button.append(icon, text);
      const sub = item.submenu && !button.disabled;
      if (sub) {
        button.setAttribute('aria-haspopup', 'menu'); button.setAttribute('aria-expanded', 'false');
        const arrow = document.createElement('span'); setGlyph(arrow, 'chevron-right', 'submenu-arrow'); arrow.setAttribute('aria-hidden', 'true'); button.append(arrow);
      }
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        if (sub) { openSubmenu(depth, button, item, true); return; }
        if (item.input) { openInput(button, item); return; }
        if (item.keepOpen) { item.run(); refresh(); return; }
        close(); item.run();
      });
      // Resting on an item opens its submenu, or closes the one another item opened, as VS Code's menus do.
      const enter = () => {
        if (typing || resting) return; // What is being typed stays while the pointer passes over other items.
        clearTimeout(hover); if (!button.disabled) button.focus({ preventScroll: true });
        hover = setTimeout(() => { if (sub) openSubmenu(depth, button, item, false); else closeFrom(depth + 1); }, 200);
      };
      button.addEventListener('pointerenter', enter);
      button.addEventListener('pointermove', (event) => { if (resting && (event.movementX || event.movementY)) { resting = false; levels[0]?.menu.classList.remove('is-by-key'); enter(); } });
      level.buttons.push(button); host.appendChild(button);
    }
  }
  build(actions, label, 0);
  for (const group of groups) fill(levels[0], 0, group.items, headed(levels[0].menu, group.title));
  if (section) { addSection(section); fit(); }
  place(levels[0].menu, x, y);
  const outside = (target: Node) => !levels.some((level) => level.menu.contains(target)) && !trigger?.contains(target);
  document.addEventListener('pointerdown', (event) => { if (outside(event.target as Node)) close(); }, { capture: true, signal: lifetime.signal });
  document.addEventListener('keydown', (event) => {
    if (typing && event.target === typing.input) {
      // The text box keeps its own keys; Esc puts the item back, ↑/↓ also move on from it.
      if (event.isComposing || event.keyCode === 229 || !['Escape', 'Tab', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
      if (event.key !== 'Tab') typing.leave();
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); return; }
    }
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
      // The entries that scroll by below a resting pointer neither take the focus back nor look chosen.
      if (entries) { resting = true; levels[0].menu.classList.add('is-by-key'); }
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

/**
 * A table's heading row stays at the top of what scrolls (the page or a side panel) while its rows pass under it, so the
 * columns can be read anywhere in a long table. CSS sticky cannot do this: the table sits in a box that scrolls sideways,
 * and a sticky row sticks only inside that box. So the row is moved down by as much as the table has gone above the top
 * of its scrolling area, never below its last row; it is still the same row, so resizing and its menu work as before.
 */
interface Held { readonly header: HTMLElement; readonly box: HTMLElement }
const held = new Set<Held>();
let frame = 0;

const scrollsDown = (element: Element) => {
  const overflow = getComputedStyle(element).overflowY;
  return (overflow === 'auto' || overflow === 'scroll') && element.scrollHeight > element.clientHeight;
};
/** The top of the area the table scrolls in, in the window's coordinates: its scrolling ancestor's, else the window's. */
function areaTop(box: HTMLElement): number {
  for (let element = box.parentElement; element && element !== document.body && element !== document.documentElement; element = element.parentElement) {
    if (scrollsDown(element)) return element.getBoundingClientRect().top + element.clientTop;
  }
  return 0;
}
/**
 * How far the heading moves down: as far as its own place has gone above the top of the area, but no further than leaves
 * one row of the table below it.
 */
export function headerShift(areaTop: number, headerTop: number, tableBottom: number, headerHeight: number): number {
  return Math.max(0, Math.min(areaTop - headerTop, tableBottom - headerTop - headerHeight * 2));
}
const shifts = new WeakMap<HTMLElement, number>();
function place(): void {
  frame = 0;
  for (const item of held) {
    if (!item.header.isConnected) { held.delete(item); continue; }
    // A box that scrolls down itself keeps its heading with CSS sticky.
    const before = shifts.get(item.header) ?? 0;
    const shift = scrollsDown(item.box) ? 0 : Math.round(headerShift(areaTop(item.box),
      item.header.getBoundingClientRect().top - before, item.box.getBoundingClientRect().bottom, item.header.offsetHeight));
    if (shift === before) continue;
    shifts.set(item.header, shift);
    item.header.style.transform = shift ? `translateY(${shift}px)` : '';
    item.header.classList.toggle('is-stuck', shift > 0);
  }
}
const schedule = () => { if (!frame) frame = requestAnimationFrame(place); };
let listening = false;
let resized: ResizeObserver | undefined;

/** Keeps header (a table's heading row, inside box, the table's sideways-scrolling box) in view while the table scrolls by. */
export function keepHeaderInView(header: HTMLElement, box: HTMLElement): void {
  held.add({ header, box });
  if (!listening) {
    listening = true;
    // Scrolling anywhere (the page, a panel) and a resized window move the tables.
    window.addEventListener('scroll', schedule, { capture: true, passive: true });
    window.addEventListener('resize', schedule);
  }
  (resized ??= new ResizeObserver(schedule)).observe(box);
  schedule();
}

/** The heading row drawn over the rows: opaque, and above the rows' controls. */
export const STICKY_HEADER_STYLES = '.is-stuck{position:relative;z-index:3;box-shadow:0 1px 0 var(--vscode-panel-border),0 4px 6px -4px var(--vscode-widget-shadow,#0004)}';

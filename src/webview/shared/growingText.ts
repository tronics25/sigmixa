import { bindHoverPopup, hoverText } from './hoverPopup';

/** Text boxes that are as high as their text: from one line up to this many, then they scroll. */
export const GROWING_TEXT_LINES = 10;

const widths = new WeakMap<Element, number>();
/** Another width wraps the text differently, and a box just shown can be measured. */
let resized: ResizeObserver | undefined;
const observer = () => resized ??= new ResizeObserver((entries) => {
  for (const { target, contentRect } of entries) {
    if (widths.get(target) === contentRect.width) continue;
    widths.set(target, contentRect.width); fitText(target as HTMLTextAreaElement);
  }
});

/** Sets the height for the text the box has now; called on input, needed only after `value` was set by code. */
export function fitText(input: HTMLTextAreaElement): void {
  if (!input.isConnected || !input.clientWidth) return;
  const style = getComputedStyle(input); const pixels = (value: string) => Number.parseFloat(value) || 0;
  const line = pixels(style.lineHeight) || pixels(style.fontSize) * 1.4;
  const padding = pixels(style.paddingTop) + pixels(style.paddingBottom); const border = pixels(style.borderTopWidth) + pixels(style.borderBottomWidth);
  // Measured from nothing, so a box also gets lower again.
  input.style.height = '0'; const text = input.scrollHeight - padding; const most = line * GROWING_TEXT_LINES;
  input.style.height = `${Math.ceil(Math.max(line, Math.min(text, most)) + padding + border)}px`;
  input.style.overflowY = text > most + 1 ? 'auto' : 'hidden';
}

/** Makes a textarea as high as its text, whatever its width. */
export function growingText(input: HTMLTextAreaElement): HTMLTextAreaElement {
  input.rows = 1;
  for (const event of ['input', 'focus']) input.addEventListener(event, () => fitText(input));
  observer().observe(input); return input;
}

/** The rows below move up when a cell closes: while the mouse is down it stays open, or the click would land on another row. */
let pressed = false; let tracking = false; const closing = new Set<() => void>();
function trackPointer(): void {
  if (tracking) return; tracking = true;
  document.addEventListener('pointerdown', () => { pressed = true; }, true);
  // The click comes after the release.
  const release = () => { pressed = false; setTimeout(() => { if (pressed) return; closing.forEach((close) => close()); closing.clear(); }); };
  for (const event of ['pointerup', 'pointercancel', 'dragend']) document.addEventListener(event, release, true); window.addEventListener('blur', release);
}

/** A textarea in a table cell: one line ending in "…", with the whole text in a popup where it is cut off, and as high as its text while it has the keyboard. */
export function growingCell(input: HTMLTextAreaElement): HTMLElement {
  const cell = document.createElement('div'); cell.className = 'growing-cell';
  const line = document.createElement('span'); line.className = 'growing-line'; line.setAttribute('aria-hidden', 'true');
  const show = () => { line.textContent = input.value; };
  for (const event of ['input', 'change', 'blur']) input.addEventListener(event, show);
  // Scrolled to its caret while it was edited: the one line starts with the text again.
  const close = () => { if (document.activeElement === input) return; input.classList.remove('is-open'); input.scrollTop = 0; };
  trackPointer(); input.addEventListener('focus', () => { input.classList.add('is-open'); });
  input.addEventListener('blur', () => { if (pressed) closing.add(close); else close(); });
  bindHoverPopup(cell, (popup) => !input.classList.contains('is-open') && (line.scrollWidth > line.clientWidth || input.value.includes('\n')) && hoverText(popup, input.value));
  cell.append(growingText(input), line); show(); return cell;
}

let popup: HTMLDivElement | undefined;
let active: HTMLElement | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
export function hideHoverPopup(): void { if (timer) clearTimeout(timer); timer = undefined; popup?.remove(); popup = undefined; active?.removeAttribute('aria-describedby'); active = undefined; }

export interface HoverPopupOptions {
  readonly id?: string;
  /** With the keyboard focus too: always, or only where it came by keyboard. Absent: with the mouse only. */
  readonly focus?: 'always' | 'keyboard';
}
/**
 * A popup of the page's own below an element, for what must be readable: a native `title` is drawn by the system, which
 * may not show it in a webview. `fill` puts the content in, or returns false for no popup now.
 */
export function bindHoverPopup(target: HTMLElement, fill: (popup: HTMLElement) => boolean, options: HoverPopupOptions = {}): void {
  const show = () => {
    hideHoverPopup(); if (!target.isConnected) return;
    const next = document.createElement('div'); next.id = options.id ?? 'hover-popup'; next.setAttribute('role', 'tooltip');
    next.style.cssText = 'position:fixed;z-index:1000;pointer-events:none;padding:var(--sm-space-md);border:1px solid var(--vscode-editorHoverWidget-border,var(--vscode-panel-border));border-radius:var(--sm-radius-md);background:var(--vscode-editorHoverWidget-background,var(--vscode-editor-background));color:var(--vscode-foreground);box-shadow:0 3px 10px #0004;font:var(--sm-font-caption) var(--vscode-editor-font-family);max-width:calc(100vw - 16px)';
    if (!fill(next)) return;
    active = target; popup = next; target.setAttribute('aria-describedby', next.id); document.body.append(next);
    const rect = target.getBoundingClientRect(); const size = next.getBoundingClientRect(); next.style.left = `${Math.max(8, Math.min(innerWidth - size.width - 8, rect.left))}px`; next.style.top = `${Math.max(8, rect.bottom + size.height + 8 <= innerHeight ? rect.bottom + 6 : rect.top - size.height - 6)}px`;
  };
  target.addEventListener('mouseenter', () => { hideHoverPopup(); timer = setTimeout(show, 200); });
  target.addEventListener('mouseleave', hideHoverPopup);
  if (!options.focus) return;
  target.addEventListener('focusin', () => { if (options.focus === 'always' || target.matches(':focus-visible') || target.querySelector(':focus-visible')) show(); }); target.addEventListener('focusout', hideHoverPopup);
}
/** Plain text in the popup, in the page's font, wrapped. */
export function hoverText(popup: HTMLElement, text: string): boolean {
  if (!text) return false;
  popup.textContent = text; popup.style.fontFamily = 'var(--vscode-font-family)'; popup.style.maxWidth = 'min(480px,calc(100vw - 16px))'; popup.style.maxHeight = 'calc(100vh - 16px)'; popup.style.overflow = 'hidden'; popup.style.whiteSpace = 'pre-wrap'; popup.style.overflowWrap = 'anywhere'; return true;
}

if (typeof window !== 'undefined') {
  window.addEventListener('scroll', hideHoverPopup, true); window.addEventListener('resize', hideHoverPopup);
  window.addEventListener('keydown', (event) => { if (event.key === 'Escape') hideHoverPopup(); });
  window.addEventListener('pointerdown', hideHoverPopup); window.addEventListener('blur', hideHoverPopup);
}

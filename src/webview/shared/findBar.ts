import { iconButton } from './iconButton';
import { t } from './i18n';
import { findCountText, findKeyAction, type FindCount } from './findBarState';

/**
 * Styles of the find bar and of what it finds; added once per page. Placed as VS Code's editor find widget is (its
 * top-right overlay widget and findWidget.css): over the grid's top-right corner, 4 px below its top edge and twice the
 * vertical scroll bar's width (2 × 14 px) from its right edge, fixed while the rows scroll, 34 px high with its corners
 * rounded, the widget border and shadow, sliding down from above the edge when it opens (200 ms).
 */
export const FIND_BAR_STYLES = `.find-host{position:relative;display:flex;flex-direction:column;flex:1;min-height:0;min-width:0;overflow:hidden}.find-host>.grid,.find-host>.signal-grid{flex:1}
.find-bar{position:absolute;top:0;right:28px;z-index:35;display:flex;align-items:center;gap:var(--sm-space-2xs);box-sizing:border-box;height:34px;margin-top:4px;max-width:calc(100% - 36px);padding:0 4px 0 9px;border:1px solid var(--vscode-widget-border,var(--vscode-editorWidget-border,transparent));border-radius:var(--vscode-cornerRadius-large,var(--sm-radius-menu));background:var(--vscode-editorWidget-background,var(--vscode-editor-background));color:var(--vscode-editorWidget-foreground,var(--vscode-foreground));box-shadow:var(--vscode-shadow-lg,0 0 8px 2px var(--vscode-widget-shadow,#0000005c));transform:translateY(calc(-100% - 10px));visibility:hidden;transition:transform 200ms linear,visibility 0s linear 200ms}
.find-bar.visible{transform:translateY(0);visibility:visible;transition:transform 200ms linear}@media (prefers-reduced-motion:reduce){.find-bar,.find-bar.visible{transition:none}}
.find-bar-label{flex:none;margin-right:var(--sm-space-xs);font-size:var(--sm-font-small);color:var(--vscode-descriptionForeground);white-space:nowrap}
.find-bar .search-box{flex:0 1 220px;width:220px;min-width:100px;min-height:0;height:24px}.find-bar .search-box .condition-field>input{border:0;outline:0;background:transparent}
.find-count{flex:none;min-width:64px;padding:0 var(--sm-space-xs);text-align:center;font-size:var(--sm-font-small);white-space:nowrap;color:var(--vscode-descriptionForeground)}
.find-bar button.icon-button{flex:none}.find-bar .find-regex.active{color:var(--vscode-inputOption-activeForeground);background:var(--vscode-inputOption-activeBackground);outline:1px solid var(--vscode-inputOption-activeBorder,transparent);outline-offset:-1px}
.find-hit{background:var(--vscode-editor-findMatchHighlightBackground,#ea5c0055);border-radius:2px}.find-current .find-hit{background:var(--vscode-editor-findMatchBackground,#9e6a03);outline:1px solid var(--vscode-editor-findMatchBorder,transparent);outline-offset:-1px}
mark.find-hit{color:inherit}.tag.find-hit{color:var(--vscode-editor-foreground,var(--vscode-foreground))}`;

export interface FindBarOptions {
  /** Shown before the box. */
  readonly label?: string;
  readonly placeholder: string;
  /** The box's text changed (by typing or by its form). */
  readonly changed: () => void;
  readonly go: (direction: 'next' | 'previous') => void;
  /** The bar was closed (Esc, ×). */
  readonly closed: () => void;
  /** The `.*` button: the keyword as a regular expression. Without it the button is shown disabled (no keyword there). */
  readonly regex?: { readonly active: () => boolean; readonly disabled: () => boolean; readonly toggle: () => void };
  /** The view the bar is on is shown (F3 and ⌘G work there only). */
  readonly visible: () => boolean;
  /** The form under the box, kept out of sight while the bar slides into place and then put under the box. */
  readonly form?: { element(): HTMLElement; reposition(): void };
}

/**
 * The find bar of a grid: label, a condition box (made a ConditionInput by the view), `.*`, "n / total", ↑, ↓ and ×. It
 * searches without hiding rows: the view goes to each match and marks them.
 */
export class FindBar {
  readonly element: HTMLElement;
  readonly input: HTMLInputElement;
  private readonly box: HTMLElement;
  private readonly count: HTMLElement;
  private readonly regexButton: HTMLButtonElement;

  /** `host`: the element around the grid (made `.find-host`); the bar lies over the grid's top edge. */
  constructor(host: HTMLElement, private readonly options: FindBarOptions) {
    host.classList.add('find-host');
    const element = this.element = document.createElement('div'); element.className = 'find-bar'; element.setAttribute('aria-hidden', 'true');
    element.setAttribute('role', 'search'); element.setAttribute('aria-label', t('Find', '検索'));
    const label = document.createElement('span'); label.className = 'find-bar-label'; label.textContent = options.label ?? t('Find', '検索');
    this.box = document.createElement('div'); this.box.className = 'search-box find-box';
    const input = this.input = document.createElement('input'); input.type = 'search'; input.className = 'find-input'; input.placeholder = options.placeholder; input.setAttribute('aria-label', options.placeholder);
    this.box.appendChild(input);
    const button = (icon: string, text: string, className: string, run: () => void) => {
      const item = document.createElement('button'); item.type = 'button'; item.className = className; iconButton(item, icon, text);
      // The box keeps the focus (and its form stays open) while the buttons are pressed.
      item.addEventListener('mousedown', (event) => event.preventDefault());
      item.addEventListener('click', run); return item;
    };
    this.regexButton = button('regex', t('Use Regular Expression', '正規表現を使用'), 'find-regex', () => { options.regex?.toggle(); this.refreshRegex(); });
    this.count = document.createElement('span'); this.count.className = 'find-count'; this.count.setAttribute('aria-live', 'polite');
    element.append(label, this.box, this.regexButton, this.count,
      button('arrow-up', t('Previous Match (Shift+Enter)', '前の一致 (Shift+Enter)'), 'find-previous', () => options.go('previous')),
      button('arrow-down', t('Next Match (Enter)', '次の一致 (Enter)'), 'find-next', () => options.go('next')),
      button('close', t('Close (Escape)', '閉じる (Escape)'), 'find-close', () => this.close()));
    host.appendChild(element);
    // Before the box's own keys (its suggestions take Enter and Esc while they are open).
    element.addEventListener('keydown', (event) => {
      const action = findKeyAction(event, event.target === input, input.getAttribute('aria-expanded') === 'true');
      if (!action) return;
      event.preventDefault(); event.stopPropagation();
      if (action === 'close') this.close(); else options.go(action);
    }, true);
    window.addEventListener('keydown', (event) => {
      if (!this.isOpen || !options.visible() || element.contains(event.target as Node)) return;
      // Esc on the grid closes the bar too, as in VS Code's editor (a menu or another box's Esc comes first).
      if (event.key === 'Escape' && !event.defaultPrevented && !(event.target as HTMLElement | null)?.matches?.('input,select,textarea,[contenteditable=true]')) { this.close(); return; }
      const action = findKeyAction(event, false, false); if (action !== 'next' && action !== 'previous') return;
      event.preventDefault(); options.go(action);
    });
    input.addEventListener('input', () => { this.refreshRegex(); options.changed(); });
    element.addEventListener('transitionend', (event) => { if (event.target === element && event.propertyName === 'transform') this.settled(); });
    this.refreshRegex();
  }

  get isOpen(): boolean { return this.element.classList.contains('visible'); }
  get text(): string { return this.input.value.trim(); }
  /** How far down from the grid's top edge the bar covers the rows, in px (0 while closed). */
  get coverHeight(): number { return this.isOpen ? this.element.offsetTop + this.element.offsetHeight : 0; }

  /** Opens the bar (or keeps it open) with its box focused and its text selected, as ⌘F does. */
  open(): void {
    const opening = !this.isOpen; this.element.classList.add('visible'); this.element.removeAttribute('aria-hidden');
    // The box has the focus at once (typing goes there); its form shows once the bar is in place.
    const sliding = opening && parseFloat(getComputedStyle(this.element).transitionDuration) > 0;
    if (sliding && this.options.form) this.options.form.element().style.visibility = 'hidden';
    this.input.focus(); this.input.select();
    if (!sliding) this.settled();
    if (opening && this.text) this.options.changed();
  }

  /** Closes the bar; the search is forgotten by the view (`closed`), the text kept until the page closes. */
  close(): void {
    if (!this.isOpen) return;
    const hadFocus = this.element.contains(document.activeElement);
    this.element.classList.remove('visible'); this.element.setAttribute('aria-hidden', 'true'); this.setCount(undefined);
    if (hadFocus) this.input.blur();
    this.options.closed();
  }

  /** The bar is in place: its form goes under the box. */
  private settled(): void { const form = this.options.form; if (!form || !this.isOpen) return; form.element().style.visibility = ''; form.reposition(); }

  setCount(count: FindCount | undefined): void { this.count.textContent = findCountText(count); }
  /** The text is no condition the view can search by: the box turns red, as the filter's does. */
  setInvalid(invalid: boolean): void { this.box.classList.toggle('invalid', invalid); this.box.classList.toggle('filtered', !invalid && Boolean(this.text)); }

  refreshRegex(): void {
    const regex = this.options.regex; const active = Boolean(regex?.active());
    this.regexButton.disabled = !regex || regex.disabled(); this.regexButton.classList.toggle('active', active); this.regexButton.setAttribute('aria-pressed', String(active));
  }
}

import { t } from './i18n';

/** A thin line along the top edge of a screen, as VS Code draws its own; it lies over the content and takes no room. */
export const LOADING_BAR_STYLES = `
.loading-bar{position:absolute;z-index:5;top:0;left:0;right:0;height:2px;overflow:hidden;pointer-events:none;visibility:hidden;opacity:0}
.loading-bar>i{display:block;height:100%;background:var(--vscode-progressBar-background);transform:scaleX(0);transform-origin:left;transition:transform 250ms linear}
.loading-bar.active{visibility:visible;opacity:1}
.loading-bar.complete{transition:opacity 300ms linear 300ms,visibility 0s linear 600ms}
@media (prefers-reduced-motion:reduce){.loading-bar,.loading-bar>i,.loading-bar.complete{transition:none}}`;

/** How far a log is read. It shows from the first progress on, so a log that opens at once shows none. */
export class LoadingBar {
  readonly element = document.createElement('div');
  private readonly line = document.createElement('i');
  private share = 0;
  constructor() {
    this.element.className = 'loading-bar'; this.element.setAttribute('role', 'progressbar'); this.element.setAttribute('aria-label', t('Loading', '読み込み中'));
    this.element.setAttribute('aria-valuemin', '0'); this.element.setAttribute('aria-valuemax', '100'); this.element.append(this.line);
  }
  update(read: number, whole: number): void {
    if (!(whole > 0)) return;
    this.draw(Math.max(this.share, Math.min(1, read / whole)));
    this.element.classList.remove('complete'); this.element.classList.add('active');
  }
  /** Loading ended: the line runs to the end and fades when the whole log was read, else it goes at once. */
  end(whole: boolean): void {
    if (!this.element.classList.contains('active')) return;
    if (whole) this.draw(1);
    this.element.classList.toggle('complete', whole); this.element.classList.remove('active'); this.share = 0;
  }
  private draw(share: number): void { this.share = share; this.line.style.transform = `scaleX(${share})`; this.element.setAttribute('aria-valuenow', String(Math.floor(share * 100))); }
}

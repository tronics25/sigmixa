import type { FrameKind } from '../../core/frame/frameTags';

type Translate = (english: string, japanese: string) => string;

/** The kinds in the language of the page (`t` of the webview or of the extension). */
export function frameKindLabel(kind: FrameKind, t: Translate): string {
  return kind === 'pgn' ? 'PGN' : kind === 'extended' ? t('Extended', '拡張') : t('Standard', '標準');
}

/** One hexagon in outline, one filled with a plus cut out of it, and three: told apart by their shapes alone. */
const SHAPES: Readonly<Record<FrameKind, string>> = {
  standard: '<polygon points="13.20,11.00 8.00,14.00 2.80,11.00 2.80,5.00 8.00,2.00 13.20,5.00" fill="none" stroke="currentColor" stroke-width="1" stroke-linejoin="round"/>',
  extended: '<path fill="currentColor" fill-rule="evenodd" d="M13.54 11.2 8 14.4 2.46 11.2V4.8L8 1.6l5.54 3.2zM7.25 5v2.25H5v1.5h2.25V11h1.5V8.75H11v-1.5H8.75V5z"/>',
  pgn: ['10.86,6.05 8.00,7.70 5.14,6.05 5.14,2.75 8.00,1.10 10.86,2.75', '7.46,12.35 4.60,14.00 1.74,12.35 1.74,9.05 4.60,7.40 7.46,9.05', '14.26,12.35 11.40,14.00 8.54,12.35 8.54,9.05 11.40,7.40 14.26,9.05']
    .map((points) => `<polygon points="${points}" fill="currentColor"/>`).join(''),
};
const drawing = (kind: FrameKind) => `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">${SHAPES[kind]}</svg>`;

/** The icon of a kind as HTML, for a page the extension renders. Its name is its tooltip. */
export function frameKindIconHtml(kind: FrameKind, t: Translate): string {
  const label = frameKindLabel(kind, t); return `<span class="frame-kind-icon is-${kind}" role="img" aria-label="${label}" title="${label}">${drawing(kind)}</span>`;
}

/** The icon of a kind. Without `t` it stands beside its name, and has none of its own. */
export function frameKindIcon(kind: FrameKind, t?: Translate): HTMLSpanElement {
  const icon = document.createElement('span'); setFrameKindIcon(icon, kind, t); return icon;
}
export function setFrameKindIcon(icon: HTMLElement, kind: FrameKind, t?: Translate): void {
  icon.className = `frame-kind-icon is-${kind}`; icon.innerHTML = drawing(kind);
  if (!t) { icon.setAttribute('aria-hidden', 'true'); return; }
  const label = frameKindLabel(kind, t); icon.setAttribute('role', 'img'); icon.setAttribute('aria-label', label); icon.title = label;
}

/** Sets CSS variables for each theme. Without a class of VS Code's on the body, the system's light or dark. */
export function themed(dark: string, light: string, contrast: string): string {
  return `:root{${dark}}
:root:has(body.vscode-light){${light}}
@media (prefers-color-scheme: light){:root:not(:has(body[class*="vscode-"])){${light}}}
:root:has(body.vscode-high-contrast),:root:has(body.vscode-high-contrast-light){${contrast}}`;
}

/**
 * The colour of each kind. `.is-standard`, `.is-extended` and `.is-pgn` give it as `--frame-kind` to what is inside.
 * High contrast has no colours of its own: the text and border colours, and the shapes tell the kinds apart.
 */
export const FRAME_KIND_STYLES = `
${themed('--kind-standard:#6fcfbb;--kind-extended:#e0a94a;--kind-pgn:#c79bf0;--kind-fill:13%;--kind-fill-chosen:26%;--kind-line:45%;--kind-chosen-line:transparent',
    '--kind-standard:#0f7b66;--kind-extended:#a35f00;--kind-pgn:#7b3fb5',
    '--kind-standard:var(--vscode-foreground);--kind-extended:var(--vscode-foreground);--kind-pgn:var(--vscode-foreground);--kind-fill:0%;--kind-fill-chosen:0%;--kind-line:100%;--kind-chosen-line:var(--vscode-contrastActiveBorder,currentColor)')}
.is-standard{--frame-kind:var(--kind-standard)}
.is-extended{--frame-kind:var(--kind-extended)}
.is-pgn{--frame-kind:var(--kind-pgn)}
.frame-kind-icon{display:inline-flex;flex:none;width:16px;height:16px;color:var(--frame-kind)}
.frame-kind-icon>svg{display:block}
`;

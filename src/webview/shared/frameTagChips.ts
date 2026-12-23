import type { FrameKind, FrameTags } from '../../core/frame/frameTags';

/** What a chip stands for; each has its colour. */
export type FrameTagType = FrameKind | 'node' | 'tag';

/** The kinds as chips name them, in the language of the page (`t` of the webview or of the extension). */
export function frameKindLabel(kind: FrameKind, t: (english: string, japanese: string) => string): string {
  return kind === 'pgn' ? 'PGN' : kind === 'extended' ? t('Extended', '拡張') : t('Standard', '標準');
}

/** A Frame's chips from its kind on. FRAME_TAG_STYLES puts them the other way round where they stand to the right of the name. */
export function frameTagEntries(tags: FrameTags, t: (english: string, japanese: string) => string): { readonly type: FrameTagType; readonly text: string }[] {
  return [{ type: tags.kind, text: frameKindLabel(tags.kind, t) }, ...tags.nodes.map((text) => ({ type: 'node' as const, text })), ...tags.tags.map((text) => ({ type: 'tag' as const, text }))];
}

/** One chip. As a `button` it can be pressed (the filters); `span` only shows. */
export function tagChip<K extends 'span' | 'button' = 'span'>(type: FrameTagType, text: string, element?: K): HTMLElementTagNameMap[K] {
  const chip = document.createElement(element ?? 'span') as HTMLElementTagNameMap[K];
  if (chip instanceof HTMLButtonElement) chip.type = 'button';
  chip.className = `frame-tag is-${type}`;
  const label = document.createElement('span'); label.className = 'frame-tag-text'; label.textContent = text; label.title = text;
  chip.append(label);
  return chip;
}

/** The chips of a Frame as HTML, for a page the extension renders; `beside` as they stand to the right of its name. */
export function frameTagsHtml(tags: FrameTags, t: (english: string, japanese: string) => string, escape: (text: string) => string, beside = false): string {
  return `<span class="frame-tags${beside ? ' is-beside' : ''}">${frameTagEntries(tags, t).map(({ type, text }) => `<span class="frame-tag is-${type}"><span class="frame-tag-text" title="${escape(text)}">${escape(text)}</span></span>`).join('')}</span>`;
}

const DARK = '--tag-standard:#1b4b45;--tag-standard-text:#a5efe0;--tag-extended:#6b4a10;--tag-extended-text:#ffe2a6;--tag-pgn:#5a3a78;--tag-pgn-text:#ecd9ff;--tag-node:#4d4d4d;--tag-node-text:#f0f0f0;--tag-own:#0b4a7d;--tag-own-text:#dcefff;--tag-border:transparent';
const LIGHT = '--tag-standard:#cfebe5;--tag-standard-text:#0d4f43;--tag-extended:#fae6bb;--tag-extended-text:#664000;--tag-pgn:#e9daf7;--tag-pgn-text:#4e2875;--tag-node:#dedede;--tag-node-text:#333333;--tag-own:#d0e6fa;--tag-own-text:#084474';
const CONTRAST = ['standard', 'extended', 'pgn', 'node', 'own'].map((name) => `--tag-${name}:var(--vscode-editor-background);--tag-${name}-text:var(--vscode-foreground)`).join(';') + ';--tag-border:var(--vscode-contrastBorder,currentColor)';

/**
 * The chips of every screen. `.frame-tags` puts them below a name: kind, nodes, own tags from the left. `.is-beside` puts them
 * to the right of it: own tags, nodes, kind, so the kinds line up at the right edge.
 */
export const FRAME_TAG_STYLES = `
:root{${DARK};--tag-kind-width:42px}
:root:lang(en){--tag-kind-width:62px}
:root:has(body.vscode-light){${LIGHT}}
@media (prefers-color-scheme: light){:root:not(:has(body[class*="vscode-"])){${LIGHT}}}
:root:has(body.vscode-high-contrast),:root:has(body.vscode-high-contrast-light){${CONTRAST}}
.frame-tags{display:flex;flex-wrap:wrap;gap:var(--sm-space-xs);min-width:0}
.frame-tag{box-sizing:border-box;display:inline-flex;align-items:center;gap:var(--sm-space-2xs);min-width:0;max-width:100%;height:16px;min-height:0;margin:0;padding:0 7px;border:1px solid var(--tag-border);border-radius:var(--sm-radius-legacy-9);font-family:var(--vscode-font-family);font-size:var(--sm-font-caption);font-weight:var(--sm-weight-regular);line-height:14px;letter-spacing:normal;white-space:nowrap}
.frame-tag-text{min-width:0;overflow:hidden;text-overflow:ellipsis}
.frame-tag.is-standard{background:var(--tag-standard);color:var(--tag-standard-text)}
.frame-tag.is-extended{background:var(--tag-extended);color:var(--tag-extended-text)}
.frame-tag.is-pgn{background:var(--tag-pgn);color:var(--tag-pgn-text)}
.frame-tag.is-node{background:var(--tag-node);color:var(--tag-node-text);order:1}
.frame-tag.is-tag{background:var(--tag-own);color:var(--tag-own-text);order:2}
.frame-tag:is(.is-standard,.is-extended,.is-pgn){justify-content:center;min-width:var(--tag-kind-width);padding:0}
.frame-tags.is-beside{justify-content:flex-end}
.frame-tags.is-beside>:is(.is-standard,.is-extended,.is-pgn){order:3}
.frame-tags.is-beside>.is-tag{order:0}
.frame-tag>button.frame-tag-remove{display:inline-flex;align-items:center;justify-content:center;flex:0 0 14px;width:14px;min-width:0;max-width:14px;height:14px;min-height:0;margin-right:-4px;padding:0;border:0;border-radius:var(--sm-radius-round);background:transparent;color:inherit;cursor:pointer}
.frame-tag>button.frame-tag-remove:hover{background:color-mix(in srgb,currentColor 25%,transparent)}
.frame-tag-remove .codicon{font-size:12px;line-height:1}
`;

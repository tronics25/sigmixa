import type { FrameTags } from '../../core/frame/frameTags';
import { FRAME_KIND_STYLES, themed } from './frameKindIcon';

/** What a chip stands for; each has its colour. A Frame's kind is an icon instead (frameKindIcon). */
export type FrameTagType = 'node' | 'tag' | 'network';

/** A Frame's chips from the left: its own tags, its network (where it is given one), then its sending nodes. */
export function frameTagEntries(tags: Pick<FrameTags, 'nodes' | 'tags'> & { readonly network?: string }): { readonly type: FrameTagType; readonly text: string }[] {
  return [...tags.tags.map((text) => ({ type: 'tag' as const, text })), ...(tags.network === undefined ? [] : [{ type: 'network' as const, text: tags.network }]), ...tags.nodes.map((text) => ({ type: 'node' as const, text }))];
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

/** The chips of a Frame as HTML, for a page the extension renders; nothing for a Frame without any. */
export function frameTagsHtml(tags: FrameTags, escape: (text: string) => string): string {
  const entries = frameTagEntries(tags); if (!entries.length) return '';
  return `<span class="frame-tags">${entries.map(({ type, text }) => `<span class="frame-tag is-${type}"><span class="frame-tag-text" title="${escape(text)}">${escape(text)}</span></span>`).join('')}</span>`;
}

/** The chips and the kind icons of every screen. */
export const FRAME_TAG_STYLES = `${FRAME_KIND_STYLES}
${themed('--tag-node:#4d4d4d;--tag-node-text:#f0f0f0;--tag-own:#0b4a7d;--tag-own-text:#dcefff;--tag-border:transparent',
    '--tag-node:#dedede;--tag-node-text:#333333;--tag-own:#d0e6fa;--tag-own-text:#084474',
    ['node', 'own'].map((name) => `--tag-${name}:var(--vscode-editor-background);--tag-${name}-text:var(--vscode-foreground)`).join(';') + ';--tag-border:var(--vscode-contrastBorder,currentColor)')}
.frame-tags{display:flex;flex-wrap:wrap;gap:var(--sm-space-xs);min-width:0}
.frame-tag{box-sizing:border-box;display:inline-flex;align-items:center;gap:var(--sm-space-2xs);min-width:0;max-width:100%;height:16px;min-height:0;margin:0;padding:0 7px;border:1px solid var(--tag-border);border-radius:var(--sm-radius-legacy-9);font-family:var(--vscode-font-family);font-size:var(--sm-font-caption);font-weight:var(--sm-weight-regular);line-height:14px;letter-spacing:normal;white-space:nowrap}
.frame-tag-text{min-width:0;overflow:hidden;text-overflow:ellipsis}
.frame-tag.is-node{background:var(--tag-node);color:var(--tag-node-text)}
.frame-tag.is-network{background:transparent;color:inherit;border-color:color-mix(in srgb,currentColor 45%,transparent)}
.frame-tag.is-tag{background:var(--tag-own);color:var(--tag-own-text)}
:is(.frame-tag,.kind-item)>button.frame-tag-remove{display:inline-flex;align-items:center;justify-content:center;flex:0 0 14px;width:14px;min-width:0;max-width:14px;height:14px;min-height:0;margin-right:-4px;padding:0;border:0;border-radius:var(--sm-radius-round);background:transparent;color:inherit;cursor:pointer}
:is(.frame-tag,.kind-item)>button.frame-tag-remove:hover{background:color-mix(in srgb,currentColor 25%,transparent)}
.frame-tag-remove .codicon{font-size:12px;line-height:1}
`;

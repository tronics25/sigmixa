import { parseTag, TAG_LENGTH_LIMIT, TAGS_PER_FRAME_LIMIT } from '../../core/frame/frameTags';
import { setGlyph } from '../shared/glyph';
import { t } from '../shared/i18n';
import { chipChoices, entersText, removableChip } from './propertyFields';
import { button, el } from './valueLabelGrid';

export interface FrameTagField {
  readonly element: HTMLElement;
  /** Shows these tags. What is being typed stays, and so does the keyboard focus. */
  show(tags: readonly string[]): void;
  /** Runs `redraw`, which takes the field out of the page and puts it back; that is not leaving the text box. */
  keep(redraw: () => void): void;
}

/**
 * The Frame's own tags above its card: chips with a ✕, then ＋, which turns into a text box. One field serves the page for as
 * long as it is open, so its chips and its text box stay the same elements through every redraw.
 */
export function frameTagField(known: () => readonly string[], update: (tags: string[]) => void, resized: () => void): FrameTagField {
  let tags: readonly string[] = []; let open = false; let redrawing = false; let pressed = false;
  const chips = new Map<string, HTMLElement>();
  const element = el('div'); element.className = 'frame-top-tags frame-tags'; element.setAttribute('role', 'group'); element.setAttribute('aria-label', t('Tags', 'タグ'));
  const add = button('', () => { open = true; draw(); entry.focus(); }); add.className = 'frame-tag-add'; add.dataset.controlKey = 'frame:tag-add';
  const plus = el('span'); setGlyph(plus, 'add'); plus.setAttribute('aria-hidden', 'true'); const words = el('span', t('Add Tag', 'タグを追加')); add.append(plus, words); add.setAttribute('aria-label', words.textContent!);
  const box = el('span'); box.className = 'frame-tag-entry';
  const entry = el('input'); entry.maxLength = TAG_LENGTH_LIMIT; entry.setAttribute('aria-label', words.textContent!); entry.dataset.controlKey = 'frame:tag';
  const choices = chipChoices(entry, () => known().filter((tag) => !tags.includes(tag)));
  const status = el('small'); status.setAttribute('role', 'status'); status.className = 'frame-tag-problem'; status.hidden = true;
  box.append(entry, choices.list, status);
  const problem = (text?: string) => { status.textContent = text ?? ''; status.hidden = !text; if (text) entry.setAttribute('aria-invalid', 'true'); else entry.removeAttribute('aria-invalid'); };
  const full = () => tags.length >= TAGS_PER_FRAME_LIMIT;

  function draw(): void {
    if (full()) open = false;
    for (const name of chips.keys()) if (!tags.includes(name)) chips.delete(name);
    for (const name of tags) if (!chips.has(name)) {
      const chip = removableChip('tag', name, () => remove(name)); chips.set(name, chip); chip.querySelector('button')!.dataset.controlKey = 'frame:tag:' + name;
      // The text box keeps the keyboard: closing it on the press would move the chips from under the pointer.
      chip.addEventListener('mousedown', (event) => event.preventDefault());
    }
    add.disabled = full(); add.title = full() ? t(`A Frame can have up to ${TAGS_PER_FRAME_LIMIT} tags.`, `タグは1フレームに${TAGS_PER_FRAME_LIMIT}個までです。`) : words.textContent!; words.hidden = tags.length > 0;
    const next = [...tags.map((name) => chips.get(name)!), open ? box : add];
    // Only what changed is moved: taking the text box out of the page would end an IME conversion in it.
    for (const child of Array.from(element.children)) if (!next.includes(child as HTMLElement)) child.remove();
    next.forEach((child, index) => { if (element.children[index] !== child) element.insertBefore(child, element.children[index] ?? null); });
    choices.offer(); resized();
  }
  function change(next: string[]): void { tags = next; draw(); update(next); }
  function close(): void { open = false; entry.value = ''; problem(); draw(); }
  function remove(name: string): void {
    const focused = chips.get(name)?.contains(document.activeElement); const index = tags.indexOf(name);
    change(tags.filter((tag) => tag !== name));
    if (focused) focusChip(index);
  }
  /** The keyboard goes on to the ✕ that took the place of the last one, else to ＋. */
  function focusChip(index: number): void {
    const name = tags[index]; const target = name !== undefined ? chips.get(name)!.querySelector('button') : open ? entry : add.disabled ? chips.get(tags[tags.length - 1])!.querySelector('button') : add;
    target?.focus({ preventScroll: true });
  }
  /** Adds what is typed; false when it cannot be a tag, with the reason shown. */
  function submit(): boolean {
    const typed = entry.value.trim();
    const name = typed.includes(',') ? undefined : parseTag(typed);
    if (!name) { problem(typed.includes(',') ? t('A tag cannot contain a comma.', 'タグにカンマは使えません。') : t('This cannot be used as a tag.', 'タグに使えない文字です。')); return false; }
    entry.value = ''; if (!tags.includes(name)) change([...tags, name]);
    return true;
  }
  entry.addEventListener('input', () => problem());
  entry.addEventListener('keydown', (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); focusChip(tags.length); }
    else if (entersText(event)) {
      event.preventDefault(); event.stopPropagation();
      if (!entry.value.trim()) { close(); focusChip(tags.length); } else if (submit() && !open) focusChip(tags.length);
    }
  });
  const leave = () => { if (!open || document.activeElement === entry && document.hasFocus()) return; if (!entry.value.trim() || submit()) close(); };
  document.addEventListener('pointerdown', () => { pressed = true; }, true);
  for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, () => { pressed = false; }, true);
  entry.addEventListener('blur', () => {
    if (redrawing) return;
    // Left by a press elsewhere: what was pressed gets its click before the page moves.
    if (pressed) document.addEventListener('pointerup', () => setTimeout(leave), { capture: true, once: true }); else leave();
  });
  draw();
  return {
    element,
    show(next) { tags = next; draw(); },
    keep(redraw) { redrawing = true; try { redraw(); } finally { redrawing = false; } },
  };
}

/** Least width of the tags beside the title when they need more than one line. */
const TAGS_BESIDE_TITLE = 240;
/**
 * Places the tags: on the line of the ID kind switch where one line holds them (`line`), else growing upwards beside the title
 * (`side`), else between the title and the switch (`stacked`). The switch is right above the card in each.
 */
export function layoutFrameTop(host: HTMLElement): void {
  const [title, kind, tags] = Array.from(host.children) as HTMLElement[];
  host.dataset.layout = 'measure';
  const width = host.clientWidth; const gap = parseFloat(getComputedStyle(host).columnGap) || 0; const titleWidth = Math.ceil(title.getBoundingClientRect().width); const kindWidth = Math.ceil(kind.getBoundingClientRect().width); const tagsWidth = Math.ceil(tags.getBoundingClientRect().width);
  host.dataset.layout = tagsWidth <= width - kindWidth - gap ? 'line' : width - Math.max(titleWidth, kindWidth) - gap >= TAGS_BESIDE_TITLE ? 'side' : 'stacked';
}

/** The tags here are larger than in lists: their text as that of the ID kind switch, their last line centred on it. */
export const FRAME_TOP_STYLES = `
.frame-top{display:grid;column-gap:var(--sm-space-xl);grid-template:"title title" 1fr "kind tags" auto/auto minmax(0,1fr)}
.frame-top[data-layout=side]{grid-template:"title tags" 1fr "kind tags" auto/auto minmax(0,1fr)}
.frame-top[data-layout=stacked]{grid-template:"title" auto "tags" auto "kind" auto/minmax(0,1fr)}
.frame-top>.definition-page-title{grid-area:title;min-width:0;overflow-wrap:anywhere}
.frame-top>.frame-kind-row{grid-area:kind;justify-self:start;display:flex;align-items:center;gap:var(--sm-space-xl);min-width:0;margin-bottom:var(--sm-space-md)}
.frame-network{display:inline-flex;align-items:center;gap:var(--sm-space-sm);min-width:0;white-space:nowrap}.frame-network>span{color:var(--vscode-descriptionForeground)}.frame-network>select{min-width:0;max-width:240px}
.frame-top>.frame-top-tags{--sm-control-height:24px;grid-area:tags;align-self:end;justify-content:flex-end;gap:var(--sm-space-sm);margin-bottom:calc(var(--sm-space-md) + 3px)}
.frame-top[data-layout=stacked]>.frame-kind-row{flex-wrap:wrap;row-gap:var(--sm-space-sm)}
.frame-top[data-layout=stacked]>.frame-top-tags{justify-content:flex-start;margin-bottom:var(--sm-space-md)}
.frame-top[data-layout=measure]>*{justify-self:start;width:max-content;white-space:nowrap;flex-wrap:nowrap}
.frame-top-tags>.frame-tag{height:var(--sm-control-height);padding:0 9px;border-radius:12px;font-size:var(--sm-font-body);line-height:22px}
.frame-top-tags>.frame-tag>button.frame-tag-remove{flex-basis:16px;width:16px;max-width:16px;height:16px}.frame-top-tags .frame-tag-remove .codicon{font-size:14px}
.frame-tag-add{display:inline-flex;align-items:center;gap:var(--sm-space-xs);height:var(--sm-control-height);min-height:0;padding:0 var(--sm-space-xs);border:1px solid transparent;border-radius:var(--sm-radius-control);background:transparent;color:var(--vscode-descriptionForeground);font-size:var(--sm-font-body);white-space:nowrap}
.frame-tag-add>.codicon{width:16px;font-size:16px;line-height:1}
.frame-tag-add:hover:not(:disabled){background:var(--vscode-toolbar-hoverBackground,var(--vscode-list-hoverBackground));color:var(--vscode-foreground)}
.frame-tag-add:focus-visible{outline:1px solid var(--vscode-focusBorder)}.frame-tag-add:disabled{opacity:.4;cursor:default}
.frame-tag-entry{position:relative;display:inline-flex}.frame-tag-entry>input{width:130px}
.frame-tag-problem{position:absolute;z-index:5;top:calc(100% + 2px);right:0;box-sizing:border-box;width:max-content;max-width:240px;padding:var(--sm-space-2xs) var(--sm-space-sm);border:1px solid var(--vscode-inputValidation-errorBorder,var(--vscode-errorForeground));border-radius:var(--sm-radius-control);background:var(--vscode-inputValidation-errorBackground,var(--vscode-editor-background));color:var(--vscode-inputValidation-errorForeground,var(--vscode-foreground));font-size:var(--sm-font-small)}
.frame-top[data-layout=stacked] .frame-tag-problem{right:auto;left:0}
`;

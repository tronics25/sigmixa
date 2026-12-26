/**
 * The FRAME DEFINITIONS list in the sidebar. It looks and works like VS Code's own tree beside it (selection, keys, colours),
 * and adds the tags of each Frame, a search and filters by tag.
 */
import { FRAME_KINDS, normalizeTags, parseTag, sortedNames, TAG_LENGTH_LIMIT, TAGS_PER_FRAME_LIMIT, type FrameKind } from '../../core/frame/frameTags';
import type { FrameListRow, FrameListToExtension, FrameListToWebview, NetworkChoice } from '../../extension/sidebar/frameListProtocol';
import { closeActionMenu, limitDefaultContextMenu, showActionMenu, type ActionMenuGroup, type ActionMenuSection } from '../shared/contextMenu';
import { CONTEXT_MENU_STYLES } from '../shared/contextMenuStyles';
import { COMPONENT_STYLES, DESIGN_TOKENS } from '../shared/designTokens';
import { frameKindIcon, frameKindLabel } from '../shared/frameKindIcon';
import { frameTagEntries, FRAME_TAG_STYLES, tagChip, type FrameTagType } from '../shared/frameTagChips';
import { setGlyph } from '../shared/glyph';
import { t } from '../shared/i18n';
import { iconButton, ICON_BUTTON_STYLES } from '../shared/iconButton';
import { installOverlayScrollbars } from '../shared/overlayScrollbars';
import type { ViewContextAction } from '../shared/viewContextAction';
import { FRAME_LIST_STYLES } from './frameListStyles';

declare function acquireVsCodeApi(): { postMessage(message: FrameListToExtension): void; getState(): unknown; setState(value: unknown): void };
const vscode = acquireVsCodeApi();
const post = (message: FrameListToExtension) => vscode.postMessage(message);

/** The Common Definitions row, among the Frame IDs. */
const COMMON = '\u0000common';
const mac = /mac/i.test(navigator.platform);

const FILTER_GROUPS = ['kinds', 'networks', 'nodes', 'tags'] as const;
type FilterGroup = typeof FILTER_GROUPS[number];
interface SavedState { readonly query?: string; readonly open?: boolean; readonly filters?: Partial<Record<FilterGroup, string[]>>; readonly selected?: string[]; readonly scrollTop?: number }

const saved = (vscode.getState() ?? {}) as SavedState;
let rows: readonly FrameListRow[] = [];
let knownTags: readonly string[] = [];
let loaded = false;
let query = saved.query ?? '';
let filtersOpen = saved.open === true;
const filters: Record<FilterGroup, Set<string>> = { kinds: new Set(saved.filters?.kinds), networks: new Set(saved.filters?.networks), nodes: new Set(saved.filters?.nodes), tags: new Set(saved.filters?.tags) };
const selected = new Set<string>(saved.selected);
/** The row the keys act from, and the one a Shift selection extends from. */
let focused: string | undefined; let anchor: string | undefined;
/** The rows as last shown, Common Definitions first. */
let shown: readonly string[] = [];
/** Tag changes sent and not answered yet: until then the page shows its own rows. The numbers go on across reloads of the page. */
let lastRequest = Date.now(); let unanswered = false;
let revealWhenListed: string | undefined;

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = ''): HTMLElementTagNameMap[K] => { const item = document.createElement(tag); if (className) item.className = className; return item; };

const style = el('style'); style.textContent = `${DESIGN_TOKENS}${COMPONENT_STYLES}${ICON_BUTTON_STYLES}${CONTEXT_MENU_STYLES}${FRAME_TAG_STYLES}${FRAME_LIST_STYLES}`; document.head.append(style);
const app = document.getElementById('app')!;
const search = el('input', 'frame-search'); search.type = 'search'; search.placeholder = t('Search', '検索'); search.setAttribute('aria-label', t('Search by name or ID', '名前か ID で検索')); search.value = query;
const toggleRow = el('div', 'filter-toggle');
const toggle = iconButton(el('button'), 'ellipsis', t('Filter by tags', 'タグで絞り込む')); toggle.setAttribute('aria-controls', 'filters'); toggleRow.append(toggle);
const panel = el('div', 'filters'); panel.id = 'filters';
const summary = el('div', 'filter-summary');
const list = el('div', 'frame-list'); list.tabIndex = 0; list.setAttribute('role', 'tree'); list.setAttribute('aria-multiselectable', 'true'); list.setAttribute('aria-label', t('Frame Definitions', 'フレーム定義'));
const nothing = el('p', 'no-match'); nothing.textContent = t('No matching Frames.', '一致するフレームはありません。'); nothing.setAttribute('role', 'status');
for (const part of [panel, summary, nothing]) part.hidden = true;
app.append(search, toggleRow, panel, summary, list, nothing);
installOverlayScrollbars(document);
limitDefaultContextMenu();

function save(): void {
  vscode.setState({ query, open: filtersOpen, filters: Object.fromEntries(FILTER_GROUPS.map((group) => [group, [...filters[group]]])), selected: [...selected], scrollTop: list.scrollTop } satisfies SavedState);
}

// ---- Search and filters ----

const folded = (text: string) => text.normalize('NFKC').toLowerCase();
const filtering = () => FILTER_GROUPS.some((group) => filters[group].size > 0);
/** Every word of the search is in the ID or the name; in each group of filters any of the chosen, and every group with one holds. */
function matcher(): (row: FrameListRow) => boolean {
  const words = folded(query).split(/\s+/).filter(Boolean);
  const any = (chosen: ReadonlySet<string>, values: readonly string[]) => !chosen.size || values.some((value) => chosen.has(value));
  return (row) => {
    if (!any(filters.kinds, [row.kind]) || !any(filters.networks, row.network === undefined ? [] : [row.network]) || !any(filters.nodes, row.nodes) || !any(filters.tags, row.tags)) return false;
    if (!words.length) return true;
    const text = folded(`${row.idText} ${row.name}`); return words.every((word) => text.includes(word));
  };
}
/** What each group offers: every kind, and the networks, nodes and tags the listed Frames have. */
function filterChoices(group: FilterGroup): { readonly value: string; readonly text: string; readonly type: FrameKind | FrameTagType }[] {
  if (group === 'kinds') return FRAME_KINDS.map((kind) => ({ value: kind, text: frameKindLabel(kind, t), type: kind }));
  return sortedNames(new Set(rows.flatMap((row) => group === 'networks' ? row.network ?? [] : group === 'nodes' ? row.nodes : row.tags))).map((value) => ({ value, text: value, type: group === 'networks' ? 'network' : group === 'nodes' ? 'node' : 'tag' }));
}
function setFilter(group: FilterGroup, value: string, on: boolean): void {
  if (on) filters[group].add(value); else filters[group].delete(value);
  update();
}
/** What a filter is shown as: a kind as its icon and name, the others as their chips. */
function filterItem<K extends 'span' | 'button'>(type: FrameKind | FrameTagType, text: string, element: K): HTMLElementTagNameMap[K] {
  if (type === 'node' || type === 'tag' || type === 'network') return tagChip(type, text, element);
  const item = el(element, 'kind-item'); if (item instanceof HTMLButtonElement) item.type = 'button';
  const name = el('span', 'kind-name'); name.textContent = text; item.append(frameKindIcon(type), name); return item;
}
let panelKey = '';
function renderFilters(matched: number): void {
  toggle.setAttribute('aria-expanded', String(filtersOpen)); panel.hidden = !filtersOpen; summary.hidden = filtersOpen || !filtering();
  const titles: Record<FilterGroup, string> = { kinds: t('Kind', '種類'), networks: t('Network', 'ネットワーク'), nodes: t('Sending nodes', '送信ノード'), tags: t('Tags', 'タグ') };
  const choices = FILTER_GROUPS.map((group) => ({ group, items: filterChoices(group) }));
  const key = JSON.stringify([choices, filtersOpen, FILTER_GROUPS.map((group) => [...filters[group]]), matched, rows.length]);
  if (key === panelKey) return; panelKey = key;
  // The chip that was pressed keeps the keyboard focus although the chips are made again.
  const pressed = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.filter : undefined;
  panel.replaceChildren(...(filtersOpen ? choices : []).filter(({ items }) => items.length).map(({ group, items }) => {
    const section = el('div', 'filter-group'); section.setAttribute('role', 'group'); section.setAttribute('aria-label', titles[group]);
    const title = el('div', 'filter-title'); title.textContent = titles[group];
    const chips = el('div', 'frame-tags');
    for (const item of items) {
      const on = filters[group].has(item.value); const chip = filterItem(item.type, item.text, 'button'); if (group !== 'kinds') chip.classList.add('filter-chip');
      chip.dataset.filter = `${group}:${item.value}`; chip.setAttribute('aria-pressed', String(on)); chip.onclick = () => setFilter(group, item.value, !on); chips.append(chip);
    }
    section.append(title, chips); return section;
  }));
  const chosen = el('div', 'frame-tags');
  for (const { group, items } of choices) for (const item of items) if (filters[group].has(item.value)) {
    const chip = filterItem(item.type, item.text, 'span'); const remove = el('button', 'frame-tag-remove'); remove.type = 'button'; remove.title = t(`Remove ${item.text} from the filters`, `${item.text} の絞り込みを外す`); remove.setAttribute('aria-label', remove.title);
    const cross = el('span'); setGlyph(cross, 'close'); cross.setAttribute('aria-hidden', 'true'); remove.append(cross);
    remove.onclick = () => { setFilter(group, item.value, false); (summary.querySelector<HTMLElement>('button') ?? toggle).focus(); }; chip.append(remove); chosen.append(chip);
  }
  const count = el('span', 'filter-count'); count.setAttribute('role', 'status'); count.textContent = t(`${matched} of ${rows.length}`, `${matched} / ${rows.length} 件`);
  summary.replaceChildren(chosen, count);
  if (pressed) Array.from(panel.querySelectorAll<HTMLElement>('[data-filter]')).find((chip) => chip.dataset.filter === pressed)?.focus();
}

// ---- Rows ----

const elements = new Map<string, { readonly element: HTMLElement; readonly key: string }>();
const rowId = (id: string) => `row-${id}`;
const labelOf = (row: FrameListRow) => row.name ? `${row.idText}  ${row.name}` : row.idText;

function buildRow(id: string, row?: FrameListRow): HTMLElement {
  const element = el('div', 'frame-row'); element.id = rowId(id); element.dataset.id = id; element.setAttribute('role', 'treeitem'); element.setAttribute('aria-level', '1');
  const line = el('div', 'frame-line'); const icon = row ? frameKindIcon(row.kind, t) : el('span'); if (!row) { setGlyph(icon, 'library'); icon.setAttribute('aria-hidden', 'true'); }
  const name = el('span', 'frame-name'); name.textContent = row ? labelOf(row) : t('Common Definitions', '共通定義'); line.append(icon, name); element.append(line); element.title = name.textContent;
  if (!row) return element;
  if (!row.plugin) {
    const remove = iconButton(el('button', 'frame-delete'), 'trash', t('Delete CAN Frame', 'CANフレームを削除')); remove.type = 'button'; remove.tabIndex = -1; line.append(remove);
  }
  const entries = frameTagEntries(row);
  element.setAttribute('aria-label', [labelOf(row), frameKindLabel(row.kind, t), ...entries.map((entry) => entry.text)].join(', '));
  if (!entries.length) return element;
  const chips = el('div', 'frame-tags'); chips.append(...entries.map(({ type, text }) => tagChip(type, text))); element.append(chips);
  return element;
}

function renderRows(visible: readonly FrameListRow[]): void {
  const next: HTMLElement[] = []; const ids: string[] = []; const kept = new Set<string>();
  const add = (id: string, row?: FrameListRow) => {
    const key = row ? JSON.stringify(row) : ''; let entry = elements.get(id);
    if (!entry || entry.key !== key) { entry = { element: buildRow(id, row), key }; elements.set(id, entry); }
    next.push(entry.element); ids.push(id); kept.add(id);
  };
  add(COMMON); for (const row of visible) add(row.id, row);
  const defined = new Set(rows.map((row) => row.id)); for (const id of elements.keys()) if (!kept.has(id) && !defined.has(id)) elements.delete(id);
  // Rows that stay are left in place, so a change of one row does not lay out thousands.
  if (next.length !== list.children.length || next.some((element, index) => list.children[index] !== element)) {
    const top = list.scrollTop; list.replaceChildren(...next); list.scrollTop = top;
  }
  next.forEach((element, index) => { element.setAttribute('aria-setsize', String(next.length)); element.setAttribute('aria-posinset', String(index + 1)); });
  shown = ids;
}

function markSelection(): void {
  for (const id of shown) { const { element } = elements.get(id)!; element.setAttribute('aria-selected', String(selected.has(id))); element.classList.toggle('is-focused', id === focused); }
  if (focused !== undefined) list.setAttribute('aria-activedescendant', rowId(focused)); else list.removeAttribute('aria-activedescendant');
}

let sentSelection = '';
function select(ids: Iterable<string>): void {
  selected.clear(); for (const id of ids) selected.add(id);
  selectionChanged();
}
function selectionChanged(): void {
  const ids = selectedFrames(); const key = JSON.stringify(ids);
  if (key !== sentSelection) { sentSelection = key; post({ type: 'select', ids }); }
  markSelection(); save();
}
const selectedFrames = () => shown.filter((id) => id !== COMMON && selected.has(id));

/** Shows the list as the rows, the search and the filters are now. What is no longer shown is no longer selected. */
function update(): void {
  // Nothing to compare with before the first rows arrive: the filters and the selection of last time wait for them.
  if (!loaded) { renderRows([]); toggle.setAttribute('aria-expanded', String(filtersOpen)); return; }
  for (const group of ['networks', 'nodes', 'tags'] as const) { if (!filters[group].size) continue; const present = new Set(filterChoices(group).map((item) => item.value)); for (const value of filters[group]) if (!present.has(value)) filters[group].delete(value); }
  const previous = shown; const before = focused === undefined ? -1 : previous.indexOf(focused);
  const visible = rows.filter(matcher());
  renderFilters(visible.length); renderRows(visible);
  nothing.hidden = visible.length > 0 || !(filtering() || query.trim());
  const now = new Set(shown);
  for (const id of selected) if (!now.has(id)) selected.delete(id);
  // The row in focus is gone (deleted, filtered out): the next one still shown, else the one before it.
  if (focused !== undefined && !now.has(focused)) focused = before < 0 ? undefined : previous.slice(before).find((id) => now.has(id)) ?? previous.slice(0, before).reverse().find((id) => now.has(id));
  if (anchor !== undefined && !now.has(anchor)) anchor = focused;
  selectionChanged();
}

function focusRow(id: string | undefined, reveal = true): void {
  focused = id; markSelection();
  if (reveal && id !== undefined) elements.get(id)?.element.scrollIntoView({ block: 'nearest' });
}
function open(id: string): void { post(id === COMMON ? { type: 'open' } : { type: 'open', id }); }
function range(from: string, to: string): string[] {
  const [start, end] = [shown.indexOf(from), shown.indexOf(to)].sort((left, right) => left - right); return shown.slice(Math.max(0, start), end + 1);
}
/** What an action on a row is for: every selected Frame when the row is one of them, else that row alone. */
function targetsOf(id: string): string[] { const ids = selectedFrames(); return ids.includes(id) ? ids : [id]; }

const rowOf = (target: EventTarget | null) => target instanceof Element ? target.closest<HTMLElement>('.frame-row')?.dataset.id : undefined;
list.addEventListener('mousedown', (event) => { event.preventDefault(); list.focus({ preventScroll: true }); });
list.addEventListener('click', (event) => {
  const id = rowOf(event.target);
  if (id === undefined) { anchor = undefined; select([]); return; }
  if ((event.target as Element).closest('.frame-delete')) { post({ type: 'delete', ids: targetsOf(id) }); return; }
  if (event.shiftKey) { anchor ??= focused ?? id; focusRow(id, false); select(range(anchor, id)); return; }
  anchor = id; focusRow(id, false);
  if (mac ? event.metaKey : event.ctrlKey) { if (selected.has(id)) selected.delete(id); else selected.add(id); selectionChanged(); return; }
  select([id]); open(id);
});
list.addEventListener('focus', () => { if (focused === undefined && shown.length) focusRow(shown.find((id) => selected.has(id)) ?? shown[0], false); });

let typed = ''; let typedAt = 0;
list.addEventListener('keydown', (event) => {
  if (event.isComposing || !shown.length) return;
  const index = focused === undefined ? -1 : shown.indexOf(focused); const command = mac ? event.metaKey : event.ctrlKey;
  const page = Math.max(1, Math.floor(list.clientHeight / 22) - 1); const last = shown.length - 1;
  const moves: Record<string, number> = { ArrowDown: Math.min(last, index + 1), ArrowUp: Math.max(0, index - 1), Home: 0, End: last, PageDown: Math.min(last, index + page), PageUp: Math.max(0, index - page) };
  const done = () => { event.preventDefault(); event.stopPropagation(); };
  if (event.key in moves && !command && !event.altKey) {
    done(); const from = focused; focusRow(shown[moves[event.key]]);
    if (event.shiftKey) { anchor ??= from ?? focused!; select(range(anchor, focused!)); } else anchor = focused;
  } else if (command && event.key.toLowerCase() === 'a' && !event.shiftKey && !event.altKey) { done(); select(shown.filter((id) => id !== COMMON)); }
  else if (command && event.key.toLowerCase() === 'f' && !event.shiftKey) { done(); search.focus(); search.select(); }
  else if (event.key === 'Escape') { if (selected.size) { done(); anchor = focused; select([]); } }
  else if (focused === undefined) return;
  else if ((event.key === 'Enter' || event.key === ' ') && !command && !event.altKey) { done(); anchor = focused; select([focused]); open(focused); }
  else if (event.key === 'F2') { done(); const row = rows.find((item) => item.id === focused); if (row && !row.plugin) post({ type: 'rename', id: row.id }); }
  else if (mac ? event.key === 'Backspace' && event.metaKey : event.key === 'Delete') { done(); if (focused !== COMMON) post({ type: 'delete', ids: targetsOf(focused) }); }
  else if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
    // Typing goes to the next Frame whose ID or name starts so, as in VS Code's lists.
    done(); typed = event.timeStamp - typedAt < 800 ? typed + event.key : event.key; typedAt = event.timeStamp;
    const start = typed.length > 1 ? index : index + 1; const order = [...shown.slice(Math.max(0, start)), ...shown.slice(0, Math.max(0, start))]; const text = folded(typed); const byId = new Map(rows.map((row) => [row.id, row]));
    const found = order.find((id) => { const row = byId.get(id); return row && (folded(row.name).startsWith(text) || folded(row.idText).startsWith(text)); });
    if (found !== undefined) { focusRow(found); anchor = found; }
  }
});

// ---- Right-click menu ----

function applyTag(ids: readonly string[], tag: string, on: boolean): void {
  const targets = new Set(ids); lastRequest++; unanswered = true;
  // Shown at once; the extension answers with what it saved.
  rows = rows.map((row) => !targets.has(row.id) || row.tags.includes(tag) === on ? row : { ...row, tags: on ? normalizeTags([...row.tags, tag]) : row.tags.filter((item) => item !== tag) });
  post({ type: 'tag', request: lastRequest, ids, tag, on }); update();
}
/** The tags in the menu of the Frames `ids`, and the way to add one. */
function tagSection(ids: readonly string[]): ActionMenuSection {
  const offered = new Set<string>(); const targets = new Set(ids); const chosen = () => rows.filter((row) => targets.has(row.id));
  const full = (tag?: string) => chosen().some((row) => row.tags.length >= TAGS_PER_FRAME_LIMIT && (tag === undefined || !row.tags.includes(tag)));
  const items = () => {
    // A tag taken off its last Frame stays in the open menu, so it can be put back.
    for (const tag of [...knownTags, ...rows.flatMap((row) => row.tags)]) offered.add(tag);
    const frames = chosen();
    return sortedNames(offered).map((tag): ViewContextAction => {
      const having = frames.filter((row) => row.tags.includes(tag)).length; const all = having > 0 && having === frames.length;
      return { label: tag, icon: 'blank', checked: all ? true : having ? 'mixed' : false, keepOpen: true, enabled: all || !full(tag), run: () => applyTag(ids, tag, !all) };
    });
  };
  const last = (): ViewContextAction => ({
    label: t('New Tag…', '新しいタグ…'), icon: 'add', enabled: !full(), run: () => undefined,
    input: { maxLength: TAG_LENGTH_LIMIT, submit: (text) => {
      if (text.includes(',')) return t('A tag cannot contain a comma.', 'タグにカンマは使えません。');
      const tag = parseTag(text); if (!tag) return t('This cannot be used as a tag.', 'タグに使えない文字です。');
      applyTag(ids, tag, true); return undefined;
    } },
  });
  return { title: t('Tags', 'タグ'), items, last };
}
/** The networks in the menu: choosing one moves all the Frames there; one that cannot take them all says why. */
function networkGroup(ids: readonly string[], choices: readonly NetworkChoice[]): ActionMenuGroup {
  return { title: t('Network', 'ネットワーク'), items: choices.map((choice): ViewContextAction => {
    const all = choice.having === choice.total;
    const why = all ? [] : [choice.pgn ? t(`${choice.pgn} PGN not allowed`, `PGN ${choice.pgn} 件は不可`) : '', choice.fd ? t(`${choice.fd} CAN FD not allowed`, `CAN FD ${choice.fd} 件は不可`) : '',
      choice.conflicts ? t(`${choice.conflicts} duplicate`, `重複 ${choice.conflicts} 件は不可`) : '', choice.overridden ? t(`${choice.overridden} overridden in a group`, `グループで上書き中 ${choice.overridden} 件は不可`) : ''].filter(Boolean);
    return { label: why.length ? t(`${choice.name} (${why.join(', ')})`, `${choice.name}（${why.join('、')}）`) : choice.name, icon: 'blank', checked: all ? true : choice.having ? 'mixed' : false, enabled: !why.length,
      run: () => { if (!all) post({ type: 'network', ids, networkId: choice.id }); } };
  }) };
}
/** The menu waiting for what the extension says about the networks. */
let waiting: { readonly request: number; readonly open: (choices: readonly NetworkChoice[]) => void } | undefined; let lastChoices = 0;
function openMenu(id: string, x: number, y: number): void {
  const targets = targetsOf(id); const ofTargets = new Set(targets); waiting = undefined; closeActionMenu();
  if (!rows.some((row) => ofTargets.has(row.id) && row.network !== undefined)) { showMenu(id, targets, x, y, []); return; }
  focusRow(id, false); waiting = { request: ++lastChoices, open: (choices) => showMenu(id, targets, x, y, choices) };
  post({ type: 'networkChoices', request: lastChoices, ids: targets });
}
function showMenu(id: string, targets: readonly string[], x: number, y: number, choices: readonly NetworkChoice[]): void {
  const row = rows.find((item) => item.id === id); if (!row && id !== COMMON) return;
  const actions: (ViewContextAction | null)[] = [{ label: t('Export Frame Definitions to DBC', 'フレーム定義をDBCへエクスポート'), icon: 'export', run: () => post(row ? { type: 'export', id } : { type: 'export' }) }];
  if (row) {
    if (!row.plugin) actions.push(null, ...(targets.length === 1 ? [{ label: t('Rename…', '名前を変更…'), icon: 'edit', run: () => post({ type: 'rename', id }) }] : []),
      { label: t('Delete CAN Frame', 'CANフレームを削除'), icon: 'trash', run: () => post({ type: 'delete', ids: targets }) });
  }
  focusRow(id, false); list.classList.add('has-menu');
  showActionMenu(actions, row ? labelOf(row) : t('Common Definitions', '共通定義'), x, y, list, { onClose: () => list.classList.remove('has-menu'), ...(choices.length ? { groups: [networkGroup(targets, choices)] } : {}), ...(row ? { section: tagSection(targets) } : {}) });
}
list.addEventListener('contextmenu', (event) => {
  event.preventDefault(); let id = rowOf(event.target); let { clientX: x, clientY: y } = event;
  // Opened with the keyboard: at the row in focus.
  if (id === undefined && event.button !== 2 && focused !== undefined) { id = focused; const box = elements.get(id)?.element.getBoundingClientRect(); if (box) { x = box.left + 40; y = box.top + 22; } }
  if (id !== undefined) openMenu(id, x, y);
});

// ---- Page ----

search.addEventListener('input', () => { query = search.value; update(); });
search.addEventListener('keydown', (event) => {
  if (event.isComposing) return;
  if (event.key === 'Escape' && search.value) { event.preventDefault(); event.stopPropagation(); search.value = ''; query = ''; update(); }
  else if (event.key === 'ArrowDown' || event.key === 'Enter') { event.preventDefault(); const first = shown.find((id) => id !== COMMON); if (first !== undefined) { list.focus({ preventScroll: true }); focusRow(first); anchor = first; } }
});
toggle.addEventListener('click', () => { filtersOpen = !filtersOpen; update(); });
let scrollSave: ReturnType<typeof setTimeout> | undefined;
list.addEventListener('scroll', () => { clearTimeout(scrollSave); scrollSave = setTimeout(save, 200); }, { passive: true });

function revealFrame(id: string): void {
  if (!rows.some((row) => row.id === id)) { revealWhenListed = id; return; }
  revealWhenListed = undefined; query = ''; search.value = ''; for (const group of FILTER_GROUPS) filters[group].clear();
  selected.clear(); selected.add(id); anchor = id; focused = id; update(); focusRow(id);
}

window.addEventListener('message', (event: MessageEvent<FrameListToWebview>) => {
  const message = event.data;
  if (message.type === 'reveal') revealFrame(message.id);
  else if (message.type === 'networks') { if (waiting?.request === message.request) { const { open: show } = waiting; waiting = undefined; show(message.choices); } }
  else if (message.type === 'frames') {
    // Rows from before the last tag change here would show it undone for a moment; the answer to it follows.
    if (unanswered && message.handled < lastRequest) return;
    unanswered = false; const first = !loaded; loaded = true; rows = message.rows; knownTags = message.knownTags; update();
    if (first && saved.scrollTop) list.scrollTop = saved.scrollTop;
    if (revealWhenListed !== undefined) revealFrame(revealWhenListed);
  }
});
update();
post({ type: 'ready' });

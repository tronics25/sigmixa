import { NO_NODE } from '../../core/dbc/dbcText';
import type { DbcNode } from '../../core/dbc/database';
import { frameSenders, parseSourceAddress, sameSender, senderText, toggleSender, withoutSender, withSourceAddress, type FrameSender, type SenderPatch } from '../../core/frame/frameSenders';
import { nodeAddresses, transmittersOf, usesJ1939 } from '../../core/frame/j1939';
import type { ManualFrameDefinition } from '../../core/manual/manualDefinition';
import { showActionMenu } from '../shared/contextMenu';
import { field } from '../shared/definitionField';
import { setGlyph } from '../shared/glyph';
import { t } from '../shared/i18n';
import type { ViewContextAction } from '../shared/viewContextAction';
import { button, el } from './valueLabelGrid';

export interface SenderField {
  readonly element: HTMLElement;
  /** Shows the nodes the Frame has now, also in the open menu's next drawing. */
  show(): void;
  markInvalid(invalid: boolean): void;
}

/**
 * The nodes that send the Frame, of a PGN with their source addresses: a field that looks like the selects beside it and
 * opens a menu with ticks. It is the same element for as long as the page is open, so the menu can return to it.
 */
export function senderField(frame: () => ManualFrameDefinition | undefined, nodes: () => readonly DbcNode[] | undefined, update: (patch: SenderPatch) => void, fixed: () => boolean = () => false): SenderField {
  const caption = t('Sending node', '送信ノード'); const none = t('Not specified', '指定なし');
  const open = button('', () => { if (open.getAttribute('aria-expanded') === 'true') return; menu(); }); open.className = 'menu-select'; open.dataset.controlKey = 'frame:senders'; open.setAttribute('aria-haspopup', 'menu'); open.setAttribute('aria-expanded', 'false');
  const text = el('span'); const arrow = el('span'); setGlyph(arrow, 'chevron-down'); arrow.setAttribute('aria-hidden', 'true'); open.append(text, arrow);
  const element = field(caption, open); element.classList.add('frame-sender-field');

  function show(): void {
    const value = frame(); if (!value) return;
    text.textContent = frameSenders(value, nodes()).map(senderText).join(', ') || none;
    open.title = text.textContent; open.setAttribute('aria-label', `${caption}: ${text.textContent}`); open.disabled = value.origin?.type === 'plugin' || fixed();
  }
  function change(patch: SenderPatch): void { update(patch); show(); }
  /** What the menu has shown ticked since it was opened: taken out by mistake, it can be ticked again. */
  let kept: FrameSender[] = [];
  function items(): ViewContextAction[] {
    const value = frame(); if (!value) return [];
    const senders = frameSenders(value, nodes()); const pgn = usesJ1939(value); const addresses = nodeAddresses(nodes());
    kept = [...kept, ...senders].filter((sender, index, all) => all.findIndex((other) => sameSender(other, sender)) === index);
    // The nodes of the definitions, then those only this Frame names; with each its own address, then the others of this Frame.
    const names = [...new Set([...(nodes() ?? []).map((node) => node.name), ...transmittersOf(value)])];
    const entry = (sender: FrameSender): ViewContextAction => ({ label: senderText(sender), icon: 'blank', checked: senders.some((item) => sameSender(item, sender)), keepOpen: true,
      run: () => { const current = frame(); if (current) change(toggleSender(current, nodes(), sender)); } });
    const listed = names.flatMap((name) => {
      const own: FrameSender = { name, source: pgn ? addresses.get(name) : undefined }; const others = kept.filter((sender) => sender.name === name && sender.source !== undefined && !sameSender(sender, own));
      return own.source === undefined && others.some((sender) => senders.some((item) => sameSender(item, sender))) ? others : [own, ...others];
    });
    return [
      { label: none, icon: 'blank', checked: !senders.length, run: () => { const current = frame(); if (current) change(withoutSender(current)); } },
      ...[...listed, ...kept.filter((sender) => sender.name === undefined)].map(entry),
    ];
  }
  function last(): ViewContextAction {
    if (frame() && usesJ1939(frame()!)) return { label: t('Enter SA…', 'SA を入力…'), icon: 'edit', run: () => {}, input: { maxLength: 4, submit: (typed) => {
      const address = parseSourceAddress(typed); const current = frame(); if (address === undefined) return t('Enter 00 to FF.', '00〜FF で入力してください。');
      if (current) change(withSourceAddress(current, nodes(), address)); return undefined;
    } } };
    return { label: t('New node…', '新しいノード…'), icon: 'add', run: () => {}, input: { submit: (typed) => {
      const current = frame(); if (typed === NO_NODE) return t('This name cannot be used.', 'この名前は使えません。');
      if (current && !transmittersOf(current).includes(typed)) change(toggleSender(current, nodes(), { name: typed })); return undefined;
    } } };
  }
  function menu(): void {
    kept = [];
    const box = open.getBoundingClientRect();
    showActionMenu([], caption, box.left, box.bottom + 2, open, { trigger: open, section: { title: caption, items, last } });
  }
  open.addEventListener('keydown', (event) => { if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); open.click(); } });
  return { element, show, markInvalid(invalid) { if (invalid) open.setAttribute('aria-invalid', 'true'); else open.removeAttribute('aria-invalid'); } };
}

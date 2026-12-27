import { NO_NODE } from '../../core/dbc/dbcText';
import type { DbcNode } from '../../core/dbc/database';
import { frameSenders, parseSourceAddress, senderText, toggleSender, withNodeAddresses, withoutSender, withSourceAddress, type SenderPatch } from '../../core/frame/frameSenders';
import { deviatingSource, nodeAddresses, sourceAddressText, transmittersOf, usesJ1939 } from '../../core/frame/j1939';
import type { ManualFrameDefinition } from '../../core/manual/manualDefinition';
import { showActionMenu } from '../shared/contextMenu';
import { field } from '../shared/definitionField';
import { setGlyph } from '../shared/glyph';
import { bindHoverPopup, hideHoverPopup, hoverText } from '../shared/hoverPopup';
import { signalWarningIcon } from '../shared/signalLegend';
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
export function senderField(frame: () => ManualFrameDefinition | undefined, nodes: () => readonly DbcNode[] | undefined, update: (patch: SenderPatch) => void): SenderField {
  const caption = t('Sending node', '送信ノード'); const none = t('Not specified', '指定なし');
  const open = button('', () => { if (open.getAttribute('aria-expanded') === 'true') return; menu(); }); open.className = 'menu-select'; open.dataset.controlKey = 'frame:senders'; open.setAttribute('aria-haspopup', 'menu'); open.setAttribute('aria-expanded', 'false');
  const text = el('span'); const warning = signalWarningIcon(''); const arrow = el('span'); setGlyph(arrow, 'chevron-down'); arrow.setAttribute('aria-hidden', 'true'); open.append(text, warning, arrow);
  const element = field(caption, open); element.classList.add('frame-sender-field');

  function show(): void {
    const value = frame(); if (!value) return;
    text.textContent = frameSenders(value, nodes()).map(senderText).join(', ') || none;
    const problem = deviation(value); warning.hidden = !problem; warning.setAttribute('aria-label', problem);
    open.title = problem ? '' : text.textContent; open.setAttribute('aria-label', [`${caption}: ${text.textContent}`, problem].filter(Boolean).join('. ')); open.disabled = value.origin?.type === 'plugin';
  }
  /** What the CAN ID says where its source address is none of the nodes'. */
  function deviation(value: ManualFrameDefinition): string {
    const addresses = nodeAddresses(nodes()); const source = deviatingSource(value, addresses); if (source === undefined) return '';
    const own = transmittersOf(value).flatMap((name) => addresses.has(name) ? [[name, sourceAddressText(addresses.get(name)!)]] : []);
    return t(`The SA in the CAN ID is ${sourceAddressText(source)}. In NODES, ${own.map(([name, address]) => `the SA of ${name} is ${address}`).join(' and ')}.`,
      `CAN ID の SA は ${sourceAddressText(source)} です。NODES の ${own.map(([name, address]) => `${name} の SA は ${address}`).join('、')} です。`);
  }
  function change(patch: SenderPatch): void { update(patch); show(); }
  function items(): ViewContextAction[] {
    const value = frame(); if (!value) return [];
    const senders = frameSenders(value, nodes()); const pgn = usesJ1939(value); const addresses = nodeAddresses(nodes());
    // The nodes of the definitions, then those only this Frame names.
    const names = [...new Set([...(nodes() ?? []).map((node) => node.name), ...transmittersOf(value)])];
    // Matched by the CAN ID's address instead of the node's: what the field shows is ticked, and the node with its own address can be chosen.
    const deviates = deviatingSource(value, addresses) !== undefined; const replaced = (name: string) => deviates && addresses.has(name);
    const alone = senders.filter((sender) => sender.name === undefined);
    return [
      { label: none, icon: 'blank', checked: !senders.length, run: () => { const current = frame(); if (current) change(withoutSender(current)); } },
      ...names.map((name): ViewContextAction => ({ label: senderText({ name, source: pgn ? addresses.get(name) : undefined }), icon: 'blank', checked: !replaced(name) && senders.some((sender) => sender.name === name), keepOpen: true,
        run: () => { const current = frame(); if (current) change(replaced(name) && transmittersOf(current).includes(name) ? withNodeAddresses(current, nodes(), name) : toggleSender(current, nodes(), name)); } })),
      ...senders.filter((sender) => sender.name !== undefined && replaced(sender.name)).map((sender): ViewContextAction => ({ label: senderText(sender), icon: 'warning', checked: true, keepOpen: true,
        run: () => { const current = frame(); if (current) change(toggleSender(current, nodes(), sender.name!)); } })),
      ...alone.map((sender): ViewContextAction => ({ label: senderText(sender), icon: 'blank', checked: true, keepOpen: true, run: () => { const current = frame(); if (current) change(withoutSender(current)); } })),
    ];
  }
  function last(): ViewContextAction {
    if (frame() && usesJ1939(frame()!)) return { label: t('Enter SA…', 'SA を入力…'), icon: 'edit', run: () => {}, input: { maxLength: 4, submit: (typed) => {
      const address = parseSourceAddress(typed); const current = frame(); if (address === undefined) return t('Enter 00 to FF.', '00〜FF で入力してください。');
      if (current) change(withSourceAddress(current, nodes(), address)); return undefined;
    } } };
    return { label: t('New node…', '新しいノード…'), icon: 'add', run: () => {}, input: { submit: (typed) => {
      const current = frame(); if (typed === NO_NODE) return t('This name cannot be used.', 'この名前は使えません。');
      if (current && !transmittersOf(current).includes(typed)) change(toggleSender(current, nodes(), typed)); return undefined;
    } } };
  }
  function menu(): void {
    hideHoverPopup();
    const box = open.getBoundingClientRect();
    showActionMenu([], caption, box.left, box.bottom + 2, open, { trigger: open, section: { title: caption, items, last } });
  }
  warning.title = '';
  bindHoverPopup(element, (popup) => { const value = frame(); return !!value && open.getAttribute('aria-expanded') !== 'true' && hoverText(popup, deviation(value)); }, { focus: 'keyboard' });
  open.addEventListener('keydown', (event) => { if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); open.click(); } });
  return { element, show, markInvalid(invalid) { if (invalid) open.setAttribute('aria-invalid', 'true'); else open.removeAttribute('aria-invalid'); } };
}

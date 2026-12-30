import type { DbcNode } from '../../core/dbc/database';
import { senderText, parseSourceAddress } from '../../core/frame/frameSenders';
import { hasDestination, J1939_ANY_SOURCE_ADDRESS, j1939Destination, nodeAddresses, nodesBySourceAddress, sourceAddressText, withDestination } from '../../core/frame/j1939';
import type { ManualFrameDefinition } from '../../core/manual/manualDefinition';
import { showActionMenu } from '../shared/contextMenu';
import { t } from '../shared/i18n';
import type { ViewContextAction } from '../shared/viewContextAction';
import { menuField } from './menuField';

export interface ReceiverField { readonly element: HTMLElement; show(): void }

/**
 * The node a PGN Frame is sent to, by its destination address (DA): beside the sending node and used like it, with one
 * choice at a time. A PGN from F0 has no destination.
 */
export function receiverField(frame: () => ManualFrameDefinition | undefined, nodes: () => readonly DbcNode[] | undefined, update: (patch: Pick<ManualFrameDefinition, 'canId' | 'destinationAddress'>) => void, fixed: () => boolean): ReceiverField {
  const caption = t('Receiving node', '受信ノード'); const none = t('Not specified', '指定なし');
  const { element, open, text } = menuField(caption, 'frame:receiver', menu);
  const nameOf = (address: number) => { const name = nodesBySourceAddress(nodes()).get(address); return name === undefined ? `DA ${sourceAddressText(address)}` : senderText({ name, source: address }); };
  const applies = (value: ManualFrameDefinition) => Number.isInteger(value.canId) && value.extended && hasDestination(value.canId >>> 8);

  function show(): void {
    const value = frame(); if (!value) return;
    const has = applies(value); const address = has ? j1939Destination(value) : undefined;
    text.textContent = !has && Number.isInteger(value.canId) ? t('None', 'なし') : address === undefined ? none : nameOf(address);
    open.title = text.textContent; open.setAttribute('aria-label', `${caption}: ${text.textContent}`); open.disabled = !has || value.origin?.type === 'plugin' || fixed();
  }
  function choose(address: number | undefined): void { const value = frame(); if (!value || !applies(value)) return; if (j1939Destination(value) !== address) update(withDestination(value.canId, address)); show(); }
  function items(): ViewContextAction[] {
    const value = frame(); if (!value) return [];
    const now = j1939Destination(value); const addresses = [...new Set([...nodeAddresses(nodes()).values(), ...(now === undefined ? [] : [now])])];
    return [undefined, ...addresses].map((address) => ({ label: address === undefined ? none : nameOf(address), icon: 'blank', checked: address === now, run: () => choose(address) }));
  }
  function last(): ViewContextAction {
    return { label: t('Enter DA…', 'DA を入力…'), icon: 'edit', run: () => {}, input: { maxLength: 4, submit: (typed) => {
      const address = parseSourceAddress(typed); if (address === undefined) return t('Enter 00 to FF.', '00〜FF で入力してください。');
      choose(address === J1939_ANY_SOURCE_ADDRESS ? undefined : address); return undefined;
    } } };
  }
  function menu(): void {
    const box = open.getBoundingClientRect();
    showActionMenu([], caption, box.left, box.bottom + 2, open, { trigger: open, section: { title: caption, items, last } });
  }
  return { element, show };
}

import type { LabelPage } from '../../extension/frame-editor/labelProtocol';
import type { DbcAttributes } from '../../core/dbc/database';
import { field } from '../shared/definitionField';
import { t } from '../shared/i18n';
import { el } from './valueLabelGrid';
import { attributeFields } from './propertyFields';

/**
 * The top of the DBC page: the version and comment, and the network's attributes with every defined one shown,
 * its default as a placeholder while not set. "Define new attribute…" defines one on this page.
 */
export function networkFields(host: HTMLElement, page: LabelPage, changed: () => void, defineAttribute: () => void) {
  const { network } = page;
  const version = el('input'); version.value = network.version ?? ''; version.placeholder = t('e.g. 1.0', '例: 1.0');
  const comment = el('textarea'); comment.rows = 1; comment.value = network.comment ?? '';
  const overview = el('section'); overview.className = 'network-overview';
  const fields = el('div'); fields.className = 'network-identity';
  fields.append(field(t('Version', 'バージョン'), version), field(t('Comment', 'コメント'), comment));
  overview.append(el('h3', t('Overview', '概要')), fields);
  overview.oninput = changed;
  const attributesBox = el('section'); attributesBox.className = 'network-attributes';
  const list = el('div');
  attributesBox.append(el('h3', t('Network attributes', 'ネットワークの属性')), list);
  let attributes: DbcAttributes | undefined = network.attributes;
  function show(): void {
    const focused = list.contains(document.activeElement);
    list.replaceChildren(attributeFields(page, '', attributes, next => { attributes = next; show(); changed(); }, next => { attributes = next; changed(); },
      true, { define: defineAttribute, showUnset: true, include: ['ProtocolType'] }));
    if (focused) list.querySelector<HTMLElement>('[data-add-attribute]')?.focus();
  }
  show();
  host.append(overview, attributesBox);
  return () => ({ version: version.value || undefined, comment: comment.value || undefined, attributes });
}

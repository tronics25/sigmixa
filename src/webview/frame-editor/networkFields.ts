import type { LabelPage } from '../../extension/frame-editor/labelProtocol';
import { field } from '../shared/definitionField';
import { t } from '../shared/i18n';
import { el } from './valueLabelGrid';

/** The overview at the top of the DBC page. The network's attribute values are in the VALUE column of the attribute definitions. */
export function networkFields(host: HTMLElement, page: LabelPage, changed: () => void) {
  const { network } = page;
  const version = el('input'); version.value = network.version ?? ''; version.placeholder = t('e.g. 1.0', '例: 1.0');
  const comment = el('textarea'); comment.rows = 1; comment.value = network.comment ?? '';
  const overview = el('section'); overview.className = 'network-overview';
  const fields = el('div'); fields.className = 'network-identity';
  fields.append(field(t('Version', 'バージョン'), version), field(t('Comment', 'コメント'), comment));
  overview.append(el('h3', t('Overview', '概要')), fields);
  overview.oninput = changed;
  host.append(overview);
  return () => ({ version: version.value || undefined, comment: comment.value || undefined });
}

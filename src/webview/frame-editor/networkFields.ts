import { sameDefault } from '../../core/dbc/attributeDefinitionEdit';
import { withAttribute } from '../../core/dbc/attributeEditing';
import type { DbcAttributeDefinition, DbcSourceEncoding } from '../../core/dbc/database';
import type { CommonRowEdit, LabelPage } from '../../extension/frame-editor/labelProtocol';
import { field, headerFields } from '../shared/definitionField';
import { t } from '../shared/i18n';
import { el } from './valueLabelGrid';

const PROTOCOLS = ['CAN', 'J1939', 'CANopen'];
const BUS_TYPES = ['CAN', 'CAN FD'];
const ENCODINGS: readonly [DbcSourceEncoding, string][] = [['utf-8', 'UTF-8'], ['shift_jis', 'Shift_JIS'], ['windows-1252', 'Windows-1252']];
/** BusType as DBC tools define it when a DBC has no definition yet. */
const BUS_TYPE: DbcAttributeDefinition = { name: 'BusType', objectType: '', valueType: 'STRING', default: 'CAN' };

/** A choice of fixed values that keeps a value the DBC already has, even one not offered. */
function choice(caption: string, options: readonly (readonly [string, string])[], value: string): HTMLSelectElement {
  const select = el('select');
  for (const [key, label] of options) select.add(new Option(label, key));
  if (!options.some(([key]) => key === value)) select.add(new Option(value, value));
  select.value = value; select.setAttribute('aria-label', caption);
  return select;
}

/**
 * The network at the top of Common Definitions: protocol (ProtocolType), bus type (BusType), the encoding DBC files are
 * exported in, and the comment. A missing ProtocolType or BusType reads as CAN and is stored only once chosen.
 */
export function networkFields(page: LabelPage, changed: () => void) {
  let before = page.network;
  const text = (name: string) => { const value = before.attributes?.[name]; return value === undefined ? undefined : String(value); };
  const protocol = choice(t('Protocol', 'プロトコル'), PROTOCOLS.map(item => [item, item]), text('ProtocolType') || 'CAN');
  const bus = choice(t('Bus type', 'バス種別'), BUS_TYPES.map(item => [item, item]), text('BusType') ?? 'CAN');
  const encoding = choice(t('Encoding', '文字コード'), ENCODINGS, before.sourceEncoding ?? 'utf-8');
  const comment = el('textarea'); comment.rows = 1; comment.value = before.comment ?? '';
  // One row: the three choices on the left, the comment on the right; a narrow editor puts them on two rows.
  const choices = headerFields(field(t('Protocol', 'プロトコル'), protocol), field(t('Bus type', 'バス種別'), bus),
    field(t('Encoding', '文字コード'), encoding));
  choices.classList.add('network-choices');
  const host = el('div'); host.className = 'network-fields';
  host.append(choices, field(t('Comment', 'コメント'), comment));
  host.lastElementChild!.classList.add('network-comment');
  let revision = 0, savedRevision = 0;
  const touched = new Set<string>();
  for (const [name, control] of [['ProtocolType', protocol], ['BusType', bus], ['encoding', encoding]] as const) control.addEventListener('change', () => touched.add(name));
  host.addEventListener('input', () => { revision++; changed(); });
  host.addEventListener('change', () => { revision++; changed(); });
  return {
    host,
    /** The protocol chosen, which decides whether nodes show their source address. */
    protocol: () => protocol.value,
    /** What the page title shows as tags: protocol, bus type and encoding as chosen. */
    summary: () => [protocol, bus, encoding].map(select => select.selectedOptions[0]?.text ?? select.value),
    dirty: () => revision !== savedRevision,
    prepare() {
      let attributes = before.attributes;
      if (touched.has('ProtocolType')) attributes = withAttribute(attributes, 'ProtocolType', protocol.value);
      if (touched.has('BusType')) attributes = withAttribute(attributes, 'BusType', bus.value);
      const defineBus = touched.has('BusType') && !page.attributeDefinitions.some(def => def.objectType === '' && def.name === 'BusType');
      const edits: CommonRowEdit[] = [
        ...(defineBus ? [{ type: 'saveDefinition', create: true, before: page.attributeDefinitions.filter(def => sameDefault(def, BUS_TYPE)), value: BUS_TYPE } as const] : []),
        { type: 'saveNetwork', before, value: { ...before, attributes, comment: comment.value || undefined, sourceEncoding: touched.has('encoding') ? encoding.value as DbcSourceEncoding : before.sourceEncoding } },
      ];
      const sent = revision;
      return { edits, saved(next: LabelPage) { before = next.network; page = next; touched.clear(); savedRevision = sent; } };
    },
  };
}

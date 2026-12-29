import { sameDefault } from '../../core/dbc/attributeDefinitionEdit';
import { withAttribute } from '../../core/dbc/attributeEditing';
import type { DbcAttributeDefinition, DbcSourceEncoding } from '../../core/dbc/database';
import { busTypeAllowsFd, busTypeOf, channelsText, compactNetwork, freeNetworkName, networkNameKey, nextNetworkName, parseChannels, protocolAllowsPgn, protocolOf, type NetworkMisfit, type ProjectNetwork } from '../../core/project/networks';
import type { CommonRowEdit, LabelPage, NetworkUse } from '../../extension/frame-editor/labelProtocol';
import { growingCell } from '../shared/growingText';
import { t } from '../shared/i18n';
import { choiceCell, textCell } from './definitionRow';
import { deleteRowButton, focusTableInput, frameTable } from './frameTable';
import { referenceCount } from './referenceCount';
import { el } from './valueLabelGrid';

const PROTOCOLS = ['CAN', 'J1939', 'CANopen'];
const BUS_TYPES = ['CAN', 'CAN FD'];
const ENCODINGS: readonly (readonly [string, string])[] = [['utf-8', 'UTF-8'], ['shift_jis', 'Shift_JIS'], ['windows-1252', 'Windows-1252']];
/** BusType as DBC tools define it when a DBC has no definition yet. */
const BUS_TYPE: DbcAttributeDefinition = { name: 'BusType', objectType: '', valueType: 'STRING', default: 'CAN' };

/** The choices of a DBC attribute: none given, the usual ones, and the one the DBC has even when it is none of them. */
function choices(offered: readonly string[], value: string): (readonly [string, string])[] {
  return [['', t('Not specified', '指定なし')], ...[...offered, ...(value && !offered.includes(value) ? [value] : [])].map(item => [item, item] as const)];
}
/** Greys the choices that would leave Frames in the network that it no longer allows, and says how many. */
function limitChoices(select: HTMLSelectElement, uses: readonly NetworkUse[], misfit: NetworkMisfit, allows: (value: string) => boolean): void {
  const count = uses.filter(use => misfit === 'pgn' ? use.pgn : use.fd).length;
  for (const option of Array.from(select.options)) {
    const name = option.value || t('Not specified', '指定なし'); const refused = count > 0 && !allows(option.value) && !option.selected;
    option.disabled = refused;
    option.text = !refused ? name : misfit === 'pgn' ? t(`${name} (${count} PGN Frame${count === 1 ? '' : 's'})`, `${name}（PGN のフレームが ${count} 件）`)
      : t(`${name} (${count} CAN FD Frame${count === 1 ? '' : 's'})`, `${name}（CAN FD のフレームが ${count} 件）`);
  }
}

/**
 * The networks: name, channels, protocol (ProtocolType), bus type (BusType), the encoding their DBC is exported in, and
 * comment. The table is saved as a whole, once all of it is right, so two rows can swap their channels.
 */
export function networkTable(page: LabelPage, actions: { changed(): void; openFrame(use: NetworkUse): void }) {
  const labels = ['NAME', 'CH', 'PROTOCOL', 'BUS TYPE', 'ENCODING', 'COMMENT', 'FRAMES', ''];
  const sheet = frameTable(labels, [6], {
    addLabel: t('+ Add network', '＋ ネットワークを追加'), append: () => add(),
    restore: input => input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true })),
    rows: row => {
      const entry = entries.find(item => item.row === row);
      return !entry ? {} : { insertAbove: { run: () => add(row, false) }, insertBelow: { run: () => add(row, true) }, duplicate: { run: () => add(row, true, entry) },
        extras: [entry.frames.action()] };
    },
    free: (row, column, text) => column === 0 ? freeNetworkName(names(row), text) : text,
  }, { remaining: labels.indexOf('COMMENT') });
  const records = sheet.viewport; records.classList.add('common-records');
  sheet.table.setAttribute('aria-label', t('Networks', 'ネットワーク')); sheet.table.classList.add('network-table');

  interface Entry {
    readonly row: HTMLTableRowElement; readonly name: HTMLInputElement; readonly channels: HTMLInputElement;
    readonly protocol: HTMLSelectElement; readonly bus: HTMLSelectElement; readonly encoding: HTMLSelectElement;
    readonly frames: ReturnType<typeof referenceCount>; readonly remove: HTMLButtonElement;
    value(): ProjectNetwork;
    /** Takes over the network as saved, for the values the table does not show. */
    saved(network: ProjectNetwork): void;
    update(): void;
  }
  const entries: Entry[] = [];
  let latest = page; let revision = 0, savedRevision = 0;
  const change = () => { revision++; actions.changed(); };
  const names = (except?: HTMLTableRowElement) => entries.filter(entry => entry.row !== except).map(entry => ({ name: entry.name.value }));
  /** In the order shown: a row may have been inserted between others. */
  const shown = () => Array.from(sheet.body.rows).flatMap(row => entries.find(entry => entry.row === row) ?? []);

  function append(initial: ProjectNetwork): Entry {
    let before = initial;
    const name = textCell(t('Network name', 'ネットワーク名'), before.name); name.required = true; name.spellcheck = false;
    const channels = textCell(t('Channels', 'CH'), channelsText(before.channels)); channels.placeholder = t('All', 'すべて'); channels.spellcheck = false;
    channels.addEventListener('input', () => channels.toggleAttribute('aria-invalid', false));
    channels.addEventListener('blur', () => { const list = parseChannels(channels.value); if (list) channels.value = channelsText(list); });
    const protocol = choiceCell(t('Protocol', 'プロトコル'), choices(PROTOCOLS, protocolOf(before)), protocolOf(before));
    const bus = choiceCell(t('Bus type', 'バス種別'), choices(BUS_TYPES, busTypeOf(before)), busTypeOf(before));
    const encoding = choiceCell(t('Encoding', '文字コード'), ENCODINGS, before.sourceEncoding ?? 'utf-8');
    const comment = el('textarea'); comment.value = before.comment ?? ''; comment.setAttribute('aria-label', t('Comment', 'コメント'));
    const frames = referenceCount(t('Frames of the network', 'ネットワークのフレーム'), 'symbol-structure', records);
    const remove = deleteRowButton(t('Delete network', 'ネットワークを削除'), () => {
      entries.splice(entries.indexOf(entry), 1); entry.row.remove(); sheet.fitColumns(); update(); change();
    });
    const row = sheet.appendRow(name, channels, protocol, bus, encoding, growingCell(comment), frames.button, remove);
    // Only what was chosen here is written: a value the DBC gives in another spelling stays as it is.
    const touched = new Set<HTMLSelectElement>();
    for (const select of [protocol, bus, encoding]) select.addEventListener('change', () => { touched.add(select); update(); });
    row.addEventListener('input', change); row.addEventListener('change', event => { if (event.target instanceof HTMLSelectElement) change(); });
    const entry: Entry = {
      row, name, channels, protocol, bus, encoding, frames, remove,
      value() {
        let attributes = before.attributes;
        if (touched.has(protocol)) attributes = withAttribute(attributes, 'ProtocolType', protocol.value || undefined);
        if (touched.has(bus)) attributes = withAttribute(attributes, 'BusType', bus.value || undefined);
        return compactNetwork({ ...before, name: name.value.trim(), channels: parseChannels(channels.value) ?? before.channels, attributes,
          comment: comment.value, sourceEncoding: touched.has(encoding) ? encoding.value as DbcSourceEncoding : before.sourceEncoding });
      },
      saved(network) { before = network; },
      update() {
        const uses = (latest.networkUses ?? []).filter(use => use.network === before.id);
        frames.set(uses.map(use => ({ label: use.label, open: () => actions.openFrame(use) })));
        limitChoices(protocol, uses, 'pgn', protocolAllowsPgn); limitChoices(bus, uses, 'fd', busTypeAllowsFd);
        const reason = uses.length ? t(`Has ${uses.length} Frame(s)`, `フレームが ${uses.length} 件入っています`) : entries.length < 2 ? t('At least one network is needed', 'ネットワークは 1 つ以上必要です') : '';
        remove.disabled = !!reason; remove.title = reason || t('Delete network', 'ネットワークを削除');
      },
    };
    entries.push(entry); return entry;
  }
  function update(): void { entries.forEach(entry => entry.update()); }

  /** A new network is "Network 2", "Network 3" …; a duplicate has the row's values but not its channels, which only one network can have. */
  function add(at?: HTMLTableRowElement, below = false, source?: Entry): void {
    const id = `network-${Array.from(crypto.getRandomValues(new Uint8Array(8)), byte => byte.toString(16).padStart(2, '0')).join('')}`;
    const { channels: _channels, ...copied } = source?.value() ?? { name: nextNetworkName(names()) };
    const entry = append({ ...copied, id, name: source ? freeNetworkName(names(), source.name.value) : copied.name });
    if (at) sheet.body.insertBefore(entry.row, below ? at.nextSibling : at);
    update(); change(); focusTableInput(entry.name); entry.row.scrollIntoView({ block: 'nearest' });
  }
  function problem(): string | undefined {
    const seen = new Set<string>();
    for (const entry of shown()) {
      const key = networkNameKey(entry.name.value);
      if (!key) return t('Enter a network name.', 'ネットワーク名を入力してください。');
      if (seen.has(key)) return t(`The network name “${entry.name.value.trim()}” is already used.`, `ネットワーク名「${entry.name.value.trim()}」はすでに使われています。`);
      seen.add(key);
      if (!parseChannels(entry.channels.value)) { entry.channels.setAttribute('aria-invalid', 'true'); return t('Enter channel numbers separated by commas, such as 1, 3.', 'CH は「1, 3」のようにカンマ区切りの番号で入力してください。'); }
    }
    return undefined;
  }

  page.networks.forEach(append); update();
  const dirty = () => revision !== savedRevision;
  return {
    records, problem: () => dirty() ? problem() : undefined, valid: () => !dirty() || problem() === undefined,
    /** Channels are saved once left: "1" on the way to "12" may be another network's. */
    editing: () => dirty() && entries.some(entry => document.activeElement === entry.channels || (document.activeElement === entry.name && problem() !== undefined)),
    /** What the page title shows as tags: the only network's protocol, bus type and encoding, or how many there are. */
    summary: () => entries.length > 1 ? [`${entries.length} Networks`]
      : entries.flatMap(entry => [entry.protocol.value, entry.bus.value, entry.encoding.selectedOptions[0]?.text ?? '']).filter(Boolean),
    prepare() {
      if (!dirty()) return { edits: [] as CommonRowEdit[], saved(next: LabelPage) { latest = next; update(); } };
      const value = shown().map(entry => entry.value());
      const definesBus = value.some(network => busTypeOf(network)) && !latest.attributeDefinitions.some(def => def.objectType === '' && def.name === 'BusType');
      const edits: CommonRowEdit[] = [
        ...(definesBus ? [{ type: 'saveDefinition', create: true, before: latest.attributeDefinitions.filter(def => sameDefault(def, BUS_TYPE)), value: BUS_TYPE } as const] : []),
        { type: 'saveNetworks', before: latest.networks, value },
      ];
      const sent = revision; const rows = shown();
      return { edits, saved(next: LabelPage) {
        latest = next; savedRevision = sent;
        rows.forEach((entry, index) => { const network = next.networks.find(item => item.id === value[index].id); if (network) entry.saved(network); });
        update();
      } };
    },
  };
}

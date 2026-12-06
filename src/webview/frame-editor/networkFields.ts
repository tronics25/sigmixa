import { frameTable, definitionTableHeading, type TableInput } from './frameTable';
import type { LabelPage } from '../../extension/frame-editor/labelProtocol';
import { parseAttributeValue, withAttribute } from '../../core/dbc/attributeEditing';
import type { DbcAttributeDefinition, DbcAttributes } from '../../core/dbc/database';
import { iconButton } from '../shared/iconButton';
import { t } from '../shared/i18n';
import { el, button } from './valueLabelGrid';
import { textCell } from './definitionRow';
import { networkDetails } from './commonRecords';

function networkTable(host: HTMLElement, columns: string[], addition: {addLabel: string; append: () => void} | {addLabel?: never; append?: never}) {
  const sheet = frameTable(columns, [], {
    ...addition, paste,
    restore: input => input.dispatchEvent(new Event('input',{bubbles:true})),
  });
  host.append(sheet.viewport);
  function paste(start: number, column: number, rows: readonly (readonly string[])[]): void {
    for (const [i, cells] of rows.entries()) {
      const row = sheet.body.rows[start + i];
      if (!row) break;
      for (const [j, text] of cells.entries()) {
        const control = row.cells[column + j]?.querySelector<TableInput>('input,textarea,select');
        if (!control) continue;
        if (control instanceof HTMLSelectElement && !Array.from(control.options).slice(1).some(option => option.value === text)) {
          sheet.status.textContent = t('Select a listed value.', '一覧にある値を指定してください。'); return;
        }
      }
    }
    sheet.status.textContent = '';
    for (const [i, cells] of rows.entries()) {
      const row = sheet.body.rows[start + i];
      if (!row) break;
      cells.forEach((text, j) => {
        const control = row.cells[column + j]?.querySelector<TableInput>('input,textarea,select');
        if (!control) return;
        control.value = text; control.dispatchEvent(new Event('input', { bubbles:true }));
      });
    }
  }
  return sheet;
}

export function networkFields(host: HTMLElement, page: LabelPage, changed: () => void, addDefinition: () => void) {
  const { network } = page;
  const version = textCell(t('Version','バージョン'), network.version ?? '');
  const comment = el('textarea'); comment.rows = 1; comment.value = network.comment ?? ''; comment.setAttribute('aria-label', t('Comment','コメント'));
  const identity = networkTable(host, ['VERSION','COMMENT'], {});
  identity.appendRow(version,comment);
  identity.body.oninput = changed;
  host.append(definitionTableHeading('ATTRIBUTES'));
  const sheet = networkTable(host, ['NAME','TYPE','DEFAULT','VALUE',''], {addLabel:t('+ Add network attribute','＋ ネットワーク属性を追加'), append:addDefinition});
  const definitions = new Map(page.attributeDefinitions.filter(d => d.objectType === '').map(d => [d.name,d]));
  let attributes: DbcAttributes | undefined = network.attributes;
  const names = new Set(['BusType','ProtocolType', ...definitions.keys(), ...Object.keys(attributes ?? {})]);
  for (const name of names) {
    const declared = definitions.get(name);
    const assigned = Object.hasOwn(attributes ?? {}, name) ? attributes![name] : undefined;
    const definition: DbcAttributeDefinition = declared ?? { name, objectType:'', valueType: typeof assigned === 'number' ? (Number.isInteger(assigned) ? 'INT' : 'FLOAT') : 'STRING' };
    const control = definition.valueType === 'ENUM' ? el('select') : textCell(name,'');
    control.setAttribute('aria-label', name);
    if (control instanceof HTMLSelectElement) {
      control.add(new Option('—', ''));
      for (const value of new Set([...(definition.values ?? []), ...(assigned === undefined ? [] : [String(assigned)])])) control.add(new Option(value, value));
    } else control.placeholder = '—';
    function show(value: string | number | undefined): void {
      if (control instanceof HTMLSelectElement) control.selectedIndex = value === undefined ? 0 : Array.from(control.options).findIndex((o,i) => i > 0 && o.value === String(value));
      else control.value = value === undefined ? '' : String(value);
      reset.hidden = value === undefined;
    }
    const reset = iconButton(button('', () => {
      attributes = withAttribute(attributes,name,undefined); control.setCustomValidity(''); show(undefined); changed(); control.focus();
    }), 'close', t('Clear override: ' + name, name + ' の個別設定を解除'));
    show(assigned);
    control.oninput = () => {
      const inherit = control instanceof HTMLSelectElement ? control.selectedIndex === 0 : (!control.value && definition.valueType !== 'STRING');
      const result = inherit ? {value:undefined} : parseAttributeValue(definition,control.value);
      control.setCustomValidity('error' in result ? t('Check the type and allowed range.', '型と許容範囲を確認してください。') : '');
      if ('value' in result) { attributes = withAttribute(attributes,name,result.value); reset.hidden = result.value === undefined; }
      changed();
    };
    sheet.appendRow(name, definition.valueType, declared?.default === undefined ? '—' : String(declared.default), control, reset);
  }
  host.append(networkDetails(page));
  return () => ({version:version.value || undefined, comment:comment.value || undefined, attributes});
}

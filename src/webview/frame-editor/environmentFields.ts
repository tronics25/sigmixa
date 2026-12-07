import type { DbcEnvironmentVariable } from '../../core/dbc/database';
import type { LabelPage } from '../../extension/frame-editor/labelProtocol';
import { t } from '../shared/i18n';
import { commentField, nodeField, relationAttributeFields } from './propertyFields';
import { field, headerFields, panelGroup } from '../shared/definitionField';
import { el, grid } from './valueLabelGrid';
import { choiceCell, numberCell, textCell, type DefinitionRow } from './definitionRow';

const accessNames = [t('Unrestricted','制限なし'), t('Read','読み取り'), t('Write','書き込み'), t('Read and write','読み書き')];
/** DBC stores the access type as DUMMY_NODE_VECTOR<n>: n is 0–3, plus 8000 (hex) for a string variable. The stored code is kept. */
function accessName(code: string): string {
  const match = /^DUMMY_NODE_VECTOR(8000|800)?([0-3])$/.exec(code);
  if (!match) return code;
  return accessNames[Number(match[2])] + (match[1] ? ' (' + match[1] + match[2] + ')' : '');
}

/** An environment variable: its own fields in the table and the Properties panel; its attributes are the sheet's attribute columns. */
export function environmentRow(page: LabelPage, before: DbcEnvironmentVariable | undefined): DefinitionRow {
  const name = textCell(t('Name', '名前'), before?.name ?? ''); name.required = true;
  const type = choiceCell(t('Type', '型'), [['0', t('Integer','整数')],['1',t('Float','浮動小数点')],['2',t('String','文字列')]], String(before?.type ?? 0));
  const unit = textCell(t('Unit','単位'), before?.unit ?? '');
  const initial = numberCell(t('Initial value','初期値'), before?.initialValue ?? 0, true);
  const min = numberCell('MIN', before?.minimum ?? 0, true), max = numberCell('MAX', before?.maximum ?? 0, true);
  const id = numberCell('ID', before?.id ?? 0, true); id.step = '1'; id.min = '0';
  const size = numberCell(t('Data size (bytes)','データ長（バイト）'), before?.dataSize); size.step = '1'; size.min = '0';
  const codes = ['0','1','2','3','8000','8001','8002','8003'].map(n => 'DUMMY_NODE_VECTOR' + n);
  const access = choiceCell(t('Access type','アクセス種別'), [...new Set([...codes, before?.accessType ?? codes[0]])].map(code => [code,accessName(code)]), before?.accessType ?? codes[0]);
  let accessNodes = before?.accessNodes ?? [], attributes = before?.attributes, comment = before?.comment, valueLabels = before?.valueLabels;
  let nodeAttributes = before?.nodeAttributes;
  const relationSelection: { node?: string } = {};
  let valid = true;
  const variable = (): DbcEnvironmentVariable => ({ ...before, name: name.value, type: Number(type.value) as DbcEnvironmentVariable['type'],
    unit: unit.value, initialValue: initial.valueAsNumber, minimum: min.valueAsNumber, maximum: max.valueAsNumber, id: id.valueAsNumber,
    dataSize: size.value === '' ? undefined : size.valueAsNumber, accessType: access.value, accessNodes, attributes, nodeAttributes, comment, valueLabels });
  const accessSummary = el('span');
  function refresh(): void {
    accessSummary.textContent = accessNodes.join(' · ') || '—';
  }
  refresh();
  // The Properties panel reports its edits as input events of the panel, which the sheet saves with the row.
  let changed = () => {};
  return { cells: [name, type, initial, unit, min, max, accessSummary], refresh, valid: () => valid,
    attributes: { get: () => attributes, set: next => { attributes = next; } },
    saved(next, edit) {
      if (edit.type === 'saveEnvironment') before = next.environmentVariables.find(v => v.name === edit.value.name);
    },
    edit: () => ({ type: 'saveEnvironment', before, value: variable() }),
    detail(host) {
      changed = () => host.dispatchEvent(new Event('input', { bubbles: true }));
      const columns = el('div');
      const labels = el('div'), attrs = el('div'), nodes = el('div');
      function showNodes(): void {
        nodes.replaceChildren(nodeField(t('Access nodes','アクセスノード'), accessNodes, page.nodes.map(n => n.name), next => {
          accessNodes = next; showNodes(); showAttributes(); changed();
        }));
      }
      function showAttributes(): void {
        const relations = relationAttributeFields(page, 'BU_EV_REL_', nodeAttributes, accessNodes, relationSelection, next => {
          nodeAttributes = next; changed();
        });
        attrs.hidden = relations.hidden;
        attrs.replaceChildren(relations);
      }
      grid(labels, valueLabels ?? {}, next => { valueLabels = next; valid = true; refresh(); changed(); }, undefined, () => { valid = false; changed(); });
      showAttributes(); showNodes();
      const more = headerFields(field('ID', id),field(t('Data size (bytes)','データ長（バイト）'),size),field(t('Access type','アクセス種別'),access));
      more.oninput = changed;
      columns.append(panelGroup(t('Overview','概要'), more, nodes, commentField(comment, text => { comment = text; changed(); })),
        panelGroup(t('Value labels','値ラベル'), labels), panelGroup(t('Node relation attributes','ノード関係属性'), attrs));
      host.append(columns);
    } };
}

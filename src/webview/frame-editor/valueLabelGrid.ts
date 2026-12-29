import { frameTable, deleteRowButton } from './frameTable';
import { parseValueLabelRaw, supportsLabelRaw } from '../../core/manual/manualDefinition';
import type { DbcValueTable } from '../../core/dbc/database';
import type { Labels, LabelEdit, LabelTarget } from '../../extension/frame-editor/labelProtocol';
import { field } from '../shared/definitionField';
import { rawBetween } from '../../core/manual/tablePaste';
import { growingCell } from '../shared/growingText';
import { t } from '../shared/i18n';

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}
export function button(text: string, action: () => void): HTMLButtonElement {
  const item = el('button', text); item.onclick = action; return item;
}
export function sourceSelect(app: HTMLElement, caption: string): HTMLSelectElement {
  const select = el('select');
  app.append(field(caption, select)); return select;
}

export function grid(app: HTMLElement, values: Labels, onValid?: (next: Labels) => void, signal?: LabelTarget, onInvalid?: () => void, emptyInput = false): void {
  const headings = ['RAW', 'LABEL'];
  if (onValid) headings.push('');
  const { viewport, body, status, appendRow, addButton } = frameTable(headings, [0], onValid ? {
    addLabel: t('+ Add value label', '＋ 値ラベルを追加'), append: col => focus(add(), col),
    // A pasted RAW must be an integer this Signal can carry and no other row has; it is refused (and counted) otherwise.
    set: (_control, text, row, column) => {
      if (column !== 0) return undefined;
      const raw = parseValueLabelRaw(text.trim());
      if (raw === undefined || (signal && !supportsLabelRaw(signal, raw))) return false;
      return Array.from(body.rows).some(other => other !== row && parseValueLabelRaw(content(other, 0).value.trim()) === raw) ? false : undefined;
    },
    restore: commit,
    // A label inserted between rows takes a free RAW between theirs, so it stays where it was put; a duplicate copies the label.
    rows: row => {
      const at = (index: number) => body.rows[index] ? parseValueLabelRaw(content(body.rows[index], 0).value.trim()) : undefined;
      const between = (below: boolean) => {
        const index = row.sectionRowIndex, raw = at(index);
        if (raw === undefined) return undefined;
        const used = new Set(Array.from(body.rows, other => parseValueLabelRaw(content(other, 0).value.trim())).filter((value): value is bigint => value !== undefined));
        return rawBetween(below ? raw : at(index - 1), below ? at(index + 1) : raw, used, value => !signal || supportsLabelRaw(signal, value));
      };
      const insert = (below: boolean, label = '') => {
        const raw = between(below);
        return raw === undefined ? undefined : { run: () => {
          const added = addRow(String(raw), label); body.insertBefore(added, below ? row.nextSibling : row);
          renumber(); commit(); focus(added, 0);
        } };
      };
      return { insertAbove: insert(false), insertBelow: insert(true), duplicate: insert(true, content(row, 1).value) };
    },
  } : 'readonly', 1);
  app.append(viewport);
  function content(row: HTMLTableRowElement, col: number): HTMLInputElement | HTMLTextAreaElement { return row.cells[col].querySelector<HTMLInputElement | HTMLTextAreaElement>('input,textarea')!; }
  function commit(): void {
    if (!onValid) return;
    const result: Record<string, string> = {}; const seen = new Set<bigint>();
    let error = '';
    body.querySelectorAll('[aria-invalid]').forEach(input => input.removeAttribute('aria-invalid'));
    for (const row of Array.from(body.rows)) {
      if (emptyInput && !content(row,0).value && !content(row,1).value) continue;
      const key = content(row, 0).value.trim(), value = parseValueLabelRaw(key);
      if (value === undefined) { error = t('Enter a decimal or hexadecimal RAW integer.', 'RAW値は10進または16進の整数で入力してください。'); content(row, 0).setAttribute('aria-invalid', 'true'); break; }
      if (seen.has(value)) { error = t('RAW values must be unique.', 'RAW値が重複しています。'); content(row, 0).setAttribute('aria-invalid', 'true'); break; }
      if (signal && !supportsLabelRaw(signal, value)) { error = t('This RAW value cannot be used for this Signal.', 'このシグナルでは指定できないRAW値です。'); content(row, 0).setAttribute('aria-invalid', 'true'); break; }
      seen.add(value); result[key] = content(row, 1).value;
    }
    status.textContent = error;
    if (error) onInvalid?.(); else onValid(result);
  }
  function renumber(): void {
    Array.from(body.rows).forEach((other, i) => {
      content(other, 0).setAttribute('aria-label', 'RAW ' + (i + 1));
      content(other, 1).setAttribute('aria-label', t('Label', 'ラベル') + ' ' + (i + 1));
    });
  }
  function addRow(raw: string, label: string): HTMLTableRowElement {
    if (!onValid) return appendRow(raw, label);
    const inputs = [raw, label].map((value, col) => {
      const input = col ? el('textarea') : el('input');
      input.value = value;
      input.setAttribute('aria-label', (col ? t('Label', 'ラベル') : 'RAW') + ' ' + (body.rows.length + 1));
      input.oninput = commit;
      return input instanceof HTMLTextAreaElement ? growingCell(input) : input;
    });
    const del = deleteRowButton(t('Delete value label', '値ラベルを削除'), () => {
        const position = row.sectionRowIndex; row.remove();
        renumber(); commit(); (body.rows[position] ?? body.rows[position - 1])?.querySelector('input')?.focus();
        if (!body.rows.length) addButton?.focus();
    });
    const row = appendRow(...inputs, del);
    return row;
  }
  for (const [raw, label] of Object.entries(values)) addRow(raw, label);
  if (!onValid) return;
  if (emptyInput && !body.rows.length) addRow('', '');
  function add(): HTMLTableRowElement {
    const keys = new Set(Array.from(body.rows, row => parseValueLabelRaw(content(row, 0).value)));
    let raw = 0n; while (keys.has(raw)) raw++;
    if (signal?.signedness === 'signed' && supportsLabelRaw(signal, -1n) && !supportsLabelRaw(signal, raw)) {
      raw = -1n; while (keys.has(raw)) raw--;
    }
    const row = addRow(String(raw), ''); commit(); return row;
  }
  function focus(row: HTMLTableRowElement, col: number): void { const input = content(row, col); input.focus(); input.select(); }
}

export function renderSignalLabels(app: HTMLElement, signal: LabelTarget, tables: readonly DbcValueTable[], edit: (change: LabelEdit) => void, onInvalid?: () => void): void {
  const select = sourceSelect(app, t('Value table', '値テーブル'));
  select.add(new Option(t('Do not use (own labels)', '使わない（個別に設定）'), ''));
  const choices = tables.map(table => {
    const option = new Option(table.name, table.name);
    select.add(option);
    return { table, option };
  });
  function refreshChoices(): void {
    for (const { table, option } of choices) {
      option.disabled = Object.keys(table.values).some(key => { const raw = parseValueLabelRaw(key); return raw === undefined || !supportsLabelRaw(signal, raw); });
    }
  }
  refreshChoices();
  select.addEventListener('focus', refreshChoices);
  const ref = signal.labelSource;
  if (ref && !tables.some(item => item.name === ref.table)) select.add(new Option(t(ref.table + ' (missing)', ref.table + '（未定義）'), ref.table));
  select.value = ref?.table ?? '';
  let localValues = ref ? ref.individual : signal.valueLabels;
  select.onchange = () => {
    const name = select.value;
    edit(name ? { source: 'table', name } : { source: 'individual', values: localValues ?? {} });
  };
  if (ref) grid(app, tables.find(item => item.name === ref.table)?.values ?? {});
  else grid(app, localValues ?? {}, values => {
    localValues = values;
    edit({ source: 'individual', values });
  }, signal, onInvalid);
}

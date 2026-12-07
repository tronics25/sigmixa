import { frameTable, deleteRowButton } from './frameTable';
import { parseValueLabelRaw, supportsLabelRaw } from '../../core/manual/manualDefinition';
import type { DbcValueTable } from '../../core/dbc/database';
import type { Labels, LabelEdit, LabelTarget } from '../../extension/frame-editor/labelProtocol';
import { field } from '../shared/definitionField';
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

/** newLabel: a row added gets the RAW after the largest one and this label (a value table's rows), not the first free RAW and no label. */
export function grid(app: HTMLElement, values: Labels, onValid?: (next: Labels) => void, signal?: LabelTarget, onInvalid?: () => void, emptyInput = false, newLabel?: string): void {
  const headings = ['RAW', 'LABEL'];
  if (onValid) headings.push('');
  const { viewport, body, status, appendRow, addButton } = frameTable(headings, [0], onValid ? {
    addLabel: t('+ Add value label', '＋ 値ラベルを追加'), append: col => focus(add(), col), paste,
    restore: commit,
  } : 'readonly', 1);
  app.append(viewport);
  function content(row: HTMLTableRowElement, col: number): HTMLInputElement | HTMLTextAreaElement { return row.cells[col].firstElementChild as HTMLInputElement | HTMLTextAreaElement; }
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
  function addRow(raw: string, label: string): HTMLTableRowElement {
    if (!onValid) return appendRow(raw, label);
    const inputs = [raw, label].map((value, col) => {
      const input = col ? el('textarea') : el('input');
      if (input instanceof HTMLTextAreaElement) input.rows = 1;
      input.value = value;
      input.setAttribute('aria-label', (col ? t('Label', 'ラベル') : 'RAW') + ' ' + (body.rows.length + 1));
      input.oninput = commit;
      return input;
    });
    const del = deleteRowButton(t('Delete value label', '値ラベルを削除'), () => {
        const position = row.sectionRowIndex; row.remove();
        Array.from(body.rows).forEach((other, i) => {
          content(other, 0).setAttribute('aria-label', 'RAW ' + (i + 1));
          content(other, 1).setAttribute('aria-label', t('Label', 'ラベル') + ' ' + (i + 1));
        });
        commit(); (body.rows[position] ?? body.rows[position - 1])?.querySelector('input')?.focus();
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
    if (newLabel !== undefined) {
      const known = [...keys].filter((key): key is bigint => key !== undefined);
      raw = known.length ? known.reduce((a, b) => a > b ? a : b) + 1n : 0n;
    }
    const row = addRow(String(raw), newLabel ?? ''); commit(); return row;
  }
  function focus(row: HTMLTableRowElement, col: number): void { const input = content(row, col); input.focus(); input.select(); }
  function paste(start: number, col: number, rows: readonly (readonly string[])[]): void {
    rows.forEach((cells, index) => {
      const row = body.rows[start + index] ?? addRow('', '');
      cells.slice(0, 2 - col).forEach((value, offset) => { content(row, col + offset).value = value; });
    });
    commit();
  }
}

export function renderSignalLabels(app: HTMLElement, signal: LabelTarget, tables: readonly DbcValueTable[], edit: (change: LabelEdit) => void, onInvalid?: () => void): void {
  const select = sourceSelect(app, t('Source', '参照元'));
  select.add(new Option(t('Individual settings', '個別設定'), ''));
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

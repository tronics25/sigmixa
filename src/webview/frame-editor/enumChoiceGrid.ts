import { frameTable, deleteRowButton, focusTableInput } from './frameTable';
import { t } from '../shared/i18n';
import { el } from './valueLabelGrid';

/** An ENUM's DBC index is its position, including when labels repeat. */
export function enumChoiceGrid(values: readonly string[], changed: (values: string[], removed?: number) => void): HTMLElement {
  const sheet = frameTable(['INDEX', 'LABEL', ''], [0], {
    addLabel: t('+ Add choice', '＋ 選択肢を追加'), append: addChoice, paste,
    restore: () => commit(),
  }, { remaining: 1 });
  const labelAt = (row: HTMLTableRowElement) => row.cells[1].querySelector('textarea')!;
  function commit(removed?: number): void {
    sheet.status.textContent = '';
    changed(Array.from(sheet.body.rows, row => labelAt(row).value), removed);
  }
  function numberRow(row: HTMLTableRowElement): void {
    row.cells[0].textContent = String(row.sectionRowIndex);
    labelAt(row).setAttribute('aria-label', t('Label', 'ラベル') + ' ' + row.sectionRowIndex);
  }
  function append(text: string): HTMLTextAreaElement {
    const label = el('textarea'); label.rows = 1; label.value = text; label.oninput = () => commit();
    const remove = deleteRowButton(t('Delete choice', '選択肢を削除'), () => {
      const index = row.sectionRowIndex; row.remove();
      Array.from(sheet.body.rows).slice(index).forEach(numberRow);
      commit(index);
      const next = sheet.body.rows[index] ?? sheet.body.rows[index - 1];
      if (next) labelAt(next).focus(); else sheet.addButton?.focus();
    });
    const row = sheet.appendRow('', label, remove); numberRow(row);
    return label;
  }
  values.forEach(append);
  function addChoice(): void { const input = append(''); commit(); focusTableInput(input); }
  function paste(start: number, _column: number, rows: readonly (readonly string[])[]): void {
    if (rows.some((cells, i) => cells.length !== 1 && !(cells.length === 2 && cells[0] === String(start + i)))) {
      sheet.status.textContent = t('Paste labels or matching INDEX and LABEL columns.', 'ラベル列、または行番号が一致する INDEX と LABEL を貼り付けてください。'); return;
    }
    rows.forEach((cells, i) => {
      const row = sheet.body.rows[start + i];
      const label = row ? labelAt(row) : append('');
      label.value = cells[cells.length - 1];
    });
    commit();
  }
  return sheet.viewport;
}

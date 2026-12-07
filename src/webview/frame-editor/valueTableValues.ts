import { formatValueLabel, formatValueLabels, nextValueLabelPrefix, parseValueLabelText } from '../../core/manual/valueLabelText';
import { parseValueLabelRaw } from '../../core/manual/manualDefinition';
import { isTableComposition, readDefinitionTablePaste } from './definitionTableInteraction';
import type { Labels } from '../../extension/frame-editor/labelProtocol';
import { t } from '../shared/i18n';
import { button, el } from './valueLabelGrid';

export function valueTableValues(initial: Labels, changed: () => void) {
  const host = el('div');
  const preview = button('', edit);
  preview.className = 'value-preview'; preview.setAttribute('aria-label', t('Edit values','値ラベルを編集'));
  const input = el('textarea');
  preview.dataset.cellPreview = '';
  input.className = 'value-text'; input.rows = 1; input.spellcheck = false;
  input.setAttribute('aria-label',t('Values','値ラベル')); input.placeholder = '0:OFF, 1:ON';
  const status = el('div'); status.setAttribute('role','status');
  host.append(preview, input, status); input.hidden = true;
  let values = initial, original = '', query = '', valid = true;
  const pairs = () => Object.entries(values);
  preview.value = formatValueLabels(initial);
  preview.onmouseenter = () => { preview.title = formatValueLabels(values); };
  function match(raw: string, label: string, term: string, number: bigint | undefined) {
    return label.toLowerCase().includes(term) || (number !== undefined && parseValueLabelRaw(raw) === number);
  }
  function display(term: string): boolean {
    query = term;
    const items = pairs(), number = term ? parseValueLabelRaw(term) : undefined;
    const first = term ? items.findIndex(([raw,label]) => match(raw,label,term,number)) : -1;
    const start = first > 2 ? first : 0;
    const fragment = document.createDocumentFragment();
    if (start) fragment.append('… ');
    for (const [raw,label] of items.slice(start,start+60)) {
      const pair = el('span'); pair.className = 'value-pair';
      const key = el('small',raw);
      if (number !== undefined && number === parseValueLabelRaw(raw)) key.replaceChildren(el('mark',raw));
      pair.append(key, ' ');
      const at = term ? label.toLowerCase().indexOf(term) : -1;
      if (at < 0) pair.append(label);
      else pair.append(label.slice(0,at),el('mark',label.slice(at,at+term.length)),label.slice(at+term.length));
      fragment.append(pair);
    }
    if (start+60 < items.length) fragment.append('…');
    if (!items.length) fragment.append(el('small',input.placeholder));
    preview.replaceChildren(fragment);
    return first >= 0;
  }
  function grow() { input.style.height = 'auto'; input.style.height = input.scrollHeight + 2 + 'px'; }
  function check() {
    const result = parseValueLabelText(input.value);
    valid = !('error' in result);
    input.setAttribute('aria-invalid',String(!valid));
    if ('error' in result) {
      const reason = {
        pair:t('Use RAW:label.', 'RAW:ラベル の形式で入力してください。'),
        raw:t('Enter a decimal or hexadecimal RAW integer.', 'RAWには10進か16進の整数を入力してください。'),
        duplicate:t('Duplicate RAW value.', 'RAW値が重複しています。'),
        quote:t('Check the quotes around the label.', 'ラベルを囲む引用符を確認してください。'),
      };
      status.textContent = t('Item '+result.item+' — ',result.item+'件目 — ') + reason[result.error];
    } else { status.textContent = ''; values = result.values; preview.value = formatValueLabels(values); }
  }
  function edit() {
    if (input.hidden) {
      original = formatValueLabels(values); input.value = original;
      input.hidden = false; preview.hidden = true;
    }
    input.focus(); grow();
  }
  // Focus alone (selecting the row, moving through the table) keeps the chips; a click, Enter or F2 opens the text.
  function finish(cancel: boolean, focus: boolean) {
    if (input.hidden || (!cancel && !valid)) return;
    if (cancel && input.value !== original) { input.value = original; check(); changed(); }
    input.hidden = true; preview.hidden = false; display(query);
    if (focus) preview.focus();
  }
  input.oninput = event => {
    const typed = event as InputEvent;
    if (typed.isComposing) { grow(); return; }
    if (typed.inputType === 'insertText' && typed.data === ',' &&
        input.selectionStart === input.value.length && input.value.endsWith(',')) {
      const prefix = nextValueLabelPrefix(input.value.slice(0,-1));
      if (prefix) {
        const empty = !input.value.slice(0,-1).trim();
        input.setRangeText(empty ? prefix : ' '+prefix,empty ? 0 : input.selectionStart,input.selectionEnd,'end');
      }
    }
    check(); grow(); changed();
  };
  input.addEventListener('compositionend', () => { check(); grow(); changed(); });
  input.onkeydown = event => {
    if (isTableComposition(event)) return;
    if (event.key === 'Escape') {
      event.preventDefault(); finish(true,true);
    } else if (event.key === 'Enter' && !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey) {
      // Enter shows the chips again; an invalid list stays open until it is fixed. Shift+Enter starts a new line.
      event.preventDefault(); finish(false,true);
    }
  };
  input.onblur = () => finish(false,false);
  input.onpaste = event => {
    event.stopPropagation();
    const text = event.clipboardData?.getData('text/plain') ?? '';
    if (!text.includes('\t') && text.length <= 1048576) return;
    event.preventDefault();
    const rows = readDefinitionTablePaste(text);
    if (!rows || rows.some(row => row.length !== 2)) {
      status.textContent = t('Paste two columns, up to 4096 rows and 1 MiB.', '2列・4096行・1 MiB以内の表を貼り付けてください。'); return;
    }
    const pre = input.value.slice(0,input.selectionStart), post = input.value.slice(input.selectionEnd);
    const left = pre.trim() && !/[,\n]\s*$/.test(pre) ? ', ' : '';
    const right = post.trim() && !/^\s*[,\n]/.test(post) ? ', ' : '';
    input.setRangeText(left+rows.map(([raw,label])=>formatValueLabel(raw,label)).join(', ')+right,input.selectionStart,input.selectionEnd,'end');
    check(); grow(); changed();
  };
  preview.onkeydown = event => { if (!isTableComposition(event) && event.key === 'F2') { event.preventDefault(); edit(); } };
  display('');
  function replace(next: Labels): void {
    values = next; original = formatValueLabels(next); preview.value = original;
    input.value = original; valid = true; input.removeAttribute('aria-invalid'); status.textContent = '';
    display(query);
  }
  return {host, preview, input, display, edit, replace, values:()=>values, valid:()=>valid};
}

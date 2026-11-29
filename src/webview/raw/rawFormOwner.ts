import type { ConditionForm, ConditionFormOwner } from '../shared/conditionForm';
import { iconButton } from '../shared/iconButton';
import { t } from '../shared/i18n';
import { boxTimeLabel, boxTimeText } from '../shared/timeDisplay';
import { timeLiteralKind } from '../../core/time/timeLiteral';
import { rawTimeBoundText } from './rawTimeBounds';
import { plainKeyword, rawBoxParts, rawFormPart } from './rawFormParts';

/** The RAW Log's rows of a condition form (direction, frames, channel, time; keyword below the Signal rows) and what they do. */
export interface RawFormControls {
  readonly owner: ConditionFormOwner;
  readonly channel: HTMLSelectElement;
  /** The form the rows are in: they write its box's text. */
  bind(form: ConditionForm): void;
  /** The log's channels, to choose from. */
  setChannels(channels: readonly number[]): void;
  /** The time fields' titles (the format times are shown in). */
  syncTimeTitles(): void;
  /** The time range keeps no row. */
  setRangeInvalid(invalid: boolean): void;
  /** The keyword is a regular expression; `toggleRegex` switches it (not while the text is edited in the box). */
  readonly regex: boolean;
  readonly regexDisabled: boolean;
  toggleRegex(): void;
}

/**
 * The RAW Log's own rows of a condition form, made for one box: the filter's (`prefix` ''; its element IDs as they always
 * were) or the find bar's. Each part of the box's text a row stands for is claimed by it; edits in a row write the text again.
 */
export function createRawFormControls(prefix: string): RawFormControls {
  const id = (name: string) => `${prefix}${name}`;
  const holder = document.createElement('div');
  holder.innerHTML = `
    <span class="condition-form-label">${t('Direction', '方向')}</span><div class="condition-form-line"><div id="${id('direction-chips')}" class="content-mode" role="group" aria-label="${t('Filter by direction', '送受信方向で絞り込み')}"><button type="button" data-direction="">${t('All', 'すべて')}</button><button type="button" data-direction="Tx">Tx</button><button type="button" data-direction="Rx">Rx</button></div><select id="${id('direction')}" hidden aria-hidden="true"><option value=""></option><option value="Rx">Rx</option><option value="Tx">Tx</option></select></div>
    <span class="condition-form-label">${t('Frames', 'フレーム')}</span><div class="condition-form-line"><select id="${id('decoded')}" aria-label="${t('Filter by decoded result', 'デコード結果で絞り込み')}"><option value="">${t('All frames', 'すべてのフレーム')}</option><option value="true">${t('With decoded results', 'デコード結果あり')}</option><option value="false">${t('Without decoded results', 'デコード結果なし')}</option><option value="e2e">${t('E2E errors', 'E2Eエラー')}</option><option value="bus">${t('Bus events', 'バスイベント')}</option></select></div>
    <span class="condition-form-label">${t('Channel', 'チャネル')}</span><div class="condition-form-line"><select id="${id('channel')}" aria-label="${t('Filter by channel', 'チャンネルで絞り込み')}"><option value="">${t('All channels', 'すべてのCH')}</option></select></div>
    <span class="condition-form-label">${t('Time', '時刻')}</span><div class="condition-form-line"><input id="${id('time-start')}" type="text" inputmode="decimal" spellcheck="false" size="14" placeholder="${t('From', '開始')}" aria-label="${t('Filter start time', '開始時刻で絞り込み')}">〜<input id="${id('time-end')}" type="text" inputmode="decimal" spellcheck="false" size="14" placeholder="${t('To', '終了')}" aria-label="${t('Filter end time', '終了時刻で絞り込み')}"></div>
    <span class="condition-form-label">${t('Keyword', 'キーワード')}</span><div class="condition-form-line"><input id="${id('keyword')}" class="raw-keyword" type="text" placeholder="${t('Name or content', '名前・内容')}" aria-label="${t('Keyword in Frame name, Signal, CAN ID, or data', 'フレーム名・シグナル名・CAN ID・データのキーワード')}"><button id="${id('search-regex')}" type="button" title="${t('Use Regular Expression', '正規表現を使用')}" aria-label="${t('Use Regular Expression', '正規表現を使用')}" aria-pressed="false">.*</button></div>`;
  const cells = Array.from(holder.children) as HTMLElement[];
  const find = <T extends HTMLElement>(name: string) => holder.querySelector<T>(`#${id(name)}`)!;
  const directionSelect = find<HTMLSelectElement>('direction'); const decoded = find<HTMLSelectElement>('decoded'); const channel = find<HTMLSelectElement>('channel');
  const timeStart = find<HTMLInputElement>('time-start'); const timeEnd = find<HTMLInputElement>('time-end'); const keywordInput = find<HTMLInputElement>('keyword');
  const regexButton = find<HTMLButtonElement>('search-regex'); const chips = Array.from(holder.querySelectorAll<HTMLButtonElement>('[data-direction]'));
  iconButton(regexButton, 'regex', t('Use Regular Expression', '正規表現を使用'));
  let regexEnabled = false;
  let form: ConditionForm | undefined;
  /** Edited in the box: its parts, as the form's fields read them (undefined: the form shows the text). */
  let lockedFields: ReadonlySet<string> | undefined;
  const setDirection = (direction: string) => {
    directionSelect.value = direction;
    for (const button of chips) { const active = button.dataset.direction === direction; button.classList.toggle('active', active); button.setAttribute('aria-pressed', String(active)); }
  };
  const setRegex = (enabled: boolean) => { regexEnabled = enabled; regexButton.classList.toggle('active', enabled); regexButton.setAttribute('aria-pressed', String(enabled)); };
  /**
   * The time a time field puts in the box: as it was written there while the field still shows it, else as typed, in any
   * way of writing a time (so the box reads it as the field's format means it). Empty when it is no time yet.
   */
  const timeFieldLiteral = (input: HTMLInputElement) => {
    const typed = input.value.trim();
    if (input.dataset.literal !== undefined && typed === input.dataset.shown) return input.dataset.literal;
    return typed && timeLiteralKind(typed) ? typed : '';
  };
  const owner: ConditionFormOwner = {
    before: cells.slice(0, 8), after: cells.slice(8, 10),
    claim(text, only, apply) {
      const part = rawFormPart(text, only); if (!part) return false;
      // When the expression is edited in the box, only claim the parts the filter splits out.
      if (lockedFields && !lockedFields.has(text)) return false;
      if (!apply) return true;
      switch (part.field) {
        case 'dir': setDirection(part.value); break;
        case 'ch': if (!Array.from(channel.options).some((option) => option.value === part.value)) channel.add(new Option(`CH ${part.value}`, part.value)); channel.value = part.value; break;
        case 'from': case 'to': {
          // Shown in the format times are shown in; the box keeps the time as written until the field is edited.
          const input = part.field === 'from' ? timeStart : timeEnd;
          input.value = boxTimeText(part.bound.value); input.dataset.literal = part.bound.value; input.dataset.shown = input.value;
          break;
        }
        case 'decoded': decoded.value = part.value; break;
        case 'keyword': keywordInput.value = part.value; setRegex(part.regex); break;
      }
      return true;
    },
    fits(parts) {
      const box = rawBoxParts(parts.join(' and '));
      lockedFields = box.locked ? new Set(box.parts.filter((part) => part.field).map((part) => part.text)) : undefined;
      return !box.locked;
    },
    reset() {
      // Every field from scratch, also what an earlier text left (C189): the text read next is all there is.
      lockedFields = undefined; setDirection(''); keywordInput.value = ''; setRegex(false);
      for (const control of [decoded, channel, timeStart, timeEnd]) control.value = '';
      for (const input of [timeStart, timeEnd]) { delete input.dataset.literal; delete input.dataset.shown; }
    },
    leading() {
      const parts: string[] = [];
      if (directionSelect.value) parts.push(`dir == ${directionSelect.value}`);
      if (channel.value.trim()) parts.push(`ch == ${channel.value.trim()}`);
      const start = timeFieldLiteral(timeStart); if (start) parts.push(rawTimeBoundText({ side: 'from', value: start, exclusive: false }));
      const end = timeFieldLiteral(timeEnd); if (end) parts.push(rawTimeBoundText({ side: 'to', value: end, exclusive: false }));
      if (decoded.value) parts.push(({ true: 'decoded', false: 'not decoded', e2e: 'e2e errors', bus: 'bus events' } as Record<string, string>)[decoded.value] ?? 'decoded');
      return parts;
    },
    trailing(onlyPart) {
      const keyword = keywordInput.value.trim(); if (!keyword) return [];
      if (regexEnabled) return [`/${keyword}/`];
      return [onlyPart && plainKeyword(keyword) ? keyword : `"${keyword.replace(/["\\]/g, '\\$&')}"`];
    },
    setDisabled(disabled) { for (const cell of cells) cell.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>('input,select,button').forEach((control) => { control.disabled = disabled; }); },
  };
  const write = () => form?.write(false);
  for (const button of chips) button.addEventListener('click', () => { setDirection(button.dataset.direction ?? ''); write(); });
  regexButton.addEventListener('click', () => { setRegex(!regexEnabled); write(); });
  keywordInput.addEventListener('input', write);
  for (const select of [decoded, channel]) select.addEventListener('change', write);
  for (const input of [timeStart, timeEnd]) input.addEventListener('input', write);
  setDirection('');
  return {
    owner, channel,
    bind(next) { form = next; },
    setChannels(channels) {
      const current = Array.from(channel.options).slice(1).map((option) => Number(option.value));
      if (current.length === channels.length && current.every((value, index) => value === channels[index])) return;
      const selected = channel.value;
      channel.replaceChildren(new Option(t('All channels', 'すべてのCH'), ''));
      for (const value of channels) channel.add(new Option(`CH ${value}`, String(value)));
      if (Array.from(channel.options).some((option) => option.value === selected)) channel.value = selected;
    },
    syncTimeTitles() { for (const input of [timeStart, timeEnd]) input.title = boxTimeLabel(); },
    setRangeInvalid(invalid) { for (const input of [timeStart, timeEnd]) input.setAttribute('aria-invalid', String(invalid)); },
    get regex() { return regexEnabled; },
    get regexDisabled() { return regexButton.disabled; },
    toggleRegex() { if (regexButton.disabled) return; setRegex(!regexEnabled); write(); },
  };
}

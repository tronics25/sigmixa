import type { ManualFrameDefinition, ManualSignalGroup } from '../../core/manual/manualDefinition';
import { t } from '../shared/i18n';
import { field } from '../shared/definitionField';
import { button, el, sourceSelect } from './valueLabelGrid';

export function signalGroupFields(frame: ManualFrameDefinition, selected: string, update: (groups: readonly ManualSignalGroup[], selected: string) => void): HTMLElement {
  const groups = frame.signalGroups ?? [];
  const body = el('div');
  const choice = sourceSelect(body, t('Signal group', 'シグナルグループ'));
  for (const group of groups) choice.add(new Option(group.name));
  choice.add(new Option(t('+ New group', '＋ グループを追加'), ''));
  choice.value = groups.some(group => group.name === selected) ? selected : groups[0]?.name ?? '';
  const form = el('form');
  body.append(form);
  function edit(): void {
    form.replaceChildren();
    const group = groups.find(item => item.name === choice.value);
    const name = el('input'); name.value = group?.name ?? ''; name.required = true; name.pattern = '[A-Za-z_][A-Za-z0-9_]*';
    const count = el('input'); count.type = 'number'; count.required = true; count.min = '0'; count.max = String(0xffffffff); count.step = '1'; count.value = String(group?.repetitions ?? 1);
    const members = el('select'); members.multiple = true;
    const ids = new Set(group?.signalIds);
    for (const signal of frame.signals) members.add(new Option(signal.name, signal.id, false, ids.has(signal.id)));
    form.append(field(t('Group name', 'グループ名'), name), field(t('Repetitions', '反復回数'), count), field(t('Member Signals', '所属シグナル'), members));
    const actions = el('footer');
    const save = el('button', t('Save group', 'グループを保存')); save.type = 'submit'; actions.append(save);
    if (group) {
      const remove = button(t('Delete group', 'グループを削除'), () => update(groups.filter(item => item !== group), ''));
      remove.type = 'button'; actions.append(remove);
    }
    form.append(actions);
    name.oninput = () => name.setCustomValidity('');
    form.onsubmit = event => {
      event.preventDefault();
      if (groups.some(item => item !== group && item.name === name.value)) {
        name.setCustomValidity(t('This group name is already in use.', 'このグループ名は使用中です。')); name.reportValidity(); return;
      }
      const chosen = new Set(Array.from(members.selectedOptions, option => option.value));
      // Keep the imported member order when changing the name, count or membership.
      const signalIds = [...new Set([...(group?.signalIds ?? []).filter(id => chosen.has(id)), ...chosen])];
      const next = { name: name.value, repetitions: count.valueAsNumber, signalIds };
      update(group ? groups.map(item => item === group ? next : item) : [...groups, next], next.name);
    };
  }
  choice.onchange = edit; edit();
  return body;
}

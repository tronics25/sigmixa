import { renameSignalTable, unlinkSignalTable } from '../../core/dbc/valueTableReferences';
import type { ManualFrameDefinition, ManualSignalDefinition } from '../../core/manual/manualDefinition';
import { applyIndependentList, applyStandaloneEdit } from '../../core/dbc/standaloneEditing';
import type { SigMixaProject } from '../../core/project/schema';
import { sameDefault, applyAttributeDefinition, DEFINITION_PROBLEM_TEXT } from '../../core/dbc/attributeDefinitionEdit';
import { applyCommonMetadata, insertAt } from '../../core/dbc/commonMetadata';
import { parseValueLabelRaw, supportsLabelRaw } from '../../core/manual/manualDefinition';
import { applyNetworks } from '../../core/project/networkEdits';
import { newFrameConflicts } from '../../core/project/networkConflicts';
import { projectNetworks } from '../../core/project/networks';
import { followNodeAddresses } from '../../core/project/nodeSources';
import { conflictText, networkErrorText } from './networkText';
import { t } from '../i18n';
import type { LabelMessage, CommonRowEdit } from './labelProtocol';

export function applyCommonRows(project: SigMixaProject, edits: readonly CommonRowEdit[], placeLabel: (id: string) => string = id => id): SigMixaProject {
  let next = project;
  for (const edit of edits) {
    if (edit.type === 'saveNetworks') {
      const result = applyNetworks(next, edit.before, edit.value);
      if ('error' in result) throw new Error(networkErrorText(result, placeLabel));
      next = result.project; continue;
    }
    if (edit.type !== 'saveDefinition') { next = applyCommonEdit(next, edit); continue; }
    // Earlier rows of this paste may already have updated this family's shared DBC default.
    const family = (p: SigMixaProject) => (p.database?.attributeDefinitions ?? []).filter(d => sameDefault(d, edit.value));
    if (JSON.stringify(family(project)) !== JSON.stringify(edit.before)) throw new Error(t('This definition has changed.', '定義が変更されました。'));
    const before = family(next);
    const previous = edit.before[0]?.default, current = before[0]?.default;
    if (previous !== current && edit.value.default !== previous && edit.value.default !== current)
      throw new Error(t('Rows of the same attribute must share one default.', '同名の属性には同じ既定値を指定してください。'));
    const value = previous !== current && edit.value.default === previous ? { ...edit.value, default: current } : edit.value;
    next = applyCommonEdit(next, { ...edit, value, before });
  }
  if (!edits.some(edit => edit.type === 'saveNode')) return next;
  // A Frame matched by PGN is taken from the sources its nodes have: two of one PGN must not get the same.
  next = followNodeAddresses(project, next);
  const [conflict] = newFrameConflicts(project, next);
  if (conflict) throw new Error(conflictText(conflict, placeLabel));
  return next;
}

type SaveEdit = Exclude<LabelMessage, {type: 'ready' | 'openWorkspace' | 'openSection' | 'openTableUse' | 'copyIndependent' | 'saveCommonRows' | 'stepHistory' | 'clipboard' | 'changeIdentity' | 'defineAttribute' | 'saveAttributeDefinition'}>;
export function applyCommonEdit(project: SigMixaProject, message: SaveEdit | Extract<CommonRowEdit,{type:'deleteTable'}>): SigMixaProject {
  if (message.type === 'deleteTable') {
    const tables = project.database?.valueTables ?? [];
    const current = tables.find(table => table.name === message.name);
    if (!current || JSON.stringify(current.values) !== JSON.stringify(message.before))
      throw new Error(t('The value table has changed. Reopen it before deleting.', '値テーブルが変更されました。開き直してから削除してください。'));
    const users = [...project.frames, ...(project.analysisGroups ?? []).flatMap(group => group.frames)]
      .flatMap(frame => frame.signals.filter(signal => signal.labelSource?.table === message.name).map(signal => frame.name + ' / ' + signal.name));
    for (const signal of project.database?.independentSignals ?? []) {
      if (signal.labelSource?.table === message.name) users.push(signal.name);
    }
    if (users.length && message.unlink) {
      const unlink = (signal: ManualSignalDefinition) => unlinkSignalTable(signal, message.name, current.values);
      const frame = (item: ManualFrameDefinition) => ({ ...item, signals: item.signals.map(unlink) });
      return { ...project, frames: project.frames.map(frame), analysisGroups: project.analysisGroups?.map(group => ({ ...group, frames: group.frames.map(frame) })),
        database: { ...project.database, independentSignals: project.database?.independentSignals?.map(unlink), valueTables: tables.filter(table => table !== current) } };
    }
    if (users.length) throw new Error(t(
      message.name + ' is used by ' + users.join(', ') + '. Change the source before deleting.',
      message.name + ' は ' + users.join('、') + ' が参照しています。参照元を変更してから削除してください。'));
    return { ...project, database: { ...project.database, valueTables: tables.filter(table => table !== current) } };
  }
  if (message.type !== 'saveTable') {
    const result = message.type === 'saveIndependentList' ? applyIndependentList(project.database ?? {}, message.before, message.values)
      : message.type === 'saveDefinition'
      ? applyAttributeDefinition(project.database ?? {}, [...project.frames, ...(project.analysisGroups ?? []).flatMap(group => group.frames)], message, projectNetworks(project))
      : message.type === 'saveEnvironment' || message.type === 'saveIndependent'
        ? applyStandaloneEdit(project.database ?? {}, message)
        : applyCommonMetadata(project.database, message);
    if ('error' in result) {
      const messages = {
        name: t('Enter a unique name.', '重複しない名前を入力してください。'),
        variable: t('Check the variable range, ID, data size and values.', '環境変数の範囲・ID・データ長・値を確認してください。'),
        signal: t('Check the Signal position, type, conversion, range and labels.', 'シグナルの位置・型・変換・範囲・値ラベルを確認してください。'),
        assigned: t('An assigned value does not fit this definition.', '設定済みの属性値がこの定義に一致しません。'),
        default: t('This default must fit all object types sharing this attribute name.', 'この既定値は同名の属性を持つ各対象の型・範囲に合わせてください。'),
        conflict: t('This definition has changed. Discard edits to reload it.', '定義が変更されました。変更を破棄して再読み込みしてください。'),
        nodeName: t('Enter an available node name.', '使用可能なノード名を入力してください。'),
        attribute: t('Check the attribute type and range.', '属性の型と範囲を確認してください。'),
      };
      if (result.error === 'definition' && 'problem' in result) { const [en, ja] = DEFINITION_PROBLEM_TEXT[result.problem]; throw new Error(t(en, ja)); }
      throw new Error(messages[result.error as Exclude<typeof result.error, 'definition'>]);
    }
    return { ...project, database: result.database };
  }
  const tables = project.database?.valueTables ?? [];
  const original = message.originalName ?? message.name;
  const previous = tables.find(table => table.name === original);
  if (original !== message.name && (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(message.name) || tables.some(table => table.name === message.name)))
    throw new Error(t('Enter a unique DBC table name.', '重複しないDBCテーブル名を入力してください。'));
  if (message.create ? previous || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(message.name) : !previous || JSON.stringify(previous.values) !== JSON.stringify(message.before)) {
    throw new Error(t('The table was changed or the name is unavailable.', '値テーブルが変更されたか、この名前は使用できません。'));
  }
  const keys = Object.keys(message.values).map(parseValueLabelRaw);
  if (keys.includes(undefined) || new Set(keys).size !== keys.length || Object.values(message.values).some(value => typeof value !== 'string')) {
    throw new Error(t('Enter a unique RAW integer for each label.', 'ラベルごとに異なるRAW整数を指定してください。'));
  }
  const frames = [...project.frames, ...(project.analysisGroups ?? []).flatMap(group => group.frames)];
  const invalidIndependent = project.database?.independentSignals?.find(signal => signal.labelSource?.table === original &&
    keys.some(raw => raw !== undefined && !supportsLabelRaw(signal, raw)));
  if (invalidIndependent) throw new Error(t(`A RAW value is outside the range of ${invalidIndependent.name}.`, `${invalidIndependent.name} で使用できないRAW値があります。`));
  for (const frame of frames) {
    const invalid = frame.signals.find(signal => signal.labelSource?.table === original && keys.some(raw => raw !== undefined && !supportsLabelRaw(signal, raw)));
    if (invalid) throw new Error(t(`A RAW value is outside the range of ${frame.name} / ${invalid.name}.`, `${frame.name} / ${invalid.name} で使用できないRAW値があります。`));
  }
  const next = { name: message.name, values: message.values };
  if (previous && original !== message.name) {
    const update = (signal: ManualSignalDefinition) => renameSignalTable(signal, original, message.name);
    const frame = (item: ManualFrameDefinition) => ({...item, signals:item.signals.map(update)});
    project = {...project, frames:project.frames.map(frame),
      analysisGroups:project.analysisGroups?.map(group => ({...group,frames:group.frames.map(frame)})),
      database:{...project.database, independentSignals:project.database?.independentSignals?.map(update)}};
  }
  return { ...project, database: { ...project.database, valueTables: previous ? tables.map(table => table === previous ? next : table) : insertAt(tables, next, message.at) } };
}

import { conflictFrameText, type FrameConflict } from '../../core/project/networkConflicts';
import type { NetworkEditError } from '../../core/project/networkEdits';
import { channelsText } from '../../core/project/networks';
import { t } from '../i18n';

/** Two Frames that cannot be told apart, and where. `placeLabel`: how a group is named. */
export function conflictText(conflict: FrameConflict, placeLabel: (id: string) => string): string {
  const [one, other] = conflict.networks; const where = conflict.place === undefined ? '' : `${placeLabel(conflict.place)}: `;
  const name = (index: 0 | 1) => { const text = conflictFrameText(conflict.frames[index]); if (one.id === other.id) return text;
    const network = conflict.networks[index]; const channels = network.channels?.length ? ` CH ${channelsText(network.channels)}` : ''; return `${text} (${network.name}${channels})`; };
  const what = conflict.kind === 'canId' ? 'CAN ID' : 'PGN';
  return where + t(`${what} used twice on the same channel: ${name(0)} and ${name(1)}.`, `同じ CH で ${what} が重複します: ${name(0)} と ${name(1)}`);
}

export function networkErrorText(error: NetworkEditError, placeLabel: (id: string) => string): string {
  switch (error.error) {
    case 'changed': return t('This definition has changed. Discard edits to reload it.', '定義が変更されました。変更を破棄して再読み込みしてください。');
    case 'last': return t('At least one network is needed.', 'ネットワークは 1 つ以上必要です。');
    case 'name': return t('Enter a network name.', 'ネットワーク名を入力してください。');
    case 'duplicateName': return t(`The network name “${error.network.name}” is already used.`, `ネットワーク名「${error.network.name}」はすでに使われています。`);
    case 'attribute': return `${error.network.name}: ${t('Check the attribute type and range.', '属性の型と範囲を確認してください。')}`;
    case 'used': return t(`The network “${error.network.name}” has Frames.`, `ネットワーク「${error.network.name}」にはフレームが入っています。`);
    case 'misfit': return error.misfit === 'pgn' ? t(`${error.network.name}: ${error.count} PGN Frame(s) do not fit this protocol.`, `${error.network.name}: PGN のフレーム ${error.count} 件がこのプロトコルに合いません。`)
      : t(`${error.network.name}: ${error.count} CAN FD Frame(s) do not fit this bus type.`, `${error.network.name}: CAN FD のフレーム ${error.count} 件がこのバス種別に合いません。`);
    case 'conflict': return conflictText(error.conflict, placeLabel);
  }
}

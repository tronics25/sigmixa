import { frameTable, definitionTableHeading } from './frameTable';
import type { CommonFrame, LabelPage } from '../../extension/frame-editor/labelProtocol';
import { t } from '../shared/i18n';
import { el } from './valueLabelGrid';

/** Opens a workspace Frame definition, at one of its Signals when given. */
export type OpenUse = (frameId: string, signalId?: string) => void;
type Cell = string | HTMLElement;
function table(headers: string[]) {
  const { viewport: wrap, appendRow } = frameTable(headers, [], 'readonly');
  return { wrap, add: (cells: Cell[]) => appendRow(...cells) };
}
function link(text: string, open: () => void): HTMLButtonElement {
  const button = el('button', text); button.type = 'button'; button.className = 'definition-link';
  button.onclick = open;
  return button;
}
type Usage = { sent: CommonFrame[]; received: [CommonFrame, CommonFrame['signals'][number]][]; variables: string[] };
export function nodeUsage(page: LabelPage) {
  const usages = new Map<string, Usage>();
  function get(name: string): Usage {
    let entry = usages.get(name);
    if (!entry) { entry = { sent: [], received: [], variables: [] }; usages.set(name, entry); }
    return entry;
  }
  for (const frame of page.frames) {
    for (const sender of frame.senders) get(sender).sent.push(frame);
    for (const signal of frame.signals) for (const node of signal.receivers) get(node).received.push([frame, signal]);
  }
  for (const v of page.environmentVariables) for (const node of v.accessNodes) get(node).variables.push(v.name);
  return get;
}
/** The node's sent Frames and received Signals; each opens its definition. */
export function nodeDetails(usage: Usage, open: OpenUse): HTMLElement {
  const sent = table(['CAN ID', 'FRAME']);
  const received = table(['FRAME', 'SIGNAL']);
  for (const f of usage.sent) sent.add([link(f.canId, () => open(f.id)), link(f.name, () => open(f.id))]);
  for (const [frame, signal] of usage.received) received.add([link(frame.name, () => open(frame.id)), link(signal.name, () => open(frame.id, signal.id))]);
  const group = (label: string, content: HTMLElement) => { const box = el('div'); box.append(definitionTableHeading(label), content); return box; };
  const result = el('div');
  result.append(group('TX FRAMES', sent.wrap), group('RX SIGNALS', received.wrap),
    el('p', t('Accessible variables', 'アクセス可能な環境変数') + '　' + (usage.variables.join(' · ') || '—')));
  return result;
}

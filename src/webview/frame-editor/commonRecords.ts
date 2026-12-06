import { frameTable, definitionTableHeading } from './frameTable';
import type { CommonFrame, LabelPage } from '../../extension/frame-editor/labelProtocol';
import { valueLabelFor } from '../../core/manual/manualDefinition';
import type { DbcEnvironmentVariable } from '../../core/dbc/database';
import { t } from '../shared/i18n';
import { el } from './valueLabelGrid';

type Cell = string | HTMLElement;
function table(headers: string[]) {
  const { viewport: wrap, appendRow } = frameTable(headers, [], 'readonly');
  return { wrap, add: (cells: Cell[]) => appendRow(...cells) };
}
export function rangePreview(v: DbcEnvironmentVariable): HTMLElement {
  const labels = Object.keys(v.valueLabels ?? {});
  if (labels.length) {
    const summary = el('span', labels.join(' · ')); summary.className = 'common-enum'; summary.title = summary.textContent ?? ''; return summary;
  }
  if (v.type === 2 || ![v.minimum, v.maximum, v.initialValue].every(Number.isFinite)) return el('span', '—');
  const scale = el('div'); scale.className = 'common-range';
  if (v.maximum > v.minimum && v.initialValue >= v.minimum && v.initialValue <= v.maximum) {
    const meter = el('meter'); meter.min = v.minimum; meter.max = v.maximum; meter.value = v.initialValue;
    meter.setAttribute('aria-label', t('Initial value within range', '範囲内の初期値'));
    const track = el('span'); track.className = 'common-track';
    track.style.setProperty('--position', String(100 * (v.initialValue - v.minimum) / (v.maximum - v.minimum)) + '%');
    track.append(meter); scale.append(track);
  }
  scale.append(el('span', String(v.minimum)), el('span', String(v.maximum))); return scale;
}
export function initialText(v: DbcEnvironmentVariable): string {
  if (!Number.isFinite(v.initialValue)) return '—';
  const label = valueLabelFor(v.valueLabels, v.initialValue);
  return label === undefined ? [v.initialValue, v.unit].filter(part => part !== '').join(' ') : label + ' (' + v.initialValue + ')';
}
type Usage = { sent: CommonFrame[]; received: [string,string][]; variables: string[] };
export function nodeUsage(page: LabelPage) {
  const usages = new Map<string, Usage>();
  function get(name: string): Usage {
    let entry = usages.get(name);
    if (!entry) { entry = { sent: [], received: [], variables: [] }; usages.set(name, entry); }
    return entry;
  }
  for (const frame of page.frames) {
    for (const sender of frame.senders) get(sender).sent.push(frame);
    for (const signal of frame.signals) for (const node of signal.receivers) get(node).received.push([frame.name, signal.name]);
  }
  for (const v of page.environmentVariables) for (const node of v.accessNodes) get(node).variables.push(v.name);
  return get;
}
export function nodeDetails(usage: Usage): HTMLElement {
  const columns = el('div'); columns.className = 'definition-columns';
  const sent = table(['CAN ID', 'FRAME']);
  const received = table(['FRAME', 'SIGNAL']);
  for (const f of usage.sent) sent.add([f.canId, f.name]);
  for (const row of usage.received) received.add(row);
  const group = (label: string, content: HTMLElement) => { const box = el('div'); box.append(definitionTableHeading(label), content); return box; };
  columns.append(group('TX FRAMES', sent.wrap), group('RX SIGNALS', received.wrap));
  const result = el('div'); result.append(columns, el('p', t('Accessible variables', 'アクセス可能な環境変数') + '　' + (usage.variables.join(' · ') || '—'))); return result;
}
export function networkDetails(page: LabelPage): HTMLElement {
  const formats = new Map<string,{count: number; senders: Set<string>}>();
  for (const frame of page.frames) {
    const group = formats.get(frame.format) ?? { count: 0, senders: new Set<string>() };
    group.count++; frame.senders.forEach(sender => group.senders.add(sender)); formats.set(frame.format, group);
  }
  const list = table(['FORMAT', 'FRAMES', 'SENDERS']);
  for (const [format, {count, senders}] of formats) list.add([format, String(count), [...senders].join(' · ') || '—']);
  const result = el('div'); result.append(definitionTableHeading('FRAME FORMATS'), list.wrap); return result;
}

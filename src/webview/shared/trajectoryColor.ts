import type { SignalDefinition } from '../../core/signal/signal';
import { trajectorySeriesColor, type TrajectoryPoint } from '../../core/trajectory/trajectory';
import { trajectoryColorMode, type TrajectoryColorMode, type TrajectoryColorSettings, type TrajectoryData } from '../../core/trajectory/trajectoryData';
import { t } from './i18n';
import type { ChartContext } from './svgCanvas';

const options: readonly [TrajectoryColorMode, string, string][] = [
  ['fixed', 'Fixed', '固定'], ['time', 'Time', '経過時間'], ['value', 'Value', '値'],
  ['state', 'State', '状態'], ['density', 'Density', '密度'], ['velocity', 'Velocity', '速度'],
];

/** The same settings rows and select controls in Visualize and Compare. */
export class TrajectoryColorControls {
  private readonly mode = document.createElement('select');
  private readonly signal = document.createElement('select');
  private readonly signalRow = this.row(t('Colorize Signal', '色分けシグナル'), this.signal);
  private definitions: readonly SignalDefinition[] = [];
  private settings?: TrajectoryColorSettings;

  constructor(host: HTMLElement, change: (settings: TrajectoryColorSettings) => void) {
    const name = t('Colorize Type', '色分けタイプ');
    const controls = document.createElement('div'); controls.className = 'trajectory-color-settings';
    this.mode.className = 'trajectory-color-mode'; this.signal.className = 'trajectory-color-signal';
    for (const [value, english, japanese] of options) this.mode.add(new Option(t(english, japanese), value));
    controls.append(this.row(name, this.mode), this.signalRow);
    host.appendChild(controls);
    const update = () => {
      const mode = trajectoryColorMode(this.mode.value);
      const signalId = this.signal.value || this.settings?.signalId;
      const settings = { mode, ...(signalId ? { signalId } : {}) };
      this.sync(settings);
      change(settings);
    };
    this.mode.addEventListener('change', update);
    this.signal.addEventListener('change', () => {
      this.settings = { mode: trajectoryColorMode(this.mode.value), signalId: this.signal.value || undefined };
      update();
    });
    this.sync(undefined);
  }

  private row(label: string, select: HTMLSelectElement): HTMLElement {
    const row = document.createElement('label'); row.className = 'axis-mode';
    row.append(label, select); select.setAttribute('aria-label', label);
    const wrap = document.createElement('div'); wrap.className = 'settings-row'; wrap.appendChild(row);
    return wrap;
  }

  setCatalog(definitions: readonly SignalDefinition[]): void {
    this.definitions = definitions;
    this.sync(this.settings);
  }

  sync(settings: TrajectoryColorSettings | undefined): void {
    this.settings = settings;
    const mode = trajectoryColorMode(settings?.mode);
    this.mode.value = mode;
    this.signalRow.hidden = mode !== 'value' && mode !== 'state';
    const chosen = settings?.signalId;
    this.signal.replaceChildren(new Option(t('Choose a Signal', 'シグナルを選択'), ''));
    const groups = new Map<string, HTMLOptGroupElement>();
    for (const definition of this.definitions) {
      const option = new Option(`${definition.name}${definition.unit ? ` (${definition.unit})` : ''}`, definition.id);
      if (!definition.group) { this.signal.add(option); continue; }
      let group = groups.get(definition.group);
      if (!group) { group = document.createElement('optgroup'); group.label = definition.group; groups.set(definition.group, group); this.signal.add(group); }
      group.appendChild(option);
    }
    if (chosen && !this.definitions.some(item => item.id === chosen)) this.signal.add(new Option(t('Unavailable Signal', '利用できないシグナル'), chosen));
    this.signal.value = chosen ?? '';
  }
}

export const missingTrajectoryColor = '#86939e';
const low = [49, 113, 196] as const;
const high = [235, 123, 45] as const;
const middle = [51, 183, 168] as const;
const zero = [205, 210, 215] as const;

function ramp(fraction: number, signed: boolean): string {
  const f = Math.max(0, Math.min(1, fraction));
  const center = signed ? zero : middle;
  const [from, to, ratio] = f < .5 ? [low, center, f * 2] : [center, high, f * 2 - 1];
  return `rgb(${from.map((value, index) => Math.round(value + (to[index] - value) * ratio)).join(',')})`;
}

type ColorTrack = Pick<TrajectoryData, 'points' | 'colorRange' | 'colorStates' | 'missingColor'>;
export interface TrajectoryColors {
  readonly title: string;
  readonly entries: readonly { readonly label: string; readonly color: string }[];
  color(point: TrajectoryPoint, origin: number): string;
  lineColor(before: TrajectoryPoint, after: TrajectoryPoint, origin: number): string;
  label(point: TrajectoryPoint, origin: number): string | undefined;
}

export function trajectoryColors(
  settings: TrajectoryColorSettings | undefined, tracks: readonly ColorTrack[], signal: SignalDefinition | undefined, velocityUnit?: string,
): TrajectoryColors | undefined {
  const mode = trajectoryColorMode(settings?.mode); if (mode === 'fixed') return undefined;
  const unit = mode === 'time' ? 's' : mode === 'density' ? t('points/cell', '点/セル') : mode === 'velocity' ? velocityUnit : signal?.unit;
  const title = mode === 'time' ? t('Elapsed time', '経過時間') : mode === 'density' ? t('Point density', '点密度') :
    mode === 'velocity' ? velocityUnit ? t('Speed', '移動速度') : t('Coordinate change per second', '座標空間の変化速度') :
    signal?.name ?? (mode === 'state' ? t('State', '状態') : t('Value', '値'));
  let min = Infinity; let max = -Infinity; let missing = false;
  const states = new Map<number, string>();
  for (const track of tracks) {
    if (mode === 'time' && track.points.length) {
      min = 0; max = Math.max(max, track.points.at(-1)!.timestamp - track.points[0].timestamp);
    }
    if (mode !== 'time' && track.colorRange) { min = Math.min(min, track.colorRange[0]); max = Math.max(max, track.colorRange[1]); }
    if (track.missingColor) missing = true;
    for (const state of track.colorStates ?? []) states.set(state.value, state.label ?? String(state.value));
    for (const point of track.points) {
      if (point.carried) continue;
      if (mode !== 'time' && (point.colorValue === undefined || !Number.isFinite(point.colorValue))) missing = true;
      if (mode === 'state' && point.colorValue !== undefined && Number.isFinite(point.colorValue)) states.set(point.colorValue, point.colorLabel ?? String(point.colorValue));
    }
  }
  const signed = mode === 'value' && min < 0 && max > 0;
  const number = (value: number) => Number(value.toPrecision(5)).toString() + (unit ? ` ${unit}` : '');
  const stateColor = (value: number) => {
    let hash = 0; for (const char of String(value)) hash = (Math.imul(31, hash) + char.charCodeAt(0)) | 0;
    return trajectorySeriesColor(hash >>> 0);
  };
  const color = (value: number) => mode === 'state' ? stateColor(value) : ramp(signed ? .5 + .5 * value / (value < 0 ? -min : max) : max > min ? (value - min) / (max - min) : .5, signed);
  const values = min === max ? [min] : signed ? [min, 0, max] : mode === 'time' ? [min, (min + max) / 2, max] : [min, max];
  const entries = mode === 'state'
    ? [...states].sort(([a], [b]) => a - b).slice(0, 5).map(([value, label]) => ({ label, color: stateColor(value) }))
    : Number.isFinite(min) && Number.isFinite(max) ? values.map(value => ({ label: number(value), color: color(value) })) : [];
  if (states.size > 5) entries.push({ label: `+${states.size - 5}`, color: '' });
  if (missing || !entries.length) entries.push({ label: t('No value', '値なし'), color: missingTrajectoryColor });
  const valueAt = (point: TrajectoryPoint, origin: number) => mode === 'time' ? point.timestamp - origin : point.colorValue;
  const paint = (point: TrajectoryPoint, origin: number) => {
    const value = valueAt(point, origin);
    return value === undefined || !Number.isFinite(value) ? missingTrajectoryColor : color(value);
  };
  return {
    title, entries,
    color: paint,
    lineColor(before, after, origin) {
      if ((mode === 'value' || mode === 'state') && (before.colorValue === undefined || after.colorValue === undefined)) return missingTrajectoryColor;
      return paint(after, origin);
    },
    label(point, origin) {
      const value = valueAt(point, origin);
      return value === undefined || !Number.isFinite(value) ? undefined : mode === 'state' ? point.colorLabel ?? String(value) : number(value);
    },
  };
}

export function paintTrajectoryColorLegend(context: ChartContext, colors: TrajectoryColors | undefined, width: number, top = 0): void {
  if (!colors) return;
  context.save(); context.font = '11px sans-serif'; context.textBaseline = 'middle'; context.textAlign = 'left';
  const ink = getComputedStyle(document.documentElement).getPropertyValue('--vscode-editor-foreground').trim() || '#eee';
  const background = getComputedStyle(document.documentElement).getPropertyValue('--vscode-editor-background').trim() || '#222';
  let x = 8;
  for (const { label, color } of [{ label: colors.title, color: '' }, ...colors.entries]) {
    const available = width - x - 8; if (available < 18) break;
    const w = Math.min(available, context.measureText(label).width + (color ? 18 : 7));
    context.fillStyle = background; context.fillRect(x, top + 5, w + 1, 18);
    if (color) { context.fillStyle = color; context.fillRect(x + 4, top + 10, 8, 8); }
    context.fillStyle = ink; context.fillText(label, x + (color ? 15 : 3), top + 14, w - (color ? 16 : 5));
    x += w;
  }
  context.restore();
}

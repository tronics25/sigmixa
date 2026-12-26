import { editableAxisSpan, type AxisRangeSetting, type ManualAxisRange, type ValueSpan } from '../../core/signal/axisRange';
import { enhanceChoiceSelect, syncChoiceSelect } from './choiceGroup';
import { t } from './i18n';
import { attachNumberStepper } from './numberStepper';

/** The Y axis setting of a time-series graph, the same in Visualize, comparisons and reports. */
export const axisRangeControlHtml = (fieldClass: string) => `<label class="${fieldClass}">${t('Y axis', 'Y軸')}<select class="axis-range-mode" aria-label="${t('Y-axis range', 'Y軸範囲')}"><option value="visible">${t('Visible values', '表示中の値')}</option><option value="global">${t('Whole log', 'ログ全体')}</option><option value="manual">${t('Manual', '手入力')}</option></select></label><label class="chart-option"><input class="axis-include-zero" type="checkbox">${t('Include 0', '0を含める')}</label><div class="axis-manual-ranges" hidden></div>`;

export interface AxisRangeHost {
  setting(): AxisRangeSetting;
  change(setting: AxisRangeSetting): void;
  /** Each axis as the graph shows it now. */
  shown(): readonly { readonly unit: string; readonly range: ValueSpan }[];
}
interface Row { readonly unit: string; readonly minimum: HTMLInputElement; readonly maximum: HTMLInputElement }

export class AxisRangeControl {
  private readonly mode: HTMLSelectElement;
  private readonly zero: HTMLInputElement;
  private readonly ranges: HTMLElement;
  private rows: Row[] = [];

  constructor(root: { querySelector<E extends Element>(selector: string): E | null }, private readonly host: AxisRangeHost) {
    this.mode = root.querySelector<HTMLSelectElement>('.axis-range-mode')!; this.zero = root.querySelector<HTMLInputElement>('.axis-include-zero')!; this.ranges = root.querySelector<HTMLElement>('.axis-manual-ranges')!;
    enhanceChoiceSelect(this.mode);
    this.mode.addEventListener('change', () => this.changeMode(this.mode.value as AxisRangeSetting['mode']));
    this.zero.addEventListener('change', () => host.change({ ...host.setting(), includeZero: this.zero.checked }));
  }

  /** Shows the setting; `units` are those of the graph's axes, or undefined while it has none to show. */
  sync(units?: readonly string[]): void {
    const setting = this.host.setting(); const manual = setting.mode === 'manual';
    if (this.mode.value !== setting.mode) this.mode.value = setting.mode;
    syncChoiceSelect(this.mode);
    this.zero.checked = setting.includeZero === true; this.zero.disabled = manual;
    if (units && units.join('\n') !== this.rows.map((row) => row.unit).join('\n')) { this.rows = []; this.ranges.replaceChildren(...units.map((unit) => this.row(unit))); }
    this.ranges.hidden = !manual || !this.rows.length;
    for (const row of this.rows) this.fill(row);
  }

  private changeMode(mode: AxisRangeSetting['mode']): void {
    const setting = this.host.setting(); const shown = this.host.shown();
    // The first time, the fields take over what is shown, so the picture stays as it is.
    const first = mode === 'manual' && !shown.some(({ unit }) => setting.units?.[unit]);
    const taken = first ? Object.fromEntries(shown.map(({ unit, range }) => [unit, editableAxisSpan(range)])) : {};
    for (const row of this.rows) for (const input of [row.minimum, row.maximum]) input.removeAttribute('aria-invalid');
    this.host.change({ ...setting, mode, ...(mode === 'manual' ? { units: { ...setting.units, ...taken } } : {}) });
  }

  private row(unit: string): HTMLElement {
    const element = document.createElement('div'); element.className = 'axis-manual-range'; const name = unit || t('(no unit)', '(単位なし)');
    element.setAttribute('role', 'group'); element.setAttribute('aria-label', name);
    const caption = document.createElement('span'); caption.className = 'axis-manual-unit'; caption.textContent = name; caption.title = name; element.append(caption);
    const field = (label: string) => {
      const wrap = document.createElement('label'); const input = document.createElement('input'); input.type = 'number'; input.step = 'any'; input.setAttribute('aria-label', `${label} (${name})`);
      wrap.append(label, input); attachNumberStepper(input); element.append(wrap); return input;
    };
    const row: Row = { unit, minimum: field(t('Min', '最小')), maximum: field(t('Max', '最大')) }; this.rows.push(row);
    for (const input of [row.minimum, row.maximum]) input.addEventListener('change', () => this.edited(row, input));
    return element;
  }

  /** Both ends together make a range. What does not is marked, and the last range that did stays. */
  private edited(row: Row, input: HTMLInputElement): void {
    const unreadable = [row.minimum, row.maximum].filter((item) => item.validity.badInput || (item.value !== '' && !Number.isFinite(item.valueAsNumber)));
    const minimum = row.minimum.value === '' ? undefined : row.minimum.valueAsNumber; const maximum = row.maximum.value === '' ? undefined : row.maximum.valueAsNumber;
    const wrong = unreadable.length ? unreadable : minimum !== undefined && maximum !== undefined && minimum >= maximum ? [input] : [];
    for (const item of [row.minimum, row.maximum]) if (wrong.includes(item)) item.setAttribute('aria-invalid', 'true'); else item.removeAttribute('aria-invalid');
    if (wrong.length) return;
    const range: ManualAxisRange = { ...(minimum === undefined ? {} : { minimum }), ...(maximum === undefined ? {} : { maximum }) };
    const setting = this.host.setting(); this.host.change({ ...setting, units: { ...setting.units, [row.unit]: range } });
  }

  /** Puts in the stored range, but not over what is being typed or marked as wrong. */
  private fill(row: Row): void {
    const inputs = [row.minimum, row.maximum]; if (inputs.some((input) => input === document.activeElement || input.hasAttribute('aria-invalid'))) return;
    const stored = this.host.setting().units?.[row.unit];
    for (const [input, value] of [[row.minimum, stored?.minimum], [row.maximum, stored?.maximum]] as const) { const text = value === undefined ? '' : String(value); if (input.value !== text) input.value = text; }
  }
}

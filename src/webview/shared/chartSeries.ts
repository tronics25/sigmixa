import type { ChartAxisRangeSetting, SignalSeriesDto } from '../../extension/editors/rawLogProtocol';
import { convertDisplayUnit } from '../../core/units/displayUnit';
import type { SignalSample } from '../../core/signal/signal';
import type { ChartContext } from './svgCanvas';

/** The radius of a receive point, in pixels: big enough to see at a glance. */
const RECEIVE_DOT_RADIUS = 3;
/**
 * The least plot width, in pixels, between a sample and the one before or after it on the line for its receive point to
 * be drawn. Closer than this on both sides, the dots (6 px wide, 8 px on an emphasized line) would run into each other
 * and into the line, so they are left out there until zoomed in. One wide side is enough: both ends of a wide stretch
 * without samples get their dots.
 */
const RECEIVE_POINT_SPACING = 10;
/** A stretch of line spanning less than this many pixels both across and up is not visible as a line. */
const VISIBLE_LINE_SPAN = 1;

/**
 * Draws a Signal's line on a canvas: `point` for each drawable sample, `end` where the line stops.
 * With `receivePoints` (every receive time is known: see hasEveryReceiveTime), a sample drawn between `left` and `right`
 * (the plot) also gets a dot at its receive time where it stands apart: at least RECEIVE_POINT_SPACING pixels across from
 * the sample before or the one after it on the line (across a gap too). So both ends of a wide stretch without samples
 * show their dots while the inside of a dense cluster does not, and zooming in brings the cluster's dots out. The first
 * and the last sample have one neighbour, which alone decides.
 * A stretch of line too short to see (a lone sample between gaps, or samples on the same spot) follows the same rule:
 * a receive point where it stands apart, otherwise a mark as wide as the line, so its value stays visible.
 */
export class SeriesPath {
  private count = 0; private firstX = 0; private firstY = 0; private short = true; private readonly marks: [number, number][] = []; private readonly receiveDots: [number, number][] = [];
  /** The last sample drawn, whose receive point waits for the next sample's spacing, and its spacing to the one before. */
  private pending: [number, number] | undefined; private spacingBefore = Infinity;
  constructor(private readonly context: ChartContext, private readonly receivePoints = false, private readonly left = -Infinity, private readonly right = Infinity) { context.beginPath(); }
  point(x: number, y: number, separated = false): void {
    if (separated) this.end();
    if (this.count) this.context.lineTo(x, y); else { this.context.moveTo(x, y); this.firstX = x; this.firstY = y; this.short = true; }
    if (this.short && (Math.abs(x - this.firstX) >= VISIBLE_LINE_SPAN || Math.abs(y - this.firstY) >= VISIBLE_LINE_SPAN)) this.short = false;
    this.count++;
    if (this.receivePoints) { const spacing = this.pending ? Math.abs(x - this.pending[0]) : Infinity; this.settle(spacing); this.pending = [x, y]; this.spacingBefore = spacing; }
  }
  end(): void { if (this.count && this.short) this.marks.push([this.firstX, this.firstY]); this.count = 0; }
  stroke(): void {
    const context = this.context; this.end(); context.stroke(); this.settle(Infinity); this.pending = undefined;
    const received = new Set(this.receiveDots.map(([x, y]) => `${x},${y}`)); const marks = this.marks.filter(([x, y]) => !received.has(`${x},${y}`));
    if (!marks.length && !this.receiveDots.length) return;
    const receiveRadius = Math.max(RECEIVE_DOT_RADIUS, context.lineWidth + 1);
    context.save(); context.setLineDash([]); context.fillStyle = context.strokeStyle; context.beginPath();
    for (const [x, y] of marks) this.dot(x, y, context.lineWidth);
    for (const [x, y] of this.receiveDots) this.dot(x, y, receiveRadius);
    context.fill(); context.restore();
  }
  /** Decides the pending sample's receive point, now that its spacing to the next sample (`spacingAfter`) is known. */
  private settle(spacingAfter: number): void {
    const pending = this.pending; if (!pending || pending[0] < this.left || pending[0] > this.right) return;
    // Infinity: no sample on that side. It neither brings out a dot nor hides one, unless the sample is the only one.
    const spacings = [this.spacingBefore, spacingAfter].filter((spacing) => spacing !== Infinity);
    if (!spacings.length || spacings.some((spacing) => spacing >= RECEIVE_POINT_SPACING)) this.receiveDots.push(pending);
  }
  private dot(x: number, y: number, radius: number): void { this.context.moveTo(x + radius, y); this.context.arc(x, y, radius, 0, Math.PI * 2); }
}

/**
 * Whether every receive time of a series is known, so its receive points can be drawn: not when it holds fewer samples
 * than are in its range (thinned for drawing). A report holds every sample, so zooming into it shows them too.
 */
export function hasEveryReceiveTime(series: { readonly samples: readonly unknown[]; readonly totalSamplesInRange: number }): boolean {
  return series.totalSamplesInRange <= series.samples.length;
}

export function displaySeriesRange(series: readonly SignalSeriesDto[], setting?: ChartAxisRangeSetting, visibleRange?: { readonly start: number; readonly end: number }, displayUnit?: string): { minimum: number; maximum: number } {
  let range = visibleDisplayRange(series, visibleRange, displayUnit);
  if (setting?.mode === 'global') range = globalDisplayRange(series, visibleRange, displayUnit);
  else if (setting?.mode === 'manual' && Number.isFinite(setting.minimum) && Number.isFinite(setting.maximum) && setting.maximum! > setting.minimum!) range = { minimum: setting.minimum!, maximum: setting.maximum! };
  if (setting?.includeZero) range = { minimum: Math.min(0, range.minimum), maximum: Math.max(0, range.maximum) };
  return range;
}

export function crossesSeriesGap(gaps: SignalSeriesDto['gaps'] | undefined, startTimestamp: number, endTimestamp: number): boolean {
  if (!gaps?.length || endTimestamp <= startTimestamp) return false;
  let low = 0; let high = gaps.length;
  while (low < high) { const middle = Math.floor((low + high) / 2); if (gaps[middle].endTimestamp <= startTimestamp) low = middle + 1; else high = middle; }
  const gap = gaps[low]; return Boolean(gap && gap.startTimestamp < endTimestamp && gap.endTimestamp > startTimestamp);
}

/** Whether a graph that does not connect gaps draws no line between two samples: at a gap, or at a wait between two events. */
export function separatesSamples(series: Pick<SignalSeriesDto, 'gaps' | 'waits'>, startTimestamp: number, endTimestamp: number): boolean {
  return crossesSeriesGap(series.waits ?? series.gaps, startTimestamp, endTimestamp);
}

/** How far, in pixels, from a sample at a wait between two events the cursor still reads it. */
export const SAMPLE_REACH = 6;

/**
 * Returns the value on the rendered polyline at the cursor Timestamp.
 * In a wait between two events (`waits`, gaps not connected) and outside the samples, the nearest one within `reach` seconds.
 * Fixed markers deliberately use the full-resolution measured lookup instead.
 */
export function interpolatedSeriesSample(series: SignalSeriesDto, timestamp: number, connectGaps: boolean, reach = 0): SignalSample | undefined {
  const samples = series.samples;
  if (!samples.length || !Number.isFinite(timestamp)) return undefined;
  let low = 0; let high = samples.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (samples[middle].timestamp < timestamp) low = middle + 1;
    else high = middle;
  }

  for (let index = low; index < samples.length && samples[index].timestamp === timestamp; index++) {
    if (usableSample(samples[index])) return samples[index];
  }

  let leftIndex = low - 1;
  let rightIndex = low;
  let skippedInvalid = false;
  while (leftIndex >= 0 && !usableSample(samples[leftIndex])) { skippedInvalid = true; leftIndex--; }
  while (rightIndex < samples.length && !usableSample(samples[rightIndex])) { skippedInvalid = true; rightIndex++; }
  const left = samples[leftIndex]; const right = samples[rightIndex];
  if (!connectGaps && series.waits && (!left || !right || skippedInvalid || separatesSamples(series, left.timestamp, right.timestamp))) {
    const nearest = !left || (right && right.timestamp - timestamp < timestamp - left.timestamp) ? right : left;
    return nearest && Math.abs(nearest.timestamp - timestamp) <= reach ? nearest : undefined;
  }
  if (!left || !right || timestamp < left.timestamp || timestamp > right.timestamp) return undefined;
  if (!connectGaps && (skippedInvalid || separatesSamples(series, left.timestamp, right.timestamp))) return undefined;
  const span = right.timestamp - left.timestamp;
  if (!(span > 0)) return left;
  return { timestamp, value: left.value + (right.value - left.value) * ((timestamp - left.timestamp) / span), quality: 'valid' };
}

function usableSample(sample: SignalSample): boolean {
  return Number.isFinite(sample.value) && (sample.quality === undefined || sample.quality === 'valid');
}

function visibleDisplayRange(series: readonly SignalSeriesDto[], visibleRange?: { readonly start: number; readonly end: number }, displayUnit?: string): { minimum: number; maximum: number } {
  let minimum = Infinity; let maximum = -Infinity;
  for (const item of series) for (const sample of item.samples) {
    if (visibleRange && (sample.timestamp < visibleRange.start || sample.timestamp > visibleRange.end)) continue;
    const value = convertDisplayUnit(sample.value, item.definition.unit, displayUnit);
    if (Number.isFinite(value) && (sample.quality === undefined || sample.quality === 'valid')) { minimum = Math.min(minimum, value); maximum = Math.max(maximum, value); }
  }
  if (Number.isFinite(minimum)) return { minimum, maximum };
  return visibleRange ? visibleDisplayRange(series, undefined, displayUnit) : { minimum: 0, maximum: 1 };
}

function globalDisplayRange(series: readonly SignalSeriesDto[], visibleRange?: { readonly start: number; readonly end: number }, displayUnit?: string): { minimum: number; maximum: number } {
  let minimum = Infinity; let maximum = -Infinity;
  for (const item of series) {
    if (!Number.isFinite(item.globalMinimum) || !Number.isFinite(item.globalMaximum)) continue;
    const first = convertDisplayUnit(item.globalMinimum!, item.definition.unit, displayUnit); const second = convertDisplayUnit(item.globalMaximum!, item.definition.unit, displayUnit);
    minimum = Math.min(minimum, first, second); maximum = Math.max(maximum, first, second);
  }
  return Number.isFinite(minimum) ? { minimum, maximum } : visibleDisplayRange(series, visibleRange, displayUnit);
}

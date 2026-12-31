import type { SignalDefinition, SignalSample } from '../signal/signal';
import type { TimeRange } from '../timeline/timeline';
import { convertDisplayUnit } from '../units/displayUnit';
import type { TrajectoryPoint } from './trajectory';
import { metersPerDegree, type TrajectoryCoordinates } from './trajectoryGeo';

export type TrajectoryColorMode = 'fixed' | 'time' | 'value' | 'state' | 'density' | 'velocity';
export interface TrajectoryColorSettings { readonly mode: TrajectoryColorMode; readonly signalId?: string }
export interface TrajectoryAxesRequest { readonly id: string; readonly x: string; readonly y: string; readonly z?: string }
export interface TrajectoryDataRequest {
  readonly axes: readonly TrajectoryAxesRequest[];
  readonly coordinates: TrajectoryCoordinates;
  readonly color?: TrajectoryColorSettings;
  readonly unit?: string;
}
export interface TrajectoryData {
  readonly id: string;
  readonly points: readonly TrajectoryPoint[];
  readonly outOfRange: number;
  readonly count: number;
  readonly colorRange?: readonly [number, number];
  readonly colorStates?: readonly { readonly value: number; readonly label?: string }[];
  readonly missingColor?: boolean;
}

/** Indexed access keeps measured samples in the log's column store. Reports can use their embedded samples. */
interface TrajectoryTimeIndex {
  readonly count: number;
  time(index: number): number;
}
export interface TrajectorySamples extends TrajectoryTimeIndex {
  readonly unit?: string;
  sample(index: number): SignalSample;
  /** Receive gaps from the log's frame timing or the report's stored gap metadata. */
  gap?(before: number, after: number): boolean;
  /** For a Signal sent on events: whether a wait between two events lies in between. */
  wait?(before: number, after: number): boolean;
  /** True if samples excluded by an explicit validity flag must always break the route. */
  readonly guarded?: boolean;
  /** Receive times of a frame whose conditional decoding may omit this Signal. */
  readonly received?: TrajectoryTimeIndex;
}

export function trajectoryColorMode(value: unknown): TrajectoryColorMode {
  return value === 'time' || value === 'value' || value === 'state' || value === 'density' || value === 'velocity' ? value : 'fixed';
}

/** CAN9 DBC validity bits. Use the matching definition of the same CAN frame, never a similarly named signal on another frame. */
const CANEDGE_VALIDITY = new Map([[103, 'PositionValid'], [104, 'AltitudeValid'], [111, 'ImuValid']]);
export function canedgeValidityDefinition(definition: SignalDefinition, catalog: readonly SignalDefinition[]): SignalDefinition | undefined {
  if (definition.source.type !== 'manual-can' || !definition.frameRef || definition.frameRef.extended) return undefined;
  const name = CANEDGE_VALIDITY.get(definition.frameRef.canId);
  if (!name || name === definition.name) return undefined;
  const frame = definition.source.frameDefinitionId;
  return catalog.find(item => item.name === name && item.source.type === 'manual-can' && item.source.frameDefinitionId === frame);
}

/** Same source contract for the losslessly embedded series of an HTML report. */
export function trajectorySourceFromSamples(
  samples: readonly SignalSample[], unit: string | undefined, gap: TrajectorySamples['gap'], flags?: readonly SignalSample[], received?: readonly number[], wait?: TrajectorySamples['wait'],
): TrajectorySamples {
  const source: TrajectorySamples = {
    count: samples.length, unit, gap, wait, guarded: flags !== undefined || received !== undefined,
    ...(received ? { received: { count: received.length, time: index => received[index] } } : {}),
    time: index => samples[index].timestamp,
    sample: index => {
      const sample = samples[index];
      if (!flags) return sample;
      const at = bound(validity, sample.timestamp);
      const flag = flags[at];
      return usable(flag) && flag.timestamp === sample.timestamp && flag.value === 1 ? sample : { ...sample, quality: 'invalid' };
    },
  };
  const validity: TrajectorySamples = { count: flags?.length ?? 0, time: index => flags![index].timestamp, sample: index => flags![index] };
  return source;
}

function bound(series: TrajectoryTimeIndex, time: number, inclusive = false, from = 0): number {
  let low = from; let high = series.count;
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2); const current = series.time(middle);
    if (current < time || inclusive && current === time) low = middle + 1; else high = middle;
  }
  return low;
}

function advance(series: TrajectoryTimeIndex, index: number, timestamp: number): number {
  // Find far-away neighbors by index, even when this axis is much faster than the positions.
  const nearby = Math.min(series.count, index + 32);
  if (nearby < series.count && series.time(nearby) < timestamp) return bound(series, timestamp, false, nearby);
  while (index < series.count && series.time(index) < timestamp) index++;
  return index;
}

function usable(sample: SignalSample | undefined): sample is SignalSample {
  return sample !== undefined && Number.isFinite(sample.value) && (sample.quality === undefined || sample.quality === 'valid');
}

/** Use the series' typical receive period. Sparse bursts leave uncolored spans between them. */
function cadence(series: TrajectoryTimeIndex): number {
  const intervals: number[] = [];
  const stride = Math.max(1, Math.floor(series.count / 512));
  for (let index = 1; index < series.count; index += stride) {
    const interval = series.time(index) - series.time(index - 1);
    if (interval > 0 && Number.isFinite(interval)) intervals.push(interval);
  }
  intervals.sort((a, b) => a - b);
  return intervals[Math.floor(intervals.length / 2)] ?? 0;
}

/** At a shared time the exact sample wins. For other times, invalid nearest samples remain invalid. */
function lookup(series: TrajectorySamples, mode: 'nearest' | 'state'): (time: number) => SignalSample | undefined {
  const observations = series.received ?? series;
  const period = cadence(observations);
  const maximum = mode === 'state' ? period * 1.6 : period / 2;
  let index: number | undefined;
  let decoded: number | undefined;
  return (timestamp) => {
    index ??= bound(observations, timestamp);
    index = advance(observations, index, timestamp);
    const after = index < observations.count ? observations.time(index) : Infinity;
    const before = index > 0 ? observations.time(index - 1) : -Infinity;
    const useBefore = after !== timestamp && (mode === 'state' || timestamp - before <= after - timestamp);
    const matched = useBefore ? before : after;
    if (Math.abs(timestamp - matched) > maximum + 1e-9) return undefined;
    let sampleIndex = useBefore ? index - 1 : index;
    if (series.received) {
      decoded = decoded === undefined ? bound(series, matched) : advance(series, decoded, matched);
      if (decoded >= series.count || series.time(decoded) !== matched) return undefined;
      sampleIndex = decoded;
    }
    const sample = series.sample(sampleIndex);
    return usable(sample) ? sample : undefined;
  };
}

function omittedBetween(series: TrajectorySamples, before: number, after: number): boolean {
  const received = series.received;
  if (!received || before >= after) return false;
  const expected = bound(received, after) - bound(received, before, true);
  return expected > 0 && expected > bound(series, after) - bound(series, before, true);
}

const GRID = 24;
type Extents = { min: number[]; max: number[] };
const emptyExtents = (): Extents => ({ min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] });
function coordinates(point: TrajectoryPoint): number[] { return [point.x, point.y, point.z ?? 0]; }

const SCAN_CHUNK = 16_384;

/** Align full-resolution data before selecting output points. The point and density budgets do not grow with the log. */
export function* trajectoryAnalysisSteps(
  axis: TrajectoryAxesRequest, settings: TrajectoryDataRequest, get: (id: string) => TrajectorySamples | undefined,
  limit: number, bounds?: TimeRange,
): Generator<void, TrajectoryData> {
  const x = get(axis.x); const y = get(axis.y); const z = axis.z ? get(axis.z) : undefined;
  if (!x?.count || !y?.count || axis.z && !z?.count) return { id: axis.id, points: [], outOfRange: 0, count: 0 };
  const gnss = settings.coordinates === 'gnss';
  const mode = trajectoryColorMode(settings.color?.mode);
  const colorSource = (mode === 'value' || mode === 'state') && settings.color?.signalId ? get(settings.color.signalId) : undefined;
  const convert = (value: number, from: string | undefined, to: string | undefined): number => to ? convertDisplayUnit(value, from, to) : value;
  const guarded = gnss || x.guarded || y.guarded || z?.guarded;
  const positionPeriod = gnss ? cadence(x.received ?? x) : 0;
  const firstIn = bounds ? bound(x, bounds.start) : 0;
  const lastIn = bounds ? bound(x, bounds.end, true) : x.count;
  const start = bounds && (firstIn >= x.count || x.time(firstIn) !== bounds.start) ? Math.max(0, firstIn - 1) : firstIn;
  const end = bounds && (lastIn === 0 || x.time(lastIn - 1) !== bounds.end) ? Math.min(x.count, lastIn + 1) : lastIn;
  let outOfRange = 0;
  function* walk(x: TrajectorySamples, y: TrajectorySamples, visit: (point: TrajectoryPoint, index: number) => void): Generator<void> {
    outOfRange = 0;
    const altitude = gnss && z ? lookup(z, 'nearest') : undefined;
    const readColor = colorSource ? lookup(colorSource, mode === 'state' ? 'state' : 'nearest') : undefined;
    let yi = start < end ? bound(y, x.time(start)) : 0;
    let zi = start < end && z && !gnss ? bound(z, x.time(start)) : 0;
    let previous: TrajectoryPoint | undefined;
    let segment = 0; let waits = 0;
    let interrupted = false;
    for (let xi = start; xi < end; xi++) {
      if (xi !== start && (xi - start) % SCAN_CHUNK === 0) yield;
      const timestamp = x.time(xi);
      if (!Number.isFinite(timestamp)) continue;
      yi = advance(y, yi, timestamp);
      if (z && !gnss) zi = advance(z, zi, timestamp);
      const ys = yi < y.count && y.time(yi) === timestamp ? y.sample(yi++) : undefined;
      const zs = altitude ? altitude(timestamp) : z && zi < z.count && z.time(zi) === timestamp ? z.sample(zi++) : undefined;
      const xs = x.sample(xi);
      if (!usable(xs) || !usable(ys) || z && !usable(zs)) {
        if (guarded || !usable(xs) || ys && !usable(ys) || zs && !usable(zs)) interrupted = true;
        continue;
      }
      if (gnss && (Math.abs(xs.value) > 180 || Math.abs(ys.value) > 90)) { outOfRange++; interrupted = true; continue; }
      const gap = previous !== undefined && (interrupted || positionPeriod > 0 && timestamp - previous.timestamp > positionPeriod * 1.6 ||
        x.gap?.(previous.timestamp, timestamp) || y.gap?.(previous.timestamp, timestamp) ||
        omittedBetween(x, previous.timestamp, timestamp) || omittedBetween(y, previous.timestamp, timestamp) ||
        z && omittedBetween(z, previous.timestamp, timestamp) ||
        !gnss && z?.gap?.(previous.timestamp, timestamp));
      if (gap) segment++;
      // A wait only parts the line; positions, colors and connected gaps stay as they are.
      if (previous && (x.wait?.(previous.timestamp, timestamp) || y.wait?.(previous.timestamp, timestamp) || !gnss && z?.wait?.(previous.timestamp, timestamp))) waits++;
      interrupted = false;
      const color = readColor?.(timestamp);
      const point: TrajectoryPoint = {
        timestamp, x: gnss ? xs.value : convert(xs.value, x.unit, settings.unit), y: gnss ? ys.value : convert(ys.value, y.unit, settings.unit),
        ...(zs ? { z: convert(zs.value, z?.unit, gnss ? 'm' : settings.unit) } : {}),
        segment, ...(guarded ? { guarded: true } : {}), ...(waits ? { waits } : {}),
        ...(bounds && (timestamp < bounds.start || timestamp > bounds.end) ? { carried: true } : {}),
        ...(color ? { colorValue: color.value, ...(mode === 'state' && color.valueLabel !== undefined ? { colorLabel: color.valueLabel } : {}) } : {}),
      };
      if (mode === 'velocity' && previous && !gap && timestamp > previous.timestamp) {
        const scale = gnss ? metersPerDegree((point.y + previous.y) / 2) : { latitude: 1, longitude: 1 };
        let dx = point.x - previous.x; if (gnss && Math.abs(dx) > 180) dx += dx > 0 ? -360 : 360;
        point.colorValue = Math.hypot(dx * scale.longitude, (point.y - previous.y) * scale.latitude, (point.z ?? 0) - (previous.z ?? 0)) / (timestamp - previous.timestamp);
      }
      visit(point, xi); previous = point;
    }
  }
  const extent = emptyExtents();
  if (mode === 'density') yield* walk(x, y, (point) => {
    if (point.carried) return;
    coordinates(point).forEach((value, index) => { extent.min[index] = Math.min(extent.min[index], value); extent.max[index] = Math.max(extent.max[index], value); });
  });
  const cell = (point: TrajectoryPoint): number => coordinates(point).reduce((key, value, axis) => {
    const span = extent.max[axis] - extent.min[axis];
    return key * GRID + (span > 0 ? Math.max(0, Math.min(GRID - 1, Math.floor(GRID * (value - extent.min[axis]) / span))) : 0);
  }, 0);
  const density = mode === 'density' ? new Uint32Array(GRID ** 3) : undefined;
  // One chronological bucket keeps endpoints and extrema of X, Y, Z and the color value.
  const output: TrajectoryPoint[] = [];
  const budget = Math.max(2, Math.floor(limit));
  const keepAll = end - start <= budget;
  const bucketCount = Math.max(1, Math.floor(budget / 10));
  let bucket = -1;
  let first: TrajectoryPoint | undefined; let last: TrajectoryPoint | undefined;
  const low: (TrajectoryPoint | undefined)[] = []; const high: (TrajectoryPoint | undefined)[] = [];
  const metrics = [ (point: TrajectoryPoint) => point.x, (point: TrajectoryPoint) => point.y, (point: TrajectoryPoint) => point.z, (point: TrajectoryPoint) => point.colorValue ];
  const flush = () => {
    if (!first || !last) return;
    if (budget < 10) output.push(first, ...(first === last ? [] : [last]));
    else output.push(...[...new Set([first, last, ...low, ...high])].filter((point): point is TrajectoryPoint => point !== undefined).sort((a, b) => a.timestamp - b.timestamp));
    first = last = undefined; low.length = 0; high.length = 0;
  };
  const states = new Map<number, string | undefined>();
  let count = 0; let minimum = Infinity; let maximum = -Infinity; let missingColor = false;
  yield* walk(x, y, (point, index) => {
    if (!point.carried) {
      count++;
      if (density) density[cell(point)]++;
      if (point.colorValue !== undefined && Number.isFinite(point.colorValue)) {
        minimum = Math.min(minimum, point.colorValue); maximum = Math.max(maximum, point.colorValue);
        if (mode === 'state' && states.size < 64 && !states.has(point.colorValue)) states.set(point.colorValue, point.colorLabel);
      } else if (mode === 'value' || mode === 'state' || mode === 'velocity') missingColor = true;
    }
    if (keepAll) { output.push(point); return; }
    const next = Math.floor((index - start) * bucketCount / (end - start));
    if (next !== bucket) { flush(); bucket = next; }
    first ??= point; last = point;
    for (const [metric, valueOf] of metrics.entries()) {
      const value = valueOf(point); if (value === undefined) continue;
      if (!low[metric] || value < valueOf(low[metric]!)!) low[metric] = point;
      if (!high[metric] || value > valueOf(high[metric]!)!) high[metric] = point;
    }
  });
  flush();
  if (density) {
    minimum = Infinity; maximum = -Infinity;
    for (const value of density) if (value) { minimum = Math.min(minimum, value); maximum = Math.max(maximum, value); }
    for (const point of output) if (!point.carried) point.colorValue = density[cell(point)];
  }
  return {
    id: axis.id, points: output, outOfRange, count,
    ...(minimum <= maximum ? { colorRange: [minimum, maximum] } : {}),
    ...(states.size ? { colorStates: [...states].map(([value, label]) => ({ value, label })) } : {}),
    ...(missingColor ? { missingColor } : {}),
  };
}

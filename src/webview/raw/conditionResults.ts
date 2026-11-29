import { displaySeconds, formatClockTime, type TimeDisplayMode, type TimeReference } from '../../core/time/timeFormat';
import type { TimeRange } from '../../core/timeline/timeline';
import type { ClipSpan } from '../shared/clipSpans';

const MARKER_LIMIT = 2000;

export function conditionGraphMarkers(hits: readonly TimeRange[], view: TimeRange | undefined, selected: number | undefined): { markers: ClipSpan[]; visible: number } {
  const markers: ClipSpan[] = [];
  let visible = 0;
  for (const [index, hit] of hits.entries()) {
    if (view && (hit.end < view.start || hit.start > view.end)) continue;
    visible++;
    const highlighted = index === selected;
    if (markers.length >= MARKER_LIMIT && !highlighted) continue;
    const marker = { ...hit, id: `hit-${index}`, name: `#${index + 1}`, highlighted };
    if (markers.length < MARKER_LIMIT) markers.push(marker);
    else markers[MARKER_LIMIT - 1] = marker;
  }
  return { markers, visible };
}

export function conditionResultLabels(hit: TimeRange, mode: TimeDisplayMode, reference: TimeReference | undefined): readonly [string, string, string] {
  const duration = hit.end - hit.start;
  const digits = duration <= 0 || duration >= 0.001 ? 3 : duration >= 0.000001 ? 6 : 9;
  const label = (timestamp: number): string => {
    if (mode === 'datetime') {
      // Use only the time of day so adding the measurement date preserves short relative intervals.
      const day = 86_400;
      return formatClockTime(timestamp % day + (reference?.offset ?? 0) % day, digits);
    }
    return `${displaySeconds(timestamp, mode, reference).toFixed(digits)} s`;
  };
  const length = duration > 0 && duration < 0.5e-9 ? '<0.000000001 s' : `${duration.toFixed(digits)} s`;
  return [label(hit.start), label(hit.end), length];
}

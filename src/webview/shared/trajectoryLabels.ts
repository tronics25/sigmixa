import type { ChartContext } from './svgCanvas';
import { t } from './i18n';

/** The ⚠ reason on a GNSS series whose positions outside ±90° latitude / ±180° longitude were left out. */
export function gnssOutOfRangeWarning(count: number): string { return t(`${count} positions outside the latitude/longitude range were not drawn.`, `緯度・経度の範囲外の値が ${count} 件あったため描画していません`); }
/** The space a label takes on a trajectory plot. */
export interface LabelBox { readonly x: number; readonly y: number; readonly width: number; readonly height: number }

const overlaps = (a: LabelBox, b: LabelBox): boolean => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;

/**
 * Axis titles stay where they are unless two meet: a later one then moves up or down to the nearest free place. Titles
 * held at the plot's edge can meet when the axes run far past it. A free place, if any, has an edge at a title or at the plot's end.
 */
export function separateTitles<T extends LabelBox>(titles: readonly T[], top: number, bottom: number, fixed: readonly LabelBox[] = []): T[] {
  // `fixed` is what lies on the plot already and stays (the map's attribution, the Trace position): titles move off it too.
  const placed: T[] = [];
  for (const title of titles) {
    const blocked = [...fixed, ...placed];
    const places = [title.y, top, bottom - title.height, ...blocked.flatMap((other) => [other.y + other.height + 2, other.y - title.height - 2])].sort((a, b) => Math.abs(a - title.y) - Math.abs(b - title.y));
    const place = places.map((y) => ({ ...title, y })).find((item) => item.y >= top && item.y + item.height <= bottom && !blocked.some((other) => overlaps(item, other)));
    placed.push(place ?? title);
  }
  return placed;
}

/**
 * Whether a tick value, written left-aligned on its baseline at (x, y) in the context's current font, stays off what is
 * already on the plot. If so it is added to `occupied`. An axis ends at its last tick, so it meets the title; ticks meet
 * each other where axes start together or an axis is seen end-on. What is already there stays: first the titles, which
 * say what an axis is.
 */
export function placeTickLabel(context: Pick<ChartContext, 'measureText'>, text: string, x: number, y: number, occupied: LabelBox[], bounds?: LabelBox): boolean {
  const box = { x, y: y - 11, width: context.measureText(text).width, height: 14 };
  // A value cut off at the plot's edge is not written: half a number reads as another number.
  if (bounds && (box.x < bounds.x || box.y < bounds.y || box.x + box.width > bounds.x + bounds.width || box.y + box.height > bounds.y + bounds.height)) return false;
  if (occupied.some((item) => overlaps(box, item))) return false;
  occupied.push(box); return true;
}

/**
 * The ticks of one axis that get a value, so that the values stay apart: every tick when they fit, otherwise every 2nd,
 * 5th, 10th… round value (counted from zero, so the values left stay round). `spacing` is the distance between two
 * neighbouring ticks along the axis and `size` the widest value along it (its width on a horizontal axis), in pixels.
 */
export function ticksThatFit<T>(ticks: readonly T[], value: (tick: T) => number, spacing: number, size: number, gap = 12): T[] {
  if (ticks.length < 2 || !(spacing > 0)) return [...ticks];
  const step = Math.abs(value(ticks[1]) - value(ticks[0])); if (!(step > 0)) return [...ticks];
  for (const every of [1, 2, 5, 10, 20, 50, 100]) {
    if (spacing * every < size + gap) continue;
    if (every === 1) return [...ticks];
    const kept = ticks.filter((tick) => { const index = Math.round(value(tick) / step); return ((index % every) + every) % every === 0; });
    if (kept.length) return kept;
  }
  return [ticks[0]];
}

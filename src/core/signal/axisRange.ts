/** The Y axis of a time-series graph: which values it spans. */
export interface AxisRangeSetting {
  readonly mode: 'visible' | 'global' | 'manual';
  /** Not used by `manual`, but kept. */
  readonly includeZero?: boolean;
  /**
   * The ranges of `manual`, by the unit an axis shows ('' without a unit). Ranges of units not shown now are kept.
   * Version 2.7.0 reads `manual` as `visible`.
   */
  readonly units?: Readonly<Record<string, ManualAxisRange>>;
}
/** An end left out is automatic: it follows the values in the visible interval. */
export interface ManualAxisRange { readonly minimum?: number; readonly maximum?: number }
export interface ValueSpan { readonly minimum: number; readonly maximum: number }

/** A setting as read from a file. `manual` without ranges was never offered before they existed and is read as it was: visible. */
export function readAxisRange(value: AxisRangeSetting | undefined): AxisRangeSetting {
  const units: Record<string, ManualAxisRange> = {};
  const stored = value?.units && typeof value.units === 'object' && !Array.isArray(value.units) ? value.units : undefined;
  for (const [unit, range] of Object.entries(stored ?? {})) {
    const minimum = finite(range?.minimum); const maximum = finite(range?.maximum);
    if (minimum !== undefined && maximum !== undefined && minimum >= maximum) continue;
    units[unit] = { ...(minimum === undefined ? {} : { minimum }), ...(maximum === undefined ? {} : { maximum }) };
  }
  const mode = value?.mode === 'global' ? 'global' : value?.mode === 'manual' && stored ? 'manual' : 'visible';
  return { mode, includeZero: value?.includeZero === true, ...(stored ? { units } : {}) };
}
function finite(value: unknown): number | undefined { return typeof value === 'number' && Number.isFinite(value) ? value : undefined; }

/** What an axis spans for `values` (the lowest and highest it follows): an automatic end lies outside them by the margin, one set by hand is exact. */
export function axisSpan(values: ValueSpan, setting: AxisRangeSetting | undefined, unit: string): ValueSpan {
  if (setting?.mode === 'manual') return manualAxisSpan(withMargin(values), setting.units?.[unit]);
  return withMargin(setting?.includeZero ? { minimum: Math.min(0, values.minimum), maximum: Math.max(0, values.maximum) } : values);
}
/** 5% of the span above and below, so a line at its highest or lowest is not drawn on the frame. A constant value gets a span of its own around it. */
function withMargin({ minimum, maximum }: ValueSpan): ValueSpan {
  const margin = (maximum - minimum) * .05 || Math.abs(minimum) * .05 || 1;
  return { minimum: minimum - margin, maximum: maximum + margin };
}

/** `automatic` with the ends set by hand. Where the automatic end lies beyond the one set, it moves just past it. */
function manualAxisSpan(automatic: ValueSpan, manual: ManualAxisRange | undefined): ValueSpan {
  const { minimum, maximum } = { ...automatic, ...manual };
  if (maximum > minimum || (manual?.minimum === undefined && manual?.maximum === undefined)) return { minimum, maximum };
  const fixed = manual.minimum ?? manual.maximum!; const pad = Math.abs(fixed) * .05 || 1;
  return manual.minimum !== undefined ? { minimum: fixed, maximum: fixed + pad } : { minimum: fixed - pad, maximum: fixed };
}

/** A shown span as numbers to edit: rounded outwards to a thousandth of it or finer, so the picture stays and no peak is cut. */
export function editableAxisSpan({ minimum, maximum }: ValueSpan): ManualAxisRange {
  const decimals = Math.min(12, Math.max(0, 3 - Math.floor(Math.log10(maximum - minimum)))); const scale = 10 ** decimals;
  const round = (value: number, outwards: (value: number) => number) => {
    const near = Number(value.toFixed(decimals)); if (Math.abs(near - value) <= Math.abs(value) * 1e-12) return near;
    return Number((outwards(value * scale) / scale).toFixed(decimals));
  };
  return { minimum: round(minimum, Math.floor), maximum: round(maximum, Math.ceil) };
}

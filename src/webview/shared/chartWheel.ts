export type ChartWheelGesture =
  | { readonly kind: 'scroll' }
  | { readonly kind: 'pan'; readonly delta: number }
  | { readonly kind: 'zoom'; readonly delta: number };

export interface ChartWheelInput {
  readonly deltaX: number;
  readonly deltaY: number;
  readonly deltaMode: number;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
}

/**
 * Keeps ordinary vertical scrolling available while the pointer is over a chart.
 * Horizontal gestures and Shift + wheel pan the time axis; modifier-wheel zooms.
 */
export function chartWheelGesture(event: ChartWheelInput, pageSize: number): ChartWheelGesture {
  const unit = wheelUnit(event, pageSize);
  const deltaX = event.deltaX * unit;
  const deltaY = event.deltaY * unit;
  if (event.ctrlKey || event.metaKey) return { kind: 'zoom', delta: deltaY || deltaX };
  if (event.shiftKey) return { kind: 'pan', delta: Math.abs(deltaX) > Math.abs(deltaY) ? deltaX : deltaY };
  if (Math.abs(deltaX) > Math.abs(deltaY)) return { kind: 'pan', delta: deltaX };
  return { kind: 'scroll' };
}

function wheelUnit(event: ChartWheelInput, pageSize: number): number { return event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? pageSize : 1; }

/**
 * How much the wheel zooms the axis under the pointer, where no key is needed: below 1 zooms in. Undefined for a sideways
 * gesture or Shift + wheel, which pan time there as on the plot, and for a wheel that goes on scrolling the page: a scroll
 * begun elsewhere can no longer be cancelled, and an axis moving under the pointer must not catch it.
 */
export function axisWheelFactor(event: ChartWheelInput & { readonly cancelable: boolean }, pageSize: number): number | undefined {
  const gesture = chartWheelGesture(event, pageSize); if (gesture.kind === 'pan' || !event.cancelable) return undefined;
  // A trackpad scroll sends many more pixels than a pinch, so its small deltas are not sped up as a pinch's are.
  return gesture.kind === 'zoom' ? wheelZoomFactor(gesture.delta) : Math.exp(Math.max(-240, Math.min(240, event.deltaY * wheelUnit(event, pageSize))) * 0.0035);
}

export interface WheelRange { readonly start: number; readonly end: number }

/**
 * How much one wheel event zooms: below 1 zooms in. A mouse wheel notch (a delta of about 100) is about 1.4 times;
 * the small deltas of a trackpad pinch add up to the same over the gesture, so the graph follows the fingers.
 */
export function wheelZoomFactor(delta: number): number {
  const bounded = Math.max(-240, Math.min(240, delta));
  return Math.exp(bounded * (Math.abs(delta) < 50 ? 0.01 : 0.0035));
}

/** The span shown after a wheel pan: the graph moves by the wheel's pixels, as if dragged, and stops at the ends. */
export function wheelPanRange(view: WheelRange, full: WheelRange, delta: number, plotWidth: number): WheelRange {
  const span = view.end - view.start; if (span >= full.end - full.start) return { start: full.start, end: full.end };
  let start = view.start + delta / Math.max(1, plotWidth) * span;
  start = Math.max(full.start, Math.min(start, full.end - span));
  return { start, end: start + span };
}

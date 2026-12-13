import type { ComparisonGraphDefinition } from '../../core/project/comparison';
import { trajectorySeriesColor, trajectoryViewFrom } from '../../core/trajectory/trajectory';
import { hasLegacyViewSettings, type LogViewState } from '../editors/rawLogProtocol';

/** The Visualize tab's graphs as report graphs. A trajectory view with several XYZ series stays one graph with all of them on it. */
export function reportGraphs(state: Partial<LogViewState>, trajectoryCurrentTime?: number, defaultName = 'Graph'): ComparisonGraphDefinition[] {
  // Settings saved before 2.0.0 are one graph; a log with no views has no graphs.
  const views = state.visualizeViews ?? (hasLegacyViewSettings(state) ? [{ id: 'graph', kind: 'graph' as const, name: defaultName, settings: state }] : []);
  return views.flatMap((view): ComparisonGraphDefinition[] => {
    const settings = view.settings ?? {};
    if (view.kind === 'graph') return [{ id: view.id, kind: 'graph', name: view.name, signalIds: [...(settings.chartSelectedIds ?? [])], mode: settings.chartMode, connectGaps: settings.chartConnectGaps, ...(settings.chartAxisRange ? { axisRange: { mode: settings.chartAxisRange.mode === 'global' ? 'global' : 'visible', includeZero: settings.chartAxisRange.includeZero } } : {}), ...(view.height ? { height: view.height } : {}), ...(settings.chartLanesExpanded ? { lanes: true } : {}), ...(settings.chartGroupLayout?.length ? { axisOrder: settings.chartGroupLayout.flat() } : {}), ...(settings.chartColors ? { colors: { ...settings.chartColors } } : {}) }];
    const series = settings.trajectorySeries?.length ? settings.trajectorySeries : [{ id: 'series', name: '', xId: settings.trajectoryXId, yId: settings.trajectoryYId, zId: settings.trajectoryZId }];
    // The colour comes from the series' place in the view, so it stays the Visualize colour when an unfinished series is left out.
    // A GNSS view keeps its latitude/longitude/altitude Signals; a series is drawn when both of the kind shown are chosen.
    const gnss = settings.trajectoryCoordinates === 'gnss';
    const shown = series.map((item, index) => ({ id: item.id, name: item.name, color: trajectorySeriesColor(index), axes: { x: item.xId, y: item.yId, z: item.zId }, gnssAxes: { latitude: item.latitudeId, longitude: item.longitudeId, altitude: item.altitudeId } }))
      .filter((item) => gnss ? item.gnssAxes.latitude && item.gnssAxes.longitude : item.axes.x && item.axes.y);
    if (!shown.length) return [];
    const axes = shown.flatMap(item => gnss ? [item.gnssAxes.latitude, item.gnssAxes.longitude, item.gnssAxes.altitude] : [item.axes.x, item.axes.y, item.axes.z]);
    const color = settings.trajectoryColor;
    if (color?.mode === 'value' || color?.mode === 'state') axes.push(color.signalId);
    return [{
      id: view.id, kind: 'trajectory', name: view.name,
      ...(shown.length > 1 ? { trajectorySeries: shown } : { axes: shown[0].axes, gnssAxes: shown[0].gnssAxes }), ...(gnss ? { trajectoryCoordinates: 'gnss' as const, showMap: settings.trajectoryShowMap === true } : {}),
      signalIds: [...new Set(axes.filter((id): id is string => Boolean(id)))],
      equalAspect: settings.trajectoryEqualAspect, showPoints: settings.trajectoryShowPoints !== false,
      showLine: settings.trajectoryShowLine, trajectoryColor: settings.trajectoryColor,
      showGrid: settings.trajectoryShowGrid, connectGaps: settings.trajectoryConnectGaps,
      invert: settings.trajectoryInvert, trajectoryView: settings.trajectoryView && trajectoryViewFrom(settings.trajectoryView), trajectoryViewFit: settings.trajectoryViewFit, coordinateSystem: settings.trajectoryCoordinateSystem,
      trajectoryTrail: settings.trajectoryTrail === 'last-seconds'
        ? { type: 'last-seconds', seconds: settings.trajectoryTrailSeconds ?? 10 }
        : { type: settings.trajectoryTrail ?? 'all' },
      trajectoryCurrentTime, height: view.height,
    }];
  });
}

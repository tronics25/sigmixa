import { reorderComparisonTargets, sampleTimes, setComparisonTargetOffset, snapAnchor, stepAnchor, type ComparisonDefinition } from '../../core/project/comparison';
import { nearestMeasuredSample } from '../../core/timeline/timeline';
import type { ComparisonSeriesDto, ComparisonToExtension, ComparisonToWebview } from '../../extension/comparison/comparisonProtocol';
import type { ReportData } from '../../extension/report/reportData';
import { unpackReportData } from '../../extension/report/reportPacking';
import { setTimeDisplayMode, setTimeReference } from '../shared/timeDisplay';
import { isTimeDisplayMode } from '../../core/time/timeFormat';
import { canedgeValidityDefinition, trajectoryAnalysisSteps, trajectorySourceFromSamples, type TrajectoryData, type TrajectorySamples } from '../../core/trajectory/trajectoryData';
import { crossesSeriesGap } from '../shared/chartSeries';

/**
 * Stands in for the extension inside a standalone report: the comparison page talks to it exactly as it
 * talks to VS Code, and every answer comes from the data embedded in the HTML file. Nothing is fetched.
 */
// The file holds the data packed without loss; it is rebuilt here, before anything is shown.
export const reportData: ReportData = unpackReportData(JSON.parse(document.getElementById('report-data')!.textContent!));
// The log report's table shows times the way the log screen did when the report was made.
setTimeReference(reportData.time?.reference); setTimeDisplayMode(isTimeDisplayMode(reportData.time?.mode) ? reportData.time.mode : undefined);

let comparison: ComparisonDefinition = reportData.comparison;
const seriesByTargetForReport = new Map(reportData.series.map((entry) => [entry.targetId, new Map(entry.items.map((item) => [item.signalId, item]))]));
const targetTimes = new Map<string, number[]>();
const pendingTrajectories = new Map<string, number>();

function send(message: ComparisonToWebview): void { setTimeout(() => window.dispatchEvent(new MessageEvent('message', { data: message })), 0); }
function start(targetId: string): number { return reportData.targets.find((target) => target.id === targetId)?.start ?? 0; }

/** Sample times of one target, used to step the time shift the way the extension steps CAN timestamps. */
function times(targetId: string): number[] {
  let value = targetTimes.get(targetId);
  if (!value) { value = [...new Set([...(seriesByTargetForReport.get(targetId)?.values() ?? [])].flatMap((item) => item.series.samples.map((sample) => sample.timestamp)))].sort((a, b) => a - b); targetTimes.set(targetId, value); }
  return value;
}

type SeriesRequest = Extract<ComparisonToExtension, { type: 'seriesRequest' }>;
async function sendReportTrajectory(message: SeriesRequest, trajectory: NonNullable<SeriesRequest['trajectory']>): Promise<void> {
  pendingTrajectories.set(message.graphId, message.requestId);
  const current = () => pendingTrajectories.get(message.graphId) === message.requestId;
  const limit = Math.min(10_000, Math.max(2, Math.floor(60_000 / Math.max(1, trajectory.axes.length))));
  const seriesByTarget = await Promise.all(reportData.targets.map(async target => {
    const byId = seriesByTargetForReport.get(target.id);
    const embedded = [...(byId?.values() ?? [])];
    const catalog = embedded.map(item => item.series.definition);
    const sources = new Map<string, TrajectorySamples>();
    const get = (id: string) => {
      const saved = sources.get(id); if (saved) return saved;
      const item = byId?.get(id); if (!item) return undefined;
      const series = item.series;
      const flag = canedgeValidityDefinition(series.definition, catalog);
      const flags = flag ? embedded.find(item => item.series.definition.id === flag.id)?.series.samples ?? [] : undefined;
      const source = trajectorySourceFromSamples(series.samples, series.definition.unit, (start, end) => crossesSeriesGap(series.gaps, start, end), flags, item.trajectoryFrames, series.waits && ((start, end) => crossesSeriesGap(series.waits, start, end)));
      sources.set(id, source); return source;
    };
    const bounds = target.kind === 'clip' && target.start !== undefined && target.end !== undefined ? { start: target.start, end: target.end } : undefined;
    const tracks: TrajectoryData[] = [];
    for (const axis of trajectory.axes) {
      const steps = trajectoryAnalysisSteps(axis, trajectory, get, limit, bounds);
      while (current()) {
        const step = steps.next();
        if (step.done) { tracks.push(step.value); break; }
        await new Promise<void>(resolve => setTimeout(resolve, 0));
      }
    }
    return { targetId: target.id, series: [], trajectories: tracks };
  }));
  if (!current()) return;
  pendingTrajectories.delete(message.graphId);
  send({ type: 'series', requestId: message.requestId, graphId: message.graphId, seriesByTarget });
}

function handle(message: ComparisonToExtension): void {
  switch (message.type) {
    case 'ready':
      send({ type: 'init', comparison }); send({ type: 'targets', targets: reportData.targets });
      send({ type: 'catalog', definitions: reportData.definitions, groups: reportData.groups, availability: reportData.availability }); if (reportData.clipSpans?.length) send({ type: 'clipSpans', clips: reportData.clipSpans }); send({ type: 'reload' });
      return;
    case 'seriesRequest': {
      if (message.trajectory) { void sendReportTrajectory(message, message.trajectory); return; }
      const wanted = new Set(message.signalIds);
      send({ type: 'series', requestId: message.requestId, graphId: message.graphId, seriesByTarget: reportData.targets.map((target) => ({ targetId: target.id, series: [...(seriesByTargetForReport.get(target.id)?.values() ?? [])].filter((item: ComparisonSeriesDto) => wanted.has(item.signalId)) })) });
      return;
    }
    case 'measuredSignalsRequest': {
      const series = seriesByTargetForReport.get(message.targetId);
      // The same lookup as the comparison screen: a measured, valid value inside the Clip (or the file), never one outside it.
      const target = reportData.targets.find((item) => item.id === message.targetId);
      const range = target?.kind === 'clip' && target.start !== undefined && target.end !== undefined ? { start: target.start, end: target.end } : undefined;
      const samples = message.signalIds.flatMap((signalId) => { const item = series?.get(signalId); const sample = item ? nearestMeasuredSample(item.series.samples, message.timestamp, range) : undefined; return sample ? [{ signalId, sample }] : []; });
      send({ type: 'measuredSignals', requestId: message.requestId, samples }); return;
    }
    case 'shiftOffset': case 'setOffset': case 'resetOffset': {
      // The same stepping as the comparison screen (it may shift either way, past the first or last time), over the times
      // the report has: its samples.
      const list = times(message.targetId); const base = start(message.targetId); const current = comparison.targets.find((target) => target.id === message.targetId)?.offset ?? 0;
      if (!list.length) return;
      const frameTimes = sampleTimes(list); let anchor = snapAnchor(frameTimes, base + current);
      if (message.type === 'resetOffset') anchor = base;
      else if (message.type === 'setOffset') anchor = snapAnchor(frameTimes, base + message.offset);
      else { const steps = Math.max(1, Math.min(100, Math.floor(message.steps ?? 1))); for (let step = 0; step < steps; step++) anchor = stepAnchor(frameTimes, anchor, message.direction); }
      comparison = setComparisonTargetOffset(comparison, message.targetId, anchor - base); send({ type: 'comparison', comparison }); return;
    }
    case 'reorderTargets': comparison = reorderComparisonTargets(comparison, message.order); send({ type: 'comparison', comparison }); return;
    case 'update': comparison = { ...comparison, ...message.comparison }; return;
    case 'exportAll': case 'saveComparisonImage': {
      if (!message.pngDataUrl) return;
      const link = document.createElement('a'); link.href = message.pngDataUrl; link.download = `${reportData.title.replace(/[\\/:*?"<>|]+/g, '_')}.png`; link.click(); return;
    }
    default: return;
  }
}

(window as unknown as { acquireVsCodeApi: () => unknown }).acquireVsCodeApi = () => ({ postMessage: handle, getState: () => undefined, setState: () => undefined });
document.body.dataset.report = reportData.kind;

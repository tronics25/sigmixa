import { ConditionRunner, findIntervalsOfEach, type Truth } from '../../core/condition/conditionEngine';
import { compareTimes } from '../../core/time/timeLiteral';
import type { TrajectoryData, TrajectoryDataRequest } from '../../core/trajectory/trajectoryData';
/** Visualize's condition search stops after this many intervals. */
export const CONDITION_SEARCH_LIMIT = 10_000;
import { parseCondition, walkCondition, type ConditionNode, type ConditionSignalName } from '../../core/condition/conditionExpression';
import { readCondition } from '../../core/condition/conditionCheck';
import { logSpan } from '../../core/timeline/timeline';
import { conditionCombinations } from '../../core/condition/conditionCombinations';
import { MomentSide, momentSeries, type ConditionLog } from '../../core/condition/conditionMoment';
import { ConditionFrameMatcher, RowCondition } from '../../core/condition/conditionRows';
import { conditionFrameNames, conditionSignalNames, type DefinedFrames } from './conditionNames';
import { decodedExplanation } from '../../core/manual/decodedExplanation';
import { TraceIndex, type TraceSnapshot } from '../../core/frame/traceIndex';
import type { LastFrameDto } from './rawLogProtocol';
import type { DistributionRowDto, FrameIntervalsDto, FrameTimingRowDto, StateRowDto } from './rawLogProtocol';
import { sliceStateRuns, type StateRuns } from '../../core/signal/stateRuns';
import { dropouts, dropoutLimit, estimateSendMode, type SendMode, type SendModeEstimate } from '../../core/timing/sendingPattern';
import type { SignalBreaks } from '../../core/signal/signalStore';
import { estimatedMode, eventFlags, flaggedTimes, intervalSeries, lowerBound, sliceTimes, summarizeTiming, timingSlice, type FrameTimingSummary } from '../../core/frame/frameTiming';
import type { ReportDistributionRow, ReportFrameIntervals, ReportStateRow } from '../report/reportData';
import { mergeDistribution, type DistributionGrid } from '../../core/signal/distribution';
import * as path from 'path';
import * as vscode from 'vscode';
import { describeLogReadError, notifyLogReadError } from '../storage/logReadError';
import type { Diagnostic } from '../../core/diagnostics/diagnostic';
import { DiagnosticTally, type DiagnosticGroup } from '../../core/diagnostics/diagnosticTally';
import { runScan } from './widthScan';
import { finishSteps, watchedSteps } from '../../core/storage/steps';
import { E2EScan } from '../../core/e2e/e2eScan';
import type { E2EIssueDto } from './rawLogProtocol';

import { adjacentInSorted, ChunkedFrameStore, frameMatcher, nearestInSorted, type FrameFilter, type FramePageQuery, type PackedFrameColumns } from '../../core/frame/frameStore';
import { arrayMatches, findTarget, FrameFindScan, matchIndexOf, matchRow, type FindDirection, type FindMatches } from '../../core/frame/frameFind';
import { parseAscFile, type AscParseSummary } from '../../parsers/asc/parseAscStream';
import { parseBlfFile, type BlfParseSummary } from '../../parsers/blf/parseBlf';
import { isCsvLogFileName, parseCsvLogFile } from '../../parsers/csv/parseCsvLog';
import { isMdfFileName, parseMdfFile, seriesLabel, type MdfParseSummary, type MdfSignalSeries } from '../../parsers/mdf/parseMdf';
import { expandMfcToTemp, isMfcFileName, type ExpandedMfc } from '../../parsers/mdf/mfc';
import { canDecodeInParallel, canDecodeStoredInParallel, canLoadInParallel, decodeStoredInParallel, loadAscInParallel, loadBlfInParallel, loadMdfInParallel, parallelLoadSettings, type LoadedChunk, type ParallelLoadOptions } from '../../parsers/parallel/parallelLoad';
import type { PackedSignals } from '../../parsers/parallel/packedFrames';
import { ROW_DONE, ROW_SIGNALS, type DecodeSpec } from '../../parsers/parallel/chunkDecoder';
import type { BusEventRowDto, RawRowDto } from './rawLogProtocol';
import type { ManualFrameDefinition } from '../../core/manual/manualDefinition';
import { createManualDecodeContext, decodeManualDerived, decodeManualFrame, derivedBeforeFilter, formatDecodedSignal, type ManualDecodedSignal } from '../../core/manual/manualDecoder';
import { FrameDefinitions } from '../../core/frame/definitionSet';
import { j1939TemplateOf, matchesByPgn, sharedSignalNames, usesJ1939 } from '../../core/frame/j1939';
import { frameActivation } from '../../core/manual/frameActivation';
import type { CanFrame } from '../../core/frame/canFrame';
import { formatCanId } from '../../core/frame/canId';
import { BUS_EVENT_LABELS, BusEventList, busEventDetail, busEventOf, type BusEvent } from '../../core/frame/busEvent';
import { busEventMatches, busEventsReady, mergedSlice, monotonicRanks, type BusEventFilter, type EventMoments } from '../../core/frame/busEventRows';
import { InMemorySignalStore, type SignalFrameRef } from '../../core/signal/signalStore';
import { PluginFrameTags } from './pluginFrameTags';
import { signalDefinitionFor } from '../../core/manual/manualDefinition';
import { isSignalActive } from '../../core/manual/manualDefinition';
import { extractBits } from '../../core/manual/bits';
import type { SignalDefinition, SignalSample } from '../../core/signal/signal';
import { randomUUID } from 'crypto';
import { createWriteStream } from 'fs';
import { rename, rm } from 'fs/promises';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import type { SigMixaProject } from '../../core/project/schema';
import { PluginHost, type PluginRegistry } from '../../core/plugin/pluginHost';
import { formatCsvSignalValue, formatCsvTimestamp } from '../../core/export/csvNumber';
import { manualAnalysisDelta, type ManualAnalysisDelta } from '../../core/project/analysisDelta';
import { formatExportTime, timeColumnLabel, type TimeDisplayMode, type TimeReference } from '../../core/time/timeFormat';

type LogParseSummary = AscParseSummary | BlfParseSummary | MdfParseSummary;

export type DocumentUpdate =
  | { readonly type: 'progress'; readonly frames: number; readonly bytesRead: number; readonly totalBytes: number }
  | { readonly type: 'sourceDiagnostics'; readonly groups: readonly DiagnosticGroup[]; readonly total: number }
  | { readonly type: 'analysisDiagnostics'; readonly groups: readonly DiagnosticGroup[]; readonly total: number }
  | { readonly type: 'analysisProgress'; readonly processed: number; readonly total: number }
  /** More frames were read for the RAW filter; `complete` once all were. */
  | { readonly type: 'searchProgress'; readonly complete: boolean }
  /** More frames were read for the RAW Log's find (`complete` once all were). */
  | { readonly type: 'findProgress'; readonly complete: boolean }
  | { readonly type: 'analysisComplete'; readonly processed: number; readonly cancelled: boolean }
  | { readonly type: 'timeReference'; readonly reference: TimeReference }
  /** The E2E check found more failed frames, or finished after its settings changed: E2E marks are asked again. */
  | { readonly type: 'e2e' }
  /** The log's bus events changed (more were read): the list is asked for again. */
  | { readonly type: 'busEvents'; readonly total: number }
  | { readonly type: 'complete'; readonly summary: LogParseSummary };

/** Bus events listed under the RAW log at most (the RAW log itself pages through all of them). */
export const BUS_EVENT_LIST_LIMIT = 5000;

const LAST_FRAME_REFRESH_MS = 1000;
/** Shortest time between progress updates while a log is read. */
const PROGRESS_MS = 250;
/** One background step of a RAW filter over a large log. */
const SEARCH_STEP_MS = 30;
/** How long a find request reads frames itself before the rest is read in the background. */
const FIND_REQUEST_MS = 40;

/** Where a find stands: matches found (all of them once `complete`), and the match gone to or the one at the row asked about. */
export interface FindResult { readonly total: number; readonly complete: boolean; readonly index?: number; readonly row?: number }

const NO_READING: { readonly names?: readonly ConditionSignalName[]; readonly moments?: EventMoments } = {};

export class RawLogDocument implements vscode.CustomDocument {
  readonly store = new ChunkedFrameStore();
  readonly fileName: string;
  private readonly abortController = new AbortController();
  private readonly updates = new vscode.EventEmitter<DocumentUpdate>();
  readonly onDidUpdate = this.updates.event;
  private parsing = true;
  /** Parser, External CSV and storage findings, grouped; positions are source lines. */
  private sourceDiagnostics = new DiagnosticTally('line');
  private sourceDiagnosticsPublishedAt = 0;
  /** Error and overload frames and error state changes the log recorded, in time order. */
  readonly busEvents = new BusEventList();
  private busEventsPublishedAt = 0;
  private busEventRanks?: { readonly key: string; readonly indexes: readonly number[]; readonly ranks: Int32Array };
  /** Decode and Plugin findings for every analysed frame, independent of which rows the RAW view has loaded. */
  private analysisDiagnostics = new DiagnosticTally();
  private analysisDiagnosticsPublishedAt = 0;
  private lastFrameIndex?: TraceIndex;
  private lastSignalGeneration = -1;
  private lastSignalStore?: InMemorySignalStore;
  private lastFrameGeneration = -1;
  private lastFrameBuiltAt = 0;
  /** How long the last Trace index took to build: on a large log it is rebuilt less often while loading, so loading keeps most of the time. */
  private lastFrameBuildMs = 0;
  private traceBuild?: Promise<void>;
  private disposed = false;
  private progressAt = -Infinity; private servedMs = 0; private reserveAt = 0;
  /** Advanced when the project changes, so a Trace index being built for the previous one is dropped. */
  private traceEpoch = 0;
  private searchStep?: NodeJS.Immediate; private searchNotifiedAt = 0;
  private findStepHandle?: NodeJS.Immediate; private findNotifiedAt = 0;
  private lastSearchTags?: { readonly frame: CanFrame; readonly revision: number; readonly tags: readonly string[] };
  private projectRevision = -1;
  private analysisRevision = -1;
  private currentProject: SigMixaProject;
  private analyzedProject: SigMixaProject;
  private definitions = new FrameDefinitions({ frames: [] });
  private analysisDefinitions = new FrameDefinitions({ frames: [] });
  private pluginHost: PluginHost;
  /** What Plugins decoded from each frame they handled, as the RAW log shows it: kept for every frame, so old frames show their values too. */
  private pluginDisplay = new PluginFrameTags((frame) => this.signalStore.pluginSamplesOfFrame(frame));
  private widthCache?: { readonly key: string; readonly frames: Promise<readonly CanFrame[]> };
  private displayCache = new Map<string, ReturnType<RawLogDocument['buildDisplay']>>();
  private displayRevision = 0;
  private readonly channels = new Set<number>();
  private signalStore = this.newSignalStore();
  private trajectoryCache?: { readonly store: InMemorySignalStore; readonly generation: number; readonly frames: number; readonly revision: number; readonly results: Map<string, readonly TrajectoryData[]> };
  private manualDecodeContexts = new Map<string, ReturnType<typeof createManualDecodeContext>>();
  private analysisToken = 0;
  private analysisRunning = false;
  private parseTask: Promise<LogParseSummary>;
  private workerSpec?: WorkerSpec;
  private readErrorMessage?: string;
  private reference?: TimeReference;
  /** Measured signals stored in an MF4 log: added to the Signal store with External CSV sources, after the frames. */
  private mdfSignals: readonly MdfSignalSeries[] = [];
  /** A CANedge .MFC log's expanded MF4 copy (read in its place), removed when the document closes. */
  private expandedMfc?: ExpandedMfc;
  /** The E2E check of the frames, run in steps as frames come and whenever the E2E settings change. */
  private readonly e2e = new E2EScan();
  private e2eTask?: Promise<void>;
  private e2eEpoch = 0;
  private e2eNotified = { epoch: 0, failures: 0 };

  /** `filePath`: the log file itself (`uri` names what is opened: the log from some place, or one of its Clips). */
  constructor(readonly uri: vscode.Uri, readonly filePath: string, project: SigMixaProject, revision: number, private readonly pluginRegistry: PluginRegistry, readonly scope?: { readonly start: number; readonly end: number }) {
    this.currentProject = project;
    this.analyzedProject = project;
    this.analysisRevision = revision;
    this.fileName = path.basename(filePath);
    this.pluginHost = new PluginHost(pluginRegistry, [], [], []);
    this.setProject(project, revision);
    this.analysisDefinitions = new FrameDefinitions(project);
    this.pluginHost.dispose();
    this.pluginHost = new PluginHost(pluginRegistry, project.frames, project.plugins, project.pluginBindings);
    this.registerSignalDefinitions(this.signalStore, project.frames);
    const sourceId = uri.toString();
    const common = {
      sourceId,
      signal: this.abortController.signal,
      onDiagnostics: (diagnostics: readonly Diagnostic[]) => {
        // Bus events come with the diagnostics, in order; they are listed apart and not counted as diagnostics.
        let rest: Diagnostic[] | undefined;
        for (const [index, item] of diagnostics.entries()) {
          const event = busEventOf(item);
          if (event) { this.busEvents.add(event); rest ??= diagnostics.slice(0, index); } else rest?.push(item);
        }
        if (rest) this.publishBusEvents();
        const remaining = rest ?? diagnostics;
        if (remaining.length) this.addSourceDiagnostics(remaining);
      },
      onTimeReference: (reference: TimeReference) => { this.reference = reference; this.updates.fire({ type: 'timeReference', reference }); },
      onProgress: (progress: { readonly framesParsed: number; readonly bytesRead: number; readonly totalBytes: number }) => {
        // Once the rate of frames per byte is known, room is made for the whole log's rows and samples at once, and again
        // (as far as more is needed) at an eighth, a quarter, half and three quarters of the log, so columns of tens of millions of entries
        // are not copied again and again as they grow, each time pausing everything.
        if (progress.framesParsed >= 50_000 && progress.bytesRead > 0 && progress.bytesRead >= this.reserveAt && progress.totalBytes > progress.bytesRead) {
          // Never more than one row per frame, and at first at most 8 Signals per row in advance, so an unusual start of the
          // log cannot make room for far more than the log holds; anything beyond grows as usual.
          const scale = progress.totalBytes / progress.bytesRead * 1.03;
          this.signalStore.reserveScaled(scale, this.store.size, this.reserveAt ? Infinity : 8);
          this.reserveAt = [progress.totalBytes / 8, progress.totalBytes / 4, progress.totalBytes / 2, progress.totalBytes * 3 / 4, Infinity].find((at) => at > progress.bytesRead)!;
        }
        // At most every PROGRESS_MS, and no sooner than four times what the screens took to refresh since the last one.
        const now = performance.now();
        if (now - this.progressAt < Math.max(PROGRESS_MS, 4 * this.servedMs)) return;
        this.progressAt = now; this.servedMs = 0;
        this.updates.fire({ type: 'progress', frames: progress.framesParsed, bytesRead: progress.bytesRead, totalBytes: progress.totalBytes });
        this.scheduleE2E();
      },
    };
    // A large log is read and decoded on worker threads, a piece at a time; its pieces are stored here in file order.
    const parallel: ParallelLoadOptions = { ...common, decodeSpec: () => this.decodeSpec(), onChunk: (chunk) => this.storeChunk(chunk) };
    const sequential = {
      ...common,
      onFrames: (frames: readonly CanFrame[]) => {
        for (const frame of frames) this.channels.add(frame.channel);
        const first = this.store.size;
        this.store.append(frames);
        this.decodeInto(this.signalStore, frames, first);
        this.publishAnalysisDiagnostics(this.analysisDiagnostics);
      },
    };
    const onSignals = (series: readonly MdfSignalSeries[]) => {
      this.mdfSignals = series; this.measuredTimes = undefined;
      let start = Infinity; let end = -Infinity;
      for (const item of series) for (const time of item.times) if (Number.isFinite(time)) { if (time < start) start = time; if (time > end) end = time; }
      if (start <= end) this.mdfRange = { start, end };
    };
    // `logPath`: the file read, the log itself or (for a CANedge .MFC log) its expanded MF4 copy.
    const read = (logPath: string): Promise<LogParseSummary> => {
      // MDF records are read here, in order; a large log's frames are decoded on worker threads meanwhile.
      const mdf = isMdfFileName(logPath); const csv = isCsvLogFileName(logPath); const blf = path.extname(logPath).toLowerCase() === '.blf';
      const inParallel = csv ? false : mdf ? canDecodeInParallel(logPath) : canLoadInParallel(logPath);
      // A CSV log holds measured signals only, as an MDF file without frames: read here, its columns as Signals.
      return csv ? parseCsvLogFile(logPath, { ...sequential, onSignals }) : mdf ? (inParallel ? loadMdfInParallel(logPath, { ...parallel, onSignals }) : parseMdfFile(logPath, { ...sequential, onSignals })) : blf ? (inParallel ? loadBlfInParallel(logPath, parallel) : parseBlfFile(logPath, sequential))
        : (inParallel ? loadAscInParallel(logPath, parallel) : parseAscFile(logPath, sequential));
    };
    // A CANedge compressed log is expanded to a temporary MF4 file first, kept while the document is open.
    const parse: Promise<LogParseSummary> = isMfcFileName(filePath)
      ? expandMfcToTemp(filePath, { signal: this.abortController.signal, onProgress: ({ bytesRead, totalBytes }) => common.onProgress({ framesParsed: 0, bytesRead, totalBytes }) }).then((expanded) => {
        if (!expanded) return { bytesRead: 0, totalBytes: 0, linesRead: 0, framesParsed: 0, diagnostics: 0, cancelled: true } satisfies MdfParseSummary;
        this.expandedMfc = expanded;
        if (this.disposed) { void this.removeExpandedMfc(); return { bytesRead: 0, totalBytes: 0, linesRead: 0, framesParsed: 0, diagnostics: 0, cancelled: true } satisfies MdfParseSummary; }
        return read(expanded.filePath);
      })
      : read(filePath);
    this.parseTask = parse.then(async (summary) => {
      this.parsing = false;
      if (!summary.cancelled) this.appendMeasured(this.signalStore);
      // On a large log, giving back the columns' spare room takes seconds: it is done in steps afterwards.
      const store = this.signalStore; store.finalize({ deferTrim: true }); void runScan(store.trimSteps());
      this.publishAnalysisDiagnostics(this.analysisDiagnostics, true);
      if (this.busEvents.dropped) this.addSourceDiagnostics([{ id: `${sourceId}:bus-event-limit`, source: 'parser', code: 'BUS_EVENT_LIMIT', severity: 'warning', message: `The log has more than ${this.busEvents.limit.toLocaleString('en-US')} bus events; the ${this.busEvents.dropped.toLocaleString('en-US')} after them are not listed.`, location: { sourceId } }]);
      this.publishSourceDiagnostics(true); this.publishBusEvents(true);
      const completeSummary = { ...summary, diagnostics: this.sourceDiagnostics.total };
      this.updates.fire({ type: 'complete', summary: completeSummary });
      this.scheduleE2E();
      return completeSummary;
    }, (error: Error) => {
      this.parsing = false;
      const diagnostic: Diagnostic = {
        id: `${sourceId}:fatal`, source: 'parser', code: 'LOG_READ_FAILED', severity: 'error',
        message: describeLogReadError(error, filePath), location: { sourceId },
      };
      this.readErrorMessage = diagnostic.message;
      notifyLogReadError(error, filePath);
      this.addSourceDiagnostics([diagnostic]); this.publishSourceDiagnostics(true);
      const summary = { bytesRead: 0, totalBytes: 0, linesRead: 0, framesParsed: this.store.size, diagnostics: this.sourceDiagnostics.total, cancelled: false };
      this.updates.fire({ type: 'complete', summary });
      return summary;
    });
  }

  get isParsing(): boolean { return this.parsing; }
  /** The log's span (`wholeRange`) inside an opened Clip. */
  get timelineRange(): { readonly start: number; readonly end: number } | undefined { const range = this.wholeRange(); return range && intersectRange(range, this.scope); }
  /** The log's span: its frames, bus events and measured values (of an MDF or CSV log) together, before any Clip limits it. */
  private wholeRange(): { readonly start: number; readonly end: number } | undefined { return logSpan(this.store.timeRange, this.busEvents.timeRange, this.mdfRange); }
  /** Every time a measured signal has a sample, sorted, once (for stepping through a log without frames). */
  private measuredTimes?: Float64Array;
  private measuredTimeList(): Float64Array {
    if (this.measuredTimes) return this.measuredTimes;
    let count = 0; for (const item of this.mdfSignals) count += item.times.length;
    const all = new Float64Array(count); let at = 0;
    for (const item of this.mdfSignals) for (const time of item.times) if (Number.isFinite(time)) all[at++] = time;
    const sorted = all.subarray(0, at).sort(); let unique = 0;
    for (let index = 0; index < sorted.length; index++) if (index === 0 || sorted[index] !== sorted[unique - 1]) sorted[unique++] = sorted[index];
    return this.measuredTimes = sorted.slice(0, unique);
  }
  /** The time range of an MDF log's measured signals, worked out once they are read. */
  private mdfRange?: { readonly start: number; readonly end: number };
  get diagnosticCount(): number { return this.sourceDiagnostics.total; }
  get sourceDiagnosticGroups(): readonly DiagnosticGroup[] { return this.sourceDiagnostics.snapshot(); }
  get analysisDiagnosticGroups(): readonly DiagnosticGroup[] { return this.labelDiagnosticGroups(this.analysisDiagnostics.snapshot()); }
  private labelDiagnosticGroups(groups: readonly DiagnosticGroup[]): DiagnosticGroup[] {
    const labels = new Map(this.currentProject.frames.map((frame) => [frame.id, `${formatCanId(frame.canId, frame.extended)}${frame.name ? ` ${frame.name}` : ''}`]));
    return groups.map((group) => group.definitionId && labels.has(group.definitionId) ? { ...group, subject: labels.get(group.definitionId) } : group);
  }
  get analysisDiagnosticCount(): number { return this.analysisDiagnostics.total; }
  get channelValues(): readonly number[] { return [...this.channels].sort((left, right) => left - right); }
  get isAnalyzing(): boolean { return this.analysisRunning; }
  whenReady(): Promise<LogParseSummary> { return this.parseTask; }
  /** Where the log's timestamps sit on its recording clock; undefined while unknown or when the file does not say. */
  get timeReference(): TimeReference | undefined { return this.reference; }
  /** The log's last timestamp (its frames, bus events and measured values, a Clip's whole file included), by which a condition's time of day past midnight is read. */
  get timeEnd(): number | undefined { return this.wholeRange()?.end; }
  private exportTime(timestamp: number, mode: TimeDisplayMode | undefined, seconds: (value: number) => string): string { return formatExportTime(timestamp, mode ?? 'datetime', this.reference, seconds); }
  /**
   * CSV seconds. Measured on a recording clock (around 1.7e9) they hold about 0.2 µs, so they are written to the µs,
   * without the digits of binary rounding. Logs without a start keep every digit, as before.
   */
  private readonly csvSeconds = (value: number): string => this.reference ? trimmedMicroseconds(value) : formatCsvTimestamp(value);
  private exportTimeLabel(mode: TimeDisplayMode | undefined): string { return timeColumnLabel(mode ?? 'datetime', this.reference); }
  /** Why the log could not be read, when reading failed (explained for the user). */
  get readError(): string | undefined { return this.readErrorMessage; }

  /** `find`: the find bar's search; the rows it matches are marked `found`. */
  query(query: FramePageQuery, project: SigMixaProject, revision: number, find?: FrameFilter): { rows: RawRowDto[]; offset: number; total: number; events: number; generation: number; complete?: boolean } { return this.serving(() => this.queryNow(query, project, revision, find)); }

  private queryNow(query: FramePageQuery, project: SigMixaProject, revision: number, find?: FrameFilter): { rows: RawRowDto[]; offset: number; total: number; events: number; generation: number; complete?: boolean } {
    this.setProject(project, revision);
    const page = this.mergedPage(query);
    if (page.complete === false && !page.waiting) this.continueSearch();
    const found = find && this.marksReady(find, page.items) ? this.findTests(find) : undefined;
    return { offset: page.offset, total: page.total, events: page.events, generation: page.generation, ...(page.complete === undefined ? {} : { complete: page.complete }), rows: page.items.map((item) => {
      const row = 'frame' in item ? this.toRow(item.frame) : this.toEventRow(item.event, item.index);
      return found && ('frame' in item ? found.frame(item.frame) : found.event(item.index)) ? { ...row, found: true } : row;
    }) };
  }

  /** Whether the find can mark these rows now; if not, the log is read on for it and the screen asks for the rows again. */
  private marksReady(find: FrameFilter, items: readonly ({ readonly frame: CanFrame } | { readonly event: BusEvent })[]): boolean {
    let last = -1; let events = false;
    for (const item of items) { if ('frame' in item) last = Math.max(last, this.store.ordinalOf(item.frame) ?? -1); else events = true; }
    // Asked again at every step: the definitions may change meanwhile.
    return this.prepared('marks', (deadline) => (last < 0 || (this.queryContext(find).condition?.ready(last, deadline) ?? true)) && (!events || this.eventsReady(find, deadline)), () => this.updates.fire({ type: 'searchProgress', complete: true }));
  }

  /** What a screen waits for while the log is read for a condition (`prepared`). */
  private readonly preparing = new Map<'page' | 'marks' | 'find', { readonly ready: (deadline: number) => boolean; readonly done: () => void }>();
  /** True when `ready` is done within this request; otherwise it goes on in short steps, then `done` tells the screen. */
  private prepared(purpose: 'page' | 'marks' | 'find', ready: (deadline: number) => boolean, done: () => void): boolean {
    if (ready(performance.now() + SEARCH_STEP_MS)) { this.preparing.delete(purpose); return true; }
    const running = this.preparing.has(purpose); this.preparing.set(purpose, { ready, done }); if (running) return false;
    const step = () => {
      const job = this.preparing.get(purpose); if (!job || this.disposed) return;
      if (!job.ready(performance.now() + SEARCH_STEP_MS)) { setImmediate(step); return; }
      this.preparing.delete(purpose); job.done();
    };
    setImmediate(step); return false;
  }
  /** Reads the log for the values a filter asks for at the bus events. */
  private eventsReady(filter: BusEventFilter | undefined, deadline: number): boolean {
    if (!this.busEvents.length || !filter?.condition?.trim()) return true;
    const { names, moments } = this.eventReading(); return busEventsReady(filter, names, this.reference, this.wholeRange()?.end, moments, deadline);
  }

  /** Whether a frame (and a bus event, by its index in `busEvents.all()`) matches the find bar's search. */
  private findTests(find: FrameFilter): { readonly frame: (frame: CanFrame) => boolean; readonly event: (index: number) => boolean } {
    const matcher = this.findFrameTest(find);
    const { names, moments } = find.condition?.trim() ? this.eventReading() : NO_READING; const end = this.wholeRange()?.end; const all = this.busEvents.all();
    return {
      frame: (frame) => matcher(this.store.ordinalOf(frame) ?? -1, () => frame),
      event: (index) => all[index] !== undefined && busEventMatches(all[index], find, names, this.reference, end, moments),
    };
  }

  /** The find's test of a frame: as the filter would keep it (asking for bus events, no frame). */
  private findFrameTest(find: FrameFilter, context = this.queryContext(find)): (ordinal: number, frame: () => CanFrame | undefined) => boolean {
    if ((find as BusEventFilter).busEvents) return () => false;
    return frameMatcher(find, context) ?? (() => true);
  }

  /** The RAW Log's find inside its filter, made again when either changes (see `rawFindState`). */
  private rawFindState?: {
    readonly key: string; readonly find: FrameFilter; readonly scan?: FrameFindScan;
    /** The events visible under the filter, as indexes in `busEvents.all()`. */
    readonly listed: readonly number[];
    eventRows?: { readonly frameCount: number; readonly ranks: Int32Array; readonly matches: FindMatches };
  };

  /**
   * The RAW Log's find: the rows (as the filter lists them, bus events included) the search matches, how many, and the
   * match to go to from row `from` (`count`: only which match `from` is). Frames are read in steps: what is not read
   * within this request is read in the background, telling the screen (`findProgress`) as matches are found.
   */
  rawFind(request: { readonly filter?: FrameFilter; readonly find: FrameFilter; readonly from?: number; readonly direction: FindDirection | 'count' }, project: SigMixaProject, revision: number): FindResult {
    return this.serving(() => {
      this.setProject(project, revision);
      const scoped = this.scopedFilter(request.filter) as BusEventFilter | undefined;
      if (!this.prepared('find', (deadline) => this.eventsReady(scoped, deadline) && this.eventsReady(request.find, deadline), () => this.updates.fire({ type: 'findProgress', complete: false }))) return { total: 0, complete: false };
      const state = this.rawFindScan(request.filter, request.find);
      const complete = state.scan?.step(FIND_REQUEST_MS) ?? true;
      if (!complete) this.continueFind();
      // In a mixed list even an already found event can move until the scan knows its frame rank.
      if (!complete && state.listed.length) return { total: state.scan!.count, complete: false };
      const { matches, rowCount } = this.rawFindMatches(state);
      return findResult(matches, rowCount, complete && !this.parsing, request.from, request.direction);
    });
  }

  /** The find bar was closed: its scan is dropped. */
  closeFind(): void { this.rawFindState = undefined; this.preparing.delete('find'); this.preparing.delete('marks'); if (this.findStepHandle) { clearImmediate(this.findStepHandle); this.findStepHandle = undefined; } }

  private rawFindScan(filter: FrameFilter | undefined, find: FrameFilter): NonNullable<RawLogDocument['rawFindState']> {
    const scoped = this.scopedFilter(filter) as BusEventFilter | undefined; const frames = this.frameFilter(scoped);
    const filterContext = this.queryContext(frames); const findContext = this.queryContext(this.frameFilter(find));
    // While the log is read the scan goes on over the frames that come; once read, a changed log is searched again.
    const key = JSON.stringify([scoped ?? {}, find, filterContext.cacheKey, findContext.cacheKey, this.parsing ? 'parsing' : this.store.generation, this.busEvents.generation]);
    if (this.rawFindState?.key === key) return this.rawFindState;
    const listed = this.busEvents.length ? this.listedBusEvents(scoped) : [];
    const scan = scoped?.busEvents ? undefined : new FrameFindScan(this.store, frameMatcher(frames, filterContext), this.findFrameTest(find, findContext), listed.length > 0,
      (ordinal, deadline) => [filterContext, findContext].every(({ condition }) => condition?.ready?.(ordinal, deadline) ?? true));
    this.rawFindState = { key, find, scan, listed };
    return this.rawFindState;
  }

  /** The find's matches as rows of the RAW Log: frames' rows shift past the bus events listed before them. */
  private rawFindMatches(state: NonNullable<RawLogDocument['rawFindState']>): { readonly matches: FindMatches; readonly rowCount: number } {
    const { scan, listed } = state;
    const frameCount = scan?.filtered ?? 0;
    if (!listed.length) return {
      matches: scan ? { length: scan.count, lowerBound: (row) => scan.lowerBound(row), row: (index) => scan.rowAt(index) } : arrayMatches([]),
      rowCount: frameCount,
    };
    if (state.eventRows?.frameCount !== frameCount) {
      const all = this.busEvents.all();
      const ranks = Int32Array.from(listed, (index) => scan?.eventRank(all[index].timestamp) ?? 0);
      monotonicRanks(ranks);
      const test = this.findTests(state.find).event;
      const matches = arrayMatches(listed.flatMap((index, at) => test(index) ? [ranks[at] + at] : []));
      state.eventRows = { frameCount, ranks, matches };
    }
    const { ranks, matches: events } = state.eventRows;
    if (!scan) return { matches: events, rowCount: ranks.length };
    // Event j is row rank(j) + j, so a frame of rank r follows every event whose rank is at most r.
    const frameRow = (rank: number) => { let low = 0; let high = ranks.length; while (low < high) { const middle = (low + high) >>> 1; if (ranks[middle] <= rank) low = middle + 1; else high = middle; } return rank + low; };
    const framesBefore = (row: number) => { let low = 0; let high = scan.count; while (low < high) { const middle = (low + high) >>> 1; if (frameRow(scan.rowAt(middle)) < row) low = middle + 1; else high = middle; } return low; };
    return { matches: { length: scan.count + events.length, lowerBound: (row) => framesBefore(row) + events.lowerBound(row) }, rowCount: frameCount + ranks.length };
  }

  /** Reads the rest of the log for the RAW Log's find in short steps, telling the screen as matches are found. */
  private continueFind(): void {
    if (this.findStepHandle) return;
    const step = () => {
      this.findStepHandle = undefined; const scan = this.rawFindState?.scan; if (!scan || this.disposed) return;
      const complete = scan.step(SEARCH_STEP_MS); const now = Date.now();
      if (complete || now - this.findNotifiedAt >= 250) { this.findNotifiedAt = now; this.updates.fire({ type: 'findProgress', complete }); }
      if (!complete) this.findStepHandle = setImmediate(step);
    };
    this.findStepHandle = setImmediate(step);
  }

  /** The RAW filter without the bus events choice, for the frames; undefined when nothing is left. */
  private frameFilter(filter: BusEventFilter | undefined): FrameFilter | undefined {
    if (!filter) return undefined;
    const { busEvents: _busEvents, ...rest } = filter;
    return Object.keys(rest).length ? rest : undefined;
  }

  /**
   * Rows `offset`… of the RAW log: the frames the filter shows, with each bus event it shows after the frames up to its
   * time (or the events alone when it asks for them). `wait`: the filter is applied as far as the rows need, however long.
   */
  private mergedPage(query: FramePageQuery, wait = false): { readonly items: readonly ({ readonly frame: CanFrame } | { readonly event: BusEvent; readonly index: number })[]; readonly offset: number; readonly total: number; readonly events: number; readonly generation: number; readonly complete?: boolean; /** The bus events are not decided yet: the screen is told once they are. */ readonly waiting?: true } {
    const scoped = this.scopedFilter(query.filter) as BusEventFilter | undefined; const filter = this.frameFilter(scoped); const context = this.queryContext(filter);
    const offset = Math.max(0, Math.floor(query.offset)); const limit = Math.min(2000, Math.max(1, Math.floor(query.limit)));
    const all = this.busEvents.all();
    const waiting = !wait && !this.prepared('page', (deadline) => this.eventsReady(scoped, deadline), () => this.updates.fire({ type: 'searchProgress', complete: true }));
    if (scoped?.busEvents) {
      if (waiting) return { offset, total: 0, events: 0, generation: this.store.generation, complete: false, waiting, items: [] };
      const listed = this.listedBusEvents(scoped);
      return { offset, total: listed.length, events: listed.length, generation: this.store.generation, items: listed.slice(offset, offset + limit).map((index) => ({ event: all[index], index })) };
    }
    if (!this.busEvents.length) {
      const page = this.store.query({ offset, limit, filter }, context, { wait });
      return { offset, total: page.total, events: 0, generation: page.generation, ...(page.complete === undefined ? {} : { complete: page.complete }), items: page.rows.map((frame) => ({ frame })) };
    }
    // The filter is applied as far as these rows need first, so the events are placed among the frames found.
    const probe = this.store.query({ offset, limit, filter }, context, { wait });
    if (waiting) return { offset, total: probe.total, events: 0, generation: probe.generation, complete: false, ...(probe.complete === false ? {} : { waiting }), items: probe.rows.map((frame) => ({ frame })) };
    const { indexes, ranks } = this.busEventPlaces(scoped, probe.total);
    const slice = mergedSlice(ranks, probe.total, offset, limit);
    const frameCount = slice.items.filter((item) => 'frame' in item).length;
    const frames = frameCount ? this.store.query({ offset: slice.frameOffset, limit: frameCount, filter }, context, { wait }).rows : [];
    const items: ({ frame: CanFrame } | { event: BusEvent; index: number })[] = []; let next = 0;
    for (const item of slice.items) {
      if ('event' in item) items.push({ event: all[indexes[item.event]], index: indexes[item.event] });
      else if (next < frames.length) items.push({ frame: frames[next++] });
    }
    return { offset, total: probe.total + indexes.length, events: indexes.length, generation: probe.generation, ...(probe.complete === undefined ? {} : { complete: probe.complete }), items };
  }

  /** The indexes (in `busEvents.all()`) of the events the RAW filter shows. */
  private listedBusEvents(filter: BusEventFilter | undefined): readonly number[] {
    // The same events are asked for at every step of a search.
    const key = JSON.stringify([filter ?? {}, this.conditionKey(), this.busEvents.generation]); if (this.eventsListed?.key === key) return this.eventsListed.listed;
    const all = this.busEvents.all(); const listed: number[] = [];
    // The condition's Signals are resolved as for the frames, so a Signal named Rx or Tx is not read as a direction.
    const { names, moments } = filter?.condition?.trim() ? this.eventReading() : NO_READING;
    const end = this.wholeRange()?.end;
    for (let index = 0; index < all.length; index++) if (busEventMatches(all[index], filter, names, this.reference, end, moments)) listed.push(index);
    this.eventsListed = { key, listed }; return listed;
  }
  private eventsListed?: { readonly key: string; readonly listed: readonly number[] };

  /** The events the filter shows and, for each, the frames it shows at or before its time (the last page query's filter). */
  private busEventPlaces(scoped: BusEventFilter | undefined, matched: number): { readonly indexes: readonly number[]; readonly ranks: Int32Array } {
    const key = JSON.stringify([scoped ?? {}, this.store.generation, this.busEvents.generation, matched, this.projectRevision, this.signalStore.generation]);
    if (this.busEventRanks?.key === key) return this.busEventRanks;
    const all = this.busEvents.all(); const indexes = this.listedBusEvents(scoped);
    const ranks = new Int32Array(indexes.length);
    for (let index = 0; index < indexes.length; index++) ranks[index] = Math.min(matched, this.store.rankAtTime(all[indexes[index]].timestamp));
    monotonicRanks(ranks);
    this.busEventRanks = { key, indexes, ranks }; return this.busEventRanks;
  }

  /** The RAW log row of the bus event with id `eventId` (as the list gives it) under `filter`; undefined when the filter hides it. */
  busEventRow(eventId: number, filter: FrameFilter | undefined, project: SigMixaProject, revision: number): number | undefined {
    this.setProject(project, revision);
    const index = this.busEvents.positionOf(eventId); if (index === undefined) return undefined;
    const scoped = this.scopedFilter(filter) as BusEventFilter | undefined; const frames = this.frameFilter(scoped);
    if (scoped?.busEvents) { const listed = this.listedBusEvents(scoped).indexOf(index); return listed < 0 ? undefined : listed; }
    // Every frame up to the event's time is matched first, so its place is exact.
    const event = this.busEvents.all()[index]; if (!event) return undefined;
    const context = this.queryContext(frames);
    let probe = this.store.query({ offset: 0, limit: 1, filter: frames }, context);
    // A filter still being applied is applied further while every frame it found so far is at or before the event.
    while (probe.complete === false && this.store.rankAtTime(event.timestamp) >= probe.total) probe = this.store.query({ offset: probe.total + 50_000, limit: 1, filter: frames }, context, { wait: true });
    const { indexes, ranks } = this.busEventPlaces(scoped, probe.total);
    const at = indexes.indexOf(index);
    return at < 0 ? undefined : ranks[at] + at;
  }

  /**
   * The log's bus events (the first BUS_EVENT_LIST_LIMIT in the Clip's range), each with the frames just before and just after
   * it on its channel.
   */
  busEventList(): { readonly rows: readonly BusEventRowDto[]; readonly total: number } {
    const all = this.busEvents.all(); const rows: BusEventRowDto[] = []; let total = 0;
    const neighbour = (frame: CanFrame | undefined, time: number) => frame && { canId: formatCanId(frame.canId, frame.extended), deltaMs: (frame.timestamp - time) * 1000, name: this.frameName(this.definitions.lookup(frame.canId, frame.extended, frame.channel), frame.canId) };
    for (let index = 0; index < all.length; index++) {
      const event = all[index];
      if (this.scope && (compareTimes(event.timestamp, this.scope.start, this.reference) < 0 || compareTimes(event.timestamp, this.scope.end, this.reference) > 0)) continue;
      total++; if (rows.length >= BUS_EVENT_LIST_LIMIT) continue;
      const before = neighbour(this.store.frameNearTime(event.timestamp, event.channel, -1), event.timestamp);
      const after = neighbour(this.store.frameNearTime(event.timestamp, event.channel, 1), event.timestamp);
      rows.push({ index: this.busEvents.idAt(index), time: event.timestamp, channel: event.channel, kind: event.kind, label: BUS_EVENT_LABELS[event.kind], canId: event.canId === undefined ? '' : formatCanId(event.canId, event.extended ?? false), detail: busEventDetail(event), ...(event.direction ? { direction: event.direction } : {}), ...(event.tec === undefined ? {} : { tec: event.tec }), ...(event.rec === undefined ? {} : { rec: event.rec }), ...(before ? { before } : {}), ...(after ? { after } : {}) });
    }
    return { rows, total };
  }

  /** Throttled while parsing; `force` publishes the settled result. */
  private publishBusEvents(force = false): void {
    const now = Date.now();
    if (!force && now - this.busEventsPublishedAt < 1000) return;
    this.busEventsPublishedAt = now;
    this.updates.fire({ type: 'busEvents', total: this.busEvents.length });
  }

  private toEventRow(event: BusEvent, position: number): RawRowDto {
    const index = this.busEvents.idAt(position);
    const detail = busEventDetail(event);
    const content = [detail, event.tec === undefined ? '' : `TEC ${event.tec}`, event.rec === undefined ? '' : `REC ${event.rec}`].filter(Boolean).join(' · ');
    return {
      id: `bus:${index}`, time: event.timestamp, direction: event.direction ?? '', canId: event.canId === undefined ? '' : formatCanId(event.canId, event.extended ?? false),
      canIdValue: event.canId ?? -1, extended: event.extended ?? false, decoded: false, name: BUS_EVENT_LABELS[event.kind], channel: event.channel,
      dlc: -1, length: -1, rawContent: content, decodedContent: '', diagnostics: [], busEvent: { index, kind: event.kind },
    };
  }

  /** Reads the rest of the log for the RAW filter in short steps, telling the screen as matches are found. */
  private continueSearch(): void {
    if (this.searchStep) return;
    const step = () => {
      this.searchStep = undefined;
      // The Trace waits for its index, so the search lets it finish first.
      if (this.traceBuild) { void this.traceBuild.then(() => { if (!this.disposed && !this.searchStep) this.searchStep = setImmediate(step); }); return; }
      const complete = this.store.continueScan(SEARCH_STEP_MS); const now = Date.now();
      if (complete || now - this.searchNotifiedAt >= 250) { this.searchNotifiedAt = now; this.updates.fire({ type: 'searchProgress', complete }); }
      if (!complete) this.searchStep = setImmediate(step);
    };
    this.searchStep = setImmediate(step);
  }

  /** Rows that together hold the widest text of every column, from all frames the filter shows. Every frame is read; a large log is read in steps so other work keeps running. */
  async widthRows(query: Omit<FramePageQuery, 'offset' | 'limit'>, project: SigMixaProject, revision: number): Promise<RawRowDto[]> {
    this.setProject(project, revision);
    const filter = this.scopedFilter(query.filter);
    const key = JSON.stringify([filter, this.store.generation, this.signalStore.generation, this.displayRevision, this.analysisRevision]);
    if (this.widthCache?.key !== key) {
      // The values it reads belong to this Signal store and these definitions: when either changes between steps, it is
      // made again from the start.
      const scan = () => {
        const decodedCells = this.signalStore.frameTextCounter();
        const contentCells = (frame: CanFrame, ordinal: number): readonly number[] => {
          const raw = frame.dataLength > 0 ? frame.dataLength * 3 - 1 : 0;
          const decoded = decodedCells(ordinal) + this.pluginDisplay.cells(ordinal);
          return [raw, decoded || raw];
        };
        return this.store.widthScan(filter, contentCells, this.queryContext(filter));
      };
      this.widthCache = { key, frames: runScan(watchedSteps(() => [this.signalStore, this.pluginDisplay, this.displayRevision, this.analysisRevision], scan, 'restart')).then((frames) => frames ?? []) };
    }
    return (await this.widthCache.frames).map((frame) => this.toRow(frame));
  }

  async lastFrames(timestamp: number): Promise<LastFrameDto[]> {
    const stale = () => !this.lastFrameIndex || this.lastFrameGeneration !== this.store.generation || this.lastSignalGeneration !== this.signalStore.generation || this.lastSignalStore !== this.signalStore;
    // Generations advance with every parsed/analysed batch; rebuilding the whole index for each Trace
    // request would keep the extension host busy, so refresh it at most once per interval until work settles.
    // While reading, the last index answers at once; otherwise the answer waits for the index being built (again when
    // the project changed meanwhile).
    for (let attempt = 0; attempt < 3; attempt++) {
      const busy = this.parsing || this.analysisRunning;
      if (stale() && !this.traceBuild && (!this.lastFrameIndex || !busy || Date.now() - this.lastFrameBuiltAt >= Math.max(LAST_FRAME_REFRESH_MS, 4 * this.lastFrameBuildMs))) this.startTraceBuild();
      if (!this.traceBuild || (this.lastFrameIndex && busy)) break;
      await this.traceBuild;
      if (this.disposed) return [];
    }
    const index = this.lastFrameIndex; if (!index) return [];
    // The head of the Trace is the moment before the first frame of the log or Clip: no frame has been received yet.
    const head = this.timelineRange?.start; if (head !== undefined && timestamp <= head) timestamp = head - BEFORE_FIRST_FRAME_SECONDS;
    const catalog = new Map(this.signalStore.catalog().map((definition) => [definition.id, definition]));
    const toTraceRow = (item: TraceSnapshot): LastFrameDto => {
      const { canId, extended, channel, direction } = item.identity;
      const definition = this.definitions.lookup(canId, extended, channel);
      const row = item.frame ? this.toRow(item.frame) : this.unreceivedRow(canId, extended, channel, direction, definition);
      const selectorId = item.multiplexer ? definition?.signals.find((signal) => signal.multiplexing?.type === 'multiplexer')?.id : undefined;
      const active = definition && item.frame ? frameActivation(definition, item.frame.data) : undefined;
      const declared = [...(definition?.signals ?? []).filter((signal) => signal.id !== selectorId &&
        (active ? active(signal) : !item.multiplexer || isSignalActive(signal, item.multiplexer.value))),
        ...(definition?.derivedSignals ?? []).filter((signal) => !item.multiplexer || item.signals.has(signal.id))];
      const ids = [...new Set([...declared.map((signal) => signal.id), ...item.signals.keys()])].filter((id) => id !== selectorId);
      const signals = ids.map((id) => { const metadata = catalog.get(id) ?? declared.find((signal) => signal.id === id); const sample = item.signals.get(id); return { id, name: metadata?.name ?? id, unit: metadata?.unit, value: sample?.value, valueLabel: sample?.valueLabel, timestamp: sample?.timestamp, ...(sample?.carried ? { carried: true } : {}) }; });
      // The CAN ID's cycle is not the cycle of an individual MUX branch. Without a defined period, the cycle found in the
      // log (none for a CAN ID sent on events).
      const send = item.multiplexer ? undefined : this.traceCycle(canId, extended, channel, definition?.expectedPeriodMs);
      const expected = send?.periodMs;
      return { key: item.key, multiplexer: item.multiplexer, row, count: item.count, age: item.age, intervalMs: item.intervalMs, minIntervalMs: item.minIntervalMs, maxIntervalMs: item.maxIntervalMs, lastChangeAt: item.lastChangeAt, expectedPeriodMs: expected, ...(send?.estimated ? { expectedEstimated: true } : {}), deviationMs: expected !== undefined && item.intervalMs !== undefined ? item.intervalMs - expected : undefined, ...(item.multiplexer ? {} : { e2eFailures: this.e2e.failuresUntil(canId, extended, channel, this.scope?.start ?? -Infinity, timestamp) }), signals };
    };
    const branches = new Map<string, LastFrameDto[]>();
    for (const item of index.at(timestamp, this.scope?.start, this.scope?.end)) {
      if (!item.multiplexer) continue;
      const parentKey = item.key.split(':mux:')[0]; const group = branches.get(parentKey) ?? [];
      group.push({ ...toTraceRow(item), parentKey }); branches.set(parentKey, group);
    }
    const result = index.at(timestamp, this.scope?.start, this.scope?.end, false).map((item) => ({ ...toTraceRow(item), multiplexerRows: branches.get(item.key) }));
    for (const definition of this.currentProject.frames) {
      // Where networks name channels, a CAN ID received as another network's Frame does not stand for this one, nor one of
      // destination 00 for the Frame of any destination.
      if (result.some((item) => item.row.canIdValue === definition.canId && item.row.extended === definition.extended && (!this.definitions.byChannels && !matchesByPgn(definition) || item.row.definitionId === definition.id))) continue;
      // A J1939 definition received with CAN IDs of its own is shown by those.
      if (matchesByPgn(definition) && result.some((item) => item.row.definitionId === definition.id)) continue;
      const selector = definition.multiplexing ? definition.signals.find((signal) => signal.multiplexing?.type === 'multiplexer') : undefined;
      const missing: LastFrameDto = { key: `${definition.extended ? 'e' : 's'}:${definition.canId}:*:*${definition.networkId ? `:${definition.networkId}` : ''}${definition.destinationAddress === 0 ? ':DA00' : ''}`, row: this.unreceivedRow(definition.canId, definition.extended, -1, 'Rx', definition), count: 0, expectedPeriodMs: definition.expectedPeriodMs,
        signals: [...definition.signals, ...(definition.derivedSignals ?? [])].map((signal) => ({ id: signal.id, name: signal.name, unit: signal.unit })) };
      result.push({ ...missing, multiplexerRows: selector ? [{ ...missing, key: `${missing.key}:mux:?`, parentKey: missing.key, multiplexer: { name: selector.name }, expectedPeriodMs: undefined }] : undefined });
    }
    return result;
  }
  private unreceivedRow(canId: number, extended: boolean, channel: number, direction: 'Rx' | 'Tx', definition?: ManualFrameDefinition): RawRowDto {
    return { id: '', time: 0, canId: formatCanId(canId, extended), canIdValue: canId, extended, channel, direction, name: this.frameName(definition, canId), definitionId: definition?.id,
      dlc: 0, length: 0, rawContent: '', decodedContent: '', decoded: !!definition, diagnostics: [] };
  }

  cancel(): void { this.abortController.abort(); }
  cancelAnalysis(): void { this.analysisToken++; this.analysisRunning = false; }
  /**
   * Builds the Trace index in the background, a few thousand frames per step, so the extension host stays responsive on a
   * large log. The frames read are those there when it starts.
   */
  private startTraceBuild(): void {
    const store = this.signalStore; const frames = this.store; const count = frames.size;
    const frameGeneration = frames.generation; const signalGeneration = store.generation; const started = Date.now(); const epoch = this.traceEpoch;
    const snapshot: Iterable<CanFrame> = { *[Symbol.iterator]() { for (let ordinal = 0; ordinal < count; ordinal++) yield frames.frame(ordinal)!; } };
    const steps = TraceIndex.fromColumnSteps(snapshot, (_frame, ordinal) => store.samplesForFrame(ordinal), (frame) => {
      const definition = this.definitions.lookup(frame.canId, frame.extended, frame.channel);
      const selector = definition?.multiplexing ? definition.signals.find((signal) => signal.multiplexing?.type === 'multiplexer') : undefined;
      if (!selector) return undefined;
      try { return { name: selector.name, value: Number(extractBits(frame.data, selector.byteOffset, selector.bitOffset, selector.lengthBits, selector.byteOrder, 'unsigned')) }; }
      catch { return { name: selector.name }; }
    }, (ordinal) => frames.frame(ordinal), store);
    this.traceBuild = (async () => {
      // Samples put in another order meanwhile (a graph sorting a Signal while the log is read): the sample numbers
      // read so far no longer hold, so this index is dropped and the next request builds it again.
      const index = await runScan(watchedSteps(() => [store.layout], () => steps, 'drop'), () => this.disposed || epoch !== this.traceEpoch);
      if (!index) return;
      this.lastFrameIndex = index;
      this.lastFrameGeneration = frameGeneration; this.lastSignalGeneration = signalGeneration; this.lastSignalStore = store;
      this.lastFrameBuiltAt = Date.now(); this.lastFrameBuildMs = this.lastFrameBuiltAt - started;
    })().finally(() => { this.traceBuild = undefined; });
  }

  dispose(): void { this.disposed = true; if (this.searchStep) clearImmediate(this.searchStep); if (this.findStepHandle) clearImmediate(this.findStepHandle); this.cancel(); this.cancelAnalysis(); this.pluginHost.dispose(); this.updates.dispose(); void this.parseTask.finally(() => this.removeExpandedMfc()); }
  private async removeExpandedMfc(): Promise<void> { const expanded = this.expandedMfc; this.expandedMfc = undefined; await expanded?.remove(); }

  async rebuildSignals(project: SigMixaProject, revision: number, force = false): Promise<void> {
    if (!force && revision === this.analysisRevision) { this.setProject(project, revision); return; }
    const delta = force ? undefined : manualAnalysisDelta(this.analyzedProject, project);
    this.setProject(project, revision);
    const token = ++this.analysisToken;
    this.analysisRunning = true;
    if (delta) {
      await this.rebuildManualDelta(project, revision, delta, token);
      return;
    }
    const next = this.newSignalStore();
    this.registerSignalDefinitions(next, project.frames);
    const nextDefinitions = new FrameDefinitions(project);
    // The CAN IDs read so far that J1939 definitions match get their definitions now, so workers decode them too.
    if (project.frames.some(matchesByPgn)) for (const ref of this.store.canRefs()) if (ref.extended) for (const channel of this.channelsOf(nextDefinitions, ref)) this.resolve(nextDefinitions, next, ref.canId, ref.extended, channel);
    const nextContexts = new Map<string, ReturnType<typeof createManualDecodeContext>>();
    const nextPluginHost = new PluginHost(this.pluginRegistry, project.frames, project.plugins, project.pluginBindings);
    const nextPluginDisplay = new PluginFrameTags((frame) => next.pluginSamplesOfFrame(frame));
    const nextDiagnostics = new DiagnosticTally();
    let processed = 0; let batch: CanFrame[] = [];
    // A large log is decoded on worker threads, piece by piece in order; what is read meanwhile follows below.
    if (canDecodeStoredInParallel(this.store.size)) {
      const target: DecodeTarget = { store: next, definitions: nextDefinitions, contexts: nextContexts, pluginHost: nextPluginHost, pluginDisplay: nextPluginDisplay, diagnostics: nextDiagnostics };
      processed = await this.decodeStored(target, workerSpec(nextDefinitions, nextPluginHost), token, undefined, this.store.size);
    } else for (const frame of this.store.frames()) {
      if (token !== this.analysisToken) break;
      batch.push(frame); if (batch.length < 1000) continue;
      this.decodeInto(next, batch, undefined, nextDefinitions, nextContexts, nextPluginHost, nextPluginDisplay, nextDiagnostics);
      processed += batch.length; batch = [];
      this.updates.fire({ type: 'analysisProgress', processed, total: this.store.size });
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    if (batch.length && token === this.analysisToken) { this.decodeInto(next, batch, undefined, nextDefinitions, nextContexts, nextPluginHost, nextPluginDisplay, nextDiagnostics); processed += batch.length; this.updates.fire({ type: 'analysisProgress', processed, total: this.store.size }); }
    // A parser batch may have arrived exactly as the iterator reached its end.
    while (processed < this.store.size && token === this.analysisToken) {
      const page = this.store.query({ offset: processed, limit: 1000 }); if (!page.rows.length) break;
      this.decodeInto(next, page.rows, undefined, nextDefinitions, nextContexts, nextPluginHost, nextPluginDisplay, nextDiagnostics); processed += page.rows.length;
      this.updates.fire({ type: 'analysisProgress', processed, total: this.store.size }); await new Promise<void>((resolve) => setImmediate(resolve));
    }
    const cancelled = token !== this.analysisToken;
    if (!cancelled) {
      // While parsing, the completion path adds the measured signals to whichever
      // store is current after this atomic swap. Avoid adding them twice.
      if (!this.parsing) this.appendMeasured(next);
      if (token !== this.analysisToken) { nextPluginHost.dispose(); this.updates.fire({ type: 'analysisComplete', processed, cancelled: true }); return; }
      // As after reading a log: the columns' spare room is given back in steps afterwards.
      next.finalize({ deferTrim: true }); void runScan(next.trimSteps());
      this.pluginHost.dispose();
      this.pluginHost = nextPluginHost;
      this.pluginDisplay = nextPluginDisplay;
      this.analysisDiagnostics = nextDiagnostics;
      this.publishAnalysisDiagnostics(nextDiagnostics, true);
      this.signalStore = next; this.signalStoreEpoch++;
      this.analysisDefinitions = nextDefinitions;
      this.manualDecodeContexts = nextContexts;
      this.analyzedProject = project;
      this.analysisRevision = revision;
      this.displayCache.clear(); this.displayRevision++;
      this.analysisRunning = false;
    } else nextPluginHost.dispose();
    this.updates.fire({ type: 'analysisComplete', processed, cancelled });
  }

  private async rebuildManualDelta(project: SigMixaProject, revision: number, delta: ManualAnalysisDelta, token: number): Promise<void> {
    const nextDefinitions = new FrameDefinitions(project);
    const replacement = this.newSignalStore();
    const changedFrames = project.frames.filter((frame) => delta.frameIds.has(frame.id));
    this.registerSignalDefinitions(replacement, changedFrames);
    const contexts = new Map<string, ReturnType<typeof createManualDecodeContext>>();
    const replacementDiagnostics = new DiagnosticTally();
    let processed = 0; let batch: CanFrame[] = [];
    const total = this.store.countByCanRefs(delta.canRefs);
    if (canDecodeStoredInParallel(total)) {
      // Only the changed definitions, without Plugins, as `decodeManualInto` decodes them.
      const target = { store: replacement, definitions: nextDefinitions, contexts, pluginHost: this.pluginHost, pluginDisplay: this.pluginDisplay, diagnostics: replacementDiagnostics };
      const ordinals = this.store.ordinalsByCanRefs(delta.canRefs);
      processed = await this.decodeStored(target, workerSpec(nextDefinitions, undefined, delta.frameIds), token, ordinals, ordinals.length, delta.frameIds);
    } else for (const frame of this.store.framesByCanRefs(delta.canRefs)) {
      if (token !== this.analysisToken) break;
      batch.push(frame); if (batch.length < 1000) continue;
      this.decodeManualInto(replacement, batch, nextDefinitions, contexts, delta.frameIds, replacementDiagnostics);
      processed += batch.length; batch = [];
      this.updates.fire({ type: 'analysisProgress', processed, total: this.store.countByCanRefs(delta.canRefs) });
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    if (batch.length && token === this.analysisToken) { this.decodeManualInto(replacement, batch, nextDefinitions, contexts, delta.frameIds, replacementDiagnostics); processed += batch.length; this.updates.fire({ type: 'analysisProgress', processed, total: this.store.countByCanRefs(delta.canRefs) }); }
    while (processed < this.store.countByCanRefs(delta.canRefs) && token === this.analysisToken) {
      const page = this.store.queryByCanRefs(delta.canRefs, processed, 1000); if (!page.length) break;
      this.decodeManualInto(replacement, page, nextDefinitions, contexts, delta.frameIds, replacementDiagnostics); processed += page.length;
      this.updates.fire({ type: 'analysisProgress', processed, total: this.store.countByCanRefs(delta.canRefs) }); await new Promise<void>((resolve) => setImmediate(resolve));
    }
    const cancelled = token !== this.analysisToken;
    if (!cancelled) {
      const predicate = (definition: SignalDefinition) => definition.source.type === 'manual-can' && delta.frameIds.has(definition.source.frameDefinitionId);
      // While the log is still read, rows keep coming: the new values are put in place at once, as before.
      if (this.parsing) { replacement.finalize(); this.signalStore.replaceDefinitions(predicate, replacement); }
      else {
        // Otherwise in steps, the store reading as before until the last one. Its columns move into the store as they
        // are, so their spare room is not given back first.
        replacement.finalize({ deferTrim: true });
        const placed = await runScan(this.signalStore.replaceDefinitionsSteps(predicate, replacement, true), () => token !== this.analysisToken);
        // Replaced by a newer change meanwhile: that one finishes the work.
        if (placed === undefined) { this.updates.fire({ type: 'analysisComplete', processed, cancelled: true }); return; }
        // The store changed between the steps (a graph put a Signal's samples in order): decoded again and placed anew.
        if (!placed) { await this.rebuildManualDelta(project, revision, delta, token); return; }
      }
      for (const key of this.manualDecodeContexts.keys()) if (delta.frameIds.has(JSON.parse(key)[0])) this.manualDecodeContexts.delete(key);
      for (const [id, context] of contexts) this.manualDecodeContexts.set(id, context);
      contextShortcuts.delete(this.manualDecodeContexts);
      this.analysisDiagnostics.replaceDefinitions(delta.frameIds, replacementDiagnostics);
      this.publishAnalysisDiagnostics(this.analysisDiagnostics, true);
      this.analysisDefinitions = nextDefinitions;
      this.analyzedProject = project;
      this.analysisRevision = revision;
      this.displayCache.clear(); this.displayRevision++;
      this.analysisRunning = false;
    }
    this.updates.fire({ type: 'analysisComplete', processed, cancelled });
  }

  /**
   * The Signals to list. A J1939 definition received with CAN IDs other than its own is listed by those (its own Signals
   * only when the log has values for them). `shared`: the Signal names to tell apart by CAN ID, when several logs are
   * listed together.
   */
  signalCatalog(shared?: ReadonlySet<string>): readonly SignalDefinition[] {
    const catalog = this.namedCatalog(shared); const frames = new Map(this.currentProject.frames.map((frame) => [frame.id, frame]));
    const own = (definition: SignalDefinition) => { const frame = definition.source.type === 'manual-can' ? frames.get(definition.source.frameDefinitionId) : undefined; return !frame || !matchesByPgn(frame) || definition.frameRef?.canId === frame.canId; };
    const split = new Set(catalog.flatMap((definition) => !own(definition) && definition.source.type === 'manual-can' ? [definition.source.frameDefinitionId] : []));
    if (!split.size) return catalog;
    const measured = new Set(this.signalStore.measuredSignalIds());
    return catalog.filter((definition) => definition.source.type !== 'manual-can' || !split.has(definition.source.frameDefinitionId) || !own(definition) || measured.has(definition.id));
  }

  /**
   * The names of J1939 Frames that more than one CAN ID of the log has (one definition matched by several CAN IDs).
   * Kept until frames or definitions change.
   */
  private sharedNames?: { readonly key: string; readonly names: ReadonlySet<string> };
  private sharedFrameNames(): ReadonlySet<string> {
    const key = `${this.projectRevision}:${this.store.size}`;
    if (this.sharedNames?.key === key) return this.sharedNames.names;
    const seen = new Map<string, boolean>(); const names = new Set<string>();
    for (const ref of this.store.canRefs()) {
      const own = new Set<string>();
      for (const channel of ref.extended ? this.channelsOf(this.definitions, ref) : []) { const definition = this.definitions.lookup(ref.canId, ref.extended, channel); if (definition && matchesByPgn(definition)) own.add(definition.name); }
      for (const name of own) if (seen.has(name)) names.add(name); else seen.set(name, true);
    }
    this.sharedNames = { key, names };
    return names;
  }
  /** A Frame's name, followed by its CAN ID where several CAN IDs of the log have that name: "EEC1 (0CF00421)". */
  private frameName(definition: ManualFrameDefinition | undefined, canId: number): string {
    if (!definition) return '';
    return matchesByPgn(definition) && this.sharedFrameNames().has(definition.name) ? `${definition.name} (${canIdText(canId)})` : definition.name;
  }
  /** Per Signal name of the J1939 Frames received: the CAN IDs it came with. Kept until frames or definitions change. */
  private signalCanIds?: { readonly key: string; readonly canIds: ReadonlyMap<string, ReadonlySet<number>>; readonly shared: ReadonlySet<string>; readonly frames: ReadonlyMap<string, ManualFrameDefinition> };
  private signalNaming() {
    const key = `${this.projectRevision}:${this.store.size}`;
    if (this.signalCanIds?.key === key) return this.signalCanIds;
    const canIds = new Map<string, Set<number>>();
    for (const ref of this.store.canRefs()) {
      const frames = new Set(ref.extended ? this.channelsOf(this.definitions, ref).map((channel) => this.definitions.lookup(ref.canId, ref.extended, channel)) : []);
      for (const frame of frames) if (frame && matchesByPgn(frame)) for (const signal of [...frame.signals, ...(frame.derivedSignals ?? [])]) { const found = canIds.get(signal.name); if (found) found.add(ref.canId); else canIds.set(signal.name, new Set([ref.canId])); }
    }
    const frames = new Map(this.currentProject.frames.filter(matchesByPgn).map((frame) => [frame.id, frame]));
    return this.signalCanIds = { key, canIds, shared: sharedSignalNames([canIds]), frames };
  }
  receivedSignalCanIds(): ReadonlyMap<string, ReadonlySet<number>> { return this.signalNaming().canIds; }
  /** A Signal as screens name it: followed by its CAN ID where J1939 Frames of several CAN IDs have that name, "EngineSpeed (0CF00421)". */
  private namedSignal(definition: SignalDefinition, shared = this.signalNaming().shared): SignalDefinition {
    return shared.has(definition.name) && definition.frameRef && definition.source.type === 'manual-can' && this.signalNaming().frames.has(definition.source.frameDefinitionId) ? withCanId(definition, definition.frameRef.canId) : definition;
  }
  private namedCatalog(shared = this.signalNaming().shared): readonly SignalDefinition[] {
    const catalog = this.signalStore.catalog();
    return shared.size ? catalog.map((definition) => this.namedSignal(definition, shared)) : catalog;
  }
  /** The names of CSV columns: with the CAN ID only where the Frame name is shared too, so columns of a CSV file keep their names. */
  private csvCatalog(): readonly SignalDefinition[] {
    const shared = this.sharedFrameNames(); const { frames } = this.signalNaming();
    return this.signalStore.catalog().map((definition) => {
      const frame = definition.source.type === 'manual-can' ? frames.get(definition.source.frameDefinitionId) : undefined;
      return frame && definition.frameRef && shared.has(frame.name) ? withCanId(definition, definition.frameRef.canId) : definition;
    });
  }
  measuredSignalIds(): string[] { return this.signalStore.measuredSignalIds(); }
  /** `find`: the find bar's search; `found` holds the rows of the page it matches. */
  signalTablePage(selectedIds: readonly string[], offset: number, limit: number, find?: string) {
    return this.serving(() => {
      const positions = this.tablePositions(selectedIds); const page = this.signalStore.tableDisplayPage(selectedIds, offset, limit, this.scope, positions);
      const cached = this.tableFindCache;
      const matches = find?.trim() && cached?.key === this.tableFindKey(selectedIds, find.trim()) ? arrayMatches(cached.rows) : undefined;
      const found = matches ? new Set(page.rows.map((_, index) => page.offset + index).filter((row) => matchIndexOf(matches, row, page.total) !== undefined)) : undefined;
      return { ...page, ...(positions ? { unfiltered: this.signalStore.tableRows(selectedIds, this.scope).length } : {}), ...(found ? { found } : {}) };
    });
  }

  /** Evaluate the Table's find separately from paging, yielding so the screen stays responsive. */
  async signalTableFind(selectedIds: readonly string[], text: string, from: number | undefined, direction: FindDirection | 'count', stopped: () => boolean = () => false): Promise<FindResult | undefined> {
    const find = text.trim();
    if (!find || !selectedIds.length) return { total: 0, complete: true };
    const stamp = () => [this.tableFindKey(selectedIds, find)];
    const result = await runScan(watchedSteps(stamp, () => this.tableFindRows(selectedIds, find), 'restart'), () => this.disposed || stopped());
    if (!result || stopped()) return undefined;
    return findResult(arrayMatches(result.rows), result.rowCount, !this.parsing && !this.analysisRunning, from, direction);
  }

  private tableFindCache?: { readonly key: string; readonly rows: Uint32Array; readonly rowCount: number };

  private tableFindKey(selectedIds: readonly string[], text: string): string {
    return JSON.stringify([this.tableCondition, this.tablePositionKey(selectedIds, text)]);
  }

  /** Matches as positions in the filtered Table, in display order. */
  private *tableFindRows(selectedIds: readonly string[], find: string): Generator<void, NonNullable<RawLogDocument['tableFindCache']>> {
    const cached = this.tableFindCache;
    if (cached?.key === this.tableFindKey(selectedIds, find)) return cached;
    const shown = this.tableCondition ? yield* this.tablePositionSteps(selectedIds, this.tableCondition) : undefined;
    let rows = yield* this.tablePositionSteps(selectedIds, find);
    if (shown) {
      const intersection = new Uint32Array(Math.min(rows.length, shown.length)); let count = 0; let work = 0;
      for (let row = 0, at = 0; row < shown.length && at < rows.length; ) {
        if (shown[row] === rows[at]) { intersection[count++] = row; row++; at++; }
        else if (shown[row] < rows[at]) row++;
        else at++;
        if (++work === 4096) { work = 0; yield; }
      }
      rows = count === intersection.length ? intersection : intersection.slice(0, count);
    }
    const rowCount = shown?.length ?? this.signalStore.tableRows(selectedIds, this.scope).length;
    return this.tableFindCache = { key: this.tableFindKey(selectedIds, find), rows, rowCount };
  }

  private tableCondition = '';
  /** The positions of the last few conditions (the Table's own and its find's), newest last. */
  private readonly tablePositionCache = new Map<string, Uint32Array>();
  /** The Table shows only the rows this condition matches (empty: every row). */
  setTableCondition(text: string): void { this.tableCondition = text.trim(); }
  /**
   * The Table rows the condition matches, as positions among all its rows; undefined without a condition. A row is judged
   * as the RAW Log judges its frame, whatever columns are shown. An invalid condition matches no row (the screen says why).
   */
  private tablePositions(selectedIds: readonly string[], text = this.tableCondition): Uint32Array | undefined {
    return text ? finishSteps(this.tablePositionSteps(selectedIds, text)) : undefined;
  }

  private tablePreparing?: { readonly key: string; readonly done: Promise<boolean> };
  /**
   * Finds the rows of a Table condition in short steps, so that `signalTablePage` and `prepareSignalCsv` have them at once.
   * True when they are there; a promise while they are looked for (false: another condition or other Signals were asked for).
   */
  tableRowsReady(selectedIds: readonly string[], condition = this.tableCondition): true | Promise<boolean> {
    const text = condition.trim(); const key = () => this.tablePositionKey(selectedIds, text); if (!text || this.tablePositionCache.has(key())) return true;
    const asked = JSON.stringify([text, selectedIds]); if (this.tablePreparing?.key === asked) return this.tablePreparing.done;
    const job: { key: string; done: Promise<boolean> } = { key: asked, done: Promise.resolve(false) }; this.tablePreparing = job;
    const steps = watchedSteps(() => [key()], () => this.tablePositionSteps(selectedIds, text), 'restart');
    job.done = runScan(steps, () => this.disposed || this.tablePreparing !== job).then((rows) => rows !== undefined).finally(() => { if (this.tablePreparing === job) this.tablePreparing = undefined; });
    return job.done;
  }

  private tablePositionKey(selectedIds: readonly string[], text: string): string {
    return JSON.stringify([text, selectedIds, this.scope, this.projectRevision, this.signalStoreEpoch, this.signalStore.generation, this.signalStore.layout, this.reference, this.wholeRange()]);
  }

  private *tablePositionSteps(selectedIds: readonly string[], text: string): Generator<void, Uint32Array> {
    const cached = this.tablePositionCache.get(this.tablePositionKey(selectedIds, text)); if (cached) return cached;
    const matches = this.tableRowTest(text, new Set(selectedIds));
    const rows = this.signalStore.tableRows(selectedIds, this.scope);
    let positions = new Uint32Array(0);
    if (matches) {
      const found = new Uint32Array(rows.length); let count = 0;
      for (let position = 0; position < rows.length; position++) {
        const ordinal = rows.frameOrdinal(position); const index = rows.index(position);
        while (!matches.ready(ordinal, index, performance.now() + 10)) yield;
        if (matches.matches(ordinal, index)) found[count++] = position;
        if ((position + 1) % 4096 === 0) yield;
      }
      positions = count === found.length ? found : found.slice(0, count);
    }
    this.tablePositionCache.set(this.tablePositionKey(selectedIds, text), positions); if (this.tablePositionCache.size > 4) this.tablePositionCache.delete(this.tablePositionCache.keys().next().value!);
    return positions;
  }
  /** Table rows that together hold the widest text of every column, from all rows the Table shows. */
  signalTableWidthRows(selectedIds: readonly string[]) { return runScan(this.signalStore.tableWidthScan(selectedIds, this.scope)); }
  /** For HTML reports: up to `maxPoints` per Signal (no display cap), evenly thinned when there are more. */
  reportSeries(selectedIds: readonly string[], range: { start: number; end: number } | undefined, maxPoints: number) { const bounds = intersectRange(range, this.scope); return this.signalStore.seriesSlice(selectedIds, bounds, Math.max(2, Math.floor(maxPoints)), bounds); }

  /** F01's activation conditions omit inactive values. A trajectory also needs to know when that frame did arrive. */
  trajectoryFrameTimes(definition: SignalDefinition) {
    if (definition.source.type !== 'manual-can') return undefined;
    const frameId = definition.source.frameDefinitionId;
    const frame = this.analyzedProject.frames.find(item => item.id === frameId);
    if (!frame || !frame.multiplexing || 'j1939' in frame && frame.j1939) return undefined;
    const signal = frame.signals.find(item => item.id === definition.id);
    if (!signal || signal.multiplexing?.type !== 'conditional' && !('activeWhen' in signal && signal.activeWhen)) return undefined;
    return this.store.canRefTimes(frame.canId, frame.extended, this.frameChannels(frame));
  }
  /** For HTML reports: table rows evenly thinned to `maxRows`, plus how many rows there are in total. */
  reportTable(selectedIds: readonly string[], maxRows: number) { const total = this.signalStore.tablePage(selectedIds, 0, 1, this.scope).total; return { total, rows: this.signalStore.tableSample(selectedIds, Math.max(1, Math.floor(maxRows)), this.scope) }; }
  /** `joined`: the axes of a trajectory, thinned together (see `seriesSlice`). */
  /** `bounds`: a Clip shown from a whole-file document (the comparison screen): samples outside it come back marked `carried`, as for a Clip document. */
  signalSeries(selectedIds: readonly string[], range: { start: number; end: number } | undefined, maxPoints = 4000, joined = false, bounds?: { start: number; end: number }) { return this.serving(() => this.signalSeriesNow(selectedIds, range, maxPoints, joined, bounds)); }

  async trajectoryData(request: TrajectoryDataRequest, bounds?: { start: number; end: number }, stopped: () => boolean = () => false): Promise<readonly TrajectoryData[] | undefined> {
    if (this.disposed || stopped()) return undefined;
    const range = intersectRange(bounds, this.scope);
    if (bounds && this.scope && !range) return [];
    const key = JSON.stringify([request, range]);
    const stamp = () => [this.signalStore, this.signalStore.generation, this.store.generation, this.analysisRevision];
    const cache = this.trajectoryCache;
    if (cache?.store === this.signalStore && cache.generation === this.signalStore.generation && cache.frames === this.store.generation && cache.revision === this.analysisRevision) {
      const result = cache.results.get(key); if (result) return result;
    }
    const limit = Math.min(10_000, Math.max(2, Math.floor(60_000 / Math.max(1, request.axes.length))));
    const document = this;
    const scan = watchedSteps(stamp, function* () {
      const store = document.signalStore;
      const steps = store.trajectorySteps(request, limit, range);
      for (;;) {
        const step = document.serving(() => steps.next());
        if (step.done) return { tracks: step.value, store, generation: store.generation, frames: document.store.generation, revision: document.analysisRevision };
        yield;
      }
    }, 'restart');
    const result = await runScan(scan, () => this.disposed || stopped());
    if (!result || this.disposed || stopped()) return undefined;
    const { tracks, store, generation, frames, revision } = result;
    if (store !== this.signalStore || generation !== store.generation || frames !== this.store.generation || revision !== this.analysisRevision) return tracks;
    const current = this.trajectoryCache;
    if (current?.store !== store || current.generation !== generation || current.frames !== frames || current.revision !== revision) {
      this.trajectoryCache = { store, generation, frames, revision, results: new Map() };
    }
    const results = this.trajectoryCache!.results;
    results.set(key, tracks);
    if (results.size > 8) results.delete(results.keys().next().value!);
    return tracks;
  }

  /**
   * Runs a request from a screen, timing it while the log is read: screens refresh on each progress update, so progress
   * is sent less often when refreshing costs more (see `onProgress`), keeping most of the time for reading.
   */
  private serving<T>(request: () => T): T {
    if (!this.parsing) return request();
    const started = performance.now();
    try { return request(); } finally { this.servedMs += performance.now() - started; }
  }

  private signalSeriesNow(selectedIds: readonly string[], range: { start: number; end: number } | undefined, maxPoints: number, joined: boolean, bounds?: { start: number; end: number }) {
    const boundedMaxPoints = Math.max(2, Math.min(10_000, Math.floor(maxPoints)));
    // The time axis also covers the whole log (its span: frames, bus events and measured signals), so every graph of a log has the same axis
    // and the Trace position can always be drawn at its true time.
    const extent = this.signalStore.fullRange(selectedIds); const log = this.wholeRange();
    const fullRange = intersectRange(extent && logSpan(extent, log), this.scope);
    const requestedRange = intersectRange(range, this.scope);
    if (range && this.scope && !requestedRange) return { range: fullRange, series: [] };
    const series = this.signalStore.seriesSlice(selectedIds, requestedRange, boundedMaxPoints, bounds ? intersectRange(bounds, this.scope) : this.scope, joined);
    // The legend and the hover labels of a graph take the names from here.
    return { range: fullRange, series: series.map((item) => { const definition = this.namedSignal(item.definition); return definition === item.definition ? item : { ...item, definition }; }) };
  }
  /**
   * What is timed as one: a CAN ID, or, where it is another Frame (or none) depending on the channel, the CAN ID on each
   * channel. In the order they are listed.
   */
  private canStreams(): CanStream[] {
    return [...this.store.canRefs()].sort((left, right) => Number(left.extended) - Number(right.extended) || left.canId - right.canId).flatMap((ref) => {
      const split = this.splitChannels(ref.canId, ref.extended);
      return split ? split.map((channel) => this.canStream(ref, channel)) : [this.canStream(ref)];
    });
  }
  private canStream(ref: { readonly canId: number; readonly extended: boolean }, channel?: number): CanStream {
    const text = formatCanId(ref.canId, ref.extended); const key = canKey(ref.canId, ref.extended);
    const received = channel ?? (this.definitions.varies(ref.canId, ref.extended) ? this.store.canRefChannels(ref.canId, ref.extended)[0] : undefined);
    return { ref, channel, key: channel === undefined ? key : `${key}@${channel}`, canId: channel === undefined ? text : `${text} CH${channel}`, definition: this.definitions.lookup(ref.canId, ref.extended, received ?? NO_CHANNEL) };
  }
  private streamTimes({ ref, channel }: CanStream) { return this.store.canRefTimes(ref.canId, ref.extended, channel === undefined ? undefined : [channel]); }
  /** The channels a CAN ID was received on, when they do not all give it the same definition. */
  private splitChannels(canId: number, extended: boolean): readonly number[] | undefined {
    if (!this.definitions.varies(canId, extended)) return undefined;
    const channels = this.store.canRefChannels(canId, extended);
    return new Set(channels.map((channel) => this.definitions.lookup(canId, extended, channel))).size > 1 ? channels : undefined;
  }
  /** A channel of each kind `definitions` can tell apart for a received CAN ID. */
  private channelsOf(definitions: FrameDefinitions, ref: { readonly canId: number; readonly extended: boolean }): readonly number[] {
    return definitions.byChannels ? this.store.canRefChannels(ref.canId, ref.extended) : [NO_CHANNEL];
  }
  private readonly timingSummaries = new Map<string, FrameTimingSummary>();
  private timingGeneration = -1;
  /**
   * Frame timing: every CAN ID of the log with its period and gaps, and its receive times in `range` (or counts per slice
   * when those are too many to draw apart). The summaries read every frame once and are kept until frames are added.
   */
  frameTiming(range: { start: number; end: number } | undefined, bins: number, maxTimes: number): { range?: { start: number; end: number }; rows: FrameTimingRowDto[] } {
    return this.serving(() => {
      const full = this.timelineRange; if (!full) return { rows: [] };
      const span = range ? intersectRange(range, full) ?? full : full;
      const slices = Math.max(1, Math.min(4000, Math.floor(bins))); const most = Math.max(0, Math.min(5000, Math.floor(maxTimes)));
      const rows = this.canStreams().flatMap((stream): FrameTimingRowDto[] => {
        const { key, definition } = stream; const times = this.streamTimes(stream); if (!times) return [];
        const summary = this.timingSummary(key, times, definition);
        if (!summary.count) return [];
        const slice = timingSlice(times, span, slices, most);
        return [{ key, canId: stream.canId, name: definition?.name ?? '', total: summary.count, count: slice.count, ...this.sendFields(key, summary, times, span, slice.times), gaps: summary.gaps, gapCount: summary.gapCount, ...this.e2eTiming(stream), times: slice.times, bins: slice.bins }];
      });
      return { range: { ...full }, rows };
    });
  }
  private readonly stateRunCache = new Map<string, StateRuns>();
  private stateRunGeneration = '';
  /** Counts replacements of the Signal store: a new store (a Plugin or definition change) counts its versions from 0 again. */
  private signalStoreEpoch = 0;
  /**
   * State timeline: the runs of each Signal in `range` (or the longest-lasting state per slice when those are too many).
   * A Signal's runs are read once from all its samples and kept until the Signals change.
   */
  stateTimeline(selectedIds: readonly string[], range: { start: number; end: number } | undefined, bins: number, maxRuns: number): { range?: { start: number; end: number }; rows: StateRowDto[] } {
    return this.serving(() => {
      const full = this.timelineRange; if (!full) return { rows: [] };
      const span = range ? intersectRange(range, full) ?? full : full;
      const generation = `${this.signalStoreEpoch}:${this.signalStore.generation}:${this.signalStore.layout}`; if (generation !== this.stateRunGeneration) { this.stateRunCache.clear(); this.stateRunGeneration = generation; }
      const catalog = new Map(this.namedCatalog().map((definition) => [definition.id, definition]));
      const rows = [...new Set(selectedIds)].slice(0, 64).flatMap((id): StateRowDto[] => {
        const definition = catalog.get(id); if (!definition) return [];
        let runs = this.stateRunCache.get(id); if (!runs) { runs = this.signalStore.stateRuns(id); if (!runs) return []; this.stateRunCache.set(id, runs); }
        const slice = runs.tooMany ? {} : sliceStateRuns(runs, span, Math.max(1, Math.min(5000, Math.floor(maxRuns))), Math.max(1, Math.min(4000, Math.floor(bins))));
        return [{ signalId: id, name: definition.name, unit: definition.unit, states: runs.states, tooMany: runs.tooMany, runs: slice.runs, bins: slice.bins }];
      });
      return { range: { ...full }, rows };
    });
  }
  private readonly valueExtents = new Map<string, { lo: number; hi: number }>();
  private valueExtentGeneration = '';
  /** A Signal's values over `range` in `slices` slices; its value span over the log or Clip is found once and kept until the Signals change. */
  private distributionGrid(id: string, range: { start: number; end: number }, slices: number, bins: number): DistributionGrid | undefined {
    const generation = `${this.signalStoreEpoch}:${this.signalStore.generation}:${this.signalStore.layout}:${this.scope?.start ?? ''}:${this.scope?.end ?? ''}`; if (generation !== this.valueExtentGeneration) { this.valueExtents.clear(); this.valueExtentGeneration = generation; }
    const grid = this.signalStore.distribution(id, range, slices, Math.max(1, Math.min(200, Math.floor(bins))), this.scope, this.valueExtents.get(id));
    if (grid) this.valueExtents.set(id, { lo: grid.lo, hi: grid.hi });
    return grid;
  }
  /** Distribution: how the values of each Signal are spread in `range`, with their statistics. Signals without a value in the log or Clip are left out. */
  distribution(selectedIds: readonly string[], range: { start: number; end: number } | undefined, bins: number): { range?: { start: number; end: number }; rows: DistributionRowDto[] } {
    return this.serving(() => {
      const full = this.timelineRange; if (!full) return { rows: [] };
      const span = range ? intersectRange(range, full) ?? full : full; const catalog = new Map(this.namedCatalog().map((definition) => [definition.id, definition]));
      const rows = [...new Set(selectedIds)].slice(0, 64).flatMap((id): DistributionRowDto[] => {
        const definition = catalog.get(id); const grid = definition && this.distributionGrid(id, span, 1, bins); if (!definition || !grid) return [];
        return [{ signalId: id, name: definition.name, unit: definition.unit, lo: grid.lo, hi: grid.hi, ...mergeDistribution(grid) }];
      });
      return { range: { ...full }, rows };
    });
  }
  /** The Signals a new state timeline (those with state names) or distribution view (measured values) shows; `limit` asks for more of the same. */
  newViewSignals(kind: 'stateTimeline' | 'distribution', limit = kind === 'stateTimeline' ? 8 : 4): string[] {
    const measured = new Set(this.signalStore.measuredSignalIds());
    return this.namedCatalog().filter((definition) => Boolean(definition.hasValueLabels) === (kind === 'stateTimeline') && measured.has(definition.id)).slice(0, limit).map((definition) => definition.id);
  }
  /**
   * Distribution for a report: each Signal's values over `range` in `slices` slices, so the report's statistics can follow
   * the time span it shows. Without `selectedIds`, the Signals a new view shows.
   */
  reportDistribution(selectedIds: readonly string[] | undefined, range: { start: number; end: number }, slices = 500, bins = 40): ReportDistributionRow[] {
    const catalog = this.namedCatalog(); const byId = new Map(catalog.map((definition) => [definition.id, definition]));
    const ids = selectedIds ? [...new Set(selectedIds)].slice(0, 64) : this.newViewSignals('distribution');
    return ids.flatMap((id): ReportDistributionRow[] => { const definition = byId.get(id); const grid = definition && this.distributionGrid(id, range, slices, bins); return definition && grid ? [{ signalId: id, name: definition.name, unit: definition.unit, grid }] : []; });
  }
  /** How one CAN ID is sent over the log or Clip; read once and kept until frames are added. */
  private timingSummary(key: string, times: { readonly length: number; at(index: number): number }, definition: ManualFrameDefinition | undefined): FrameTimingSummary {
    if (this.timingGeneration !== this.store.generation) { this.timingSummaries.clear(); this.timingGeneration = this.store.generation; }
    const expectedPeriodMs = definition?.expectedPeriodMs; const sendMode = definition?.sendMode;
    const cacheKey = `${key}:${expectedPeriodMs ?? ''}:${sendMode ?? ''}:${this.scope?.start ?? ''}:${this.scope?.end ?? ''}`;
    let summary = this.timingSummaries.get(cacheKey);
    if (!summary) { summary = summarizeTiming(times, expectedPeriodMs, this.scope, sendMode, sendMode && expectedPeriodMs ? undefined : this.sendEstimate(key, times)); this.timingSummaries.set(cacheKey, summary); }
    return summary;
  }
  /**
   * How a CAN ID is sent, estimated from its frames in the log or Clip. Kept until frames are added; while the log is
   * read, until it has a quarter more frames, so a growing log is not read again on every update.
   */
  private sendEstimate(key: string, times: { readonly length: number; at(index: number): number }): SendModeEstimate | undefined {
    const from = this.scope ? lowerBound(times, this.scope.start) : 0; const to = this.scope ? lowerBound(times, this.scope.end + 1e-12) : times.length; const count = to - from;
    const cacheKey = `${key}:${this.scope?.start ?? ''}:${this.scope?.end ?? ''}`; const cached = this.sendEstimates.get(cacheKey);
    if (cached && (cached.generation === this.store.generation || (this.parsing && count >= cached.count && count < cached.count * 1.25))) return cached.estimate;
    const estimate = estimateSendMode(sliceTimes(times, from, to)); this.sendEstimates.set(cacheKey, { count, generation: this.store.generation, estimate }); return estimate;
  }
  /** The Trace's expected period of a CAN ID: the defined one, else the base cycle found in the log (none for one sent on events). */
  private traceCycle(canId: number, extended: boolean, channel: number, defined: number | undefined): { periodMs?: number; estimated: boolean } | undefined {
    const stream = this.canStream({ canId, extended }, this.splitChannels(canId, extended) ? channel : undefined);
    const times = this.streamTimes(stream); if (!times) return defined === undefined ? undefined : { periodMs: defined, estimated: false };
    return this.sendInfo(stream.key, times, stream.definition);
  }
  /**
   * How a CAN ID is sent, as `summarizeTiming` finds it but without reading its gaps: the Frame's send mode and expected
   * period when defined, else the cached estimate. Cheap enough for every Trace update while the log is read.
   */
  private sendInfo(key: string, times: { readonly length: number; at(index: number): number }, definition: ManualFrameDefinition | undefined): { mode?: SendMode; periodMs?: number; estimated: boolean } {
    const defined = definition?.expectedPeriodMs !== undefined && definition.expectedPeriodMs > 0 ? definition.expectedPeriodMs : undefined;
    const estimate = definition?.sendMode && defined !== undefined ? undefined : this.sendEstimate(key, times);
    const mode = definition?.sendMode ?? estimatedMode(estimate, defined !== undefined);
    const periodMs = mode === 'event' ? undefined : defined ?? (estimate?.cycle !== undefined ? estimate.cycle * 1000 : undefined);
    return { mode, periodMs, estimated: defined === undefined && periodMs !== undefined };
  }
  private readonly eventFlagCache = new Map<string, { generation: number; cycleMs: number; flags: Uint8Array }>();
  /** A frame timing row's send mode and period, with the frames in `listed` (the row's times) that were sent on events. */
  private sendFields(key: string, summary: FrameTimingSummary, times: { readonly length: number; at(index: number): number }, range: { start: number; end: number }, listed: readonly number[] | undefined): Pick<FrameTimingRowDto, 'periodMs' | 'estimated' | 'mode' | 'modeEstimated' | 'eventTimes'> {
    let events: number[] | undefined;
    if (listed?.length && summary.mode === 'mixed' && summary.periodMs !== undefined) {
      let cached = this.eventFlagCache.get(key);
      if (!cached || cached.generation !== this.store.generation || cached.cycleMs !== summary.periodMs) { cached = { generation: this.store.generation, cycleMs: summary.periodMs, flags: eventFlags(times, summary.periodMs) }; this.eventFlagCache.set(key, cached); }
      events = flaggedTimes(times, cached.flags, range);
    }
    return { periodMs: summary.periodMs, estimated: summary.estimated, mode: summary.mode, modeEstimated: summary.modeEstimated, ...(events?.length ? { eventTimes: events } : {}) };
  }
  private readonly sendEstimates = new Map<string, { count: number; generation: number; estimate: SendModeEstimate | undefined }>();
  private readonly signalBreakCache = new Map<string, { generation: number; settings: string; breaks: SignalBreaks }>();
  /**
   * Where the line of a Signal decoded from a CAN frame breaks: where the frame was not received for its send mode
   * (none for a frame sent on events). Undefined for a Signal without a frame in the log.
   */
  private frameBreaks(definition: SignalDefinition): SignalBreaks | undefined {
    const frameId = definition.source.type === 'manual-can' ? definition.source.frameDefinitionId : definition.source.type === 'plugin' ? this.currentProject.pluginBindings.find((binding) => binding.id === (definition.source as { bindingId: string }).bindingId)?.frameId : undefined;
    const frame = frameId === undefined ? undefined : this.currentProject.frames.find((item) => item.id === frameId); if (!frame) return undefined;
    // A Plugin gets the frames of its CAN ID from every channel.
    const channels = definition.source.type === 'plugin' ? undefined : this.frameChannels(frame);
    const times = this.store.canRefTimes(frame.canId, frame.extended, channels); if (!times || times.length < 2) return undefined;
    const key = `${canKey(frame.canId, frame.extended)}${channels ? `@${channels.join(',')}` : ''}`; const summary = this.sendInfo(key, times, frame);
    const settings = `${summary.mode ?? ''}:${summary.periodMs ?? ''}:${this.scope?.start ?? ''}:${this.scope?.end ?? ''}`; const cached = this.signalBreakCache.get(key);
    if (cached && cached.generation === this.store.generation && cached.settings === settings) return cached.breaks;
    const limit = dropoutLimit(summary.mode, summary.periodMs === undefined ? undefined : summary.periodMs / 1000);
    const breaks: SignalBreaks = { limit: Infinity, ...dropouts(times, limit) }; this.signalBreakCache.set(key, { generation: this.store.generation, settings, breaks }); return breaks;
  }
  /** The channels whose frames of its CAN ID a definition gets; undefined when it gets them all. */
  private frameChannels(frame: ManualFrameDefinition): readonly number[] | undefined {
    return this.splitChannels(frame.canId, frame.extended)?.filter((channel) => this.definitions.lookup(frame.canId, frame.extended, channel)?.id === frame.id);
  }
  /**
   * Receive intervals of one CAN ID in `range`: each interval while they are few, else the least, greatest and mean per
   * slice. Without `key` (a new view), the first periodic CAN ID with a gap is shown, else the first periodic one.
   */
  frameIntervals(key: string | undefined, range: { start: number; end: number } | undefined, buckets: number, maxPoints: number): { range?: { start: number; end: number }; data: FrameIntervalsDto } {
    return this.serving(() => {
      const full = this.timelineRange; if (!full) return { data: { ids: [] } };
      const span = range ? intersectRange(range, full) ?? full : full;
      const refs = this.canStreams().flatMap((stream) => {
        const times = this.streamTimes(stream); if (!times) return [];
        const { key: refKey, canId, definition } = stream; const summary = this.timingSummary(refKey, times, definition);
        return summary.count ? [{ key: refKey, canId, name: definition?.name ?? '', times, summary }] : [];
      });
      const ids = refs.map(({ key: refKey, canId, name }) => ({ key: refKey, canId, name }));
      const shown = refs.find((ref) => ref.key === key) ?? refs.find((ref) => ref.summary.gapCount > 0) ?? refs.find((ref) => ref.summary.periodMs !== undefined) ?? refs[0];
      if (!shown) return { range: { ...full }, data: { ids } };
      const series = intervalSeries(shown.times, span, Math.max(1, Math.min(4000, Math.floor(buckets))), Math.max(0, Math.min(5000, Math.floor(maxPoints))), this.scope?.start);
      return { range: { ...full }, data: { ids, key: shown.key, canId: shown.canId, name: shown.name, periodMs: shown.summary.periodMs, estimated: shown.summary.estimated, ...series } };
    });
  }
  /**
   * Frame timing for a report: every receive time of each CAN ID in `range`, so the report can be zoomed without the log.
   * `budget` is how many times may be embedded in all; the CAN IDs with the fewest frames get theirs first, and the rest
   * are given as frames per slice of the range (`bins`).
   */
  reportFrameTiming(range: { start: number; end: number }, budget = 1_000_000, bins = 4000): FrameTimingRowDto[] {
    const rows = this.canStreams().flatMap((stream) => {
      const times = this.streamTimes(stream); if (!times) return [];
      const { key, definition } = stream; const summary = summarizeTiming(times, definition?.expectedPeriodMs, range, definition?.sendMode);
      return summary.count ? [{ key, stream, times, summary, name: definition?.name ?? '' }] : [];
    });
    let left = Math.max(0, budget); const whole = new Set<string>();
    for (const row of [...rows].sort((a, b) => a.summary.count - b.summary.count)) { if (row.summary.count > left) break; left -= row.summary.count; whole.add(row.key); }
    return rows.map(({ key, stream, times, summary, name }): FrameTimingRowDto => {
      const slice = timingSlice(times, range, bins, whole.has(key) ? Infinity : -1);
      return { key, canId: stream.canId, name, total: summary.count, count: slice.count, ...this.sendFields(key, summary, times, range, slice.times), gaps: summary.gaps, gapCount: summary.gapCount, ...this.e2eTiming(stream), times: slice.times, bins: slice.bins };
    });
  }
  /**
   * Receive intervals for a report: every receive time of one CAN ID in `range` (with the frame before it, whose interval
   * ends in the range), so the report can be zoomed without the log; over `budget` times, the least, greatest and mean
   * interval per slice of the range instead. Without `key` (or with one the range has no frame of), the CAN ID a new view shows.
   */
  reportFrameIntervals(key: string | undefined, range: { start: number; end: number }, budget = 1_000_000, buckets = 4000): ReportFrameIntervals | undefined {
    const sorted = this.canStreams();
    const entry = (stream: CanStream) => {
      const times = this.streamTimes(stream); if (!times) return undefined;
      const { definition } = stream; const summary = summarizeTiming(times, definition?.expectedPeriodMs, range, definition?.sendMode);
      return summary.count ? { key: stream.key, canId: stream.canId, name: definition?.name ?? '', times, summary } : undefined;
    };
    // The CAN ID asked for is read alone: a report asks once per chosen CAN ID, and reading every CAN ID each time
    // took minutes on large logs. Only the default (no such CAN ID in the range) needs them all.
    const asked = key === undefined ? undefined : sorted.find((stream) => stream.key === key);
    const direct = asked && entry(asked);
    const refs = direct ? [] : sorted.flatMap((stream) => { const item = entry(stream); return item ? [item] : []; });
    const shown = direct ?? refs.find((ref) => ref.summary.gapCount > 0) ?? refs.find((ref) => ref.summary.periodMs !== undefined) ?? refs[0];
    if (!shown) return undefined;
    const head = { key: shown.key, canId: shown.canId, name: shown.name, periodMs: shown.summary.periodMs, estimated: shown.summary.estimated };
    if (shown.summary.count > budget) { const series = intervalSeries(shown.times, range, buckets, -1, range.start); return { ...head, stats: series.stats, buckets: series.buckets }; }
    const from = lowerBound(shown.times, range.start); const times: number[] = [];
    for (let index = from; index < shown.times.length && shown.times.at(index) <= range.end; index++) times.push(shown.times.at(index));
    return { ...head, times };
  }
  /**
   * State timeline for a report: every run of each Signal in `range`. `budget` is how many runs may be embedded in all;
   * the Signals with the fewest get theirs first, and the rest are given as the longest-lasting state per slice of the
   * range. Without `selectedIds`, the Signals a new view shows.
   */
  reportStateTimeline(selectedIds: readonly string[] | undefined, range: { start: number; end: number }, budget = 1_000_000, bins = 4000): ReportStateRow[] {
    const catalog = this.namedCatalog(); const byId = new Map(catalog.map((definition) => [definition.id, definition]));
    const ids = selectedIds ? [...new Set(selectedIds)].slice(0, 64) : this.newViewSignals('stateTimeline');
    const found = ids.flatMap((id) => { const definition = byId.get(id); const runs = definition && this.signalStore.stateRuns(id); return definition && runs ? [{ definition, runs, cut: runs.tooMany ? [] : sliceStateRuns(runs, range, Infinity, 1).runs ?? [] }] : []; });
    let left = Math.max(0, budget); const whole = new Set<string>();
    for (const row of [...found].sort((a, b) => a.cut.length - b.cut.length)) { if (row.cut.length > left) break; left -= row.cut.length; whole.add(row.definition.id); }
    return found.map(({ definition, runs, cut }): ReportStateRow => {
      const head = { signalId: definition.id, name: definition.name, unit: definition.unit, states: runs.states, tooMany: runs.tooMany };
      if (runs.tooMany) return head;
      if (!whole.has(definition.id)) return { ...head, bins: sliceStateRuns(runs, range, -1, bins).bins };
      return { ...head, starts: cut.map((run) => run.start), stateOf: cut.map((run) => run.state), end: cut.length ? cut[cut.length - 1].end : range.start };
    });
  }
  nearestSignals(selectedIds: readonly string[], timestamp: number, range = this.scope) { return this.signalStore.nearest(selectedIds, timestamp, range); }

  measuredSignals(selectedIds: readonly string[], timestamp: number, range?: { readonly start: number; readonly end: number }) {
    const bounded = this.scope && range ? { start: Math.max(this.scope.start, range.start), end: Math.min(this.scope.end, range.end) } : this.scope ?? range;
    if (bounded && (bounded.end < bounded.start || timestamp < bounded.start || timestamp > bounded.end)) return [];
    return this.signalStore.measured(selectedIds, timestamp, bounded);
  }
  /**
   * The next time of a frame or of a measured signal's sample (an MF4, MDF or CSV log), over the same span as
   * `timelineRange`: so a log without frames can be stepped through too.
   */
  adjacentFrameTimestamp(timestamp: number, direction: -1 | 1): number | undefined {
    const frame = this.store.adjacentTimestamp(timestamp, direction, this.scope);
    if (!this.mdfSignals.length) return frame;
    const measured = adjacentInSorted(this.measuredTimeList(), timestamp, direction, this.scope);
    return frame === undefined ? measured : measured === undefined ? frame : direction > 0 ? Math.min(frame, measured) : Math.max(frame, measured);
  }
  nearestFrameTimestamp(timestamp: number): number | undefined {
    const frame = this.store.nearestTimestamp(timestamp, this.scope);
    if (!this.mdfSignals.length) return frame;
    const measured = nearestInSorted(this.measuredTimeList(), timestamp, this.scope);
    return frame === undefined ? measured : measured === undefined ? frame : Math.abs(timestamp - frame) <= Math.abs(measured - timestamp) ? frame : measured;
  }

  selectedRowsText(ranges: readonly { readonly start: number; readonly end: number }[], filter: FrameFilter | undefined, project: SigMixaProject, revision: number, contentMode: 'raw' | 'decoded', includeHeader: boolean, timeDisplay?: TimeDisplayMode): { readonly text: string; readonly count: number } {
    this.setProject(project, revision); const normalized = normalizeRanges(ranges); const selectedCount = normalized.reduce((sum, range) => sum + range.end - range.start + 1, 0);
    if (selectedCount > 100_000) throw new Error('Select at most 100,000 RAW Log rows at once.');
    const lines: string[] = includeHeader ? [`${this.exportTimeLabel(timeDisplay)}\tTX/RX\tCAN ID\tNAME\tCH\tDLC\tLENGTH\tCONTENT`] : [];
    let count = 0; let length = lines[0]?.length ?? 0;
    for (const range of normalized) {
      let offset = range.start;
      while (offset <= range.end) {
        const page = this.mergedPage({ offset, limit: Math.min(2000, range.end - offset + 1), filter }, true);
        if (!page.items.length) break;
        for (const item of page.items) {
          const row = 'frame' in item ? this.toRow(item.frame) : this.toEventRow(item.event, item.index); const content = contentMode === 'raw' ? row.rawContent : row.decodedContent || row.rawContent;
          const line = [this.exportTime(row.time, timeDisplay, (value) => value.toFixed(6)), row.direction, row.canId, row.name, row.channel, row.busEvent ? '' : row.dlc, row.busEvent ? '' : row.length, content].map(cleanTsvCell).join('\t');
          length += line.length + 2; if (length > 16_000_000) throw new Error('The selected RAW Log text is too large to copy or open at once.');
          lines.push(line); count++;
        }
        offset += page.items.length;
      }
    }
    return { text: `${lines.join('\r\n')}\r\n`, count };
  }

  selectedSignalRowsText(ranges: readonly { readonly start: number; readonly end: number }[], selectedIds: readonly string[], includeHeader: boolean, timeDisplay?: TimeDisplayMode): { readonly text: string; readonly count: number } {
    const definitions = new Map(this.namedCatalog().map((definition) => [definition.id, definition]));
    const ids = [...new Set(selectedIds)].filter((id) => definitions.has(id));
    const normalized = normalizeRanges(ranges); const selectedCount = normalized.reduce((sum, range) => sum + range.end - range.start + 1, 0);
    if (selectedCount > 100_000) throw new Error('Select at most 100,000 Signal Table rows at once.');
    const headers = [this.exportTimeLabel(timeDisplay), ...ids.map((id) => { const definition = definitions.get(id)!; return `${definition.name}${definition.unit ? ` (${definition.unit})` : ''}`; })];
    const lines: string[] = includeHeader ? [headers.map(cleanTsvCell).join('\t')] : [];
    let count = 0; let length = lines[0]?.length ?? 0;
    for (const range of normalized) {
      let offset = range.start;
      while (offset <= range.end) {
        const page = this.signalStore.tablePage(ids, offset, Math.min(2000, range.end - offset + 1), this.scope, this.tablePositions(ids));
        if (!page.rows.length) break;
        for (const row of page.rows) {
          const line = [this.exportTime(row.timestamp, timeDisplay, this.csvSeconds), ...ids.map((id) => { const value = row.values.get(id)?.value; return value === undefined ? '' : formatCsvSignalValue(value); })].map(cleanTsvCell).join('\t');
          length += line.length + 2; if (length > 16_000_000) throw new Error('The selected Signal Table text is too large to copy or open at once.');
          lines.push(line); count++;
        }
        offset += page.rows.length;
      }
    }
    return { text: `${lines.join('\r\n')}\r\n`, count };
  }

  /** The Signals of a selection that a CSV file has a column for. */
  csvSignalIds(selectedIds: readonly string[]): string[] { const known = new Set(this.csvCatalog().map(({ id }) => id)); return [...new Set(selectedIds)].filter((id) => known.has(id)); }

  prepareSignalCsv(selectedIds: readonly string[], timeDisplay?: TimeDisplayMode, condition = this.tableCondition): (targetPath: string) => Promise<void> {
    const definitions = new Map(this.csvCatalog().map((definition) => [definition.id, definition]));
    const ids = [...new Set(selectedIds)].filter((id) => definitions.has(id));
    const rows = this.signalStore.tableEventRows(ids, this.scope, this.tablePositions(ids, condition));
    const reference = this.reference;
    const mode = timeDisplay ?? 'datetime';
    const escape = (value: string) => /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
    const header = [timeColumnLabel(mode, reference), ...ids.map((id) => {
      const definition = definitions.get(id)!;
      return escape(`${definition.name}${definition.unit ? ` (${definition.unit})` : ''}`);
    })].join(',');

    function* lines(): Iterable<string> {
      yield header + '\n';
      for (const row of rows) {
        yield [formatExportTime(row.timestamp, mode, reference, reference ? trimmedMicroseconds : formatCsvTimestamp), ...ids.map((id) => {
          const value = row.values.get(id)?.value;
          return value === undefined ? '' : formatCsvSignalValue(value);
        })].join(',') + '\n';
      }
    }

    return async (targetPath) => {
      const temporary = path.join(path.dirname(targetPath), `.sigmixa-${randomUUID()}.tmp`);
      try {
        await pipeline(Readable.from(lines(), { objectMode: false }), createWriteStream(temporary, { flags: 'wx', encoding: 'utf8' }));
        await rename(temporary, targetPath);
      } catch (error) {
        await rm(temporary, { force: true }).catch(() => undefined);
        throw error;
      }
    };
  }

  private setProject(project: SigMixaProject, revision: number): void {
    if (revision === this.projectRevision) return;
    this.currentProject = project;
    this.projectRevision = revision;
    this.definitions = new FrameDefinitions(project);
    if (this.e2e.configure(project.frames, this.definitions.byChannels ? this.definitions : undefined)) { this.e2eEpoch++; this.scheduleE2E(); }
    this.lastFrameIndex = undefined; this.traceEpoch++;
    this.displayCache.clear();
    this.displayRevision++;
  }

  /**
   * Checks E2E on the frames not checked yet, in steps. When a run ends with more failed frames, or after the settings
   * changed, the screens are told to ask for their E2E marks again.
   */
  private scheduleE2E(): void {
    if (this.e2eTask || this.disposed || this.e2e.isCurrent(this.store)) return;
    const epoch = this.e2eEpoch;
    this.e2eTask = runScan(this.e2e.steps(this.store), () => this.disposed || epoch !== this.e2eEpoch).then(() => undefined).finally(() => {
      this.e2eTask = undefined; if (this.disposed) return;
      if (epoch === this.e2eEpoch && (this.e2eNotified.epoch !== epoch || this.e2eNotified.failures !== this.e2e.failureCount)) {
        this.e2eNotified = { epoch, failures: this.e2e.failureCount }; this.updates.fire({ type: 'e2e' });
      }
      if (!this.e2e.isCurrent(this.store) && (!this.parsing || epoch !== this.e2eEpoch)) this.scheduleE2E();
    });
  }

  /** Resolves once every frame read so far has been checked for E2E (for the HTML report). */
  async e2eReady(): Promise<void> { for (let attempt = 0; attempt < 1000 && !this.disposed; attempt++) { this.scheduleE2E(); if (!this.e2eTask) return; await this.e2eTask; } }

  /** A CAN ID's failed E2E frames in the log (or Clip), for its frame timing row. */
  private e2eTiming({ ref, channel }: CanStream): Pick<FrameTimingRowDto, 'e2e'> {
    const failures = this.e2e.failures(ref.canId, ref.extended, this.scope?.start, this.scope?.end, undefined, channel); if (!failures) return {};
    const issues = failures.items.flatMap((item) => { const frame = this.store.frame(item.ordinal); const issue = frame && this.e2eIssue(frame); return issue ? [{ ...issue, time: item.time }] : []; });
    return { e2e: { count: failures.count, issues } };
  }

  /** The E2E failure of a frame, for the RAW log and frame timing. */
  private e2eIssue(frame: CanFrame): E2EIssueDto | undefined {
    if (!this.e2e.hasSettings(frame.canId, frame.extended, frame.channel)) return undefined;
    const ordinal = this.store.ordinalOf(frame); if (ordinal === undefined) return undefined;
    const issue = this.e2e.issueAt(ordinal, frame.canId, frame.extended, this.store); if (!issue || !issue.kinds) return undefined;
    return { kinds: issue.kinds, counter: issue.counter, previous: issue.previous, crc: issue.crc, expectedCrc: issue.expectedCrc, crcBytes: issue.crcBytes, nibble: issue.nibble, expectedNibble: issue.expectedNibble, counterMax: issue.counterMax };
  }

  private newSignalStore(): InMemorySignalStore {
    return new InMemorySignalStore({
      frameId: ordinal => this.store.idAt(ordinal), frameBreaks: definition => this.frameBreaks(definition),
      trajectoryFrames: definition => this.trajectoryFrameTimes(definition), timeReference: () => this.reference,
    });
  }

  /** How the Signal store and the Plugin tags name a frame: by its place in the frame store, which keeps no text per frame. */
  private frameRef(frame: CanFrame): SignalFrameRef { return this.store.ordinalOf(frame) ?? frame.id; }

  private registerSignalDefinitions(store: InMemorySignalStore, definitions: readonly ManualFrameDefinition[]): void {
    store.registerDefinitions(definitions.flatMap((frame) => [...frame.signals, ...(frame.derivedSignals ?? [])].map((signal) => signalDefinitionFor(frame, signal))));
  }

  /**
   * A frame's definition for decoding into `store`. A CAN ID a J1939 definition matches by PGN gets a definition of its
   * own the first time (`FrameDefinitions.lookup`), whose Signals are registered here.
   */
  private resolve(definitions: FrameDefinitions, store: InMemorySignalStore, canId: number, extended: boolean, channel: number): ManualFrameDefinition | undefined {
    const size = definitions.size;
    const definition = definitions.lookup(canId, extended, channel);
    if (definition && definitions.size !== size) this.registerSignalDefinitions(store, [definition]);
    return definition;
  }

  private decodeInto(
    store: InMemorySignalStore,
    frames: readonly CanFrame[],
    /** The ordinal of `frames[0]` when they are not (yet) read from the frame store. */
    firstOrdinal: number | undefined,
    definitions = this.analysisDefinitions,
    contexts = this.manualDecodeContexts,
    pluginHost = this.pluginHost,
    pluginDisplay = this.pluginDisplay,
    analysisDiagnostics = this.analysisDiagnostics,
  ): void {
    for (let index = 0; index < frames.length; index++) {
      const frame = frames[index]; const ref = firstOrdinal === undefined ? this.frameRef(frame) : firstOrdinal + index;
      const definition = this.resolve(definitions, store, frame.canId, frame.extended, frame.channel);
      const manual = definition ? decodeManualFrame(frame, definition, contextFor(contexts, definition, frame)) : { decoded: [], diagnostics: [] };
      if (manual.diagnostics.length) analysisDiagnostics.add(frame.timestamp, manual.diagnostics);
      const plugin = pluginHost.processFrame(frame);
      store.appendFrame(ref, frame.timestamp, plugin.decoded.length ? [...manual.decoded, ...plugin.decoded] : manual.decoded);
      for (const [signalId, events] of plugin.events) store.appendEvents(signalId, events);
      if (plugin.decoded.length || plugin.diagnostics.length) pluginDisplay.set(ref, plugin.decoded.map((item) => ({ name: item.definition.name, unit: item.definition.unit, value: item.sample.value })), plugin.diagnostics);
      if (plugin.diagnostics.length) analysisDiagnostics.add(frame.timestamp, plugin.diagnostics);
    }
  }

  /** What workers decode for the current definitions and Plugins (made again when either changes). */
  private decodeSpec(): WorkerSpec {
    const current = this.workerSpec;
    const same = current && current.definitions === this.analysisDefinitions && current.pluginHost === this.pluginHost;
    if (same && current.version === this.analysisDefinitions.version) return current;
    // Only definitions for new J1939 CAN IDs were added: what workers decoded with the previous spec still holds (they
    // left such frames to this thread), and its Signals keep their numbers, as new ones are numbered after them.
    this.workerSpec = workerSpec(this.analysisDefinitions, this.pluginHost, undefined, same ? new Set([...current.accepts, current.owner]) : undefined);
    return this.workerSpec;
  }

  /** Where decoded values go: the document's own state, or what a rebuild makes before it takes its place. */
  private liveTarget(): DecodeTarget {
    return { store: this.signalStore, definitions: this.analysisDefinitions, contexts: this.manualDecodeContexts, pluginHost: this.pluginHost, pluginDisplay: this.pluginDisplay, diagnostics: this.analysisDiagnostics };
  }

  /** Stores a piece read on a worker: its frames, then each frame's values in order, as `onFrames` does for a batch. */
  private storeChunk(chunk: LoadedChunk): void {
    const frames = chunk.frames; const first = this.store.size;
    this.store.appendPacked(frames, this.uri.toString(), chunk.idPrefix, chunk.firstSequence);
    let channel = -1; for (let index = 0; index < frames.count; index++) if (frames.channels[index] !== channel) { channel = frames.channels[index]; this.channels.add(channel); }
    const spec = this.decodeSpec(); const signals = chunk.signals;
    if (!signals || (chunk.decodedWith !== spec.owner && !spec.accepts.has(chunk.decodedWith!))) {
      // Decoded with definitions that have changed since (or not at all): decode it here.
      const batch: CanFrame[] = [];
      for (let index = 0; index < frames.count; index++) batch.push(this.store.frame(first + index)!);
      this.decodeInto(this.signalStore, batch, first);
    } else this.mergeDecoded(this.liveTarget(), spec, signals, (index) => first + index, frames.timestamps);
    this.publishAnalysisDiagnostics(this.analysisDiagnostics);
  }

  /**
   * Stores what a worker decoded with `spec`, frame `index` of the piece being the stored frame `ordinal(index)`: each
   * frame's values in order, with what the worker left (derived Signals that keep state, Plugins, frames with diagnostics)
   * done here as `decodeInto` does it. `manual`: as `decodeManualInto` instead (no Plugins; only these Frame definitions).
   */
  private mergeDecoded(target: DecodeTarget, spec: WorkerSpec, signals: PackedSignals, ordinal: (index: number) => number, timestamps: Float64Array, manual?: ReadonlySet<string>): void {
    const store = target.store;
    let map = spec.numbers.get(store);
    if (!map) { map = Int32Array.from(spec.series, (definition) => store.seriesNumber(definition)); spec.numbers.set(store, map); }
    let row = 0; let main = 0;
    while (row < signals.rows || main < signals.mainFrames.length) {
      if (main < signals.mainFrames.length && (row >= signals.rows || signals.mainFrames[main] < signals.rowFrames[row])) {
        const at = ordinal(signals.mainFrames[main++]); const frame = this.store.frame(at)!;
        if (manual) this.decodeManualInto(store, [frame], target.definitions, target.contexts, manual, target.diagnostics);
        else this.decodeInto(store, [frame], at, target.definitions, target.contexts, target.pluginHost, target.pluginDisplay, target.diagnostics);
        continue;
      }
      const index = signals.rowFrames[row]; const from = signals.rowStarts[row]; const to = signals.rowStarts[row + 1]; const kind = signals.rowKinds[row++];
      const at = ordinal(index);
      if (kind === ROW_DONE) { store.appendValues(at, timestamps[index], from, to, signals.signals, signals.values, signals.labels, map, signals.labelTexts); continue; }
      // What `decodeInto` does after the worker's part: the derived Signals it left (from the values it gave), then Plugins.
      const frame = this.store.frame(at)!;
      let derived: readonly ManualDecodedSignal[] = [];
      if (kind === ROW_SIGNALS) {
        const definition = target.definitions.lookup(frame.canId, frame.extended, frame.channel)!;
        const values: Record<string, number> = {};
        for (let item = from; item < to; item++) values[spec.names[signals.signals[item]]] = signals.values[item];
        const result = decodeManualDerived(frame, definition, contextFor(target.contexts, definition, frame), values, derivedBeforeFilter(definition));
        if (result.diagnostics.length) target.diagnostics.add(frame.timestamp, result.diagnostics);
        derived = result.decoded;
      }
      if (manual) { store.appendValues(at, frame.timestamp, from, to, signals.signals, signals.values, signals.labels, map, signals.labelTexts, derived); continue; }
      const plugin = target.pluginHost.processFrame(frame);
      store.appendValues(at, frame.timestamp, from, to, signals.signals, signals.values, signals.labels, map, signals.labelTexts, plugin.decoded.length ? [...derived, ...plugin.decoded] : derived);
      for (const [signalId, events] of plugin.events) store.appendEvents(signalId, events);
      if (plugin.decoded.length || plugin.diagnostics.length) target.pluginDisplay.set(at, plugin.decoded.map((item) => ({ name: item.definition.name, unit: item.definition.unit, value: item.sample.value })), plugin.diagnostics);
      if (plugin.diagnostics.length) target.diagnostics.add(frame.timestamp, plugin.diagnostics);
    }
  }

  /**
   * Decodes stored frames again on worker threads: frames `0..` (all), or `ordinals` (a delta); false when the
   * rebuild was replaced by another (`token`). Progress is reported as `analysisProgress` against `total`.
   */
  private async decodeStored(target: DecodeTarget, spec: WorkerSpec, token: number, ordinals: Uint32Array | undefined, count: number, manual?: ReadonlySet<string>): Promise<number> {
    const size = parallelLoadSettings.storedPieceFrames; let processed = 0;
    const store = this.store;
    function* pieces(): Iterator<{ readonly frames: PackedFrameColumns; readonly from: number }> {
      for (let from = 0; from < count; from += size) yield { from, frames: ordinals ? store.packedFrames(0, 0, ordinals.subarray(from, Math.min(count, from + size))) : store.packedFrames(from, Math.min(count, from + size)) };
    }
    // As while a log is read: room for all the values once a little is known, so columns are not copied again and again.
    let reserveAt = Math.min(count, 50_000);
    await decodeStoredInParallel(spec.spec, pieces(), (piece, signals) => {
      if (processed >= reserveAt && processed < count) {
        target.store.reserveScaled(count / processed * 1.03, processed, reserveAt === Math.min(count, 50_000) ? 8 : Infinity, ordinals ? ordinals[count - 1] + 1 : count);
        reserveAt = [count / 8, count / 4, count / 2, count * 3 / 4, Infinity].find((at) => at > processed)!;
      }
      this.mergeDecoded(target, spec, signals, ordinals ? (index) => ordinals[piece.from + index] : (index) => piece.from + index, piece.frames.timestamps, manual);
      processed += piece.frames.count;
      this.updates.fire({ type: 'analysisProgress', processed, total: manual ? count : this.store.size });
    }, () => token !== this.analysisToken);
    return processed;
  }

  private decodeManualInto(
    store: InMemorySignalStore,
    frames: readonly CanFrame[],
    definitions: FrameDefinitions,
    contexts: Map<string, ReturnType<typeof createManualDecodeContext>>,
    eligibleFrameIds: ReadonlySet<string>,
    analysisDiagnostics: DiagnosticTally,
  ): void {
    for (const frame of frames) {
      const definition = this.resolve(definitions, store, frame.canId, frame.extended, frame.channel);
      if (!definition || !eligibleFrameIds.has(definition.id)) continue;
      const manual = decodeManualFrame(frame, definition, contextFor(contexts, definition, frame));
      if (manual.diagnostics.length) analysisDiagnostics.add(frame.timestamp, manual.diagnostics);
      store.appendFrame(this.frameRef(frame), frame.timestamp, manual.decoded);
    }
  }

  private queryContext(filter?: FrameFilter) {
    const condition = filter?.condition?.trim() ? this.conditionMatcher(filter.condition, filter.searchContent) : undefined;
    return {
      cacheKey: `project:${this.projectRevision}:display:${this.displayRevision}:e2e:${this.e2eEpoch}:${this.e2e.failureCount}${condition ? `:condition:${condition.key}` : ''}:time:${JSON.stringify(this.reference ?? null)}`,
      ...(condition?.matcher ? { condition: condition.matcher } : {}), timeReference: this.reference,
      additionalSearchText: (frame: CanFrame) => {
        const definition = this.definitions.lookup(frame.canId, frame.extended, frame.channel);
        return `${definition?.name ?? ''} ${filter?.searchContent === 'raw' ? '' : this.searchTags(frame).join(' ')}`;
      },
      isDecoded: (frame: CanFrame) => this.searchTags(frame).length > 0,
      isE2EFailure: (frame: CanFrame) => this.e2e.hasSettings(frame.canId, frame.extended, frame.channel) && this.e2e.kindsAt(this.store.ordinalOf(frame) ?? -1, frame.canId, frame.extended) !== 0,
    };
  }

  /** `source`: what it was made from, compared whole; `key`: its short form for the query cache key. */
  /** The last few (the filter's and the find's), by `source`, newest last. */
  private readonly conditionCache = new Map<string, { readonly key: string; readonly matcher?: ConditionFrameMatcher }>();
  /**
   * The RAW rows a condition matches, made again when the definitions or the decoded values change. An invalid
   * condition matches no row (the screen shows why).
   */
  private conditionMatcher(text: string, searchContent: FrameFilter['searchContent']): { readonly key: string; readonly matcher?: ConditionFrameMatcher } {
    const node = readCondition(text, 'raw', this.conditionElements(), this.reference, this.wholeRange()?.end).node;
    let special = false; if (node) walkCondition(node, (item) => { special ||= item.kind === 'text' || item.kind === 'state'; });
    const source = JSON.stringify([text, this.conditionKey(), special ? [searchContent, this.displayRevision, this.e2eEpoch, this.e2e.failureCount] : []]);
    const cached = this.conditionCache.get(source); if (cached) return cached;
    const condition = node && RowCondition.of(node, this.conditionLog()); let matcher: ConditionFrameMatcher | undefined;
    if (condition) {
      const read = this.signalStore.rowReader(condition.signalIds); const context = this.queryContext({ searchContent }); const tests = new Map<ConditionNode, ReturnType<typeof frameMatcher>>();
      condition.use({
        read: (ordinal, signal) => read.readFrame(signal, ordinal), carries: (ordinal, signal) => read.carriesFrame(signal, ordinal), ordinalOf: (ordinal) => ordinal,
        special: (item, ordinal, frame) => {
          if (item.kind === 'state') return item.state === 'decoded' ? context.isDecoded(frame as CanFrame) : item.state === 'e2e' && context.isE2EFailure(frame as CanFrame);
          let test = tests.get(item); if (!test) { test = frameMatcher({ search: item.value, searchRegex: item.regex, searchContent }, context); tests.set(item, test); }
          return test?.(ordinal, () => frame as CanFrame) ?? true;
        },
      });
      matcher = new ConditionFrameMatcher(condition, this.store.size, (ordinal) => this.store.frame(ordinal));
    }
    const made = { key: String(hashText(source)), matcher };
    this.conditionCache.set(source, made); if (this.conditionCache.size > 4) this.conditionCache.delete(this.conditionCache.keys().next().value!);
    return made;
  }

  /** What the answers of conditions depend on, besides their text. */
  private conditionKey(): string { return JSON.stringify([this.projectRevision, this.signalStoreEpoch, this.signalStore.generation, this.signalStore.layout, this.store.generation, this.reference ?? null, this.wholeRange()]); }

  /** The log as conditions read it. */
  private conditionLog(): ConditionLog {
    const store = this.store; const signals = this.signalStore; const range = this.wholeRange();
    return {
      count: store.size, canRefs: this.definedFrames(), names: this.conditionElements(), reference: this.reference, start: range?.start ?? 0, end: range?.end,
      frame: (ordinal) => store.frame(ordinal), ordinals: (ref) => ref.channels ? store.ordinalsOnChannels(ref.canId, ref.extended, ref.channels) : store.ordinalsByCanRefs([ref]), series: (id) => signals.conditionSeries(id), reader: (ids) => signals.rowReader(ids),
    };
  }

  /** The last frame received at a time, for times asked in ascending order. */
  private lastFrameAt(): (time: number) => number {
    const store = this.store; let next = 0;
    return (time) => { while (next < store.size && compareTimes(store.timestampAt(next), time, this.reference) <= 0) next++; return next - 1; };
  }

  /** Whether a Table row (`ordinal`: its frame, negative without one; `row`: its number in the store) matches, for rows asked for in their order. */
  private tableRowTest(text: string, shown: ReadonlySet<string>): { ready(ordinal: number, row: number, deadline: number): boolean; matches(ordinal: number, row: number): boolean } | undefined {
    const log = this.conditionLog(); const { node } = readCondition(text, 'table', log.names, log.reference, log.end);
    const frames = node && RowCondition.of(node, log); if (!frames) return undefined;
    // A Signal written alone asks for a value the Table shows; a comparison reads any Signal of the row.
    const isShown = frames.signalIds.map((id) => shown.has(id)); const store = this.signalStore; const read = store.rowReader(frames.signalIds);
    frames.use({ read: (ordinal, signal) => read.readFrame(signal, ordinal), carries: (ordinal, signal) => isShown[signal] && read.readFrame(signal, ordinal) !== undefined, ordinalOf: (ordinal) => ordinal });
    const matcher = new ConditionFrameMatcher(frames, this.store.size, (ordinal) => this.store.frame(ordinal));
    // Rows measured apart from frames (an MF4 log's measured values, a CSV file) follow each other in time.
    let measured: RowCondition | undefined; let next = 0; let last = false;
    const measure = (row: number, deadline: number): boolean => {
      if (!measured) {
        measured = RowCondition.of(node, log)!; const values = store.rowReader(measured.signalIds); const lastFrame = this.lastFrameAt(); let at = Number.NaN; let ordinal = -1;
        measured.use({ read: (item, signal) => values.read(signal, item), carries: (item, signal) => isShown[signal] && values.carries(signal, item), ordinalOf: (_, time) => time === at ? ordinal : ordinal = lastFrame(at = time) });
      }
      for (let count = 1; next <= row; next++, count++) {
        const group = store.rowGroup(next);
        if (group !== undefined) { const time = store.rowTime(next); if (deadline !== Infinity && !measured.prepare(next, time, deadline)) return false; last = measured.matches(next, time, undefined, group.replace(/^mdf:/, '')); }
        if (count % 4096 === 0 && next < row && performance.now() >= deadline) { next++; return false; }
      }
      return true;
    };
    return {
      ready: (ordinal, row, deadline) => ordinal >= 0 ? matcher.ready(ordinal, deadline) : measure(row, deadline),
      matches: (ordinal, row) => ordinal >= 0 ? matcher.matches(ordinal) : measure(row, Infinity) && last,
    };
  }

  private eventReadingCache?: { readonly key: string; readonly names: readonly ConditionSignalName[]; readonly moments: EventMoments };
  /** What a condition on bus events reads: the log's names, and its values at the time of each event. */
  private eventReading(): { readonly names: readonly ConditionSignalName[]; readonly moments: EventMoments } {
    const key = JSON.stringify([this.conditionKey(), this.busEvents.generation]); if (this.eventReadingCache?.key === key) return this.eventReadingCache;
    const names = this.conditionElements();
    const made = new Map<string, ReturnType<EventMoments>>(); const all = this.busEvents.all();
    const moments: EventMoments = (side) => {
      const text = JSON.stringify(side); const known = made.get(text); if (known) return known;
      const truths = new Map<BusEvent, Truth>(); let next = 0; let values: MomentSide | undefined; let lastFrame: (time: number) => number; let at = -1;
      const ready = (deadline: number): boolean => {
        if (!values && next < all.length) {
          const combined = conditionCombinations([side], names); if ('error' in combined) { next = all.length; return true; }
          values = new MomentSide(side, combined.combinations, this.conditionLog()); lastFrame = this.lastFrameAt(); at = lastFrame(all[next].timestamp);
        }
        while (next < all.length) {
          const event = all[next];
          if (!values!.prepare(at, deadline)) return false;
          truths.set(event, values!.at(at, event.timestamp));
          if (++next < all.length) at = lastFrame(all[next].timestamp);
          if (performance.now() >= deadline) break;
        }
        return next >= all.length;
      };
      const read = { ready, at: (event: BusEvent) => { ready(Infinity); return truths.get(event) ?? 0; } };
      made.set(text, read); if (made.size > 8) made.delete(made.keys().next().value!);
      return read;
    };
    this.eventReadingCache = { key, names, moments }; return this.eventReadingCache;
  }

  /**
   * Visualize's condition search: intervals from the start condition turning true to the end condition turning true after
   * it (or while the start holds, without an end), with margins, inside an opened Clip's range. Both are read with the
   * same combination of frames; `frame` says which when there are several. Runs in steps; undefined when stopped or a
   * condition is invalid.
   */
  async findConditionIntervals(search: { readonly start: string; readonly end?: string; readonly within?: number; readonly margin: number }, stopped: () => boolean): Promise<{ readonly intervals: { readonly start: number; readonly end: number; readonly frame?: string }[]; readonly truncated: boolean } | undefined> {
    const log = this.conditionLog(); const read = (text: string) => readCondition(text, 'search', log.names, log.reference, log.end).node;
    const start = read(search.start); const end = search.end?.trim() ? read(search.end) : undefined;
    if (!start || (search.end?.trim() && !end)) return undefined;
    const combined = conditionCombinations(end ? [start, end] : [start], log.names); if ('error' in combined) return undefined;
    const { combinations } = combined;
    // The whole log: its frames, bus events and measured values (an MF4 log may have values after its last frame).
    const bounds = this.wholeRange();
    const within = search.within !== undefined && Number.isFinite(search.within) && search.within >= 0 ? search.within : undefined;
    const margin = Number.isFinite(search.margin) && search.margin > 0 ? search.margin : 0;
    // Samples reordered or replaced while searching would be read at the wrong places: the search stops (and is asked again).
    const store = this.signalStore; const layout = store.layout; const reference = this.reference;
    const changed = () => this.signalStore !== store || store.layout !== layout || this.reference !== reference;
    const runners = (node: ConditionNode) => {
      const series = momentSeries(node, log);
      return (combination: typeof combinations[number]) => new ConditionRunner(node, combination.ids, series(combination), { timeReference: log.reference, timeEnd: log.end });
    };
    const startOf = runners(start); const endOf = end && runners(end);
    // Made when its turn comes: many at once would block the screen.
    const searches = combinations.map((combination) => () => ({ start: startOf(combination), end: endOf?.(combination), within, margin, range: this.scope, bounds, limit: CONDITION_SEARCH_LIMIT }));
    const result = await runScan(findIntervalsOfEach(searches, CONDITION_SEARCH_LIMIT), () => stopped() || changed());
    if (!result || changed()) return undefined;
    return { truncated: result.truncated, intervals: result.intervals.map(({ start, end, search }) => ({ start, end, ...(combinations.length > 1 ? { frame: combinations[search].frames.join(' · ') } : {}) })) };
  }

  /** What a condition may call this log's Signals (only Signals it has values of). */
  conditionNames(project?: SigMixaProject, revision?: number): ConditionSignalName[] {
    if (project && revision !== undefined) this.setProject(project, revision);
    return conditionSignalNames(this.signalStore.catalog(), this.currentProject, new Set(this.signalStore.measuredSignalIds()), this.definedFrames());
  }

  private definedCache?: { readonly key: string; readonly frames: readonly DefinedFrames[] };
  /** The received CAN IDs with their definitions; a CAN ID once per definition, with its channels, where the channel decides. */
  private definedFrames(): readonly DefinedFrames[] {
    const key = `${this.projectRevision}:${this.store.generation}:${this.store.size}`; if (this.definedCache?.key === key) return this.definedCache.frames;
    const frames = this.store.canRefs().flatMap((ref): DefinedFrames[] => {
      const split = this.splitChannels(ref.canId, ref.extended); if (!split) return [{ ...ref, definition: this.canStream(ref).definition }];
      const channels = new Map<ManualFrameDefinition | undefined, number[]>();
      for (const channel of split) { const definition = this.definitions.lookup(ref.canId, ref.extended, channel); const list = channels.get(definition); if (list) list.push(channel); else channels.set(definition, [channel]); }
      return [...channels].map(([definition, list]) => ({ ...ref, channels: list, definition }));
    });
    this.definedCache = { key, frames }; return frames;
  }

  private elementsCache?: { readonly key: string; readonly names: readonly ConditionSignalName[] };
  /** Everything a condition may name: this log's Signals, and its received Frames with their tags and nodes. */
  conditionElements(project?: SigMixaProject, revision?: number): readonly ConditionSignalName[] {
    if (project && revision !== undefined) this.setProject(project, revision);
    const key = JSON.stringify([this.projectRevision, this.signalStoreEpoch, this.signalStore.generation, this.store.generation]);
    if (this.elementsCache?.key !== key) this.elementsCache = { key, names: [...this.conditionNames(), ...conditionFrameNames(this.definedFrames(), this.currentProject)] };
    return this.elementsCache.names;
  }

  private scopedFilter(filter: FramePageQuery['filter']): FramePageQuery['filter'] {
    if (!this.scope) return filter;
    // A strict bound stays strict only while it, not the Clip's edge, is the bound.
    const start = filter?.timeStart ?? -Infinity; const end = filter?.timeEnd ?? Infinity;
    return {
      ...filter,
      ...(start === -Infinity || compareTimes(start, this.scope.start, this.reference) < 0 ? { timeStart: this.scope.start, timeStartExclusive: false } : { timeStart: start, timeStartExclusive: Boolean(filter?.timeStartExclusive) }),
      ...(end === Infinity || compareTimes(end, this.scope.end, this.reference) > 0 ? { timeEnd: this.scope.end, timeEndExclusive: false } : { timeEnd: end, timeEndExclusive: Boolean(filter?.timeEndExclusive) }),
    };
  }

  private display(frame: CanFrame): ReturnType<RawLogDocument['buildDisplay']> {
    let result = this.displayCache.get(frame.id);
    if (!result) {
      result = this.buildDisplay(frame);
      this.displayCache.set(frame.id, result);
      if (this.displayCache.size > 5000) {
        const oldest = this.displayCache.keys().next().value as string | undefined;
        if (oldest) this.displayCache.delete(oldest);
      }
    }
    return result;
  }

  /**
   * The tags the RAW log shows for a frame (`display(frame).tags`), without the explanations a row also carries; a search
   * reads every frame, so this skips the work only a shown row needs. The last frame asked is remembered (a search asks twice).
   */
  private searchTags(frame: CanFrame): readonly string[] {
    if (this.lastSearchTags?.frame === frame && this.lastSearchTags.revision === this.displayRevision) return this.lastSearchTags.tags;
    const cached = this.displayCache.get(frame.id);
    let tags: readonly string[];
    if (cached) tags = cached.tags;
    else {
      const definition = this.definitions.lookup(frame.canId, frame.extended, frame.channel);
      const ref = this.frameRef(frame); const plugin = this.pluginDisplay.get(ref);
      const decoded = definition ? decodeManualFrame(frame, definition).decoded : [];
      if (!decoded.length) tags = plugin?.tags ?? [];
      else {
        const samples = new Map(this.signalStore.samplesForFrame(ref).map(item => [item.signalId, item.sample]));
        tags = [...decoded.filter(item => !('operation' in item.signal) || samples.has(item.signal.id)).map((item) => formatDecodedSignal({ ...item, sample: samples.get(item.signal.id) ?? item.sample })), ...(plugin?.tags ?? [])];
      }
    }
    this.lastSearchTags = { frame, revision: this.displayRevision, tags };
    return tags;
  }

  private buildDisplay(frame: CanFrame) {
    const definition = this.definitions.lookup(frame.canId, frame.extended, frame.channel);
    const result = definition ? decodeManualFrame(frame, definition) : { decoded: [], diagnostics: [] };
    const samples = new Map(this.signalStore.samplesForFrame(this.frameRef(frame)).map(item => [item.signalId, item.sample]));
    const plugin = this.pluginDisplay.get(this.frameRef(frame));
    const decodedSignals = definition ? result.decoded
      .filter(item => !('operation' in item.signal) || samples.has(item.signal.id))
      .map(item => decodedExplanation(item, definition, samples)) : [];
    return { definition, decodedSignals, tags: [...decodedSignals.map((item) => item.tag), ...(plugin?.tags ?? [])], diagnostics: [...result.diagnostics, ...(plugin?.diagnostics ?? [])] };
  }

  /** Throttled while parsing; `force` publishes the settled result. */
  private publishAnalysisDiagnostics(tally: DiagnosticTally, force = false): void {
    const now = Date.now();
    if (!force && now - this.analysisDiagnosticsPublishedAt < 250) return;
    this.analysisDiagnosticsPublishedAt = now;
    this.updates.fire({ type: 'analysisDiagnostics', groups: this.labelDiagnosticGroups(tally.snapshot()), total: tally.total });
  }

  private publishDiagnostics(diagnostics: readonly Diagnostic[]): void {
    this.addSourceDiagnostics(diagnostics); this.publishSourceDiagnostics(true);
  }

  private addSourceDiagnostics(diagnostics: readonly Diagnostic[]): void {
    for (const item of diagnostics) this.sourceDiagnostics.add(item.location?.line, [item]);
    this.publishSourceDiagnostics();
  }

  /** Throttled while parsing; `force` publishes the settled result. */
  private publishSourceDiagnostics(force = false): void {
    const now = Date.now();
    if (!force && now - this.sourceDiagnosticsPublishedAt < 250) return;
    this.sourceDiagnosticsPublishedAt = now;
    this.updates.fire({ type: 'sourceDiagnostics', groups: this.sourceDiagnostics.snapshot(), total: this.sourceDiagnostics.total });
  }

  /** The measured signals of an MDF or CSV log: each channel group (or the CSV file) gives rows of its own, so the Table shows them in time order. */
  private appendMeasured(store: InMemorySignalStore): void {
    const groups = new Map<string, ReturnType<typeof mdfSignalDefinitions>[number][]>();
    for (const item of mdfSignalDefinitions(this.mdfSignals, /\.mdf$/i.test(this.filePath) ? 'MDF' : isCsvLogFileName(this.filePath) ? 'CSV' : undefined)) {
      const group = item.definition.source.type === 'mdf-channel' ? item.definition.source.group : '';
      const list = groups.get(group) ?? []; list.push(item); groups.set(group, list);
    }
    for (const [group, series] of groups) store.appendSeriesRows(`mdf:${group}`, series);
  }


  private toRow(frame: CanFrame): RawRowDto {
    const display = this.display(frame); const e2e = this.e2eIssue(frame);
    const raw = Array.from(frame.data, (value) => value.toString(16).padStart(2, '0').toUpperCase()).join(' ');
    return {
      id: frame.id,
      time: frame.timestamp,
      direction: frame.direction,
      canId: formatCanId(frame.canId, frame.extended),
      canIdValue: frame.canId,
      extended: frame.extended,
      definitionId: display.definition?.id,
      decoded: display.tags.length > 0,
      name: this.frameName(display.definition, frame.canId),
      channel: frame.channel,
      dlc: frame.dlcCode,
      length: frame.dataLength,
      rawContent: raw,
      decodedContent: display.tags.join('  ·  '),
      decodedSignals: display.decodedSignals,
      diagnostics: display.diagnostics.map((item) => ({ code: item.code, message: item.message })),
      ...(e2e ? { e2e } : {}),
    };
  }
}

/** Signal definitions for an MF4 log's measured signals; ids stay the same for the same file, so views keep them. */
export function mdfSignalDefinitions(series: readonly MdfSignalSeries[], format?: 'MDF' | 'CSV'): { readonly definition: SignalDefinition; readonly length: number; time(index: number): number; sample(index: number): SignalSample; samples(): SignalSample[] }[] {
  const used = new Map<string, number>();
  return series.map((item) => {
    const base = `mdf:${encodeURIComponent(item.group)}:${encodeURIComponent(item.channel)}`;
    const seen = used.get(base) ?? 0; used.set(base, seen + 1);
    const definition: SignalDefinition = {
      id: seen ? `${base}:${seen + 1}` : base, name: item.channel, ...(item.unit ? { unit: item.unit } : {}),
      ...(item.labels ? { hasValueLabels: true } : {}), group: item.group, source: { type: 'mdf-channel', group: item.group, channel: item.channel, ...(format ? { format } : {}) },
      ...(item.parent ? { parent: { id: `${encodeURIComponent(item.group)}:${encodeURIComponent(item.parent.name)}`, label: item.parent.label, member: item.parent.member } } : {}),
    };
    const sample = (i: number): SignalSample => {
      const value = item.values[i];
      if (!Number.isFinite(value)) return { timestamp: item.times[i], value: Number.NaN, quality: 'invalid' };
      const label = seriesLabel(item, i);
      return { timestamp: item.times[i], value, ...(label ? { valueLabel: label } : {}) };
    };
    return { definition, length: item.values.length, time: (i) => item.times[i], sample, samples: () => Array.from(item.values, (_, i) => sample(i)) };
  });
}

/** Smaller than any log timestamp resolution: places the Trace head just before the first frame. */
const BEFORE_FIRST_FRAME_SECONDS = 1e-9;
function intersectRange(left: { readonly start: number; readonly end: number } | undefined, right: { readonly start: number; readonly end: number } | undefined): { start: number; end: number } | undefined {
  if (!left) return right ? { ...right } : undefined;
  if (!right) return { ...left };
  const start = Math.max(left.start, right.start); const end = Math.min(left.end, right.end);
  return start <= end ? { start, end } : undefined;
}

function cleanTsvCell(value: string | number): string { return String(value).replace(/[\t\r\n]+/g, ' '); }
function normalizeRanges(ranges: readonly { readonly start: number; readonly end: number }[]): readonly { readonly start: number; readonly end: number }[] {
  const sorted = ranges.filter((range) => Number.isFinite(range.start) && Number.isFinite(range.end)).map((range) => ({ start: Math.max(0, Math.floor(Math.min(range.start, range.end))), end: Math.max(0, Math.floor(Math.max(range.start, range.end))) })).sort((left, right) => left.start - right.start || left.end - right.end);
  const result: { start: number; end: number }[] = [];
  for (const range of sorted) { const previous = result[result.length - 1]; if (previous && range.start <= previous.end + 1) previous.end = Math.max(previous.end, range.end); else result.push({ ...range }); }
  return result;
}

function canKey(canId: number, extended: boolean): string { return `${extended ? 'e' : 's'}:${canId}`; }
function withCanId(definition: SignalDefinition, canId: number): SignalDefinition { return { ...definition, name: `${definition.name} (${canIdText(canId)})` }; }
/** A 29-bit CAN ID as eight hexadecimal digits, as it follows a shared Frame or Signal name. */
function canIdText(canId: number): string { return canId.toString(16).toUpperCase().padStart(8, '0'); }

/** For a lookup where the channel does not matter. */
const NO_CHANNEL = -1;
/** A CAN ID as timed: on every channel, or (`channel`) on one, when channels give it different definitions. */
interface CanStream {
  readonly ref: { readonly canId: number; readonly extended: boolean }; readonly channel?: number;
  readonly key: string; /** The CAN ID as shown, followed by the channel if it is timed by channel. */ readonly canId: string;
  readonly definition?: ManualFrameDefinition;
}

/** What worker threads decode: Frame definitions and Plugin routing, and how their Signals are numbered here. */
interface WorkerSpec {
  readonly owner: object; readonly definitions: FrameDefinitions; readonly pluginHost?: PluginHost;
  /** Older specs whose decoded pieces this one can store (it only adds definitions for J1939 CAN IDs, numbered after theirs). */
  readonly accepts: ReadonlySet<object>;
  /** The version of `definitions` this was made of. */
  readonly version: number;
  readonly spec: DecodeSpec; readonly series: readonly SignalDefinition[]; readonly names: readonly string[]; readonly numbers: WeakMap<InMemorySignalStore, Int32Array>;
}
/** `only`: the Frame definitions (by ID) to decode, with no Plugins (a rebuild of changed definitions). */
function workerSpec(all: FrameDefinitions, pluginHost: PluginHost | undefined, only?: ReadonlySet<string>, accepts: ReadonlySet<object> = new Set()): WorkerSpec {
  const definitions = all.values().filter((definition) => !only || only.has(definition.id));
  const signals = definitions.flatMap((frame) => [...frame.signals, ...(frame.derivedSignals ?? [])].map((signal) => ({ signal, definition: signalDefinitionFor(frame, signal) })));
  const series = signals.map((item) => item.definition);
  const concrete = definitions.flatMap((definition, index) => j1939TemplateOf(definition) ? [index] : []);
  const sources = definitions.flatMap((definition, index) => { const list = all.sources.get(definition); return list ? [[index, list] as const] : []; });
  const layers = all.layers(new Map(definitions.map((definition, index) => [definition, index])));
  return { owner: {}, accepts, version: all.version, definitions: all, pluginHost, series, names: signals.map((item) => item.signal.name), numbers: new WeakMap(),
    spec: { definitions, signalIds: series.map((item) => item.id), pluginKeys: pluginHost?.boundCanKeys() ?? [], ...(concrete.length ? { concrete } : {}), ...(sources.length ? { sources } : {}), ...(layers ? { layers } : {}) } };
}
/** The state a decode writes to (see `RawLogDocument.decodeInto`). */
interface DecodeTarget {
  readonly store: InMemorySignalStore; readonly definitions: FrameDefinitions; readonly contexts: DecodeContexts;
  readonly pluginHost: PluginHost; readonly pluginDisplay: PluginFrameTags; readonly diagnostics: DiagnosticTally;
}
type DecodeContexts = Map<string, ReturnType<typeof createManualDecodeContext>>;
/** Contexts by a cheaper key than the JSON one they are stored under, so each frame does not build JSON. */
// Whoever changes a contexts map other than through `contextFor` drops its shortcuts (`contextShortcuts.delete`).
const contextShortcuts = new WeakMap<DecodeContexts, Map<string, Map<string, Map<number, ReturnType<typeof createManualDecodeContext>>>>>();
/** The decode context of a definition on one source, channel and direction; found through nested maps, without building a key per frame. */
function contextFor(contexts: DecodeContexts, definition: ManualFrameDefinition, frame: CanFrame): ReturnType<typeof createManualDecodeContext> {
  const definitionId = definition.id;
  let byDefinition = contextShortcuts.get(contexts); if (!byDefinition) { byDefinition = new Map(); contextShortcuts.set(contexts, byDefinition); }
  let bySource = byDefinition.get(definitionId); if (!bySource) { bySource = new Map(); byDefinition.set(definitionId, bySource); }
  let byRoute = bySource.get(frame.sourceId); if (!byRoute) { byRoute = new Map(); bySource.set(frame.sourceId, byRoute); }
  const channelDirection = frame.channel * 2 + (frame.direction === 'Tx' ? 1 : 0);
  const address = usesJ1939(definition) ? frame.canId & 0xff : undefined;
  const route = address === undefined ? channelDirection : channelDirection * 256 + address;
  let context = byRoute.get(route);
  if (!context) {
    const key = JSON.stringify(address === undefined ? [definitionId, frame.sourceId, frame.channel, frame.direction]
      : [definitionId, frame.sourceId, frame.channel, frame.direction, address]);
    context = contexts.get(key); if (!context) { context = createManualDecodeContext(); contexts.set(key, context); }
    byRoute.set(route, context);
  }
  return context;
}

function trimmedMicroseconds(value: number): string { const text = value.toFixed(6).replace(/\.?0+$/, ''); return text === '-0' ? '0' : text; }

/** A short stable number for a text (cache keys). */
function hashText(text: string): number { let hash = 2166136261; for (let index = 0; index < text.length; index++) { hash ^= text.charCodeAt(index); hash = Math.imul(hash, 16777619); } return hash >>> 0; }

/** The find's answer from its matches: the match to go to from `from`, or (`count`) which match `from` is. */
function findResult(matches: FindMatches, rowCount: number, complete: boolean, from: number | undefined, direction: FindDirection | 'count'): FindResult {
  if (direction === 'count') { const index = matchIndexOf(matches, from, rowCount); return { total: matches.length, complete, ...(index === undefined ? {} : { index }) }; }
  const index = findTarget(matches, from, direction, complete);
  return { total: matches.length, complete, ...(index === undefined ? {} : { index, row: matchRow(matches, index, rowCount) }) };
}

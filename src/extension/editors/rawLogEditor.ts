import { osmMapMessages, type OsmTileService } from '../map/osmTileService';
import { resolveViewSettings, saveViewSettings, switchViewSettingsScope, viewSettingsScope } from '../../core/project/viewSettings';
import { clipRange, clipRangeLabel, type ClipDefinition } from '../../core/project/schema';
import * as vscode from 'vscode';
import { t, errorText } from '../i18n';
import { RawLogDocument } from './rawLogDocument';
import { rawLogHtml } from './rawLogHtml';
import type { LogViewState, ToExtensionMessage, ToWebviewMessage } from './rawLogProtocol';
import { sourceProject, sourceGroup, type AnalysisGroupsProvider } from '../sidebar/analysisGroupsProvider';
import type { ProjectStore } from '../storage/projectStore';
import type { FrameDefinitionEditor } from '../frame-editor/frameDefinitionEditor';
import { createHash, randomUUID } from 'crypto';
import type { PluginManager } from '../plugins/pluginManager';
import * as path from 'path';
import { signalCatalogGroups } from './signalCatalogGroups';
import { CONDITION_SEARCH_LIMIT } from './rawLogDocument';
import { reportCatalog, reportGraphs, reportSeries, reportTable, saveReport } from '../report/reportExporter';
import { REPORT_FORMAT_VERSION } from '../report/reportData';
import { inVisualizeOrder, reportAnalysis } from '../report/reportAnalysis';
import { extensionVersion } from '../report/extensionVersion';
import { groupUnusablePlugins, updateGroup } from '../../core/project/analysisGroups';
import { portableClipPath, resolveClipPath } from '../clips/clipPaths';
import { withClipRange } from '../../core/project/clipRangeEdit';
import { movedSource } from '../../core/project/clipIdentity';
import { displaySeconds, effectiveTimeMode, formatClockTime, formatTimeRange, type TimeDisplayMode } from '../../core/time/timeFormat';
import { chooseExportFormat, requireRenderedImage, saveRenderedImage, type RenderedImage } from '../imageExport';

/**
 * A URI that names a log or Clip by another name than its own (picked from a list in VS Code's breadcrumb, or a tab of an
 * earlier version): the tab is opened again with the URI it has now, without reading the log for it.
 */
class ReopenDocument implements vscode.CustomDocument {
  constructor(readonly uri: vscode.Uri, readonly current: vscode.Uri) {}
  dispose(): void { /* nothing was read */ }
}

/** Collects what an update asked for while the log loads takes to calculate; the answer tells it, so the screen can ask less often. */
function liveCost(live: boolean | undefined): { elapsedMs: number } | undefined { return live ? { elapsedMs: 0 } : undefined; }

export class RawLogEditorProvider implements vscode.CustomReadonlyEditorProvider<RawLogDocument | ReopenDocument> {
  private readonly warnedPlugins = new Set<string>();
  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly logFiles: AnalysisGroupsProvider,
    private readonly projectStore: ProjectStore,
    private readonly frameEditor: FrameDefinitionEditor,
    private readonly pluginManager: PluginManager,
    private readonly osmTiles: OsmTileService
  ) {}

  /** Said once per group and Plugin set: the log still opens, without the group's decoding by those Plugins. */
  private warnUnusablePlugins(uri: vscode.Uri): void {
    const group = sourceGroup(this.projectStore, uri); const plugins = groupUnusablePlugins(this.projectStore.current, group?.id);
    const key = `${group?.id}:${plugins.map((plugin) => `${plugin.id}@${plugin.version}`).join(',')}`;
    if (!group || !plugins.length || this.warnedPlugins.has(key)) return;
    this.warnedPlugins.add(key); const names = plugins.map((plugin) => `${plugin.id} (${plugin.version})`).join(', ');
    void vscode.window.showWarningMessage(t(`Analysis group “${group.name}” needs Plugins that cannot be used: ${names}`, `解析グループ「${group.name}」に必要なプラグインが使えません: ${names}`));
  }

  openCustomDocument(uri: vscode.Uri): RawLogDocument | ReopenDocument {
    const current = this.projectStore.currentUri(uri);
    if (current && current.toString() !== uri.toString()) return new ReopenDocument(uri, current);
    if (!this.projectStore.fileOf(uri)) throw new Error(t('This log or Clip is no longer here.', 'このログまたはクリップはもうありません。'));
    const clipId = this.projectStore.clipIdOf(uri); const clip = clipId ? this.projectStore.findClip(clipId, this.projectStore.fileOf(uri)) : undefined;
    // A tab of a Clip that is gone (restored at startup, say) must not open as the whole log, nor as any other Clip.
    if (clipId && !clip) throw new Error(t('This Clip no longer exists for this log.', 'このログのクリップは存在しません。'));
    this.warnUnusablePlugins(uri);
    return new RawLogDocument(uri, this.projectStore.fileOf(uri), sourceProject(this.projectStore, uri), this.projectStore.analysisRevision, this.pluginManager.registry, clip ? clipRange(clip) : undefined);
  }

  resolveCustomEditor(document: RawLogDocument | ReopenDocument, panel: vscode.WebviewPanel): void {
    if (document instanceof ReopenDocument) {
      const column = panel.viewColumn; panel.dispose();
      void vscode.commands.executeCommand('vscode.openWith', document.current, 'sigmixa.rawLog', { viewColumn: column });
      return;
    }
    panel.webview.options = { enableScripts: true };
    panel.webview.html = rawLogHtml(panel.webview, this.extensionUri, document.fileName, vscode.env.language);
    const send = (message: ToWebviewMessage) => panel.webview.postMessage(message);
    const clipId = this.projectStore.clipIdOf(document.uri); const clip = clipId ? this.projectStore.findClip(clipId, document.filePath) : undefined;
    // Where this screen's log is, as the project has it. A move made here is followed once, when it happens: this screen held
    // the log before the move. Nothing is rewritten later, so a new file put at the old place is never taken for it.
    let source = this.projectStore.clipRef('', document.filePath).sourcePath;
    const moveSubscription = this.projectStore.onDidMoveLogs((moves) => { source = movedSource(source, moves); });
    let viewStateSaveErrorShown = false;
    if (clip) panel.title = clip.name;
    // A Clip has no view settings of its own: it uses those of its log in the place it was opened from.
    const viewStateKey = this.projectStore.viewKey(document.uri);
    const subscription = document.onDidUpdate((update) => {
      if (update.type === 'progress') void send({
        type: 'progress', frames: update.frames, bytesRead: update.bytesRead, totalBytes: update.totalBytes, channels: document.channelValues,
      });
      else if (update.type === 'sourceDiagnostics') void send({ type: 'sourceDiagnostics', groups: update.groups, total: update.total });
      else if (update.type === 'analysisDiagnostics') void send({ type: 'analysisDiagnostics', groups: update.groups, total: update.total });
      else if (update.type === 'analysisProgress') void send({ type: 'analysisProgress', processed: update.processed, total: update.total });
      else if (update.type === 'searchProgress') void send({ type: 'searchProgress', complete: update.complete });
      else if (update.type === 'findProgress') void send({ type: 'findProgress', complete: update.complete });
      else if (update.type === 'analysisComplete') void send({ type: 'analysisComplete', processed: update.processed, cancelled: update.cancelled });
      else if (update.type === 'timeReference') void send({ type: 'timeReference', reference: update.reference });
      else if (update.type === 'e2e') void send({ type: 'e2eChanged' });
      else if (update.type === 'busEvents') void send({ type: 'busEvents', ...document.busEventList() });
      else {
        void send({ type: 'parseComplete', cancelled: update.summary.cancelled, ...(document.readError ? { failed: true } : {}), frames: update.summary.framesParsed, diagnostics: update.summary.diagnostics, channels: document.channelValues, timeEnd: document.timeEnd });
        void send({ type: 'definitionsChanged' });
      }
    });
    const currentGroup = () => sourceGroup(this.projectStore, document.uri);
    const currentSettings = () => resolveViewSettings(this.projectStore.current, viewStateKey, currentGroup());
    const settingsFingerprint = () => JSON.stringify([currentSettings(), currentGroup()?.name, viewSettingsScope(this.projectStore.current, viewStateKey, currentGroup())]);
    let knownSettings = settingsFingerprint(); let ownViewSave = 0;
    // The Webview saves full snapshots. Once this view's settings changed on disk, its snapshot is out of date:
    // it is not saved again until the Webview has reloaded with the settings from disk.
    let staleSettings = false;
    // Settings shared through a group are applied by reloading the Webview. Hidden panels reload
    // when shown and visible ones after edits settle, so a sibling panel is not reset on every save.
    let reloadPending = false; let reloadTimer: ReturnType<typeof setTimeout> | undefined;
    const reload = () => {
      if (reloadTimer !== undefined) clearTimeout(reloadTimer); reloadTimer = undefined;
      if (!reloadPending) return; reloadPending = false;
      panel.webview.html = rawLogHtml(panel.webview, this.extensionUri, document.fileName, vscode.env.language);
    };
    const scheduleReload = () => {
      reloadPending = true;
      if (!panel.visible) return;
      if (reloadTimer !== undefined) clearTimeout(reloadTimer);
      reloadTimer = setTimeout(reload, 1500);
    };
    const visibilitySubscription = panel.onDidChangeViewState(() => { if (panel.visible && reloadPending) reload(); });
    let knownAnalysisRevision = this.projectStore.analysisRevision;
    // The log's Clips, marked on its graphs. A Clip's own view is that range already, so it gets none.
    const clipRanges = () => clip ? [] : this.clipRangesOf(document);
    let knownClipRanges = JSON.stringify(clipRanges());
    // An open Clip shows the range it was opened with. When its range is changed, it is opened again with the new one.
    const openedClipRange = clip ? JSON.stringify(clipRange(clip)) : undefined;
    // Its name is in its URI too: renamed, it is opened again under the new one, from the same place.
    const openedLevel = this.projectStore.levelOfUri(document.uri);
    const projectSubscription = this.projectStore.onDidChange(() => {
      if (clip) {
        const current = this.projectStore.findClip(clipId ?? clip.id, source);
        // Its Clip was deleted: the tab would show a Clip that is no more, so it closes.
        if (!current) { panel.dispose(); return; }
        if (current && (JSON.stringify(clipRange(current)) !== openedClipRange || this.projectStore.clipUri(current, openedLevel).toString() !== document.uri.toString())) {
          const uri = this.projectStore.clipUri(current, openedLevel); const column = panel.viewColumn; const active = panel.active; panel.dispose();
          setTimeout(() => void vscode.commands.executeCommand('vscode.openWith', uri, 'sigmixa.rawLog', { viewColumn: column, preserveFocus: !active }), 200);
          return;
        }
      }
      const nextClipRanges = JSON.stringify(clipRanges()); if (nextClipRanges !== knownClipRanges) { knownClipRanges = nextClipRanges; void send({ type: 'clipRanges', clips: clipRanges() }); }
      const nextSettings = settingsFingerprint();
      if (nextSettings !== knownSettings) {
        knownSettings = nextSettings;
        if (this.projectStore.changeIsFromDisk) { staleSettings = true; scheduleReload(); }
        else if (!ownViewSave) scheduleReload();
      }
      if (knownAnalysisRevision === this.projectStore.analysisRevision) return;
      knownAnalysisRevision = this.projectStore.analysisRevision;
      void this.pluginManager.sync().then(() => document.rebuildSignals(sourceProject(this.projectStore, document.uri), knownAnalysisRevision)).then(() => send({ type: 'definitionsChanged' }));
    });
    const runtimeSubscription = this.pluginManager.onDidChangeRuntime(() => {
      void document.rebuildSignals(sourceProject(this.projectStore, document.uri), knownAnalysisRevision, true).then(() => send({ type: 'definitionsChanged' }));
    });
    // The condition search that is running (a newer one, a cancel or closing the editor stops it).
    let conditionSearchId = 0; let tableFindId = 0; let panelDisposed = false; const disposed = () => panelDisposed;
    const trajectoryRequests = new Map<string, number>();
    const maps = osmMapMessages(this.osmTiles, (reply) => { if (!panelDisposed) void send(reply); });
    panel.onDidDispose(() => { panelDisposed = true; maps.dispose(); if (reloadTimer !== undefined) clearTimeout(reloadTimer); subscription.dispose(); projectSubscription.dispose(); moveSubscription.dispose(); runtimeSubscription.dispose(); visibilitySubscription.dispose(); });
    panel.webview.onDidReceiveMessage((message: ToExtensionMessage) => {
      if (maps.handle(message)) return;
      if (message.type === 'ready') {
        trajectoryRequests.clear();
        staleSettings = false;
        const state = currentSettings();
        const viewState = state && typeof state === 'object' ? state as LogViewState : undefined;
        void send({ type: 'init', viewSettingsScope: viewSettingsScope(this.projectStore.current, viewStateKey, currentGroup()), place: this.projectStore.placeLabel(this.projectStore.levelOfUri(document.uri)), groupName: sourceGroup(this.projectStore, document.uri)?.name, fileName: document.fileName, parsing: document.isParsing, frames: document.store.size, diagnostics: document.diagnosticCount, channels: document.channelValues, viewState, clip: clip ? { name: clip.name, startTimestamp: clip.startTimestamp, endTimestamp: clip.endTimestamp } : undefined, timeReference: document.timeReference, timeEnd: document.timeEnd });
        void send({ type: 'clipRanges', clips: clipRanges() });
        void send({ type: 'sourceDiagnostics', groups: document.sourceDiagnosticGroups, total: document.diagnosticCount });
        void send({ type: 'analysisDiagnostics', groups: document.analysisDiagnosticGroups, total: document.analysisDiagnosticCount });
        void send({ type: 'busEvents', ...document.busEventList() });
      } else if (message.type === 'busEventsRequest') {
        void send({ type: 'busEvents', ...document.busEventList() });
      } else if (message.type === 'busEventRowRequest') {
        const row = document.busEventRow(message.index, message.filter, sourceProject(this.projectStore, document.uri), this.projectStore.analysisRevision);
        void send({ type: 'busEventRow', requestId: message.requestId, ...(row === undefined ? {} : { row }) });
      } else if (message.type === 'setViewSettingsScope') {
        // The workspace root is a group too (`currentGroup()` is undefined there): its logs can share settings as well.
        const group = currentGroup();
        ownViewSave++;
        void this.projectStore.update((project) => staleSettings ? project : switchViewSettingsScope(project, viewStateKey, message.state as Record<string, unknown>, group, message.scope, message.shown)).then(() => { panel.webview.html = rawLogHtml(panel.webview, this.extensionUri, document.fileName, vscode.env.language); }).catch((error) => vscode.window.showErrorMessage(`${t('Could not switch where view settings are saved', '表示設定の切り替えに失敗しました')}: ${errorText(error)}`)).finally(() => { ownViewSave--; });
      } else if (message.type === 'updateClipRange') {
        // The graphs already show the dragged range; whatever happens, they are told what is saved.
        // The Clip is one of this log's: it is named by this log and its ID, so no Clip of another log can be meant.
        void this.projectStore.update((project) => withClipRange(project, { id: message.clipId, sourcePath: source }, message.startTimestamp, message.endTimestamp))
          .catch((error) => vscode.window.showErrorMessage(t(`Could not change the Clip: ${errorText(error)}`, `クリップを変更できませんでした: ${errorText(error)}`)))
          .then(() => { knownClipRanges = JSON.stringify(clipRanges()); return send({ type: 'clipRanges', clips: clipRanges() }); });
      } else if (message.type === 'openClip') {
        // Opened from this log's graph, the Clip opens in the same place (group) as the log.
        const target = this.projectStore.findClip(message.clipId, source);
        if (target) void vscode.commands.executeCommand('sigmixa.openClip', target, { level: this.projectStore.levelOfUri(document.uri) });
      } else if (message.type === 'openWholeLog') {
        void vscode.commands.executeCommand('vscode.openWith', this.projectStore.logUri(document.filePath, this.projectStore.levelOfUri(document.uri)), 'sigmixa.rawLog');
      } else if (message.type === 'openText') {
        void vscode.workspace.openTextDocument({ content: message.text, language: 'plaintext' }).then((textDocument) => vscode.window.showTextDocument(textDocument, { viewColumn: vscode.ViewColumn.Beside, preview: false }));
      } else if (message.type === 'lastFramesRequest') {
        void document.lastFrames(message.timestamp).then((values) => send({ type: 'lastFrames', requestId: message.requestId, timestamp: message.timestamp, values }));
      } else if (message.type === 'pageRequest') {
        const page = document.query({ offset: message.offset, limit: message.limit, filter: message.filter }, sourceProject(this.projectStore, document.uri), this.projectStore.analysisRevision, message.find);
        void send({ type: 'page', requestId: message.requestId, ...page });
      } else if (message.type === 'findRequest') {
        if (message.view === 'table') {
          const id = ++tableFindId;
          const stopped = () => id !== tableFindId || disposed();
          void document.signalTableFind(message.selectedIds ?? [], message.text, message.from, message.direction, stopped).then((result) => {
            if (result && !stopped()) void send({ type: 'findResult', requestId: message.requestId, view: message.view, ...result });
          });
        } else {
          const result = document.rawFind({ filter: message.filter, find: message.find ?? {}, from: message.from, direction: message.direction }, sourceProject(this.projectStore, document.uri), this.projectStore.analysisRevision);
          void send({ type: 'findResult', requestId: message.requestId, view: message.view, ...result });
        }
      } else if (message.type === 'findClose') {
        if (message.view === 'table') tableFindId++;
        else document.closeFind();
      } else if (message.type === 'cancelParsing') {
        document.cancel();
      } else if (message.type === 'autoFitSampleRequest') {
        void document.widthRows({ filter: message.filter }, sourceProject(this.projectStore, document.uri), this.projectStore.analysisRevision).then((rows) => send({ type: 'autoFitSample', requestId: message.requestId, rows }));
      } else if (message.type === 'openFrameDefinition') {
        this.frameEditor.open(message.definitionId, undefined, sourceGroup(this.projectStore, document.uri)?.frames.some((frame) => frame.id === message.definitionId) ? sourceGroup(this.projectStore, document.uri)?.id : undefined);
      } else if (message.type === 'registerFrame') {
        void this.frameEditor.create({ canId: message.canId, extended: message.extended, frameLength: message.frameLength, groupId: sourceGroup(this.projectStore, document.uri)?.id });
      } else if (message.type === 'selectedRowsRequest') {
        void this.transferSelectedRows(document, message, send);
      } else if (message.type === 'conditionSearch') {
        const id = ++conditionSearchId; const began = Date.now();
        void document.findConditionIntervals(message, () => id !== conditionSearchId || disposed()).then((result) => {
          if (id !== conditionSearchId) return; conditionSearchId++;
          void send({ type: 'conditionSearchResult', requestId: message.requestId, ...(result ? { intervals: result.intervals, truncated: result.truncated, elapsedMs: Date.now() - began } : {}) });
        });
      } else if (message.type === 'conditionSearchCancel') {
        conditionSearchId++;
      } else if (message.type === 'createClips') {
        void this.createClips(document, message.ranges, send);
      } else if (message.type === 'signalTableCondition') {
        document.setTableCondition(message.condition);
      } else if (message.type === 'conditionNamesRequest') {
        void send({ type: 'conditionNames', names: document.conditionNames(sourceProject(this.projectStore, document.uri), this.projectStore.analysisRevision) });
      } else if (message.type === 'signalCatalogRequest') {
        const allDefinitions = document.signalCatalog();
        const definitions = message.view === 'table'
          ? allDefinitions.filter((item) => item.source.type !== 'calculated')
          : allDefinitions;
        void send({ type: 'signalCatalog', requestId: message.requestId, definitions, groups: signalCatalogGroups(allDefinitions, sourceProject(this.projectStore, document.uri), true), measuredIds: document.measuredSignalIds(), unmeasuredOption: viewSettingsScope(this.projectStore.current, viewStateKey, currentGroup()) === 'group' });
      } else if (message.type === 'signalTablePageRequest') {
        const page = document.signalTablePage(message.selectedIds, message.offset, message.limit, message.find);
        void send({
          type: 'signalTablePage', requestId: message.requestId, offset: page.offset, total: page.total, generation: page.generation, ...('unfiltered' in page ? { unfiltered: page.unfiltered } : {}),
          rows: page.rows.map((row, index) => ({ id: row.id, timestamp: row.timestamp, values: Object.fromEntries(Array.from(row.values, ([id, sample]) => [id, sample.value])), valueLabels: Object.fromEntries(Array.from(row.values).flatMap(([id, sample]) => sample.valueLabel ? [[id, sample.valueLabel]] : [])), changes: row.changes, ...(page.found ? { found: page.found.has(page.offset + index) } : {}) })),
        });
      } else if (message.type === 'signalTableSampleRequest') {
        void document.signalTableWidthRows(message.selectedIds).then((rows) => send({ type: 'signalTableSample', requestId: message.requestId, rows: rows.map((row) => ({ id: row.id, timestamp: row.timestamp, values: Object.fromEntries(Array.from(row.values, ([id, sample]) => [id, sample.value])), valueLabels: Object.fromEntries(Array.from(row.values).flatMap(([id, sample]) => sample.valueLabel ? [[id, sample.valueLabel]] : [])) })) }));
      } else if (message.type === 'signalTableRowsRequest') {
        void this.transferSignalTableRows(document, message, send);
      } else if (message.type === 'measuredSignalsRequest') {
        void send({ type: 'measuredSignals', requestId: message.requestId, samples: document.measuredSignals(message.selectedIds, message.timestamp) });
      } else if (message.type === 'timelineRangeRequest') {
        void send({ type: 'timelineRange', requestId: message.requestId, range: document.timelineRange });
      } else if (message.type === 'frameTimingRequest') {
        const cost = liveCost(message.live); const result = document.frameTiming(message.range, message.bins, message.maxTimes, cost);
        void send({ type: 'frameTiming', requestId: message.requestId, ...cost, fullRange: result.range, rows: result.rows });
      } else if (message.type === 'frameIntervalRequest') {
        // One answer per CAN ID asked for; a new view (no CAN ID yet) gets the one the log suggests. An unknown CAN ID falls back to that one too.
        // A view whose CAN IDs were all taken off shows none, but still lists what there is to choose.
        const cost = liveCost(message.live); const none = message.keys?.length === 0; const results = (none ? [undefined] : message.keys ?? [message.key]).map((key) => document.frameIntervals(key, message.range, message.buckets, message.maxPoints, cost));
        const items = none ? [] : results.map((result) => result.data).filter((item, index, all) => item.key !== undefined && all.findIndex((other) => other.key === item.key) === index);
        void send({ type: 'frameIntervals', requestId: message.requestId, ...cost, fullRange: results[0].range, data: results[0].data, items });
      } else if (message.type === 'distributionRequest') {
        const cost = liveCost(message.live); const result = document.distribution(message.selectedIds, message.range, message.bins, cost);
        void send({ type: 'distribution', requestId: message.requestId, ...cost, fullRange: result.range, rows: result.rows });
      } else if (message.type === 'stateTimelineRequest') {
        const cost = liveCost(message.live); const result = document.stateTimeline(message.selectedIds, message.range, message.bins, message.maxRuns, cost);
        void send({ type: 'stateTimeline', requestId: message.requestId, ...cost, fullRange: result.range, rows: result.rows });
      } else if (message.type === 'signalSeriesRequest') {
        const result = document.signalSeries(message.selectedIds, message.range, message.maxPoints, message.joined === true);
        void send({ type: 'signalSeries', requestId: message.requestId, fullRange: result.range, series: result.series.map((series) => ({ ...series, events: series.events ?? [] })) });
      } else if (message.type === 'trajectoryRequest') {
        trajectoryRequests.set(message.viewId, message.requestId);
        const stopped = () => panelDisposed || trajectoryRequests.get(message.viewId) !== message.requestId;
        const cost = liveCost(message.live);
        void document.trajectoryData(message.request, undefined, stopped, { whileLoading: true, cost }).then(tracks => {
          if (stopped()) return;
          trajectoryRequests.delete(message.viewId);
          if (tracks) void send({ type: 'trajectoryData', requestId: message.requestId, ...cost, tracks });
        });
      } else if (message.type === 'cancelAnalysis') {
        document.cancelAnalysis();
      } else if (message.type === 'exportSignalCsv') {
        void this.exportSignals(document, message.selectedIds, message.timeDisplay, message.condition);
      } else if (message.type === 'saveTimeSeriesImage') {
        void this.saveTimeSeriesImage(document, message);
      } else if (message.type === 'exportVisualize') {
        void (async () => {
          const format = await chooseExportFormat('Export', 'エクスポート'); if (!format) return;
          if (format === 'html') { await this.exportReport(document, currentSettings() as LogViewState, clip, message.trajectoryCurrentTime); return; }
          if (!requireRenderedImage(message)) return;
          const base = document.fileName.replace(/\.(?:asc|blf|mf4|mdf|mfc|csv)$/i, '');
          await saveRenderedImage({ title: 'Save All Graphs Image', japaneseTitle: '全グラフの画像を保存', defaultBasePath: path.join(path.dirname(document.filePath), `${clip?.name ?? base}-graphs`), image: message, format });
        })();
      } else if (message.type === 'saveTrajectoryImage') {
        void this.saveTrajectoryImage(document, message);
      } else if (message.type === 'snapTimeRangeRequest') {
        const startTimestamp = document.nearestFrameTimestamp(message.startTimestamp) ?? message.startTimestamp; const endTimestamp = document.nearestFrameTimestamp(message.endTimestamp) ?? message.endTimestamp;
        void send({ type: 'timeRangeAdjusted', requestId: message.requestId, startTimestamp: Math.min(startTimestamp, endTimestamp), endTimestamp: Math.max(startTimestamp, endTimestamp) });
      } else if (message.type === 'adjustTimeRangeRequest') {
        const current = message.edge === 'start' ? message.startTimestamp : message.endTimestamp; const next = document.adjacentFrameTimestamp(current, message.direction);
        const startTimestamp = message.edge === 'start' && next !== undefined ? Math.min(next, message.endTimestamp) : message.startTimestamp; const endTimestamp = message.edge === 'end' && next !== undefined ? Math.max(next, message.startTimestamp) : message.endTimestamp;
        void send({ type: 'timeRangeAdjusted', requestId: message.requestId, startTimestamp, endTimestamp });
      } else if (message.type === 'createTableClip') {
        if (document.isParsing || document.isAnalyzing || !Number.isInteger(message.startRow) || !Number.isInteger(message.endRow) || message.startRow < 0 || message.endRow <= message.startRow) return;
        const first = document.signalTablePage(message.signalIds, message.startRow, 1); const last = document.signalTablePage(message.signalIds, message.endRow, 1);
        if (first.generation !== message.generation || last.generation !== message.generation || !first.rows[0] || !last.rows[0]) { void vscode.window.showWarningMessage(t('Analysis results changed. Select the range again.', '解析結果が変わりました。範囲を選択し直してください。')); return; }
        void this.createClip(document, { type: 'createClip', startTimestamp: first.rows[0].timestamp, endTimestamp: last.rows[0].timestamp, signalIds: message.signalIds }, send, (currentSettings() as LogViewState | undefined)?.timeDisplay);
      } else if (message.type === 'createClip') {
        void this.createClip(document, message, send, message.viewState?.timeDisplay ?? (currentSettings() as LogViewState | undefined)?.timeDisplay);
      } else if (message.type === 'saveLogViewState') {
        ownViewSave++;
        void this.projectStore.update((project) => {
          // Another view of this log switched settings and this one has not been reloaded yet: what it shows belongs to the other settings.
          if (staleSettings || (message.shown !== undefined && message.shown !== viewSettingsScope(project, viewStateKey, currentGroup()))) return project;
          return saveViewSettings(project, viewStateKey, message.state as Record<string, unknown>, currentGroup());
        }).then(() => { viewStateSaveErrorShown = false; }).catch((error) => {
          if (viewStateSaveErrorShown) return; viewStateSaveErrorShown = true;
          void vscode.window.showErrorMessage(t(`Could not save the current SigMixa view settings: ${errorText(error)}`, `表示設定を保存できませんでした: ${errorText(error)}`));
        }).finally(() => { ownViewSave--; });
      }
    });
  }

  private async transferSelectedRows(document: RawLogDocument, message: Extract<ToExtensionMessage, { type: 'selectedRowsRequest' }>, send: (message: ToWebviewMessage) => Thenable<boolean>): Promise<void> {
    try {
      const result = document.selectedRowsText(message.ranges, message.filter, sourceProject(this.projectStore, document.uri), this.projectStore.analysisRevision, message.contentMode, message.action === 'open', message.timeDisplay);
      if (message.action === 'copy') { await vscode.env.clipboard.writeText(result.text); void send({ type: 'rowsCopied', count: result.count }); }
      else { const textDocument = await vscode.workspace.openTextDocument({ content: result.text, language: 'plaintext' }); await vscode.window.showTextDocument(textDocument, { viewColumn: vscode.ViewColumn.Beside, preview: false }); }
    } catch (error) { void vscode.window.showErrorMessage(t(`Could not ${message.action === 'copy' ? 'copy' : 'open'} RAW Log rows: ${errorText(error)}`, `RAWログの行を${message.action === 'copy' ? 'コピー' : '開くことが'}できませんでした: ${errorText(error)}`)); }
  }

  private async transferSignalTableRows(document: RawLogDocument, message: Extract<ToExtensionMessage, { type: 'signalTableRowsRequest' }>, send: (message: ToWebviewMessage) => Thenable<boolean>): Promise<void> {
    try {
      const result = document.selectedSignalRowsText(message.ranges, message.selectedIds, message.action === 'open', message.timeDisplay);
      if (message.action === 'copy') { await vscode.env.clipboard.writeText(result.text); void send({ type: 'signalTableRowsCopied', count: result.count }); }
      else { const textDocument = await vscode.workspace.openTextDocument({ content: result.text, language: 'plaintext' }); await vscode.window.showTextDocument(textDocument, { viewColumn: vscode.ViewColumn.Beside, preview: false }); }
    } catch (error) { void vscode.window.showErrorMessage(t(`Could not ${message.action === 'copy' ? 'copy' : 'open'} Signal Table rows: ${errorText(error)}`, `シグナルテーブルの行を${message.action === 'copy' ? 'コピー' : '開くことが'}できませんでした: ${errorText(error)}`)); }
  }

  /** The Clips of a log, as time ranges of it. */
  private clipRangesOf(document: RawLogDocument): { id: string; name: string; start: number; end: number }[] {
    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    return this.projectStore.current.clips.flatMap((item) => { const range = clipRange(item); return range && path.resolve(resolveClipPath(item, root)) === path.resolve(document.filePath) ? [{ id: item.id, name: item.name, start: range.start, end: range.end }] : []; });
  }

  /** A standalone HTML report of what this log/Clip shows: its Visualize graphs and its table Signals. */
  private async exportReport(document: RawLogDocument, state: LogViewState, clip?: ClipDefinition, trajectoryCurrentTime?: number): Promise<void> {
    const range = (clip ? clipRange(clip) : undefined) ?? document.timelineRange;
    if (!range) { void vscode.window.showWarningMessage(t('The log has no frames to report yet.', 'レポートに出力できるフレームがまだありません。')); return; }
    const graphs = reportGraphs(state, trajectoryCurrentTime); const tableIds = [...(state.tableSelectedIds ?? [])];
    const included = new Set([...graphs.flatMap((graph) => graph.signalIds), ...tableIds]);
    const notices: string[] = []; const name = clip?.name ?? document.fileName; const groupName = sourceGroup(this.projectStore, document.uri)?.name;
    const trajectorySignals = new Set(graphs.filter(graph => graph.kind === 'trajectory').flatMap(graph => graph.signalIds));
    const series = reportSeries(document, [...included], clip ? clipRange(clip) : undefined, trajectorySignals);
    const catalog = reportCatalog(document.signalCatalog(), signalCatalogGroups(document.signalCatalog(), sourceProject(this.projectStore, document.uri), true), included);
    const clipSpan = clip ? clipRange(clip) : undefined;
    // Every frame read so far is checked for E2E first, so the report shows all failed frames.
    await document.e2eReady();
    const analysis = reportAnalysis(document, state, range, [...new Set(graphs.filter((graph) => graph.kind !== 'trajectory').flatMap((graph) => graph.signalIds))], notices, (ids) => reportCatalog(document.signalCatalog(), signalCatalogGroups(document.signalCatalog(), sourceProject(this.projectStore, document.uri), true), ids));
    const rangeLabel = clipSpan ? formatTimeRange(clipSpan.start, clipSpan.end, state.timeDisplay, document.timeReference) : t('Whole file', 'ファイル全体');
    await saveReport(this.extensionUri, {
      formatVersion: REPORT_FORMAT_VERSION, kind: 'log', title: name, generatedAt: new Date().toISOString(), appVersion: extensionVersion(this.extensionUri),
      source: [clip ? `${document.fileName} · ${rangeLabel}` : document.fileName, ...(groupName ? [groupName] : [])], notices,
      comparison: { id: 'report', name, targets: [{ id: 'log', kind: clip ? 'clip' : 'file', offset: 0 }], graphs: inVisualizeOrder(state, [...graphs, ...analysis.views]), colors: { ...Object.assign({}, ...(state.visualizeViews ?? []).map((view) => view.settings?.chartColors ?? {})), ...(state.chartColors ?? {}) } },
      targets: [{ id: 'log', kind: clip ? 'clip' : 'file', name, fileName: document.fileName, filePath: document.fileName, groupName, rangeLabel, status: 'ready', start: range.start, end: range.end }],
      definitions: catalog.definitions, groups: catalog.groups, availability: { log: [...included] },
      series: [{ targetId: 'log', items: series }], table: reportTable(document, tableIds, { columnOrder: state.tableColumnOrder, graphIds: graphs.flatMap((graph) => graph.signalIds), series }),
      clipSpans: clip ? undefined : this.clipRangesOf(document),
      ...(analysis.analysis ? { analysis: analysis.analysis } : {}),
      time: { ...(document.timeReference ? { reference: document.timeReference } : {}), ...(state.timeDisplay ? { mode: state.timeDisplay } : {}) },
    }, name);
  }

  private async createClip(document: RawLogDocument, message: Extract<ToExtensionMessage, { type: 'createClip' }>, send: (message: ToWebviewMessage) => Thenable<boolean>, timeDisplay?: TimeDisplayMode): Promise<void> {
    const root = this.projectStore.requireWorkspace(); if (!root) return;
    // A Clip is always a time range; a whole log is compared or opened as the file itself.
    const range = { start: Math.min(message.startTimestamp, message.endTimestamp), end: Math.max(message.startTimestamp, message.endTimestamp) };
    if (!Number.isFinite(range.start) || !Number.isFinite(range.end) || range.end <= range.start) return;
    // Named by its times as this log shows them, so a BLF Clip is not named by a ten-digit number.
    const mode = effectiveTimeMode(timeDisplay, document.timeReference);
    const [start, end] = [range.start, range.end].map((value) => displaySeconds(value, mode, document.timeReference));
    const suggested = mode === 'datetime' ? `${document.fileName} ${formatClockTime(start, 3)}–${formatClockTime(end, 3)}` : `${document.fileName} ${start.toFixed(3)}–${end.toFixed(3)} s`;
    const name = await vscode.window.showInputBox({ title: t('Create Clip', 'クリップを作成'), prompt: t('Clip name', 'クリップ名'), value: suggested, validateInput: (value) => value.trim() ? undefined : t('Clip name is required.', 'クリップ名を入力してください') });
    if (!name) return;
    const id = `clip-${randomUUID()}`;
    try {
      // A Clip is only a name and a time range of the log. It is listed wherever the log is shown.
      await this.projectStore.update((project) => ({ ...project, clips: [...project.clips, {
        id, name: name.trim(), sourcePath: portableClipPath(document.filePath, root.fsPath), sourceFileName: document.fileName, startTimestamp: range.start, endTimestamp: range.end,
      }] }));
      void send({ type: 'clipCreated', clipId: id });
    } catch (error) { void vscode.window.showErrorMessage(t(`Could not create Clip: ${errorText(error)}`, `クリップを作成できませんでした: ${errorText(error)}`)); }
  }

  /** One Clip per range of the condition search, after asking once for the name they share ("<name> #1", "#2", …). */
  private async createClips(document: RawLogDocument, ranges: readonly { readonly start: number; readonly end: number }[], send: (message: ToWebviewMessage) => Thenable<boolean>): Promise<void> {
    const root = this.projectStore.requireWorkspace(); if (!root) return;
    const valid = ranges.filter((range) => Number.isFinite(range.start) && Number.isFinite(range.end) && range.end > range.start).slice(0, CONDITION_SEARCH_LIMIT);
    if (!valid.length) return;
    const name = await vscode.window.showInputBox({ title: valid.length === 1 ? t('Create Clip', 'クリップを作成') : t(`Create ${valid.length} Clips`, `${valid.length} 件のクリップを作成`), prompt: t('Clip name (numbered #1, #2, …)', 'クリップ名（#1, #2, … と番号が付きます）'), value: `${document.fileName} ${t('condition', '条件')}`, validateInput: (value) => value.trim() ? undefined : t('Clip name is required.', 'クリップ名を入力してください') });
    if (!name) return;
    try {
      const sourcePath = portableClipPath(document.filePath, root.fsPath);
      await this.projectStore.update((project) => ({ ...project, clips: [...project.clips, ...valid.map((range, index) => ({
        id: `clip-${randomUUID()}`, name: `${name.trim()} #${index + 1}`, sourcePath, sourceFileName: document.fileName, startTimestamp: range.start, endTimestamp: range.end,
      }))] }));
      void send({ type: 'clipsCreated', count: valid.length });
    } catch (error) { void vscode.window.showErrorMessage(t(`Could not create Clips: ${errorText(error)}`, `クリップを作成できませんでした: ${errorText(error)}`)); }
  }

  private async exportSignals(document: RawLogDocument, selectedIds: readonly string[], timeDisplay: TimeDisplayMode | undefined, condition: string): Promise<void> {
    if (!selectedIds.length) { void vscode.window.showWarningMessage(t('Select at least one Signal to export.', "エクスポートするシグナルを選択してください。")); return; }
    try {
      const writeCsv = document.prepareSignalCsv(selectedIds, timeDisplay, condition);
      const target = await vscode.window.showSaveDialog({ filters: { CSV: ['csv'] }, defaultUri: vscode.Uri.file(`${document.fileName.replace(/\.asc$/i, '')}-signals.csv`) });
      if (!target) return;
      if (target.scheme !== 'file') { void vscode.window.showErrorMessage(t('Signal CSV export currently requires a local file target.', "シグナルCSVの保存先にはローカルファイルを選択してください。")); return; }
      await writeCsv(target.fsPath);
      void vscode.window.showInformationMessage(t(`Signal CSV exported: ${target.fsPath}`, `シグナルCSVを保存しました: ${target.fsPath}`));
    } catch (error) { void vscode.window.showErrorMessage(t(`Signal CSV export failed: ${errorText(error)}`, `シグナルCSVを保存できませんでした: ${errorText(error)}`)); }
  }

  private async saveTimeSeriesImage(document: RawLogDocument, image: RenderedImage): Promise<void> {
    const base = document.fileName.replace(/\.(?:asc|blf|mf4|mdf|mfc|csv)$/i, ''); await saveRenderedImage({ title: 'Save Time Series Image', japaneseTitle: '時系列画像を保存', defaultBasePath: path.join(path.dirname(document.filePath), `${base}-time-series`), image });
  }

  private async saveTrajectoryImage(document: RawLogDocument, image: RenderedImage): Promise<void> {
    const base = document.fileName.replace(/\.(?:asc|blf|mf4|mdf|mfc|csv)$/i, ''); await saveRenderedImage({ title: 'Save Trajectory Image', japaneseTitle: '軌跡画像を保存', defaultBasePath: path.join(path.dirname(document.filePath), `${base}-trajectory`), image });
  }



}

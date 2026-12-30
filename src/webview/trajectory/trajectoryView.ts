import { onTimeDisplayChange, timeLabel } from '../shared/timeDisplay';
import { attachNumberStepper } from '../shared/numberStepper';
import { createLegendEntry, markUnmeasured } from '../shared/signalLegend';
import { emphasizeSignal } from '../shared/signalEmphasis';
import { enhanceChoiceSelect, syncChoiceSelect } from '../shared/choiceGroup';
import { buttonContextAction, type ViewContextAction } from '../shared/viewContextAction';
import { ViewElements } from '../shared/viewElements';
import { axisMapValue, invertedAxisMap, trajectoryMappedAxisScale, type TrajectoryAxisMap, type TrajectoryMappedScale } from '../../core/trajectory/trajectory';
import { geoReference, geoToLocal, gnssAxisMaps, localToGeo, trajectoryCoordinatesFrom, type GeoReference, type TrajectoryCoordinates } from '../../core/trajectory/trajectoryGeo';
import type { TrajectoryColorSettings, TrajectoryData } from '../../core/trajectory/trajectoryData';
import { OsmTileLayer, backgroundMapLabel, groundMapFrame, MAP_LINE_EDGE, MAP_LINE_EDGE_WIDTH, osmAttributionBox, osmAttributionLink, paintOsmAttribution, paintScaleBar, placeOsmAttribution, receiveMapConsent, requestMapConsent } from '../shared/osmTileLayer';
import { clipTrajectoryEdges, trajectoryDisconnected, trajectorySceneFrame, measureTrajectory, presetTrajectoryView, projectPoint3d, trajectoryViewFrom, trailAt, trajectoryAxisCorner, trajectoryAxisEndpoints, trajectorySeriesColor as trackColor, type TrajectoryPoint as CoreTrajectoryPoint, type TrajectoryCoordinateSystem, type TrajectoryViewTransform } from '../../core/trajectory/trajectory';
import { TrajectoryCamera, fitTrajectoryPlot, fitTrajectoryScene, reframeTrajectoryPlot, reframeTrajectoryScene, trajectoryPitchLimits, trajectorySceneScale } from '../../core/trajectory/trajectoryCamera';
import type { TrajectorySeriesDefinition as TrackDefinition, LogViewState, SignalGroupDto, ToExtensionMessage, ToWebviewMessage } from '../../extension/editors/rawLogProtocol';
import type { SignalDefinition } from '../../core/signal/signal';
import type { TimelineController } from '../shared/timelineController';
import { t } from '../shared/i18n';
import { chartWheelGesture } from '../shared/chartWheel';
import { bindPressRepeat } from '../shared/pressRepeat';
import { commonDisplayUnit, type CommonDisplayUnit } from '../../core/units/displayUnit';
import { downsampleExtremes } from '../../core/timeline/timeline';
import { createSvgCanvas, type ChartContext } from '../shared/svgCanvas';
import type { SheetImage } from '../shared/imageSheet';
import { withBrandMark } from '../shared/brandMark';
import { gnssOutOfRangeWarning, placeTickLabel, separateTitles, ticksThatFit, type LabelBox } from '../shared/trajectoryLabels';
import { iconButton, secondaryToolbar, textIconButton, viewActionGroup, type ViewCardState } from '../shared/iconButton';
import { TrajectoryColorControls, paintTrajectoryColorLegend, trajectoryColors, type TrajectoryColors } from '../shared/trajectoryColor';

type TrajectoryPoint = CoreTrajectoryPoint & { readonly seriesId?: string };

export class TrajectoryView {
  private readonly elements: ViewElements;
  private tracks: TrackDefinition[] = [];
  private activeTrack = 0;
  private highlightedTrackId?: string;
  private readonly lifetime = new AbortController();
  private resizeObserver?: ResizeObserver;
  private unsubscribeTimeline?: () => void;
  private unsubscribePosition?: () => void;
  private unsubscribeVisibility?: () => void;
  private unsubscribeTimeDisplay?: () => void;
  private unsubscribeRange?: () => void;
  private readonly timelineSource = crypto.randomUUID();
  get isConfigured(): boolean { return this.tracks.some((track) => this.drawable(track)); }
  dispose(): void { this.hide(); this.lifetime.abort(); this.resizeObserver?.disconnect(); this.unsubscribeTimeline?.(); this.unsubscribePosition?.(); this.unsubscribeVisibility?.(); this.unsubscribeRange?.(); this.unsubscribeTimeDisplay?.(); }
  private listenWindow<K extends keyof WindowEventMap>(type: K, listener: (event: WindowEventMap[K]) => void): void { window.addEventListener(type, listener, { signal: this.lifetime.signal }); }
  private definitions = new Map<string, SignalDefinition>(); private groups: readonly SignalGroupDto[] = []; private groupBySignal = new Map<string, string>();
  private xId?: string; private yId?: string; private zId?: string; private invert: { x: boolean; y: boolean; z: boolean }; private equalAspect: boolean;
  private connectGaps: boolean; private showGrid: boolean; private showPoints: boolean; private showLine: boolean;
  private colorSettings?: TrajectoryColorSettings;
  private readonly colorControls: TrajectoryColorControls;
  private colors?: TrajectoryColors;
  private colorOrigins = new Map<string, number>();
  private trail: 'all' | 'to-current' | 'last-seconds'; private trailSeconds: number; private readonly camera: TrajectoryCamera; private coordinateSystem: TrajectoryCoordinateSystem;
  private readonly canvas: HTMLCanvasElement; private readonly search: HTMLInputElement; private data: readonly TrajectoryData[] = []; private analysisPoints: readonly TrajectoryPoint[] = []; private points: readonly TrajectoryPoint[] = [];
  /** The Signals the log has samples of; the axis lists offer these, what is chosen, and the rest only on request. */
  private measured: ReadonlySet<string> | undefined; private unmeasuredOption = false; private showUnmeasured = false;
  private listed(id: string): boolean { return !this.measured || this.measured.has(id) || (this.unmeasuredOption && this.showUnmeasured); }
  private visible = false; private catalogRequest = 0; private seriesRequest = 0; private counter = 300_000; private current?: number;
  private loading = false;
  /** The points shown are only those read so far: drawn, but not exported. Stays set until the points of the whole log are here. */
  private partial = false;
  /** The log has ended: the next answer brings the whole trajectory, in place of what was read so far. */
  private finishing = false;
  /**
   * While the log loads and the user has zoomed or moved: the points the zoom and pan were made on. The camera stays measured
   * from these, so the points added later do not move what is on screen.
   */
  private heldPoints?: readonly TrajectoryPoint[];
  /** A saved zoom and pan belong to the whole trajectory: kept here while a part of it is shown fitted. */
  private savedCamera?: TrajectoryViewTransform;
  private projectedPoints: readonly ProjectedTrajectoryPoint[] = []; private hoverTimestamp?: number; private canvasDragMoved = false;
  /** The on-screen 2D plot's centre (canvas pixels) and pixels per unit at zoom 1, where zoom and pan are measured from. */
  private plot2d?: { readonly x: number; readonly y: number; readonly pixelsPerUnit: number };
  /** The plot area of the on-screen 2D drawing: points outside it are cut off and cannot be hovered. Undefined in 3D. */
  private hoverBounds?: { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number };
  /** Whether the camera's zoom and pan belong to the 3D scene; switching between 2D and 3D fits the new mode afresh. */
  private drawnIn3d?: boolean;
  /** XYZ, or GNSS latitude/longitude/altitude drawn in metres east/north of `geo`; a setting of the whole view. */
  private coordinates: TrajectoryCoordinates; private geo?: GeoReference; private showMap: boolean;
  /** GNSS positions left out per series for lying outside ±90° / ±180°, shown as a ⚠ on its legend entry. */
  private outOfRange = new Map<string, number>(); private legendWarnings = '[]';
  private readonly tiles: OsmTileLayer; private readonly attribution: HTMLAnchorElement;
  private coordinateDisplayUnit?: CommonDisplayUnit; private measurementMode = false; private exporting = false;
  /** The point under each series' Trace cursor in the last drawing; a series without a drawn cursor has no entry. */
  private readonly cursorPoints = new Map<string, CoreTrajectoryPoint>(); private measurementTimestamps: number[] = [];

  constructor(private readonly host: HTMLElement, initial: LogViewState | undefined, private readonly post: (message: ToExtensionMessage) => void, private readonly save: (partial: Partial<LogViewState>) => void, private readonly timeline: TimelineController, optionsHost?: HTMLElement, actionsHost?: HTMLElement) {
    this.elements = new ViewElements(host, optionsHost, actionsHost);
    this.tracks = initial?.trajectorySeries?.length ? structuredClone([...initial.trajectorySeries]) : [{ id: crypto.randomUUID(), name: t('Series 1', '系列1'), xId: initial?.trajectoryXId, yId: initial?.trajectoryYId, zId: initial?.trajectoryZId }];
    this.xId = initial?.trajectoryXId; this.yId = initial?.trajectoryYId; this.zId = initial?.trajectoryZId; this.invert = { x: false, y: false, z: false, ...initial?.trajectoryInvert };
    this.xId = this.tracks[0].xId; this.yId = this.tracks[0].yId; this.zId = this.tracks[0].zId;
    this.equalAspect = initial?.trajectoryEqualAspect ?? true; this.connectGaps = initial?.trajectoryConnectGaps !== false; this.showGrid = initial?.trajectoryShowGrid !== false; this.showPoints = initial?.trajectoryShowPoints !== false; this.trail = initial?.trajectoryTrail ?? 'all'; this.trailSeconds = initial?.trajectoryTrailSeconds ?? 10; this.camera = new TrajectoryCamera(trajectoryViewFrom(initial?.trajectoryView), initial?.trajectoryView ? initial.trajectoryViewFit === true : true); this.coordinateSystem = initial?.trajectoryCoordinateSystem === 'left' ? 'left' : 'right';
    this.coordinates = trajectoryCoordinatesFrom(initial?.trajectoryCoordinates); this.camera.setPitchLimits(trajectoryPitchLimits(this.coordinates)); this.showMap = initial?.trajectoryShowMap === true;
    this.showLine = initial?.trajectoryShowLine !== false; this.colorSettings = initial?.trajectoryColor;
    this.loadActiveTrack();
    host.innerHTML = `<div class="trajectory-layout"><aside class="trajectory-pane"><div class="trajectory-search-row" style="display:flex;align-items:center;gap:var(--sm-space-xs);min-width:0"><input class="trajectory-search" style="flex:1 1 auto;min-width:0" type="search" placeholder="${t('Search Signals…', 'シグナルを検索…')}" aria-label="${t('Search trajectory Signals', '軌跡用シグナルを検索')}"><button class="icon-button trajectory-unmeasured" type="button" hidden style="flex:0 0 auto"></button></div><label class="trajectory-coordinates-label">${t('Coordinates', '座標')}<select class="trajectory-coordinates"><option value="xyz">XYZ</option><option value="gnss">GNSS</option></select></label><div class="trajectory-tracks"></div><button class="trajectory-add-track" type="button"><span class="codicon codicon-add" aria-hidden="true"></span> ${t('Add series', '系列を追加')}</button><div class="trajectory-checks"><label><input class="invert-x" type="checkbox"> ${t('Invert X', 'Xを反転')}</label><label><input class="invert-y" type="checkbox"> ${t('Invert Y', 'Yを反転')}</label><label class="invert-z-label"><input class="invert-z" type="checkbox"> ${t('Invert Z', 'Zを反転')}</label><label class="coordinate-system-label">${t('Coordinate system', '座標系')}<select class="trajectory-coordinate-system"><option value="right">${t('Right-handed', '右手系')}</option><option value="left">${t('Left-handed', '左手系')}</option></select></label><label class="equal-aspect-label"><input class="equal-aspect" type="checkbox"> ${t('Equal aspect', '縦横比を統一')}</label><label><input class="show-grid" type="checkbox"> ${t('Grid values', '数値グリッド')}</label><label><input class="show-points" type="checkbox"> ${t('Data points', 'データ点')}</label><label class="show-map-label"><input class="show-map" type="checkbox"> ${backgroundMapLabel()}</label></div><label>${t('Trail', '軌跡範囲')}<select class="trail-mode"><option value="all">${t('All', 'すべて')}</option><option value="to-current">${t('To current time', '現在時刻まで')}</option><option value="last-seconds">${t('Last N seconds', '直近N秒')}</option></select></label><label class="trail-seconds-label">${t('Trail seconds', '軌跡の秒数')}<input class="trail-seconds" type="number" min="0" step="1"></label></aside><section class="trajectory-main"><div class="view-toolbar"><strong class="trajectory-mode">2D</strong><label class="chart-option"><input class="trajectory-connect-gaps" type="checkbox">${t('Connect gaps', '欠損区間を接続')}</label><span class="trajectory-camera-controls"><button class="trajectory-zoom-in"></button><button class="trajectory-zoom-out"></button><button class="preset-x"></button><button class="preset-y"></button><button class="preset-z"></button><button class="preset-reset">${t('Reset View', '表示をリセット')}</button></span><button class="save-trajectory-image">${t('Save Image…', '画像を保存…')}</button><span class="spacer"></span><span class="trajectory-status muted">${t('Choose X and Y Signals', 'XとYのシグナルを選択')}</span></div><div class="trajectory-legend" role="group" aria-label="${t('Trajectory legend', '軌跡の凡例')}"></div><div class="trajectory-canvas-wrap"><canvas aria-label="${t('Trajectory. Hover a point to inspect it; click to move the playback position.', '軌跡。点にマウスを合わせて値を確認、クリックで再生位置を移動。')}"></canvas></div></section></div>`;
    this.elements.querySelector('.show-points')!.parentElement!.insertAdjacentHTML('beforebegin', `<label><input class="show-line" type="checkbox"> ${t('Show line', '線を表示')}</label>`);
    const colors = document.createElement('div');
    this.elements.querySelector('.trajectory-checks')!.after(colors);
    this.colorControls = new TrajectoryColorControls(colors, (settings) => { this.colorSettings = settings; this.persist(); this.request(); });
    this.colorControls.sync(this.colorSettings);
    this.elements.querySelector('.save-trajectory-image')!.insertAdjacentHTML('beforebegin', `<button class="trajectory-measure-toggle" aria-pressed="false">${t('Measure 2 Points', '2点計測')}</button>`);
    this.elements.querySelector('.trajectory-canvas-wrap')!.insertAdjacentHTML('beforebegin', `<div class="trajectory-measurement" hidden><strong>A → B</strong><span class="trajectory-measurement-value"></span><span class="spacer"></span><button class="trajectory-measure-clear">${t('Clear Measurement', '計測を解除')}</button></div>`);
    this.elements.querySelector('.trajectory-add-track')!.addEventListener('click', () => {
      this.storeActiveTrack();
      let number = this.tracks.length + 1;
      while (this.tracks.some((track) => track.name === `${t('Series', '系列')}${number}`)) number++;
      this.tracks.push({ id: crypto.randomUUID(), name: `${t('Series', '系列')}${number}` });
      this.activateTrack(this.tracks.length - 1); this.renderTrackControls(); this.persist();
      const name = this.elements.querySelectorAll<HTMLInputElement>('.trajectory-track-name')[this.activeTrack];
      name.focus(); name.select();
    });
    this.canvas = this.elements.querySelector('canvas')!; this.search = this.elements.querySelector('.trajectory-search')!;
    this.tiles = new OsmTileLayer((message) => this.post(message), () => this.draw()); this.attribution = osmAttributionLink();
    const canvasWrap = this.elements.querySelector<HTMLElement>('.trajectory-canvas-wrap')!; if (getComputedStyle(canvasWrap).position === 'static') canvasWrap.style.position = 'relative'; canvasWrap.appendChild(this.attribution);
    this.bind(); enhanceChoiceSelect(this.elements.querySelector<HTMLSelectElement>('.trajectory-coordinates')!, t('Coordinates', '座標')); enhanceChoiceSelect(this.elements.querySelector<HTMLSelectElement>('.trail-mode')!, t('Trail interval', '軌跡の表示範囲')); enhanceChoiceSelect(this.elements.querySelector<HTMLSelectElement>('.trajectory-coordinate-system')!, t('Coordinate system', '座標系')); this.applyControls(); this.renderTrackControls(); this.updateMode(); this.updateMeasurementControls();
    const toolbar = this.elements.querySelector<HTMLElement>('.trajectory-main>.view-toolbar')!; iconButton(this.elements.querySelector<HTMLButtonElement>('.preset-reset')!, 'discard', t('Reset view', '表示をリセット')); const measure = iconButton(this.elements.querySelector<HTMLButtonElement>('.trajectory-measure-toggle')!, 'symbol-ruler', t('Measure two points', '2点計測')); const saveImage = iconButton(this.elements.querySelector<HTMLButtonElement>('.save-trajectory-image')!, 'export', t('Save image', '画像を保存')); const secondary = secondaryToolbar(measure, saveImage); secondary.setAttribute('aria-label', t('Secondary actions', '補助操作')); toolbar.appendChild(secondary); this.updateMode(); this.updateMeasurementControls();
    this.unsubscribeTimeline = this.timeline.subscribe((timestamp, source) => { if (source === this.timelineSource) return; this.hoverTimestamp = timestamp; this.draw(); });
    this.unsubscribePosition = this.timeline.subscribePosition((timestamp) => { this.current = timestamp; this.draw(); });
    this.unsubscribeRange = this.timeline.subscribeRange(() => this.draw());
    this.unsubscribeVisibility = this.timeline.subscribePositionVisibility(() => this.draw());
    this.unsubscribeTimeDisplay = onTimeDisplayChange(() => this.draw());
    (this.resizeObserver = new ResizeObserver(() => this.draw())).observe(this.elements.querySelector('.trajectory-canvas-wrap')!);
    if (optionsHost) {
      const pane = this.elements.querySelector<HTMLElement>('.trajectory-pane')!;
      const settings = document.createElement('details'); settings.className = 'display-settings';
      const summary = document.createElement('summary'); summary.textContent = t('Drawing settings', '描画設定'); settings.appendChild(summary);
      const group = (caption: string, selectors: string[], className?: string) => {
        const section = document.createElement('fieldset'); section.className = `trajectory-drawing-group ${className ?? ''}`;
        const legend = document.createElement('legend'); legend.textContent = caption; section.append(legend);
        for (const selector of selectors) {
          const input = this.elements.querySelector<HTMLElement>(selector)!;
          section.append(input.parentElement!);
        }
        settings.append(section);
      };
      group(t('Axes and aspect', '軸の向き・比率'), ['.invert-x', '.invert-y', '.invert-z', '.trajectory-coordinate-system', '.equal-aspect'], 'trajectory-axis-settings');
      group(t('Data and grid', 'データ・グリッド'), ['.show-line', '.show-points', '.show-grid', '.trajectory-connect-gaps', '.show-map'], 'trajectory-data-settings');
      settings.append(colors);
      group(t('Trail interval', '軌跡の表示範囲'), ['.trail-mode', '.trail-seconds']);
      this.elements.querySelector('.trajectory-checks')!.remove();
      settings.appendChild(toolbar);
      optionsHost.append(settings, pane);
      this.elements.querySelector<HTMLElement>('.trajectory-mode')!.hidden = true;
      this.elements.querySelector<HTMLElement>('.trajectory-status')!.hidden = true;
    }
    if (actionsHost) {
      const camera = this.elements.querySelector<HTMLElement>('.trajectory-camera-controls')!;
      camera.classList.add('view-action-group'); camera.setAttribute('role', 'group'); camera.setAttribute('aria-label', t('Adjust display', '表示調整'));
      const clear = iconButton(this.elements.querySelector<HTMLButtonElement>('.trajectory-measure-clear')!, 'clear-all', t('Clear measurement', '計測を解除'));
      actionsHost.append(camera, viewActionGroup(t('Analysis', '解析'), measure, clear), viewActionGroup(t('Export', 'エクスポート'), saveImage));
      secondary.remove();
    }
  }

  contextActions(): (ViewContextAction | null)[] {
    const action = (selector: string, label?: string) => buttonContextAction(this.elements.querySelector<HTMLButtonElement>(selector)!, label);
    const items: (ViewContextAction | null)[] = [action('.trajectory-measure-toggle')];
    if (this.measurementTimestamps.length) items.push(action('.trajectory-measure-clear', t('Clear measurement', '計測を解除')));
    items.push(null, action('.trajectory-zoom-in', t('Zoom in', '拡大')), action('.trajectory-zoom-out', t('Zoom out', '縮小')), ...(this.is3d() ? (['x', 'y', 'z'] as const).map((axis) => action(`.preset-${axis}`)) : []), action('.preset-reset'));
    items.push(action('.save-trajectory-image')); return items;
  }
  show(): void { const wasVisible = this.visible; this.visible = true; if (!this.catalogRequest) { this.catalogRequest = ++this.counter; this.post({ type: 'signalCatalogRequest', requestId: this.catalogRequest, view: 'trajectory' }); } else if (!wasVisible) this.request(this.partial); this.draw(); }
  hide(): void { this.visible = false; this.tiles.stop(); }
  handle(message: ToWebviewMessage): void {
    if (this.tiles.receive(message) || receiveMapConsent(message)) return;
    if (message.type === 'signalCatalog' && message.requestId === this.catalogRequest) { this.measured = message.measuredIds ? new Set(message.measuredIds) : undefined; this.unmeasuredOption = message.unmeasuredOption === true; this.setCatalog(message.definitions, message.groups); this.request(this.partial); }
    else if (message.type === 'trajectoryData' && message.requestId === this.seriesRequest) { this.loading = false; this.takeData(message.tracks); }
    else if (message.type === 'parseComplete') { this.finishing = this.partial; }
    else if (message.type === 'definitionsChanged') {
      this.catalogRequest = 0; this.seriesRequest = 0;
      // What was read so far stays until the whole trajectory replaces it.
      if (!this.finishing) this.clearPoints(); if (this.visible) this.show();
    }
  }

  private bind(): void {
    this.search.addEventListener('input', () => this.renderAxisOptions());
    this.elements.querySelector<HTMLButtonElement>('.trajectory-unmeasured')!.addEventListener('click', () => { this.showUnmeasured = !this.showUnmeasured; this.renderAxisOptions(); });
    for (const axis of ['x', 'y', 'z'] as const) (this.elements.querySelector(`.invert-${axis}`) as HTMLInputElement).addEventListener('change', (event) => { this.invert[axis] = (event.target as HTMLInputElement).checked; this.persist(); this.rebuildPoints(); });
    (this.elements.querySelector('.equal-aspect') as HTMLInputElement).addEventListener('change', (event) => { this.equalAspect = (event.target as HTMLInputElement).checked; this.persist(); this.draw(); });
    (this.elements.querySelector('.trajectory-connect-gaps') as HTMLInputElement).addEventListener('change', (event) => { this.connectGaps = (event.target as HTMLInputElement).checked; this.persist(); this.updateMeasurementControls(); this.draw(); });
    (this.elements.querySelector('.show-grid') as HTMLInputElement).addEventListener('change', (event) => { this.showGrid = (event.target as HTMLInputElement).checked; this.persist(); this.draw(); });
    (this.elements.querySelector('.show-points') as HTMLInputElement).addEventListener('change', (event) => { this.showPoints = (event.target as HTMLInputElement).checked; this.persist(); this.draw(); });
    const showLine = this.elements.querySelector<HTMLInputElement>('.show-line')!;
    showLine.checked = this.showLine;
    showLine.addEventListener('change', () => { this.showLine = showLine.checked; this.persist(); this.draw(); });
    // Turning the map on asks once (in the extension) whether tiles may be fetched; a cancel leaves it off.
    const showMap = this.elements.querySelector<HTMLInputElement>('.show-map')!;
    showMap.addEventListener('change', () => {
      if (!showMap.checked) { this.showMap = false; this.tiles.stop(); this.persist(); this.draw(); return; }
      showMap.disabled = true;
      void requestMapConsent((message) => this.post(message)).then((granted) => { showMap.disabled = false; showMap.checked = granted; this.showMap = granted; if (granted) this.persist(); this.draw(); });
    });
    // XYZ ⇄ GNSS: every series shows the other kind's Signals, which each series keeps for both kinds.
    const coordinates = this.elements.querySelector<HTMLSelectElement>('.trajectory-coordinates')!;
    coordinates.addEventListener('change', () => {
      const next = trajectoryCoordinatesFrom(coordinates.value); if (next === this.coordinates) return;
      // Metres on the ground and the Signals' own units do not share a zoom: the new kind starts fitted.
      this.storeActiveTrack(); this.coordinates = next; this.loadActiveTrack(); this.measurementTimestamps = []; this.camera.setPitchLimits(trajectoryPitchLimits(next)); this.savedCamera = undefined; this.camera.reset(fitTrajectoryPlot(this.camera.view));
      this.renderTrackControls(); this.updateMeasurementControls(); this.persist(); this.request();
    });
    (this.elements.querySelector('.trail-mode') as HTMLSelectElement).addEventListener('change', (event) => { this.trail = (event.target as HTMLSelectElement).value as typeof this.trail; this.applyControls(); this.persist(); this.draw(); });
    attachNumberStepper(this.elements.querySelector('.trail-seconds') as HTMLInputElement);
    (this.elements.querySelector('.trail-seconds') as HTMLInputElement).addEventListener('change', (event) => { this.trailSeconds = Math.max(0, Number((event.target as HTMLInputElement).value) || 0); this.persist(); this.draw(); });
    for (const [selector, icon, label, factor] of [
      ['.trajectory-zoom-out', 'zoom-out', t('Zoom out; hold to repeat', '縮小・長押しで連続'), 1 / 1.5],
      ['.trajectory-zoom-in', 'zoom-in', t('Zoom in; hold to repeat', '拡大・長押しで連続'), 1.5],
    ] as const) {
      const button = iconButton(this.elements.querySelector<HTMLButtonElement>(selector)!, icon, label);
      bindPressRepeat(button, () => this.zoom(factor), { intervalMs: 180 });
    }
    for (const axis of ['x', 'y', 'z'] as const) textIconButton(this.elements.querySelector<HTMLButtonElement>(`.preset-${axis}`)!, axis.toUpperCase(), viewAlongLabel(axis));
    (this.elements.querySelector('.trajectory-coordinate-system') as HTMLSelectElement).addEventListener('change', (event) => { this.coordinateSystem = (event.target as HTMLSelectElement).value === 'left' ? 'left' : 'right'; this.persist(); this.draw(); });
    for (const preset of ['x', 'y', 'z', 'reset'] as const) this.elements.querySelector(`.preset-${preset}`)!.addEventListener('click', () => { this.savedCamera = undefined; this.camera.reset(preset === 'reset' && !this.is3d() ? fitTrajectoryPlot(this.camera.view) : presetTrajectoryView(preset)); this.persist(); this.draw(); });
    this.elements.querySelector('.trajectory-measure-toggle')!.addEventListener('click', () => { this.measurementMode = !this.measurementMode; /* Leaving measurement removes A and B, so no half-made selection is left on screen. */ if (!this.measurementMode) { this.measurementTimestamps = []; this.draw(); } this.updateMeasurementControls(); });
    this.elements.querySelector('.trajectory-measure-clear')!.addEventListener('click', () => { this.measurementTimestamps = []; this.updateMeasurementControls(); this.draw(); });
    this.elements.querySelector('.save-trajectory-image')!.addEventListener('click', () => this.saveImage());
    // 2D has no angle to turn, so any drag moves the plot, as on the comparison screen's trajectory card.
    this.canvas.addEventListener('mousedown', (event) => { if (event.button !== 0 && event.button !== 1) return; event.preventDefault(); this.canvasDragMoved = false; this.camera.beginDrag(event.clientX, event.clientY, event.button === 1 || event.shiftKey || !this.is3d()); this.canvas.classList.add('dragging'); });
    this.canvas.addEventListener('mousemove', (event) => { if (!this.camera.dragging) this.updateHover(event); });
    this.canvas.addEventListener('mouseleave', () => { if (!this.camera.dragging && this.hoverTimestamp !== undefined) { this.hoverTimestamp = undefined; this.timeline.set(undefined, this.timelineSource); this.canvas.classList.remove('point-hover'); this.draw(); } });
    this.canvas.addEventListener('click', () => { if (this.canvasDragMoved) { this.canvasDragMoved = false; return; } if (this.hoverTimestamp === undefined) return; if (this.measurementMode) { this.measurementTimestamps = this.measurementTimestamps.length === 1 && this.measurementTimestamps[0] !== this.hoverTimestamp ? [this.measurementTimestamps[0], this.hoverTimestamp] : [this.hoverTimestamp]; this.updateMeasurementControls(); this.draw(); } else this.seek(this.hoverTimestamp); });
    this.listenWindow('mousemove', (event) => { if (!this.camera.dragging || !this.camera.dragTo(event.clientX, event.clientY, { pixelsPerUnit: this.is3d() ? this.sceneScale(this.canvas.clientWidth, this.canvas.clientHeight) : this.plot2d?.pixelsPerUnit ?? 1, height: this.canvas.clientHeight, coordinateSystem: this.handedness })) return; this.hoverTimestamp = undefined; this.draw(); });
    this.listenWindow('mouseup', () => { const drag = this.camera.endDrag(); if (drag?.changed) this.savedCamera = undefined; if (drag) { this.canvasDragMoved = drag.moved; this.persist(); } this.canvas.classList.remove('dragging'); });
    this.canvas.addEventListener('wheel', (event) => {
      const gesture = chartWheelGesture(event, this.canvas.clientHeight);
      if (gesture.kind !== 'zoom') return;
      // One mouse-wheel notch zooms about 1.5×, like the time-series graph; trackpad pinches send small deltas and stay smooth.
      event.preventDefault(); const rect = this.canvas.getBoundingClientRect();
      this.zoom(Math.exp(-clamp(gesture.delta, -40, 40) * .01), { x: event.clientX - rect.left, y: event.clientY - rect.top });
    }, { passive: false });
  }

  /** Zooms, keeping the scene point under `anchor` (canvas pixels) in place; without an anchor the canvas centre stays. */
  private zoom(factor: number, anchor?: { x: number; y: number }): void {
    const width = this.canvas.clientWidth; const height = this.canvas.clientHeight;
    // 3D zooms about the canvas centre; 2D about the plot's centre, in the plot's own pixels per unit.
    const frame = this.is3d() ? { x: width / 2, y: height / 2, pixelsPerUnit: this.sceneScale(width, height) } : this.plot2d;
    if (!frame) return;
    this.savedCamera = undefined; this.camera.zoom(factor, anchor && { dx: anchor.x - frame.x, dy: anchor.y - frame.y, pixelsPerUnit: frame.pixelsPerUnit }); this.persist(); this.draw();
  }
  /** The view zoomed and moved so every point of the trajectory (all series, not only the trail) fills a scene of this size. */
  private fitView(view: TrajectoryViewTransform, width: number, height: number): TrajectoryViewTransform {
    // The unthinned points: a selected time range draws these, and thinning keeps only each axis's extremes, not those of every viewing angle.
    return fitTrajectoryScene(view, this.stretched(this.analysisPoints.length ? this.analysisPoints : this.points), this.sceneCenters(), this.sceneScale(width, height), width, height, this.handedness);
  }
  /** The scene point drawn at the canvas centre before panning: the middle of the data. */
  private sceneCenters(): readonly [number, number, number] { return trajectorySceneFrame(this.stretched(this.framePoints)).center; }
  /** The points the camera is measured from: those shown, or while the log loads those the user zoomed or moved on. */
  private get framePoints(): readonly TrajectoryPoint[] { return (!this.camera.fitted && this.heldPoints) || this.points; }
  /** Screen pixels per data unit at zoom 1: the widest extent of the data spans 68% of the shorter canvas side. */
  private sceneScale(width: number, height: number): number { return trajectorySceneScale(trajectorySceneFrame(this.stretched(this.framePoints)).span, width, height); }
  /** GNSS is always right-handed: east, north and up. */
  private get handedness(): TrajectoryCoordinateSystem { return this.coordinates === 'gnss' ? 'right' : this.coordinateSystem; }
  /**
   * How much a GNSS altitude is stretched in 3D: 1 with equal aspect (true heights, often flat next to kilometres of
   * road), otherwise so that the altitude range is as tall as the wider of the east/north ranges.
   */
  private zStretch(): number {
    if (this.coordinates !== 'gnss' || this.equalAspect || !this.is3d()) return 1;
    const extent = (axis: 'x' | 'y' | 'z') => { let minimum = Infinity; let maximum = -Infinity; for (const point of this.framePoints) { const value = point[axis] ?? 0; if (value < minimum) minimum = value; if (value > maximum) maximum = value; } return maximum - minimum; };
    const height = extent('z'); const width = Math.max(extent('x'), extent('y'));
    return height > 0 && width > 0 ? width / height : 1;
  }
  private stretched<T extends CoreTrajectoryPoint>(points: readonly T[]): readonly T[] { const k = this.zStretch(); return k === 1 ? points : points.map((point) => ({ ...point, z: (point.z ?? 0) * k })); }

  /** True when the pointer is over the trajectory canvas, which owns hover, rotation, zoom and measurement. */
  isPlotTarget(event: MouseEvent): boolean { return event.target === this.canvas; }
  /** Scrolls the graph settings to one series and focuses its X axis. */
  revealOption(trackId: string): void {
    const card = Array.from(this.elements.querySelectorAll<HTMLElement>('.trajectory-track-card')).find((item) => item.dataset.trackId === trackId); if (!card) return;
    card.scrollIntoView({ block: 'nearest' });
    card.querySelector<HTMLSelectElement>('select')?.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
    card.classList.remove('option-revealed'); void card.offsetWidth; card.classList.add('option-revealed');
  }
  /**
   * The series field behind the X/Y/Z slot in the kind shown. GNSS puts longitude on X (east), latitude on Y (north)
   * and altitude on Z; `xId`/`yId`/`zId` hold the active series' slots of the kind shown.
   */
  private field(axis: 'x' | 'y' | 'z'): 'xId' | 'yId' | 'zId' | 'longitudeId' | 'latitudeId' | 'altitudeId' { return this.coordinates === 'gnss' ? ({ x: 'longitudeId', y: 'latitudeId', z: 'altitudeId' } as const)[axis] : `${axis}Id`; }
  private trackAxis(track: TrackDefinition, axis: 'x' | 'y' | 'z'): string | undefined { return track[this.field(axis)]; }
  private drawable(track: TrackDefinition): boolean { return Boolean(this.trackAxis(track, 'x') && this.trackAxis(track, 'y')); }
  private trackIds(track: TrackDefinition): string[] { return (['x', 'y', 'z'] as const).map((axis) => this.trackAxis(track, axis)).filter((id): id is string => Boolean(id)); }
  /** The slots in the order the series card lists them: latitude first for GNSS. */
  private rowAxes(): readonly ('x' | 'y' | 'z')[] { return this.coordinates === 'gnss' ? ['y', 'x', 'z'] : ['x', 'y', 'z']; }
  /** The slot the others must share a frame with: X, or latitude for GNSS. GNSS altitude may come from any frame. */
  private anchorAxis(): 'x' | 'y' { return this.coordinates === 'gnss' ? 'y' : 'x'; }
  private sameFrameRequired(axis: 'x' | 'y' | 'z'): boolean { return axis !== this.anchorAxis() && !(this.coordinates === 'gnss' && axis === 'z'); }
  /** The name of a slot: X/Y/Z, or Latitude/Longitude/Altitude. */
  private slotName(axis: 'x' | 'y' | 'z', short = false): string {
    if (this.coordinates !== 'gnss') return axis.toUpperCase();
    if (short) return axis === 'x' ? t('Lon', '経度') : axis === 'y' ? t('Lat', '緯度') : t('Alt', '高度');
    return axis === 'x' ? t('Longitude', '経度') : axis === 'y' ? t('Latitude', '緯度') : t('Altitude', '高度');
  }
  private storeActiveTrack(): void { this.tracks[this.activeTrack] = { ...this.tracks[this.activeTrack], [this.field('x')]: this.xId, [this.field('y')]: this.yId, [this.field('z')]: this.zId }; }
  private loadActiveTrack(): void { const track = this.tracks[this.activeTrack]; this.xId = this.trackAxis(track, 'x'); this.yId = this.trackAxis(track, 'y'); this.zId = this.trackAxis(track, 'z'); }
  private activateTrack(index: number): void {
    if (index === this.activeTrack) return;
    this.storeActiveTrack(); this.activeTrack = index; this.loadActiveTrack();
    this.measurementTimestamps = []; this.updateMeasurementControls(); this.draw();
  }
  private renderTrackControls(): void {
    const container = this.elements.querySelector<HTMLElement>('.trajectory-tracks')!; container.replaceChildren();
    this.tracks.forEach((track, index) => {
      const card = document.createElement('section'); card.className = 'trajectory-track-card'; card.dataset.trackId = track.id;
      const header = document.createElement('div'); header.className = 'trajectory-track-header';
      const swatch = document.createElement('span'); swatch.className = 'trajectory-track-color'; swatch.style.background = trackColor(index); swatch.setAttribute('aria-hidden', 'true');
      const name = document.createElement('input'); name.className = 'trajectory-track-name'; name.value = track.name; name.setAttribute('aria-label', t('Series name', '系列名')); name.title = t('Edit series name', '系列名を編集');
      name.addEventListener('change', () => { const value = name.value.trim() || this.tracks[index].name; name.value = value; this.tracks[index] = { ...this.tracks[index], name: value }; this.persist(); });
      name.addEventListener('keydown', (event) => {
        if (event.isComposing) return;
        if (event.key === 'Enter') { event.preventDefault(); name.blur(); }
        if (event.key === 'Escape') { event.preventDefault(); name.value = this.tracks[index].name; name.blur(); }
      });
      const remove = iconButton(document.createElement('button'), 'trash', t('Remove this series', 'この系列を削除')); remove.disabled = this.tracks.length < 2;
      remove.addEventListener('click', () => {
        this.storeActiveTrack(); this.tracks.splice(index, 1); this.activeTrack = Math.min(this.activeTrack, this.tracks.length - 1); this.loadActiveTrack();
        this.measurementTimestamps = []; this.updateMeasurementControls(); this.renderTrackControls(); this.persist(); this.request();
        this.elements.querySelectorAll<HTMLInputElement>('.trajectory-track-name')[this.activeTrack]?.focus();
      });
      header.append(swatch, name, remove); card.appendChild(header);
      card.addEventListener('focusin', () => this.activateTrack(index));
      for (const axis of this.rowAxes()) {
        const label = document.createElement('label'); label.className = 'trajectory-axis-row';
        // One line, as wide as the longest of the card's captions, so the selects line up: "緯度" no longer breaks into two lines.
        const caption = document.createElement('span'); caption.textContent = this.slotName(axis); caption.style.color = axisColor(axis); caption.style.minWidth = `${Math.max(...this.rowAxes().map((item) => this.slotName(item).length))}ch`;
        const select = document.createElement('select'); select.className = `axis-${axis}`; select.setAttribute('aria-label', `${this.slotName(axis)} ${t('Signal', 'シグナル')}`);
        select.addEventListener('change', () => {
          this.activateTrack(index); this.setAxisId(axis, select.value || undefined);
          if (axis === this.anchorAxis()) this.clearIncompatibleAxes();
          this.storeActiveTrack(); this.renderAxisOptions(); this.persist(); this.request();
        });
        label.append(caption, select); card.appendChild(label);
      }
      container.appendChild(card);
    });
    this.renderAxisOptions();
  }
  private legendEntries(): { id: string; name: string; color: string; detail: string }[] {
    return this.tracks.flatMap((track, index) => {
      if (!this.drawable(track)) return [];
      const detail = this.rowAxes().flatMap((axis) => {
        const id = this.trackAxis(track, axis); if (!id) return [];
        const definition = this.definitions.get(id);
        return [`${this.slotName(axis)}: ${definition?.name ?? id}${definition?.unit ? ` (${definition.unit})` : ''}`];
      }).join(' · ');
      return [{ id: track.id, name: track.name, color: trackColor(index), detail }];
    });
  }
  /** The card's title, shown at the start of the legend row so title and legend share one flow. */
  private legendLead?: HTMLElement;
  private inlineTitle = false;
  onCardState?: (state: ViewCardState) => void;
  setLegendLead(lead: HTMLElement): void { this.legendLead = lead; this.renderLegend(); }
  private renderLegend(): void {
    const legend = this.elements.querySelector<HTMLElement>('.trajectory-legend')!;
    const lead = this.legendLead as HTMLInputElement | undefined; const editing = !!lead && document.activeElement === lead; const caret = editing ? [lead!.selectionStart, lead!.selectionEnd] as const : undefined;
    legend.replaceChildren(); this.highlightedTrackId = undefined;
    const entries = this.legendEntries(); const inline = !!lead && entries.length > 0;
    if (inline) legend.append(lead!);
    for (const item of this.legendEntries()) {
      const entry = createLegendEntry(item.name, item.color, (active) => {
        this.highlightedTrackId = active ? item.id : undefined;
        emphasizeSignal(entry, active, item.color); this.draw();
      });
      entry.className = 'trajectory-legend-entry'; entry.dataset.trackId = item.id;
      entry.setAttribute('aria-label', `${item.name} · ${item.detail}`); entry.title = `${item.name}\n${item.detail}`;
      const outOfRange = this.outOfRange.get(item.id) ?? 0; markUnmeasured(entry, outOfRange > 0, gnssOutOfRangeWarning(outOfRange));
      legend.append(entry);
    }
    if (inline !== this.inlineTitle) { this.inlineTitle = inline; this.onCardState?.({ inlineTitle: inline, noData: false }); }
    if (editing && lead!.isConnected) { lead!.focus(); if (caret) lead!.setSelectionRange(caret[0], caret[1]); }
  }
  private paintExportLegend(context: ChartContext, width: number): number {
    const items = this.legendEntries(); if (!items.length) return 0;
    context.save(); context.font = '12px sans-serif'; context.textAlign = 'left'; context.textBaseline = 'middle';
    let x = 24; let y = 72;
    for (const item of items) {
      let label = item.name;
      while (label.length > 1 && context.measureText(label).width > width - 82) label = label.slice(0, -2) + '…';
      const itemWidth = context.measureText(label).width + 34;
      if (x > 24 && x + itemWidth > width - 24) { x = 24; y += 24; }
      context.fillStyle = item.color; context.fillRect(x, y - 2, 14, 3);
      context.fillStyle = css('--vscode-foreground', '#ddd'); context.fillText(label, x + 20, y); x += itemWidth;
    }
    context.restore(); return y - 60 + 16;
  }
  private is3d(): boolean { return this.tracks.some((track) => !!this.trackAxis(track, 'z')); }
  private setCatalog(definitions: readonly SignalDefinition[], groups: readonly SignalGroupDto[]): void {
    this.definitions = new Map(definitions.map((item) => [item.id, item])); this.groups = groups;
    this.groupBySignal.clear(); for (const group of this.groups) for (const id of group.signalIds) this.groupBySignal.set(id, group.id);
    this.colorControls.setCatalog(definitions.filter(item => this.listed(item.id) || item.id === this.colorSettings?.signalId));
    this.renderAxisOptions();
  }
  private clearIncompatibleAxes(): void { const anchor = this.axisId(this.anchorAxis()); const group = anchor ? this.groupBySignal.get(anchor) : undefined; for (const axis of ['x', 'y', 'z'] as const) { const id = this.axisId(axis); if (id && this.sameFrameRequired(axis) && this.groupBySignal.get(id) !== group) this.setAxisId(axis, undefined); } }
  private renderAxisOptions(): void {
    const measured = this.measured; const hiddenCount = measured ? [...this.definitions.keys()].filter((id) => !measured.has(id)).length : 0;
    const filterToggle = this.elements.querySelector<HTMLButtonElement>('.trajectory-unmeasured')!; filterToggle.hidden = !(this.unmeasuredOption && hiddenCount > 0);
    iconButton(filterToggle, 'filter', this.showUnmeasured
      ? t('Showing every Signal. Click to show only the Signals in this log.', 'すべてのシグナルを表示中。クリックでこのログにあるシグナルだけに絞り込みます。')
      : t('Only Signals in this log', 'このログのシグナルだけ表示'));
    filterToggle.setAttribute('aria-pressed', String(!this.showUnmeasured));
    const query = this.search.value.trim().toLowerCase();
    this.elements.querySelectorAll<HTMLElement>('.trajectory-track-card').forEach((card, index) => {
      const track = this.tracks[index]; const anchor = this.trackAxis(track, this.anchorAxis()); const xGroup = anchor ? this.groupBySignal.get(anchor) : undefined;
      for (const axis of ['x', 'y', 'z'] as const) {
        const select = card.querySelector<HTMLSelectElement>(`.axis-${axis}`)!; const selected = this.trackAxis(track, axis); select.replaceChildren();
        const blank = document.createElement('option'); blank.value = ''; blank.textContent = axis === 'z' ? t('None — 2D', 'なし（2D）') : t('Choose Signal…', 'シグナルを選択…'); select.appendChild(blank);
        for (const group of this.groups) {
          if (this.sameFrameRequired(axis) && xGroup && group.id !== xGroup) continue;
          const options = group.signalIds.map((id) => this.definitions.get(id)).filter((item): item is SignalDefinition => Boolean(item) && (item!.id === selected || this.listed(item!.id)) && (item!.id === selected || !query || `${item!.name} ${item!.unit ?? ''}`.toLowerCase().includes(query)));
          if (!options.length) continue;
          const optgroup = document.createElement('optgroup'); optgroup.label = group.label;
          for (const definition of options) { const option = document.createElement('option'); option.value = definition.id; option.textContent = `${definition.name}${definition.unit ? ` (${definition.unit})` : ''}`; optgroup.appendChild(option); }
          select.appendChild(optgroup);
        }
        if (selected && !Array.from(select.options).some((option) => option.value === selected)) {
          const missing = document.createElement('option'); missing.value = selected; missing.textContent = `${t('Unavailable', '未取得')}: ${this.definitions.get(selected)?.name ?? selected}`; select.appendChild(missing);
        }
        select.value = selected ?? '';
      }
    });
    this.updateMode(); this.renderLegend();
  }
  private axisId(axis: 'x' | 'y' | 'z'): string | undefined { return axis === 'x' ? this.xId : axis === 'y' ? this.yId : this.zId; }
  private setAxisId(axis: 'x' | 'y' | 'z', value: string | undefined): void { if (axis === 'x') this.xId = value; else if (axis === 'y') this.yId = value; else this.zId = value; }
  /**
   * A Clip's path starts and ends where the object was at the Clip's start and end times: on the line between the
   * nearest point outside the Clip and the first/last point in it. These two points are not measured data, so they stay marked `carried`.
   */
  private clipEdges(points: readonly CoreTrajectoryPoint[]): readonly CoreTrajectoryPoint[] { return clipTrajectoryEdges(points, this.timeline.bounds); }
  /** Asks for what has been read so far while the log loads; false when there is nothing to ask or an answer is awaited. */
  refresh(): boolean { if (!this.visible || this.loading || !this.definitions.size || !this.isConfigured) return false; this.request(true); return true; }
  private clearPoints(): void { this.data = []; this.points = []; this.analysisPoints = []; this.heldPoints = undefined; this.partial = false; this.finishing = false; this.restoreCamera(); }
  /** Puts back the saved camera set aside while a part of the trajectory was shown. */
  private restoreCamera(): void { if (this.savedCamera) this.camera.restore(this.savedCamera, false); this.savedCamera = undefined; }
  /** The points of the log, or those read so far. What the user zoomed to or moved to meanwhile stays where it is. */
  private takeData(tracks: readonly TrajectoryData[]): void {
    const shown = this.partial && this.points.length > 0; const growing = this.timeline.loading; const moved = shown && !this.camera.fitted;
    if (growing) {
      this.data = tracks; this.partial = true;
      if (moved) this.heldPoints ??= this.points;
      else { this.heldPoints = undefined; if (!this.camera.fitted) { this.savedCamera = this.camera.view; this.camera.reset(this.is3d() ? this.camera.view : fitTrajectoryPlot(this.camera.view)); } }
      this.rebuildPoints(true); return;
    }
    const width = Math.max(1, this.canvas.parentElement!.clientWidth); const height = Math.max(1, this.canvas.parentElement!.clientHeight);
    const measured = () => ({ plot: this.plotFrame(width, height), center: this.sceneCenters(), pixelsPerUnit: this.sceneScale(width, height), stretch: this.zStretch(), geo: this.geo });
    const from = moved ? measured() : undefined;
    this.data = tracks; this.heldPoints = undefined; this.partial = false; this.finishing = false; this.restoreCamera();
    this.rebuildPoints(false, () => {
      if (!from || !this.points.length) return; const to = measured();
      // GNSS metres are counted from the middle of the positions, which the later ones moved.
      const place = (x: number, y: number) => { if (!from.geo || !to.geo) return { x, y }; const at = localToGeo(x, y, from.geo); return geoToLocal(at.latitude, at.longitude, to.geo); };
      if (this.is3d()) { const { x, y } = place(from.center[0], from.center[1]); this.camera.restore(reframeTrajectoryScene(this.camera.view, { center: [x, y, from.center[2] / from.stretch * to.stretch], pixelsPerUnit: from.pixelsPerUnit }, to, this.handedness), false); }
      else this.camera.restore(reframeTrajectoryPlot(this.camera.view, { ...from.plot, ...place(from.plot.x, from.plot.y) }, to.plot), false);
      this.persist();
    });
  }
  /** `keep`: the points shown stay until the answer replaces them, as they are of the same Signals. */
  private request(keep = false): void {
    this.seriesRequest = ++this.counter;
    if (!this.visible || !this.tracks.some((track) => this.drawable(track))) {
      this.loading = false; if (!this.visible && this.partial) return; this.clearPoints(); this.rebuildPoints(); return;
    }
    this.loading = true;
    if (!keep) this.elements.querySelector('.trajectory-status')!.textContent = t('Loading trajectory…', '軌跡を読み込み中…');
    this.storeActiveTrack();
    const axes = this.tracks.flatMap(track => {
      const x = this.trackAxis(track, 'x'); const y = this.trackAxis(track, 'y'); const z = this.trackAxis(track, 'z');
      return x && y ? [{ id: track.id, x, y, z }] : [];
    });
    this.coordinateDisplayUnit = this.coordinates === 'gnss' ? undefined : commonDisplayUnit(this.tracks.flatMap(track => this.trackIds(track)).map(id => this.definitions.get(id)?.unit));
    if (!keep) { this.clearPoints(); this.draw(); }
    this.post({ type: 'trajectoryRequest', requestId: this.seriesRequest, live: this.timeline.loading || undefined, viewId: this.timelineSource, request: { axes, coordinates: this.coordinates, color: this.colorSettings, unit: this.coordinateDisplayUnit?.unit } });
  }
  /** `hold`: the camera stays measured from the points it was set on, and so do GNSS metres; `placed` runs before the new points are drawn. */
  private rebuildPoints(hold = false, placed?: () => void): void {
    const gnss = this.coordinates === 'gnss'; if (!hold) this.heldPoints = undefined;
    if (!this.heldPoints || !gnss) this.geo = gnss ? geoReference(this.data.flatMap(track => track.points.flatMap(point =>
      point.carried ? [] : [{ latitude: point.y, longitude: point.x }]))) : undefined;
    this.outOfRange = new Map(this.data.filter(track => track.outOfRange).map(track => [track.id, track.outOfRange]));
    const geo = this.geo;
    const tracks = this.data.map(track => {
      const points = track.points.map(point => {
        if (geo) return { ...point, ...geoToLocal(point.y, point.x, geo) };
        return { ...point, x: this.invert.x ? -point.x : point.x, y: this.invert.y ? -point.y : point.y, z: point.z === undefined ? undefined : this.invert.z ? -point.z : point.z };
      });
      return { ...track, points: this.clipEdges(points).map(point => ({ ...point, seriesId: track.id })) };
    });
    this.colorOrigins = new Map(tracks.flatMap(track => track.points.length ? [[track.id, track.points[0].timestamp] as const] : []));
    const velocityUnit = gnss ? 'm/s' : this.coordinateDisplayUnit?.family === 'length' ? `${this.coordinateDisplayUnit.unit}/s` : undefined;
    this.colors = trajectoryColors(this.colorSettings, tracks, this.definitions.get(this.colorSettings?.signalId ?? ''), velocityUnit);
    this.analysisPoints = tracks.flatMap(track => track.points).sort((a, b) => a.timestamp - b.timestamp);
    this.points = tracks.flatMap(track => downsampleExtremes(track.points, 4000, point => [point.x, point.y, point.z ?? 0, point.colorValue ?? 0])).sort((a, b) => a.timestamp - b.timestamp);
    // A measured point stays also when the points added later thin it out.
    const kept = this.analysisPoints.filter((point) => this.measurementTimestamps.includes(point.timestamp) && !this.points.includes(point));
    if (kept.length) this.points = [...this.points, ...kept].sort((a, b) => a.timestamp - b.timestamp);
    this.measurementTimestamps = this.measurementTimestamps.filter((timestamp) => this.points.some((point) => point.timestamp === timestamp));
    if (this.points.length) { this.current = this.timeline.position ?? this.points[0].timestamp; } else this.current = undefined;
    // A series with positions outside the latitude/longitude range carries a ⚠ in the legend, saying how many were left out.
    const warnings = JSON.stringify([...this.outOfRange]); if (warnings !== this.legendWarnings) { this.legendWarnings = warnings; this.renderLegend(); }
    this.updateMode(); placed?.(); this.updateMeasurementControls(); this.draw();
  }
  private resetCamera(view: TrajectoryViewTransform): void { this.savedCamera = undefined; this.camera.reset(view); }
  private updateMode(): void { const is3d = this.is3d(); this.elements.querySelector('.trajectory-mode')!.textContent = is3d ? '3D' : '2D'; for (const axis of ['x', 'y', 'z'] as const) this.elements.querySelector<HTMLElement>(`.preset-${axis}`)!.hidden = !is3d; if (this.drawnIn3d !== undefined && this.drawnIn3d !== is3d) this.resetCamera(fitTrajectoryPlot(this.camera.view)); this.drawnIn3d = is3d; (this.elements.querySelector('.invert-z-label') as HTMLElement).hidden = !is3d || this.coordinates === 'gnss';
    // GNSS: north up, east right, altitude up and right-handed, so inversion and the coordinate system are not offered; its 2D is always
    // to scale, while in 3D equal aspect says whether heights are true or stretched to the box.
    const gnss = this.coordinates === 'gnss';
    for (const axis of ['x', 'y'] as const) this.elements.querySelector<HTMLElement>(`.invert-${axis}`)!.parentElement!.hidden = gnss;
    (this.elements.querySelector('.coordinate-system-label') as HTMLElement).hidden = !is3d || gnss; (this.elements.querySelector('.equal-aspect-label') as HTMLElement).hidden = gnss ? !is3d : is3d;
    this.elements.querySelector<HTMLElement>('.show-map-label')!.hidden = !gnss;
    const coordinates = this.elements.querySelector<HTMLSelectElement>('.trajectory-coordinates')!; if (coordinates.value !== this.coordinates) { coordinates.value = this.coordinates; syncChoiceSelect(coordinates); }
    textIconButton(this.elements.querySelector<HTMLButtonElement>('.preset-z')!, 'Z', gnss ? t('View from above', '真上から') : viewAlongLabel('z')); this.canvas.classList.toggle('mode-3d', is3d); this.canvas.title = is3d ? t('Drag to rotate · Shift+drag to pan · Ctrl/Cmd+wheel to zoom', 'ドラッグで回転 · Shift+ドラッグで移動 · Ctrl/Cmd＋ホイールで拡大縮小') : t('Drag to pan · Ctrl/Cmd+wheel to zoom · Click to move playback', 'ドラッグで移動 · Ctrl/Cmd＋ホイールで拡大縮小 · クリックで再生位置を移動'); }
  private applyControls(): void { for (const axis of ['x', 'y', 'z'] as const) (this.elements.querySelector(`.invert-${axis}`) as HTMLInputElement).checked = this.invert[axis]; (this.elements.querySelector('.equal-aspect') as HTMLInputElement).checked = this.equalAspect; (this.elements.querySelector('.trajectory-connect-gaps') as HTMLInputElement).checked = this.connectGaps; (this.elements.querySelector('.show-grid') as HTMLInputElement).checked = this.showGrid; (this.elements.querySelector('.show-points') as HTMLInputElement).checked = this.showPoints; (this.elements.querySelector('.show-map') as HTMLInputElement).checked = this.showMap; (this.elements.querySelector('.trajectory-coordinate-system') as HTMLSelectElement).value = this.coordinateSystem; syncChoiceSelect(this.elements.querySelector<HTMLSelectElement>('.trajectory-coordinate-system')!); (this.elements.querySelector('.trail-mode') as HTMLSelectElement).value = this.trail; syncChoiceSelect(this.elements.querySelector<HTMLSelectElement>('.trail-mode')!); (this.elements.querySelector('.trail-seconds') as HTMLInputElement).value = String(this.trailSeconds); (this.elements.querySelector('.trail-seconds-label') as HTMLElement).hidden = this.trail !== 'last-seconds'; }
  private seek(timestamp: number | undefined): void { if (timestamp !== undefined) this.timeline.setPosition(timestamp, this.timelineSource); }
  private draw(): void {
    if (!this.visible) return; const wrap = this.canvas.parentElement!; const width = Math.max(1, wrap.clientWidth); const height = Math.max(1, wrap.clientHeight); const ratio = devicePixelRatio || 1; this.canvas.width = width * ratio; this.canvas.height = height * ratio; this.canvas.style.width = `${width}px`; this.canvas.style.height = `${height}px`; const context = this.canvas.getContext('2d')!; context.scale(ratio, ratio); context.clearRect(0, 0, width, height);
    const saveButton = this.elements.querySelector<HTMLButtonElement>('.save-trajectory-image')!; saveButton.disabled = this.partial || !this.points.length || this.current === undefined;
    if (!this.points.length || this.current === undefined) {
      this.projectedPoints = []; this.hoverTimestamp = undefined; this.timeline.set(undefined, this.timelineSource);
      this.canvas.classList.remove('point-hover'); this.tiles.stop(); placeOsmAttribution(this.attribution, undefined, width, height);
      context.fillStyle = css('--vscode-descriptionForeground', '#888');
      const text = this.loading || (this.timeline.loading && this.isConfigured) ? t('Loading trajectory…', '軌跡を読み込み中…') :
        this.isConfigured ? t('No valid trajectory points.', '有効な軌跡点がありません。') : this.coordinates === 'gnss'
          ? t('Choose latitude and longitude Signals from the same frame.', '同じフレームの緯度と経度のシグナルを選択してください。')
          : t('Choose synchronized X and Y Signals.', '時刻が同期したXとYのシグナルを選択してください。');
      context.fillText(text, 20, 30); return;
    }
    const trail = this.timeline.range ? this.analysisPoints : trailAt(this.points, this.current, this.trail === 'last-seconds' ? { type: 'last-seconds', seconds: this.trailSeconds } : { type: this.trail }); this.is3d() ? this.draw3d(context, trail, width, height) : this.draw2d(context, trail, width, height); const point = nearest(this.points, this.current);
    this.elements.querySelector('.trajectory-status')!.textContent = point ? [timeLabel(point.timestamp, fmtSeconds), ...this.statusAxes(point).map((axis) => this.coordinateStatus(axis, point[axis]!))].join(' · ') : t('No current point', '現在位置なし');
  }
  /** How a plotted coordinate reads on its axis: as it is (negated when inverted), or GNSS degrees. */
  private axisMap(axis: 'x' | 'y' | 'z'): TrajectoryAxisMap { return this.coordinates === 'gnss' && this.geo && axis !== 'z' ? gnssAxisMaps(this.geo)[axis] : invertedAxisMap(this.inverted(axis)); }
  /** GNSS keeps north up and east right: only its altitude can be inverted. */
  /** GNSS is never inverted (north up, east right, altitude up); a saved X/Y/Z invert applies to XYZ only. */
  private inverted(axis: 'x' | 'y' | 'z'): boolean { return this.coordinates === 'gnss' ? false : this.invert[axis]; }
  private axisScale(axis: 'x' | 'y' | 'z', values: readonly number[] = this.points.map((point) => point[axis] ?? 0)): TrajectoryMappedScale { return trajectoryMappedAxisScale(values, this.axisMap(axis)); }
  /** True when the 2D background map is drawn (on screen or in an export). */
  private get mapShown(): boolean { return this.coordinates === 'gnss' && this.showMap && !!this.geo; }
  /** The 2D plot at zoom 1: its axes, their pixels per data unit and the data at its centre. */
  private plotFrame(width: number, height: number) {
    // GNSS is drawn to scale, as a map is: equal aspect always.
    const equal = this.coordinates === 'gnss' || this.equalAspect; const points = this.framePoints;
    const xScale = this.axisScale('x', points.map((point) => point.x)); const yScale = this.axisScale('y', points.map((point) => point.y));
    const spanX = xScale.maximum - xScale.minimum; const spanY = yScale.maximum - yScale.minimum;
    const plotW = Math.max(1, width - PLOT_PAD.left - PLOT_PAD.right); const plotH = Math.max(1, height - PLOT_PAD.top - PLOT_PAD.bottom);
    const sx = plotW / spanX; const sy = plotH / spanY; const scale = Math.min(sx, sy);
    return { xScale, yScale, spanX, spanY, plotW, plotH, kx: equal ? scale : sx, ky: equal ? scale : sy, x: (xScale.minimum + xScale.maximum) / 2, y: (yScale.minimum + yScale.maximum) / 2 };
  }
  private draw2d(context: ChartContext, points: readonly TrajectoryPoint[], width: number, height: number): void {
    const mapShown = this.mapShown; const pad = PLOT_PAD;
    const { xScale, yScale, spanX, spanY, plotW, plotH, kx, ky, x: midX, y: midY } = this.plotFrame(width, height);
    // The route fits at the same scale, and the surrounding map fills the plot.
    const usedW = mapShown ? plotW : spanX * kx; const usedH = mapShown ? plotH : spanY * ky;
    const left = pad.left + (plotW - usedW) / 2; const top = pad.top + (plotH - usedH) / 2;
    // Zoom and pan as in 3D: a fitted camera shows the whole plot at zoom 1. Pan is in units of the plot's pixels per unit at zoom 1, so a drag follows the pointer on both axes also without equal aspect.
    const view = this.camera.frame(fitTrajectoryPlot, !this.exporting);
    const pixelsPerUnit = Math.min(kx, ky); const centerX = left + usedW / 2; const centerY = top + usedH / 2;
    const zx = kx * view.zoom; const zy = ky * view.zoom; const offsetX = view.panX * pixelsPerUnit * view.zoom; const offsetY = view.panY * pixelsPerUnit * view.zoom;
    const px = (value: number) => centerX + (value - midX) * zx + offsetX; const py = (value: number) => centerY - (value - midY) * zy - offsetY;
    const right = left + usedW; const bottom = top + usedH;
    // The map can show coordinates outside the route's extent, including at the fitted zoom.
    const visible = { x: [midX + (left - centerX - offsetX) / zx, midX + (right - centerX - offsetX) / zx] as const, y: [midY + (centerY - offsetY - bottom) / zy, midY + (centerY - offsetY - top) / zy] as const };
    const fittedToAxes = this.camera.fitted && !mapShown;
    const ticks = (axis: 'x' | 'y', full: TrajectoryMappedScale, [minimum, maximum]: readonly [number, number]): AxisTick[] => {
      const scale = fittedToAxes ? full : this.axisScale(axis, [minimum, maximum]); const slack = (maximum - minimum) * 1e-9;
      return scale.ticks.map((at, index) => ({ at, label: scale.labels[index] })).filter((tick) => fittedToAxes || (tick.at >= minimum - slack && tick.at <= maximum + slack));
    };
    if (!this.exporting) { this.plot2d = { x: centerX, y: centerY, pixelsPerUnit }; this.hoverBounds = { left, top, right, bottom }; }
    const plot = { left, top, width: usedW, height: usedH };
    if (mapShown) {
      const geo = this.geo!;
      this.tiles.paint(context, { ...plot, pixelsPerMeter: zx, latitude: geo.latitude,
        toScreen: (latitude, longitude) => { const x = (longitude - geo.longitude) * geo.metersPerDegreeLongitude; const y = (latitude - geo.latitude) * geo.metersPerDegreeLatitude; return { x: px(x), y: py(y) }; },
        fromScreen: (x, y) => localToGeo(midX + (x - centerX - offsetX) / zx, midY + (centerY - offsetY - y) / zy, geo) }, !this.exporting);
    } else if (!this.exporting) this.tiles.stop();
    if (!this.exporting) placeOsmAttribution(this.attribution, mapShown ? plot : undefined, width, height);
    const projected = points.map((point) => ({ x: px(point.x), y: py(point.y), depth: 0, t: point.timestamp, point })); this.projectedPoints = projected;
    const trace = this.exporting ? undefined : this.tracePositionLayout(context, this.traceCursors(projected), width, height);
    this.draw2dAxes(context, ticks('x', xScale, visible.x), ticks('y', yScale, visible.y), px, py, left, top, usedW, usedH, width, height, trace?.rect);
    // Zoomed or moved, the path runs past the plot area: it is cut off a marker's width outside it, clear of the tick labels.
    const margin = 10; context.save(); context.beginPath(); context.rect(left - margin, top - margin, usedW + 2 * margin, usedH + 2 * margin); context.clip();
    this.strokePath(context, projected);
    if (this.showPoints) this.paintPoints(context, this.pointsInRange(projected));
    this.paintMeasurement(context); context.restore();
    // GNSS: a scale bar in metres (x and y are metres on the ground here); an export carries the map's attribution in the image.
    if (this.coordinates === 'gnss') paintScaleBar(context, left, bottom, zx, css('--vscode-foreground', '#ddd'), css('--vscode-editor-background', '#1e1e1e'));
    if (mapShown && this.exporting) paintOsmAttribution(context, right, bottom);
    paintTrajectoryColorLegend(context, this.colors, width);
    this.paintHover(context, width, height); this.paintTracePosition(context, width, height);
  }
  /**
   * Grid and tick values at `xTicks`/`yTicks`, as many as leave the values apart; the X arrow runs along the plot's bottom
   * edge and the Y arrow along its left edge, towards larger values. The X title is under the X values, outside the plot,
   * so the map's attribution inside the plot's bottom right corner does not hide it.
   */
  private draw2dAxes(context: ChartContext, allXTicks: readonly AxisTick[], allYTicks: readonly AxisTick[], px: (value: number) => number, py: (value: number) => number, left: number, top: number, width: number, height: number, canvasWidth: number, canvasHeight: number, trace?: LabelBox): void {
    context.save(); context.font = `10px ${css('--vscode-editor-font-family', 'monospace')}`; context.fillStyle = css('--vscode-descriptionForeground', '#888'); context.strokeStyle = css('--vscode-panel-border', '#555'); context.lineWidth = 1; context.textBaseline = 'alphabetic';
    const spacing = (ticks: readonly AxisTick[], at: (value: number) => number) => ticks.length > 1 ? Math.abs(at(ticks[1].at) - at(ticks[0].at)) : 0;
    const xTicks = ticksThatFit(allXTicks, (tick) => tick.label, spacing(allXTicks, px), Math.max(0, ...allXTicks.map((tick) => context.measureText(fmtTick(tick.label)).width)));
    const yTicks = ticksThatFit(allYTicks, (tick) => tick.label, spacing(allYTicks, py), 14);
    if (this.showGrid) {
      context.globalAlpha = .52; for (const tick of xTicks) { const x = px(tick.at); context.beginPath(); context.moveTo(x, top); context.lineTo(x, top + height); context.stroke(); } for (const tick of yTicks) { const y = py(tick.at); context.beginPath(); context.moveTo(left, y); context.lineTo(left + width, y); context.stroke(); } context.globalAlpha = 1;
      context.textAlign = 'center'; for (const tick of xTicks) context.fillText(fmtTick(tick.label), px(tick.at), top + height + 18); context.textAlign = 'right'; context.textBaseline = 'middle'; for (const tick of yTicks) context.fillText(fmtTick(tick.label), left - 8, py(tick.at));
    }
    // In pixels: the plotted minimum is at the left and bottom edges; an inverted axis points the other way, to its larger Signal values.
    const bottom = top + height; const xEndpoints = trajectoryAxisEndpoints(left, left + width, this.inverted('x')); const yEndpoints = trajectoryAxisEndpoints(bottom, top, this.inverted('y'));
    drawArrow(context, xEndpoints.start, bottom, xEndpoints.end, bottom, axisColor('x')); drawArrow(context, left, yEndpoints.start, left, yEndpoints.end, axisColor('y'));
    const xBox = axisLabelBox(context, xEndpoints.end, bottom, this.axisLabel('x'), 'x', canvasWidth, canvasHeight);
    const xTitle = { ...xBox, x: clamp(this.inverted('x') ? left : left + width - xBox.width, 4, Math.max(4, canvasWidth - xBox.width - 4)), y: clamp(bottom + 24, 4, Math.max(4, canvasHeight - xBox.height - 2)) };
    // A wide plot reaches the Trace position at the canvas's bottom right: the title then goes to its left.
    if (trace && xTitle.x < trace.x + trace.width && xTitle.x + xTitle.width > trace.x && xTitle.y < trace.y + trace.height && xTitle.y + xTitle.height > trace.y) xTitle.x = Math.max(4, trace.x - xTitle.width - 8);
    paintAxisLabel(context, xTitle, this.axisLabel('x'), axisColor('x')); paintAxisLabel(context, axisLabelBox(context, left, yEndpoints.end, this.axisLabel('y'), 'y', canvasWidth, canvasHeight), this.axisLabel('y'), axisColor('y')); context.restore();
  }
  private draw3d(context: ChartContext, points: readonly TrajectoryPoint[], width: number, height: number): void {
    const scales = { x: this.axisScale('x'), y: this.axisScale('y'), z: this.axisScale('z') }; const centers = this.sceneCenters(); const scale = this.sceneScale(width, height); const stretch = this.zStretch();
    // A fitted camera is fitted again to every size it is drawn at: the canvas after a resize, or an exported image.
    const view = this.camera.frame((camera) => this.fitView(camera, width, height), !this.exporting);
    if (!this.exporting) this.hoverBounds = undefined;
    const project = (x: number, y: number, z: number): ProjectedPoint => { const value = projectPoint3d({ x: x - centers[0], y: y - centers[1], z: z * stretch - centers[2] }, view, this.handedness); return { x: width / 2 + value.x * scale, y: height / 2 - value.y * scale, depth: value.depth, t: 0 }; };
    // GNSS: the map lies on the ground under the lowest altitude, drawn first so the axes and the path stay over it.
    const ground = this.mapShown ? groundMapFrame(project, lowest(this.points), this.geo!, { left: 0, top: 0, width, height }) : undefined;
    if (ground) this.tiles.paint(context, ground, !this.exporting); else if (!this.exporting) this.tiles.stop();
    if (!this.exporting) placeOsmAttribution(this.attribution, ground ? { left: 0, top: 0, width, height } : undefined, width, height);
    const projected = points.map((point) => ({ ...project(point.x, point.y, point.z ?? 0), t: point.timestamp, point })); this.projectedPoints = projected;
    // What is drawn over the plot later stays clear of the axis titles and values: the attribution, the Trace position and the hover box.
    const trace = this.exporting ? undefined : this.tracePositionLayout(context, this.traceCursors(projected), width, height);
    const blocked = [ground ? osmAttributionBox(context, width, height) : undefined, trace?.rect, this.exporting ? undefined : this.hoverLayout(context, width, height)?.rect].filter((item): item is LabelBox => Boolean(item));
    this.draw3dAxes(context, scales, project, width, height, blocked); this.strokePath(context, projected);
    if (this.showPoints) this.paintPoints(context, this.pointsInRange(projected).sort((left, right) => left.depth - right.depth));
    this.paintMeasurement(context); if (ground && this.exporting) paintOsmAttribution(context, width, height);
    paintTrajectoryColorLegend(context, this.colors, width);
    this.paintHover(context, width, height); this.paintTracePosition(context, width, height);
  }
  /**
   * The axes start at the corner of the data's box where every axis begins (its minimum, or its maximum when inverted), not at the
   * origin, which can lie far outside the data. The grid lies on that corner's Z plane.
   */
  private draw3dAxes(context: ChartContext, scales: Record<'x' | 'y' | 'z', TrajectoryMappedScale>, project: (x: number, y: number, z: number) => ProjectedPoint, width: number, height: number, blocked: readonly LabelBox[] = []): void {
    context.save(); context.font = `10px ${css('--vscode-editor-font-family', 'monospace')}`; context.textBaseline = 'alphabetic'; const gridColor = css('--vscode-panel-border', '#555');
    const invert = { x: this.inverted('x'), y: this.inverted('y'), z: this.inverted('z') };
    const ends = { x: trajectoryAxisEndpoints(scales.x.minimum, scales.x.maximum, invert.x), y: trajectoryAxisEndpoints(scales.y.minimum, scales.y.maximum, invert.y), z: trajectoryAxisEndpoints(scales.z.minimum, scales.z.maximum, invert.z) };
    const corner = trajectoryAxisCorner(scales, invert);
    if (this.showGrid) {
      context.strokeStyle = gridColor; context.globalAlpha = .48; for (const tick of scales.x.ticks) drawLine(context, project(tick, scales.y.minimum, corner.z), project(tick, scales.y.maximum, corner.z)); for (const tick of scales.y.ticks) drawLine(context, project(scales.x.minimum, tick, corner.z), project(scales.x.maximum, tick, corner.z)); context.globalAlpha = 1;
    }
    const tickList = (axis: 'x' | 'y' | 'z', at: (value: number) => ProjectedPoint) => scales[axis].ticks.map((value, index) => ({ value, label: scales[axis].labels[index], point: at(value) }));
    const axes = [
      { axis: 'x' as const, start: project(ends.x.start, corner.y, corner.z), end: project(ends.x.end, corner.y, corner.z), ticks: tickList('x', (value) => project(value, corner.y, corner.z)) },
      { axis: 'y' as const, start: project(corner.x, ends.y.start, corner.z), end: project(corner.x, ends.y.end, corner.z), ticks: tickList('y', (value) => project(corner.x, value, corner.z)) },
      { axis: 'z' as const, start: project(corner.x, corner.y, ends.z.start), end: project(corner.x, corner.y, ends.z.end), ticks: tickList('z', (value) => project(corner.x, corner.y, value)) },
    ];
    const titles = separateTitles(axes.map((axis) => axisLabelBox(context, axis.end.x, axis.end.y, this.axisLabel(axis.axis), axis.axis, width, height)), 4, height - 4, blocked); const occupied = [...blocked, ...titles];
    // All three axes' values share `occupied`, so no value is written over another, a title or what is drawn over the plot;
    // the three axes meet at the corner: only X labels its tick there. A value that would be cut off at the edge is left out.
    const bounds = { x: 0, y: 0, width, height };
    for (const axis of axes) { drawArrow(context, axis.start.x, axis.start.y, axis.end.x, axis.end.y, axisColor(axis.axis)); if (this.showGrid) { context.fillStyle = axisColor(axis.axis); context.textAlign = 'left'; for (const tick of axis.ticks) { if (tick.value === corner[axis.axis] && axis.axis !== 'x') continue; const text = fmtTick(tick.label); if (placeTickLabel(context, text, tick.point.x + 4, tick.point.y - 4, occupied, bounds)) context.fillText(text, tick.point.x + 4, tick.point.y - 4); } } paintAxisLabel(context, titles[axes.indexOf(axis)], this.axisLabel(axis.axis), axisColor(axis.axis)); }
    context.restore();
  }
  private axisUnit(axis: 'x' | 'y' | 'z'): string | undefined { return this.coordinates === 'gnss' && axis === 'z' ? 'm' : this.coordinateDisplayUnit?.unit ?? this.definitions.get(this.axisId(axis) ?? '')?.unit; }
  private axisLabel(axis: 'x' | 'y' | 'z'): string { const definition = this.definitions.get(this.axisId(axis) ?? ''); const unit = this.axisUnit(axis); return `${this.slotName(axis)} · ${definition?.name ?? this.slotName(axis)}${unit ? ` (${unit})` : ''}`; }
  /** "X 12.5 m", or for GNSS "Lat 35.681236°" / "Alt 40.1 m": a plotted coordinate as its axis shows it. */
  private coordinateStatus(axis: 'x' | 'y' | 'z', value: number): string {
    const shown = axisMapValue(value, this.axisMap(axis));
    if (this.coordinates === 'gnss' && axis !== 'z') return `${this.slotName(axis, true)} ${fmtDegrees(shown)}°`;
    const unit = this.axisUnit(axis); return `${this.slotName(axis, true)} ${fmt(shown)}${unit ? ` ${unit}` : ''}`;
  }
  /** The coordinates of a point in the order they are read: latitude before longitude for GNSS. */
  private statusAxes(point: { readonly z?: number }): ('x' | 'y' | 'z')[] { return this.rowAxes().filter((axis) => axis !== 'z' || point.z !== undefined); }
  /** While a time range is selected, data points outside it are hidden, as the faded path is. */
  private pointsInRange<T extends { readonly t: number }>(points: readonly T[]): T[] {
    const range = this.timeline.range; return range ? points.filter((point) => point.t >= range.start && point.t <= range.end) : [...points];
  }
  private paintPoints(context: ChartContext, points: readonly ProjectedTrajectoryPoint[]): void {
    const measured = points.filter(item => !item.point.carried);
    if (!this.colors) { paintDataPoints(context, measured, this.showLine ? 600 : 4000); return; }
    context.save();
    const step = Math.max(1, Math.ceil(measured.length / (this.showLine ? 600 : 4000)));
    for (let index = 0; index < measured.length; index += step) {
      const item = measured[index];
      context.fillStyle = this.colors.color(item.point, this.colorOrigins.get(item.point.seriesId ?? '') ?? item.t);
      context.beginPath(); context.arc(item.x, item.y, 2, 0, Math.PI * 2); context.fill();
    }
    context.restore();
  }
  private strokePath(context: ChartContext, points: readonly ProjectedTrajectoryPoint[]): void {
    this.cursorPoints.clear();
    const range = this.timeline.range;
    // On the map the line is wider and has a white edge under it, so it stands out from the map's roads and water.
    const onMap = this.mapShown;
    const lineWidth = (track: { readonly id: string }, selected: boolean | undefined) => (selected || this.highlightedTrackId === track.id ? 3.5 : 1.8) + (onMap ? 1.2 : 0);
    if (onMap && this.showLine !== false) {
      // One stroke for each connected run of the same selection, so its bends are joined without notches.
      context.save(); context.strokeStyle = MAP_LINE_EDGE; context.lineJoin = 'round';
      for (const track of this.tracks) {
        const items = points.filter((point) => point.point.seriesId === track.id);
        let run: ProjectedTrajectoryPoint[] = []; let runSelected: boolean | undefined;
        const flush = () => {
          if (run.length > 1) { context.lineWidth = lineWidth(track, runSelected) + 2 * MAP_LINE_EDGE_WIDTH; context.globalAlpha = range && !runSelected ? .2 : 1; context.beginPath(); context.moveTo(run[0].x, run[0].y); for (const item of run.slice(1)) context.lineTo(item.x, item.y); context.stroke(); }
          run = [];
        };
        for (let index = 1; index < items.length; index++) {
          if (trajectoryDisconnected(items[index - 1].point, items[index].point, this.connectGaps)) { flush(); continue; }
          const selected = Boolean(range && items[index - 1].t >= range.start && items[index].t <= range.end);
          if (run.length && selected !== runSelected) flush();
          if (!run.length) { run.push(items[index - 1]); runSelected = selected; }
          run.push(items[index]);
        }
        flush();
      }
      context.restore();
    }
    for (const [trackIndex, track] of this.tracks.entries()) {
      const items = points.filter((point) => point.point.seriesId === track.id);
      if (this.showLine !== false) for (let index = 1; index < items.length; index++) {
        if (trajectoryDisconnected(items[index - 1].point, items[index].point, this.connectGaps)) continue;
        const selected = range && items[index - 1].t >= range.start && items[index].t <= range.end;
        context.strokeStyle = this.colors?.lineColor(items[index - 1].point, items[index].point, this.colorOrigins.get(track.id) ?? items[0].t) ?? trackColor(trackIndex); context.lineWidth = lineWidth(track, selected); context.globalAlpha = range && !selected ? .2 : 1;
        context.beginPath(); context.moveTo(items[index - 1].x, items[index - 1].y); context.lineTo(items[index].x, items[index].y); context.stroke();
      }
      context.globalAlpha = 1;
      // The cursor sits on the last measured point at or before the Trace position, and stays on the final one to the end of the Trace.
      const current = this.traceCursor(items);
      if (current) {
        this.cursorPoints.set(track.id, current.point);
        context.save(); context.strokeStyle = css('--sm-trace-color', '#d18616'); context.fillStyle = css('--vscode-editor-background', '#1e1e1e'); context.lineWidth = 2.5;
        context.beginPath(); context.arc(current.x, current.y, 6, 0, Math.PI * 2); context.fill(); context.stroke(); context.restore();
      }
      const hover = this.hoverTimestamp === undefined || this.hoverTimestamp < (items[0]?.t ?? Infinity) || this.hoverTimestamp > (items.at(-1)?.t ?? -Infinity) ? undefined : nearestProjected(items, this.hoverTimestamp);
      if (hover) dot(context, hover.x, hover.y);
    }
  }
  /** The point a track's Trace cursor sits on: its last measured point at or before the Trace position, while the position is shown. */
  private traceCursor(items: readonly ProjectedTrajectoryPoint[]): ProjectedTrajectoryPoint | undefined {
    if (this.current === undefined || !this.timeline.positionVisible || this.timeline.beforeFirstFrame) return undefined;
    return items.filter((item) => !item.point.carried && item.t <= this.current!).at(-1);
  }
  private traceCursors(points: readonly ProjectedTrajectoryPoint[]): Map<string, TrajectoryPoint> {
    const cursors = new Map<string, TrajectoryPoint>();
    for (const track of this.tracks) { const current = this.traceCursor(points.filter((point) => point.point.seriesId === track.id)); if (current) cursors.set(track.id, current.point); }
    return cursors;
  }
  private updateHover(event: MouseEvent): void { const bounds = this.canvas.getBoundingClientRect(); if (!bounds.width || !bounds.height || !this.projectedPoints.length) return; const x = (event.clientX - bounds.left) * (this.canvas.clientWidth / bounds.width); const y = (event.clientY - bounds.top) * (this.canvas.clientHeight / bounds.height); let closest: ProjectedTrajectoryPoint | undefined; let distance = 18 * 18; const area = this.hoverBounds; for (const point of this.projectedPoints) { if (area && (point.x < area.left || point.x > area.right || point.y < area.top || point.y > area.bottom)) continue; const next = (point.x - x) ** 2 + (point.y - y) ** 2; if (next <= distance) { closest = point; distance = next; } } const timestamp = closest?.t; if (timestamp === this.hoverTimestamp) return; this.hoverTimestamp = timestamp; this.timeline.set(timestamp, this.timelineSource); this.canvas.classList.toggle('point-hover', timestamp !== undefined); this.draw(); }
  private paintMeasurement(context: ChartContext): void { const selected = this.measurementTimestamps.map((timestamp) => this.projectedPoints.find((item) => item.t === timestamp)).filter((item): item is ProjectedTrajectoryPoint => Boolean(item)); if (!selected.length) return; context.save(); if (selected.length === 2) { context.strokeStyle = css('--vscode-charts-orange', '#d18616'); context.lineWidth = 1.2; context.setLineDash([]); context.beginPath(); context.moveTo(selected[0].x, selected[0].y); context.lineTo(selected[1].x, selected[1].y); context.stroke(); context.setLineDash([]); } selected.forEach((point, index) => { const color = index === 0 ? css('--vscode-charts-orange', '#d18616') : css('--vscode-charts-blue', '#75beff'); context.fillStyle = css('--vscode-editor-background', '#1e1e1e'); context.strokeStyle = color; context.lineWidth = 2.5; context.beginPath(); context.arc(point.x, point.y, 7, 0, Math.PI * 2); context.fill(); context.stroke(); context.font = `600 11px ${css('--vscode-font-family', 'sans-serif')}`; context.fillStyle = color; context.textAlign = 'center'; context.textBaseline = 'bottom'; context.fillText(index === 0 ? 'A' : 'B', point.x, point.y - 9); }); context.restore(); }
  private updateMeasurementControls(): void { const toggle = this.elements.querySelector<HTMLButtonElement>('.trajectory-measure-toggle')!; const panel = this.elements.querySelector<HTMLElement>('.trajectory-measurement')!; const value = this.elements.querySelector<HTMLElement>('.trajectory-measurement-value')!; const clear = this.elements.querySelector<HTMLButtonElement>('.trajectory-measure-clear')!; toggle.classList.toggle('primary', this.measurementMode); toggle.setAttribute('aria-pressed', String(this.measurementMode)); this.canvas.classList.toggle('measurement-mode', this.measurementMode); panel.hidden = !this.measurementMode && !this.measurementTimestamps.length; clear.hidden = !this.measurementTimestamps.length; if (!this.measurementTimestamps.length) value.textContent = t('Select point A on the trajectory.', '軌跡上の始点Aを選択してください。'); else if (this.measurementTimestamps.length === 1) value.textContent = `${this.measurementPointText('A', this.measurementTimestamps[0])} · ${t('Select point B.', '終点Bを選択してください。')}`; else value.textContent = this.measurementSummary() ?? '—'; }
  /** "A 1.2 s (X 10 m, Y 2 m)": a measured point's time and coordinates. */
  private measurementPointText(name: 'A' | 'B', timestamp: number): string {
    const point = this.analysisPoints.find((item) => item.seriesId === this.tracks[this.activeTrack].id && item.timestamp === timestamp);
    const coordinates = point ? this.statusAxes(point).map((axis) => this.coordinateStatus(axis, point[axis]!)).join(', ') : '';
    return `${name} ${timeLabel(timestamp, fmtSeconds)}${coordinates ? ` (${coordinates})` : ''}`;
  }
  private measurementSummary(): string | undefined {
    if (this.measurementTimestamps.length !== 2) return undefined;
    const measurement = measureTrajectory(this.analysisPoints.filter((point) => point.seriesId === this.tracks[this.activeTrack].id), this.measurementTimestamps[0], this.measurementTimestamps[1]); if (!measurement) return undefined;
    const gnss = this.coordinates === 'gnss';
    // A difference reads on its axis by the scale alone (an offset cancels out): ΔLat/ΔLon in degrees for GNSS.
    const delta = (axis: 'x' | 'y' | 'z', value: number) => { const shown = value * this.axisMap(axis).scale + 0; if (gnss && axis !== 'z') return `Δ${this.slotName(axis, true)} ${fmtDegrees(shown)}°`; const unit = this.axisUnit(axis); return `Δ${this.slotName(axis, true)} ${fmt(shown)}${unit ? ` ${unit}` : ''}`; };
    const values = { x: measurement.deltaX, y: measurement.deltaY, z: measurement.deltaZ };
    const parts = [this.measurementPointText('A', measurement.first.timestamp), this.measurementPointText('B', measurement.second.timestamp), `Δt ${fmt(measurement.deltaTime)} s`, ...this.rowAxes().filter((axis) => values[axis] !== undefined).map((axis) => delta(axis, values[axis]!))];
    // GNSS positions are metres on the ground; XYZ distances need one unit on every axis.
    const unit = gnss ? 'm' : this.coordinateDisplayUnit?.unit;
    if (unit) { const incomplete = trajectoryDisconnected(measurement.first, measurement.second, this.connectGaps); parts.push(`${t('Straight', '直線距離')} ${fmt(measurement.straightDistance)} ${unit}`); parts.push(incomplete ? `${t('Path', '軌跡長')} — (${t('contains gaps', '欠損あり')})` : `${t('Path', '軌跡長')} ${fmt(measurement.pathLength)} ${unit}`); if (!incomplete && measurement.averageSpeed !== undefined) parts.push(`${t('Average speed', '平均速度')} ${fmt(measurement.averageSpeed)} ${unit}/s`); }
    return parts.join(' · ');
  }
  /**
   * The Trace position in the bottom-right corner (not on exported images): the time, then one row per series with its
   * own X/Y/Z, in aligned columns, so several series can be compared at a glance.
   */
  private paintTracePosition(context: ChartContext, width: number, height: number): void {
    // Shown only for the Trace cursors actually drawn: the same points, so the box never appears without a cursor.
    if (this.exporting) return;
    const layout = this.tracePositionLayout(context, this.cursorPoints, width, height); if (!layout) return;
    const { rows, heading, nameWidth, columnWidths, gap, rowHeight, swatch, showNames, rect: { x: boxX, y: boxY } } = layout;
    context.save(); context.font = `11px ${css('--vscode-editor-font-family', 'monospace')}`; context.textAlign = 'left'; context.textBaseline = 'middle';
    // No box: it hid the path and axis labels behind it. Each text gets a thin outline in the background colour instead, so it stays readable over lines.
    context.lineJoin = 'round'; context.lineWidth = 3; context.strokeStyle = css('--vscode-editor-background', '#1e1e1e');
    const write = (text: string, x: number, y: number, color: string) => { context.strokeText(text, x, y); context.fillStyle = color; context.fillText(text, x, y); };
    write(heading, boxX + 8, boxY + 5 + rowHeight / 2, css('--vscode-foreground', '#ddd'));
    rows.forEach((row, index) => {
      const y = boxY + 5 + rowHeight * (index + 1) + rowHeight / 2; let x = boxX + 8;
      if (showNames) { context.fillStyle = row.color; context.fillRect(x, y - 1.5, swatch, 3); write(row.name, x + swatch + 6, y, css('--vscode-foreground', '#ddd')); x += nameWidth; }
      row.cells.forEach((cell, column) => { write(cell.text, x, y, cell.color); x += columnWidths[column] + gap; });
    });
    context.restore();
  }
  /** The Trace position's rows and where they go, at the bottom right (above the map's attribution); undefined without a cursor. */
  private tracePositionLayout(context: ChartContext, cursors: ReadonlyMap<string, TrajectoryPoint>, width: number, height: number) {
    if (!cursors.size) return undefined;
    const rows = this.tracks.flatMap((track, index) => {
      const point = cursors.get(track.id); if (!point) return [];
      const axes = this.statusAxes(point);
      return [{ name: track.name || `${t('Series', '系列')} ${index + 1}`, color: trackColor(index), time: point.timestamp, cells: axes.map((axis) => ({ text: this.coordinateStatus(axis, point[axis]!), color: axisColor(axis) })) }];
    });
    if (!rows.length) return undefined;
    context.save(); context.font = `11px ${css('--vscode-editor-font-family', 'monospace')}`;
    const gap = 12; const rowHeight = 17; const swatch = 10; const showNames = true;
    const nameWidth = showNames ? Math.max(...rows.map((row) => context.measureText(row.name).width)) + swatch + 6 + gap : 0;
    const columnWidths = [0, 1, 2].map((column) => Math.max(0, ...rows.map((row) => row.cells[column] ? context.measureText(row.cells[column].text).width : 0)));
    const heading = `${timeLabel(this.current ?? rows[0].time, fmtSeconds)}`;
    const contentWidth = Math.max(context.measureText(heading).width, nameWidth + columnWidths.filter((value) => value > 0).reduce((sum, value) => sum + value + gap, -gap));
    context.restore();
    const boxWidth = contentWidth + 16; const boxHeight = (rows.length + 1) * rowHeight + 10; const boxX = width - boxWidth - 8; const boxY = height - boxHeight - 8 - (this.mapShown ? 20 : 0);
    return { rows, heading, nameWidth, columnWidths, gap, rowHeight, swatch, showNames, rect: { x: boxX, y: boxY, width: boxWidth, height: boxHeight } };
  }
  private paintHover(context: ChartContext, width: number, height: number): void {
    const layout = this.hoverLayout(context, width, height); if (!layout) return;
    const { projected, lines, rect: { x: boxX, y: boxY, width: boxWidth, height: boxHeight } } = layout;
    context.save(); context.font = `11px ${css('--vscode-editor-font-family', 'monospace')}`; context.fillStyle = css('--vscode-editorHoverWidget-background', '#252526'); context.globalAlpha = .94; context.fillRect(boxX, boxY, boxWidth, boxHeight); context.globalAlpha = 1; context.strokeStyle = css('--vscode-editorHoverWidget-border', '#555'); context.strokeRect(boxX, boxY, boxWidth, boxHeight); context.fillStyle = css('--vscode-editorCursor-foreground', '#fff'); context.beginPath(); context.arc(projected.x, projected.y, 5, 0, Math.PI * 2); context.fill(); context.strokeStyle = '#0009'; context.stroke(); context.textAlign = 'left'; context.textBaseline = 'middle'; lines.forEach((line, index) => { context.fillStyle = line.color; context.fillText(line.text, boxX + 8, boxY + 10 + index * 17 + 8.5); }); context.restore();
  }
  /** The hover box's lines and where it goes, beside the hovered point (`projectedPoints`); undefined while no point is hovered. */
  private hoverLayout(context: ChartContext, width: number, height: number) {
    const projected = this.hoverTimestamp === undefined ? undefined : this.projectedPoints.find((item) => item.t === this.hoverTimestamp);
    if (!projected) return undefined; const lines = [
    { text: `${timeLabel(projected.t, fmtSeconds)}`, color: css('--vscode-foreground', '#ddd') },
    ...this.statusAxes(projected.point).map((axis) => ({ text: this.coordinateStatus(axis, projected.point[axis]!), color: axisColor(axis) })),
    ];
    if (this.colors) {
      const origin = this.colorOrigins.get(projected.point.seriesId ?? '') ?? projected.t;
      const value = this.colors.label(projected.point, origin) ?? t('No value', '値なし');
      lines.push({ text: `${this.colors.title} · ${value}`, color: css('--vscode-foreground', '#ddd') });
    }
    context.save(); context.font = `11px ${css('--vscode-editor-font-family', 'monospace')}`; const boxWidth = Math.max(...lines.map((line) => context.measureText(line.text).width)) + 16; context.restore(); const boxHeight = lines.length * 17 + 10; const desiredX = projected.x + 14 + boxWidth <= width - 6 ? projected.x + 14 : projected.x - boxWidth - 14; const boxX = clamp(desiredX, 6, Math.max(6, width - boxWidth - 6)); const boxY = clamp(projected.y - boxHeight / 2, 6, Math.max(6, height - boxHeight - 6));
    return { projected, lines, rect: { x: boxX, y: boxY, width: boxWidth, height: boxHeight } };
  }
  private saveImage(): void { const image = this.renderImage(); if (image) this.post({ type: 'saveTrajectoryImage', ...withBrandMark(image, css('--vscode-foreground', '#ddd')) }); }
  /** This trajectory as an export image; `heading` is the title written on it. */
  renderImage(heading = 'SigMixa · Trajectory', width = 1600): SheetImage | undefined {
    if (this.partial || !this.points.length || this.current === undefined) return undefined;
 const canvas = document.createElement('canvas'); canvas.width = width;
    const context = canvas.getContext('2d'); if (!context) return undefined;
    const legendHeight = this.paintExportLegend(context, width); const sceneTop = 60 + legendHeight; const height = Math.max(Math.round(width * .625), sceneTop + 400); const sceneHeight = height - sceneTop;
    canvas.height = height;
    const current = nearest(this.points, this.current); const summary = `${this.is3d() ? '3D' : '2D'}${current ? ` · ${timeLabel(current.timestamp, fmtSeconds)}` : ''}`;
    this.paintExportHeader(context, width, height, summary, heading); this.paintExportLegend(context, width);
    const trail = this.timeline.range ? this.analysisPoints : trailAt(this.points, this.current, this.trail === 'last-seconds' ? { type: 'last-seconds', seconds: this.trailSeconds } : { type: this.trail });
    const savedHover = this.hoverTimestamp; const savedHighlight = this.highlightedTrackId; this.hoverTimestamp = undefined; this.highlightedTrackId = undefined; this.exporting = true;
    // Clipped to the scene: a fitted camera can carry the axis lines past it, over the heading and legend.
    const paintScene = (target: ChartContext) => { target.save(); target.translate(0, sceneTop); target.beginPath(); target.rect(0, 0, width, sceneHeight); target.clip(); this.is3d() ? this.draw3d(target, trail, width, sceneHeight) : this.draw2d(target, trail, width, sceneHeight); target.restore(); };
    paintScene(context);
    const vector = createSvgCanvas(width, height); this.paintExportHeader(vector.context, width, height, summary, heading); this.paintExportLegend(vector.context, width); paintScene(vector.context);
    this.hoverTimestamp = savedHover; this.highlightedTrackId = savedHighlight; this.exporting = false;
    this.draw(); return { canvas, pngDataUrl: canvas.toDataURL('image/png'), svg: vector.toSvg(), width, height };
  }
  private paintExportHeader(context: ChartContext, width: number, height: number, summary: string, heading: string): void { context.fillStyle = css('--vscode-editor-background', '#1e1e1e'); context.fillRect(0, 0, width, height); context.fillStyle = css('--vscode-foreground', '#ddd'); context.font = '600 22px sans-serif'; context.fillText(heading, 24, 34); context.font = '12px sans-serif'; context.fillStyle = css('--vscode-descriptionForeground', '#999'); context.fillText(summary, width - context.measureText(summary).width - 24, 32); }
  private persist(): void { this.storeActiveTrack(); this.renderLegend(); const active = this.tracks[this.activeTrack]; this.save({ trajectorySeries: this.tracks, trajectoryXId: active.xId, trajectoryYId: active.yId, trajectoryZId: active.zId, trajectoryCoordinates: this.coordinates, trajectoryShowMap: this.showMap, trajectoryInvert: this.invert, trajectoryEqualAspect: this.equalAspect, trajectoryConnectGaps: this.connectGaps, trajectoryShowGrid: this.showGrid, trajectoryShowPoints: this.showPoints, trajectoryShowLine: this.showLine, trajectoryColor: this.colorSettings, trajectoryTrail: this.trail, trajectoryTrailSeconds: this.trailSeconds, trajectoryView: this.savedCamera ?? this.camera.view, trajectoryViewFit: !this.savedCamera && this.camera.fitted, trajectoryCoordinateSystem: this.coordinateSystem }); }
}

/** The X/Y/Z camera buttons' name, also used by their context-menu items. */
export function viewAlongLabel(axis: 'x' | 'y' | 'z'): string { const letter = axis.toUpperCase(); return t(`View along ${letter}`, `${letter}軸方向から表示`); }

function nearest(points: readonly TrajectoryPoint[], timestamp: number): TrajectoryPoint | undefined { return points.reduce<TrajectoryPoint | undefined>((best, point) => !best || Math.abs(point.timestamp - timestamp) < Math.abs(best.timestamp - timestamp) ? point : best, undefined); }
function nearestProjected(points: readonly { x: number; y: number; t: number }[], timestamp: number) { return points.reduce<typeof points[number] | undefined>((best, point) => !best || Math.abs(point.t - timestamp) < Math.abs(best.t - timestamp) ? point : best, undefined); }
function dot(context: ChartContext, x: number, y: number): void { context.fillStyle = css('--vscode-editorCursor-foreground', '#fff'); context.beginPath(); context.arc(x, y, 5, 0, Math.PI * 2); context.fill(); context.strokeStyle = '#0008'; context.stroke(); }
interface AxisTick { readonly at: number; readonly label: number }
interface ProjectedPoint { readonly x: number; readonly y: number; readonly depth: number; readonly t: number; }
interface ProjectedTrajectoryPoint extends ProjectedPoint { readonly point: TrajectoryPoint; }
function axisColor(axis: 'x' | 'y' | 'z'): string { return axis === 'x' ? css('--vscode-charts-red', '#f14c4c') : axis === 'y' ? css('--vscode-charts-green', '#89d185') : css('--vscode-charts-blue', '#75beff'); }
function drawLine(context: ChartContext, start: { readonly x: number; readonly y: number }, end: { readonly x: number; readonly y: number }): void { context.beginPath(); context.moveTo(start.x, start.y); context.lineTo(end.x, end.y); context.stroke(); }
function drawArrow(context: ChartContext, startX: number, startY: number, endX: number, endY: number, color: string): void {
  const angle = Math.atan2(endY - startY, endX - startX); context.save(); context.strokeStyle = color; context.fillStyle = color; context.lineWidth = 1.7; context.beginPath(); context.moveTo(startX, startY); context.lineTo(endX, endY); context.stroke(); context.beginPath(); context.moveTo(endX, endY); context.lineTo(endX - Math.cos(angle - Math.PI / 6) * 8, endY - Math.sin(angle - Math.PI / 6) * 8); context.lineTo(endX - Math.cos(angle + Math.PI / 6) * 8, endY - Math.sin(angle + Math.PI / 6) * 8); context.closePath(); context.fill(); context.restore();
}
function axisLabelBox(context: ChartContext, x: number, y: number, text: string, axis: 'x' | 'y' | 'z', width: number, height: number) {
  context.save(); context.font = `600 11px ${css('--vscode-font-family', 'sans-serif')}`; const boxWidth = context.measureText(text).width + 10; const boxHeight = 18; const desiredX = x + 7; const desiredY = axis === 'y' ? y - boxHeight - 7 : y + 7; context.restore();
  return { x: clamp(desiredX, 4, Math.max(4, width - boxWidth - 4)), y: clamp(desiredY, 4, Math.max(4, height - boxHeight - 4)), width: boxWidth, height: boxHeight };
}
function paintAxisLabel(context: ChartContext, { x: boxX, y: boxY, width: boxWidth, height: boxHeight }: LabelBox, text: string, color: string): void {
  context.save(); context.font = `600 11px ${css('--vscode-font-family', 'sans-serif')}`; context.globalAlpha = .9; context.fillStyle = css('--vscode-editorHoverWidget-background', '#252526'); context.fillRect(boxX, boxY, boxWidth, boxHeight); context.globalAlpha = 1; context.strokeStyle = color; context.strokeRect(boxX, boxY, boxWidth, boxHeight); context.fillStyle = color; context.textAlign = 'left'; context.textBaseline = 'middle'; context.fillText(text, boxX + 5, boxY + boxHeight / 2); context.restore();
}
function paintDataPoints(context: ChartContext, points: readonly { readonly x: number; readonly y: number }[], maximum: number): void {
  if (!points.length) return; const step = Math.max(1, Math.ceil(points.length / maximum)); context.save(); context.fillStyle = css('--vscode-charts-purple', '#b180d7'); context.globalAlpha = .62; context.beginPath(); for (let index = 0; index < points.length; index += step) { const point = points[index]; context.moveTo(point.x + 2, point.y); context.arc(point.x, point.y, 2, 0, Math.PI * 2); } context.fill(); context.restore();
}
function clamp(value: number, min: number, max: number): number { return Math.max(min, Math.min(max, value)); }
function fmt(value: number): string { return Number(value.toPrecision(7)).toString(); }
/** A tick value: round already, so shown in full (a tick a few metres apart in degrees needs more than seven digits). */
/** The lowest Z of the points (a loop: a long path holds more points than one call takes as arguments). */
/** The space around the 2D plot for its axis titles and values. */
const PLOT_PAD = { left: 72, right: 32, top: 32, bottom: 56 } as const;

function lowest(points: readonly { readonly z?: number }[]): number { let minimum = Infinity; for (const point of points) { const value = point.z ?? 0; if (value < minimum) minimum = value; } return Number.isFinite(minimum) ? minimum : 0; }
function fmtTick(value: number): string { return Number(value.toPrecision(12)).toString(); }
/** Latitude and longitude to a tenth of a micro-degree (about 1 cm), as GNSS receivers report them. */
function fmtDegrees(value: number): string { return Number(value.toFixed(7)).toString(); }
/** Times in seconds: like `fmt`, but never rounding the whole seconds of a large (Unix) time. */
function fmtSeconds(value: number): string { return Math.abs(value) >= 1e5 ? Number(value.toFixed(6)).toString() : fmt(value); }
function css(name: string, fallback: string): string { return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback; }

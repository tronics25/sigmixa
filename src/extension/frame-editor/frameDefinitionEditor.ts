import { copyForOverride, overrideAbove, overrideTemplate, ownFrameId, ownSignalId, resolveGroupProject, updateGroup } from '../../core/project/analysisGroups';
import type { SigMixaProject } from '../../core/project/schema';
import type { changedCanIds } from '../../core/project/nodeSources';
import { frameConflicts, newFrameConflicts } from '../../core/project/networkConflicts';
import { busTypeAllowsFd, busTypeOf, isFdFrame, networkMisfit, networkOf, networkOnChannel, projectNetworks, withFrameNetwork, withNetworks } from '../../core/project/networks';
import { conflictText } from './networkText';
import { t } from '../i18n';
import { randomUUID } from 'crypto';
import * as vscode from 'vscode';
import type { Diagnostic } from '../../core/diagnostics/diagnostic';
import { frameIdText } from '../../core/frame/frameTags';
import { followedText, identityText, withFollowedOf } from '../../core/frame/frameIdentity';
import { mergeTags, usedTags, withTags } from '../../core/frame/frameTags';
import { claimedSources } from '../../core/frame/frameSenders';
import { j1939MatchKey, matchesByPgn } from '../../core/frame/j1939';
import { normalizeFrameDefinition, validateFrameDefinition, type ManualFrameDefinition } from '../../core/manual/manualDefinition';
import { reconcileFrameTableReferences } from '../../core/dbc/valueTableReferences';
import { validNodeAttributes } from '../../core/dbc/attributeEditing';
import { updateFrameIdentity, type DefinitionIdentityEdit } from '../../core/dbc/definitionIdentity';
import type { ProjectStore } from '../storage/projectStore';
import { frameDefinitionHtml } from './frameDefinitionHtml';
import { PageFlush } from './pageFlush';
import type { FrameEditorToExtension, FrameEditorToWebview } from './frameDefinitionProtocol';
import { answerClipboard } from './definitionClipboard';


export interface NewFramePrefill {
  readonly canId?: number;
  readonly extended?: boolean;
  readonly frameLength?: number;
  readonly groupId?: string;
  /** The channel a received frame came on: a new Frame goes to that channel's network. */
  readonly channel?: number;
}

/** What a page has been told about its Frame. */
interface ShownFrame {
  readonly frameId: string; readonly groupId?: string; tags: string; network?: string;
  /** The name of the Frame above that this one overrides: its ID, network and name are fixed. */
  override?: string;
  /** What an override has from the Frame above, as saved. */
  followed: string;
  signalIds: readonly string[];
  /** What the Frame is matched by while it waits for another source address than that of the Frame above. */
  otherSources?: string;
  /** The last save was refused for its definition: checked again as other definitions change. */
  refused?: boolean;
  /** Counts the times the page was given its Frame anew: a save it sent before that is of the earlier state, and left out. */
  loaded: number;
}
const signalIdsOf = (frame: ManualFrameDefinition): string[] => [...frame.signals, ...(frame.derivedSignals ?? [])].map((signal) => signal.id);

export class FrameDefinitionEditor implements vscode.Disposable {
  private readonly panels = new Map<string, vscode.WebviewPanel>();
  private readonly identityChanges: DefinitionIdentityEdit[] = [];
  private identityWrite = Promise.resolve();
  private readonly registered = new vscode.EventEmitter<string>();
  /** A Frame registered in the workspace's own definitions, by its ID. */
  readonly onDidRegister = this.registered.event;
  private readonly flush = new PageFlush();

  /** The Frame each panel shows, and the tags last sent to it. */
  private readonly shown = new Map<vscode.WebviewPanel, ShownFrame>();
  /** Saves of one page run one after another: a question to the user holds the later ones back. */
  private readonly saves = new WeakMap<vscode.WebviewPanel, Promise<void>>();
  /** The saves not done yet, also of pages closed since. */
  private readonly saving = new Set<Promise<void>>();
  private readonly awaitingReady = new Set<vscode.WebviewPanel>();

  constructor(private readonly extensionUri: vscode.Uri, private readonly store: ProjectStore) {
    let signature = JSON.stringify(this.properties());
    this.changes = store.onDidChange(() => {
      this.sendTags();
      const properties = this.properties();
      const next = JSON.stringify(properties);
      if (next === signature) return;
      signature = next;
      for (const panel of this.panels.values()) void this.send(panel, { type: 'valueTables', ...properties });
    });
  }
  private readonly changes: vscode.Disposable;

  private knownTags(): string[] { const project = this.store.current; return usedTags([...project.frames, ...(project.analysisGroups ?? []).flatMap((group) => group.frames)]); }
  /** Tags are also changed from the list: every open page follows, without being drawn again as a whole. */
  private sendTags(): void {
    if (!this.shown.size) return;
    const knownTags = this.knownTags();
    for (const [panel, item] of [...this.shown]) {
      // The Frame got an ID of its own: its page is opened as that one.
      const moved = item.groupId && !this.frames(item.groupId).some((entry) => entry.id === item.frameId) ? ownFrameId(item.frameId, item.groupId) : undefined;
      if (moved && this.frames(item.groupId).some((entry) => entry.id === moved)) { panel.dispose(); this.open(moved, undefined, item.groupId, true); continue; }
      const frame = this.awaitingReady.has(panel) ? undefined : this.frames(item.groupId).find((entry) => entry.id === item.frameId); if (!frame) continue;
      if (frame.networkId !== item.network) { item.network = frame.networkId; void this.send(panel, { type: 'network', networkId: frame.networkId }); }
      // What an override has from the Frame above is not changed on its page: it follows that one, also as it becomes an override.
      const override = this.overriddenName(frame, item.groupId); const followed = followedText(frame);
      if (followed !== item.followed && (item.override ?? override) !== undefined) { panel.title = frame.name; void this.send(panel, { type: 'followed', frame }); }
      item.followed = followed;
      if (override !== item.override) { item.override = override; void this.send(panel, { type: 'override', name: override }); }
      if (item.refused) { item.refused = false; void this.send(panel, { type: 'checkAgain' }); }
      const ids = signalIdsOf(frame); const now = new Set(ids);
      const separated = item.signalIds.filter((id) => !now.has(id) && now.has(ownSignalId(id, frame.id))); item.signalIds = ids;
      if (separated.length) void this.send(panel, { type: 'signalIds', ids: Object.fromEntries(separated.map((id) => [id, ownSignalId(id, frame.id)])) });
      const tags = frame.tags ?? []; const next = JSON.stringify([tags, knownTags]); if (next === item.tags) continue;
      item.tags = next; void this.send(panel, { type: 'tags', tags, knownTags });
    }
  }

  private overriddenName(frame: ManualFrameDefinition, groupId: string | undefined): string | undefined { return groupId ? overrideAbove(this.store.current, groupId, frame)?.name : undefined; }
  private initial(panel: vscode.WebviewPanel, frame: ManualFrameDefinition, groupId: string | undefined): Extract<FrameEditorToWebview, { type: 'init' }> {
    const item = this.shown.get(panel)!; item.loaded++; item.override = this.overriddenName(frame, groupId); item.signalIds = signalIdsOf(frame); item.followed = followedText(frame);
    return { type: 'init', ...this.properties(), loaded: item.loaded, override: item.override, knownTags: this.knownTags(), frame, crumbs: this.store.placeCrumbs(groupId ?? ''), listLevel: groupId ?? '', widths: this.savedWidths() };
  }

  private properties() {
    const { valueTables, attributeDefinitions, nodes } = this.store.current.database ?? {};
    const networks = projectNetworks(this.store.current).map(({ id, name, attributes }) => ({ id, name, attributes }));
    const project = this.store.current; const all = projectNetworks(project);
    const claims = [...project.frames, ...(project.analysisGroups ?? []).flatMap((group) => group.frames)].flatMap((frame) => matchesByPgn(frame) ? [{ frameId: frame.id, networkId: networkOf(all, frame).id, key: j1939MatchKey(frame), sources: claimedSources(frame, nodes) }] : []);
    return { networks, tables: valueTables, catalog: { attributeDefinitions, nodes, ...(claims.length ? { claims } : {}) }, identityRevision: this.identityChanges.length };
  }

  /**
   * Registers a Frame at once and opens it with its ID selected: "New Frame" on the first free standard CAN ID from 100
   * at that level, or the CAN ID and length given (a CAN ID already registered in its network opens that Frame). In a group, a CAN ID
   * defined above starts from that definition.
   */
  async create(prefill: NewFramePrefill = {}): Promise<void> {
    if (!this.store.requireWorkspace()) return;
    const frames = this.frames(prefill.groupId);
    const networks = projectNetworks(resolveGroupProject(this.store.current, prefill.groupId)); const network = networkOnChannel(networks, prefill.channel);
    if (prefill.canId !== undefined) {
      const existing = frames.find((frame) => frame.canId === prefill.canId && frame.extended === (prefill.extended === true) && (frame.origin?.type === 'plugin' || networkOf(networks, frame).id === network.id));
      if (existing) { this.open(existing.id, undefined, prefill.groupId); return; }
    }
    // An ID used above would make the new Frame an override.
    const above = prefill.groupId ? resolveGroupProject(this.store.current, prefill.groupId).frames : [];
    const used = new Set([...frames, ...above].filter((frame) => !frame.extended).map((frame) => frame.canId));
    let free = 0x100; while (used.has(free) && free < 0x7ff) free++;
    const canId = prefill.canId ?? free; const extended = prefill.canId !== undefined ? prefill.extended === true : false;
    const id = `frame-${randomUUID()}`;
    const template = prefill.groupId && prefill.canId !== undefined ? overrideTemplate(this.store.current, prefill.groupId, canId, extended, id, network.id) : undefined;
    const frame: ManualFrameDefinition = template ?? withFrameNetwork({
      id, canId, extended, name: 'New Frame',
      frameLength: Math.min(64, Math.max(0, prefill.frameLength ?? 8)),
      signals: [], derivedSignals: [], origin: { type: 'manual' },
    }, networks, network.id);
    await this.store.update((project) => {
      const next = prefill.groupId ? updateGroup(project, prefill.groupId, (group) => ({ ...group, frames: [...group.frames, frame] })) : { ...project, frames: [...project.frames, frame] };
      // A CAN FD frame was received there: the network is a CAN FD one, as when a DBC with such Frames is read.
      return isFdFrame(frame) && !busTypeAllowsFd(busTypeOf(network)) ? withNetworks(next, projectNetworks(next).map((item) => item.id === network.id ? { ...item, attributes: { ...item.attributes, BusType: 'CAN FD' } } : item)) : next;
    });
    if (!prefill.groupId) this.registered.fire(frame.id);
    this.open(frame.id, undefined, prefill.groupId, false, true);
  }

  private readonly pendingFocus = new WeakMap<vscode.WebviewPanel,string>();
  tableRenamed(from: string, to: string): void {
    for (const panel of this.panels.values()) void this.send(panel,{type:'tableRenamed',from,to});
  }
  /** A deleted value table's Signals keep its labels as their own, in open editors too. */
  tableDeleted(name: string, values: Readonly<Record<string, string>>): void {
    for (const panel of this.panels.values()) void this.send(panel,{type:'tableDeleted',name,values});
  }

  /** CAN IDs that followed their nodes' source addresses: an open page takes over the one of its Frame, unless its ID was edited since. */
  canIdsChanged(changes: ReturnType<typeof changedCanIds>): void {
    for (const [panel, item] of this.shown) {
      const change = changes.find((entry) => entry.frameId === item.frameId && entry.groupId === item.groupId);
      if (change && !this.awaitingReady.has(panel)) void this.send(panel, { type: 'canId', from: change.from, to: change.to, ...(change.destination ? { destination: change.destination } : {}), ...(change.sources ? { sources: change.sources } : {}) });
    }
  }

  changeIdentity(edit: DefinitionIdentityEdit, mutate: (project: SigMixaProject) => SigMixaProject): Promise<void> {
    this.identityWrite = this.identityWrite.catch(() => undefined).then(async () => {
      await this.store.update(mutate);
      this.identityChanges.push(edit);
      const identityRevision = this.identityChanges.length;
      for (const panel of this.panels.values()) void this.send(panel, { type: 'identityChanged', edit, identityRevision });
    });
    return this.identityWrite;
  }

  /** `focusIdentity`: a Frame just registered, opened with its ID field focused and selected. */
  open(frameId: string, focusSignalId?: string, groupId?: string, preserveFocus = false, focusIdentity = false): void {
    const frame = this.frames(groupId).find((item) => item.id === frameId);
    if (!frame) { void vscode.window.showErrorMessage(t('CAN frame definition was not found.', "フレーム定義が見つかりません。")); return; }
    const panelKey = `${groupId ?? 'common'}:${frameId}`;
    const existing = this.panels.get(panelKey);
    if (existing) {
      existing.reveal(undefined, preserveFocus);
      if (focusSignalId) {
        if (this.awaitingReady.has(existing)) this.pendingFocus.set(existing,focusSignalId);
        else void this.send(existing,{type:'focusSignal',id:focusSignalId});
      }
      return;
    }
    const panel = vscode.window.createWebviewPanel('sigmixa.frameDefinition', frame.name, { viewColumn: vscode.ViewColumn.One, preserveFocus }, { enableScripts: true, retainContextWhenHidden: true, enableFindWidget: true });
    panel.webview.html = frameDefinitionHtml(panel.webview, this.extensionUri, frame.name, vscode.env.language);
    this.panels.set(panelKey, panel);
    this.awaitingReady.add(panel); this.shown.set(panel, { frameId, groupId, tags: '', network: frame.networkId, signalIds: signalIdsOf(frame), followed: followedText(frame), loaded: 0 });
    panel.onDidDispose(() => { this.panels.delete(panelKey); this.awaitingReady.delete(panel); this.shown.delete(panel); this.flush.answered(panel); });
    panel.onDidChangeViewState(({ webviewPanel }) => {
      if (webviewPanel.active) void this.send(webviewPanel, { type: 'sortSignals', ...this.properties() });
    });
    panel.webview.onDidReceiveMessage((message: FrameEditorToExtension) => {
      if (message.type === 'ready') {
        void this.send(panel, { ...this.initial(panel, this.frames(groupId).find((item) => item.id === frameId) ?? frame, groupId), ...(focusIdentity ? { focusIdentity } : {}) });
        this.awaitingReady.delete(panel);
        const focus = this.pendingFocus.get(panel);
        if (focus) { void this.send(panel,{type:'focusSignal',id:focus}); this.pendingFocus.delete(panel); }
      }
      else if (message.type === 'flushed') this.flush.answered(panel);
      else if (message.type === 'clipboard') void answerClipboard(panel.webview, message);
      else if (message.type === 'save') this.queueSave(panel, frameId, message, groupId);
      else if (message.type === 'saveViewState') void this.saveWidths(message.widths);
      else if (message.type === 'openList') void vscode.commands.executeCommand('sigmixa.openDefinitionsPage', message.level);
    });
    if (focusSignalId) this.pendingFocus.set(panel,focusSignalId);
  }

  /** Shows a definition changed elsewhere (renamed in the sidebar) in its open page. */
  reload(frameId: string, groupId?: string): void {
    const panel = this.panels.get(`${groupId ?? 'common'}:${frameId}`); const frame = this.frames(groupId).find((item) => item.id === frameId); if (!panel || !frame) return;
    panel.title = frame.name; void this.send(panel, this.initial(panel, frame, groupId));
  }

  /**
   * Waits until the project has every edit made so far: a page sends an edit only after a short pause, and saving it takes
   * a moment more. Whatever writes the definitions out calls this first. An edit that is refused is left out, as before.
   */
  async settle(): Promise<void> {
    await Promise.all([...this.shown.keys()].filter((panel) => !this.awaitingReady.has(panel)).map((panel) => this.flush.ask(panel)));
    // A save can first ask about an override: its answer decides what is written.
    await Promise.all(this.saving);
    await this.store.settled();
  }

  close(frameId: string, groupId?: string): void { this.panels.get(`${groupId ?? 'common'}:${frameId}`)?.dispose(); }

  private frames(groupId?: string): readonly ManualFrameDefinition[] { return groupId ? this.store.current.analysisGroups?.find((group) => group.id === groupId)?.frames ?? [] : this.store.current.frames; }

  dispose(): void { this.changes.dispose(); this.registered.dispose(); for (const panel of this.panels.values()) panel.dispose(); this.panels.clear(); }

  private queueSave(panel: vscode.WebviewPanel, frameId: string, message: Extract<FrameEditorToExtension, { type: 'save' }>, groupId?: string): void {
    const saved = (this.saves.get(panel) ?? Promise.resolve()).then(() => this.save(panel, frameId, message, groupId)).catch((error: unknown) => { void vscode.window.showErrorMessage((error as Error).message); });
    this.saves.set(panel, saved); this.saving.add(saved); void saved.then(() => this.saving.delete(saved));
  }
  /** A PGN is often typed before its source address: `sources` keeps it on the page, so that another one can be chosen. */
  private async askOverride(above: ManualFrameDefinition, pgn: boolean): Promise<'override' | 'sources' | undefined> {
    const yes = t('Override', '上書き'); const sources = t('Change SA', 'SA を変更');
    const answer = await vscode.window.showWarningMessage(t(`Override the Frame “${above.name}” above?`, `上位フレーム ${above.name} を上書きしますか？`), { modal: true }, yes, ...(pgn ? [sources] : []));
    return answer === yes ? 'override' : answer === sources ? 'sources' : undefined;
  }

  private async save(panel: vscode.WebviewPanel, frameId: string, message: Extract<FrameEditorToExtension, { type: 'save' }>, groupId?: string): Promise<void> {
    const { revision, identityRevision, baseTags } = message; let candidate = message.frame;
    await this.identityWrite.catch(() => undefined);
    const shown = this.shown.get(panel); if (shown && message.loaded !== shown.loaded) return;
    const current = this.frames(groupId).find((frame) => frame.id === frameId);
    if (!current) return;
    // An override keeps the ID and the name it has: they say what it overrides.
    const fixed = !!groupId && !!overrideAbove(this.store.current, groupId, current);
    const hold = (item: ManualFrameDefinition, stored: ManualFrameDefinition) => fixed ? withFollowedOf(item, stored) : item;
    let copied = false;
    const currentIdentity = () => this.identityChanges.slice(identityRevision ?? 0).reduce(updateFrameIdentity, candidate);
    let frame = normalizeFrameDefinition({ ...hold(currentIdentity(), current), id: frameId, origin: current.origin });
    const apply = (project: SigMixaProject): SigMixaProject => {
      const replace = (item: ManualFrameDefinition) => item.id === frameId
        ? reconcileFrameTableReferences(frame, item, project.database?.valueTables ?? []) : item;
      return groupId
        ? updateGroup(project, groupId, group => ({ ...group, frames: group.frames.map(replace) }))
        : { ...project, frames: project.frames.map(replace) };
    };
    const check = (): Diagnostic[] => {
      const diagnostics: Diagnostic[] = [...validateFrameDefinition(frame).diagnostics];
      if (Number.isInteger(frame.canId)) {
        const next = apply(this.store.current); const mine = (items: ReturnType<typeof frameConflicts>) => items.filter((item) => item.frames.some((entry) => entry.id === frameId));
        // At its own level any double definition is refused; elsewhere only one that this change makes, also through the overrides that follow it.
        const found = [...mine(frameConflicts(next)).filter((item) => item.place === groupId), ...newFrameConflicts(this.store.current, next)][0];
        if (found) {
          const other = found.frames.find((item) => item.id !== frameId) ?? found.frames[0]; const here = found.place === groupId && found.networks[0].id === found.networks[1].id;
          const byPgn = found.frames.every(matchesByPgn);
          if (found.kind === 'canId' && !(here && byPgn)) diagnostics.push({ id: `definition:FRAME_CAN_ID_DUPLICATE:${frameId}`, source: 'definition', code: 'FRAME_CAN_ID_DUPLICATE', severity: 'error', message: here ? `CAN ID is already registered as “${other.name}”.` : conflictText(found, (id) => this.store.placeLabel(id) ?? id) });
          // Two J1939 definitions of one PGN need different sources (one of them may match any source).
          else diagnostics.push({ id: `definition:FRAME_PGN_DUPLICATE:${frameId}`, source: 'definition', code: 'FRAME_PGN_DUPLICATE', severity: 'error', message: !here ? conflictText(found, (id) => this.store.placeLabel(id) ?? id) : t(`PGN ${frameIdText(frame)}: the SA overlaps that of “${other.name}”.`, `PGN ${frameIdText(frame)} は「${other.name}」と SA が重なっています。`) });
        }
        const place = networkOf(projectNetworks(next), frame); const misfit = networkMisfit(frame, place); const before = networkMisfit(current, networkOf(projectNetworks(this.store.current), current));
        if (misfit && misfit !== before) diagnostics.push({ id: `definition:FRAME_NETWORK:${frameId}`, source: 'definition', code: 'FRAME_NETWORK', severity: 'error',
          message: misfit === 'pgn' ? t(`The network “${place.name}” has no PGN Frames.`, `ネットワーク「${place.name}」では PGN のフレームを使えません。`) : t(`The network “${place.name}” has no CAN FD Frames.`, `ネットワーク「${place.name}」では CAN FD のフレームを使えません。`) });
      }
      const otherSignalIds = new Set(this.frames(groupId).filter((item) => item.id !== frameId).flatMap((item) => [...item.signals, ...(item.derivedSignals ?? [])].map((signal) => signal.id)));
      for (const signal of [...frame.signals, ...(frame.derivedSignals ?? [])]) if (otherSignalIds.has(signal.id)) diagnostics.push({ id: `definition:SIGNAL_ID_PROJECT_DUPLICATE:${signal.id}`, source: 'definition', code: 'SIGNAL_ID_PROJECT_DUPLICATE', severity: 'error', message: `Signal ID “${signal.id}” is already used by another frame.`, details: { signalId: signal.id } });
      return diagnostics;
    };
    let diagnostics = check();
    // An ID of a Frame above makes this one its override: asked before anything is saved.
    const above = !diagnostics.length && groupId && !fixed ? overrideAbove(this.store.current, groupId, frame) : undefined;
    const identity = identityText(frame); if (shown && shown.otherSources !== identity) shown.otherSources = undefined;
    if (above) {
      const answer = shown?.otherSources ? 'sources' : await this.askOverride(above, matchesByPgn(frame));
      if (answer === 'sources') {
        // Not saved until the source address is another one, and not asked again meanwhile.
        if (shown) shown.otherSources = identity;
        diagnostics = [{ id: `definition:FRAME_PGN_DUPLICATE:${frameId}`, source: 'definition', code: 'FRAME_PGN_DUPLICATE', severity: 'error', message: t(`PGN ${frameIdText(frame)}: the SA is that of “${above.name}” above.`, `PGN ${frameIdText(frame)} は上位の「${above.name}」と SA が同じです。`) }];
      } else if (!answer) {
        // The page puts its ID back and saves whatever else was changed.
        if (shown) { shown.loaded++; await this.send(panel, { type: 'identityRefused', loaded: shown.loaded, refused: message.frame, frame: this.frames(groupId).find((item) => item.id === frameId) ?? current }); }
        return;
      }
      if (answer === 'override' && !candidate.signals.length && !candidate.derivedSignals?.length) {
        candidate = copyForOverride(this.store.current, above, frameId); copied = true;
        frame = normalizeFrameDefinition({ ...currentIdentity(), id: frameId, origin: current.origin }); diagnostics = check();
      }
    }
    if (shown) shown.refused = diagnostics.length > 0;
    if (diagnostics.length) { await this.send(panel, { type: 'saveResult', revision, saved: false, diagnostics }); return; }
    try {
      const nodesOf = (item: ManualFrameDefinition) => [item.transmitter, ...(item.extraTransmitters ?? []), ...item.signals.flatMap(signal => signal.receivers ?? [])];
      await this.store.update(project => {
        const latest = (groupId ? project.analysisGroups?.find(group => group.id === groupId)?.frames : project.frames)
          ?.find(item => item.id === frameId);
        frame = normalizeFrameDefinition({ ...hold(currentIdentity(), latest ?? current), id: frameId, origin: latest?.origin ?? current.origin });
        // Tags put on or taken off in the list since the page last had them are kept.
        frame = withTags(frame, mergeTags(copied ? [] : baseTags, frame.tags ?? [], latest?.tags ?? []));
        const previous = new Set(nodesOf(latest ?? current));
        const added = [...new Set(nodesOf(frame))].filter((name): name is string => !!name && !previous.has(name));
        const oldSignals = new Map(latest?.signals.map(signal => [signal.id, signal]));
        if (!validNodeAttributes(project.database, 'BU_BO_REL_', latest?.nodeAttributes, frame.nodeAttributes) ||
          frame.signals.some(signal => !validNodeAttributes(project.database, 'BU_SG_REL_', oldSignals.get(signal.id)?.nodeAttributes, signal.nodeAttributes))) {
          throw new Error(t('Check the node relation attribute type and range.', 'ノード関係属性の型と範囲を確認してください。'));
        }
        const next = apply(project);
        const nodes = next.database?.nodes ?? [];
        const missing = added.filter(name => !nodes.some(node => node.name === name));
        return missing.length ? { ...next, database: { ...next.database, nodes: [...nodes, ...missing.map(name => ({ name }))] } } : next;
      });
      panel.title = this.frames(groupId).find(item => item.id === frameId)?.name ?? frame.name;
      await this.send(panel, { type: 'saveResult', revision, identityRevision: this.identityChanges.length, saved: true, diagnostics: [], frame: this.frames(groupId).find(item => item.id === frameId) ?? frame });
      // Started from the definition above: its Signals are shown at once.
      if (copied) this.reload(frameId, groupId);
    } catch (error) {
      await this.send(panel, { type: 'saveResult', revision, saved: false, diagnostics: [{ id: `storage:save:${frameId}`, source: 'storage', code: 'PROJECT_SAVE_FAILED', severity: 'error', message: (error as Error).message }] });
    }
  }

  private send(panel: vscode.WebviewPanel, message: FrameEditorToWebview): Thenable<boolean> { return panel.webview.postMessage(message); }

  private savedWidths(): Readonly<Record<string, number>> | undefined {
    const value = this.store.current.viewStates['frame-definition-columns'];
    return value && typeof value === 'object' ? value as Readonly<Record<string, number>> : undefined;
  }

  private async saveWidths(widths: Readonly<Record<string, number>>): Promise<void> {
    const textColumns = new Set(['name', 'unit', 'derivedName', 'derivedUnit', 'definition']);
    const safe = Object.fromEntries(Object.entries(widths).filter(([id, value]) => Number.isFinite(value) && value >= 32 && value <= (textColumns.has(id) ? 4096 : 1000)));
    try { await this.store.update((project) => ({ ...project, viewStates: { ...project.viewStates, 'frame-definition-columns': safe } })); }
    catch { /* Definition saving surfaces storage failures; width persistence is best-effort. */ }
  }
}

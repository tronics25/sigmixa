import { overrideTemplate, sharedSignalIds, updateGroup } from '../../core/project/analysisGroups';
import type { SigMixaProject } from '../../core/project/schema';
import { t } from '../i18n';
import { randomUUID } from 'crypto';
import * as vscode from 'vscode';
import type { Diagnostic } from '../../core/diagnostics/diagnostic';
import { formatCanId, parseCanId } from '../../core/frame/canId';
import { j1939MatchKey, j1939Pgn } from '../../core/frame/j1939';
import { normalizeFrameDefinition, validateFrameDefinition, type ManualFrameDefinition, type ManualSignalDefinition } from '../../core/manual/manualDefinition';
import { reconcileFrameTableReferences } from '../../core/dbc/valueTableReferences';
import { validNodeAttributes } from '../../core/dbc/attributeEditing';
import { updateFrameIdentity, type DefinitionIdentityEdit } from '../../core/dbc/definitionIdentity';
import type { ProjectStore } from '../storage/projectStore';
import { frameDefinitionHtml } from './frameDefinitionHtml';
import { defineAttribute, saveAttributeDefinition } from './defineAttribute';
import type { FrameEditorToExtension, FrameEditorToWebview } from './frameDefinitionProtocol';
import { answerClipboard } from './definitionClipboard';


export interface NewFramePrefill {
  readonly canId?: number;
  readonly extended?: boolean;
  readonly frameLength?: number;
  readonly groupId?: string;
}

export class FrameDefinitionEditor implements vscode.Disposable {
  private readonly panels = new Map<string, vscode.WebviewPanel>();
  private readonly identityChanges: DefinitionIdentityEdit[] = [];
  private identityWrite = Promise.resolve();

  private readonly awaitingReady = new Map<vscode.WebviewPanel, ManualSignalDefinition[]>();

  constructor(private readonly extensionUri: vscode.Uri, private readonly store: ProjectStore) {
    let signature = JSON.stringify(this.properties());
    this.changes = store.onDidChange(() => {
      const properties = this.properties();
      const next = JSON.stringify(properties);
      if (next === signature) return;
      signature = next;
      for (const panel of this.panels.values()) void this.send(panel, { type: 'valueTables', ...properties });
    });
  }
  private readonly changes: vscode.Disposable;

  private properties() {
    const { valueTables, attributeDefinitions, nodes } = this.store.current.database ?? {};
    return { tables: valueTables, catalog: { attributeDefinitions, nodes }, identityRevision: this.identityChanges.length };
  }

  async create(prefill: NewFramePrefill = {}): Promise<void> {
    if (!this.store.requireWorkspace()) return;
    const defaultId = prefill.canId === undefined ? '' : formatCanId(prefill.canId, prefill.extended === true);
    const idText = await vscode.window.showInputBox({ title: t('Register CAN Frame', "フレームを登録"), prompt: 'CAN ID', value: defaultId, validateInput: (value) => parseCanId(value) ? undefined : t('Enter a valid CAN ID.', "有効なCAN IDを入力してください。") });
    if (!idText) return;
    const parsed = parseCanId(idText);
    if (!parsed) return;
    const existing = this.frames(prefill.groupId).find((frame) => frame.canId === parsed.canId && frame.extended === parsed.extended);
    if (existing) { this.open(existing.id, undefined, prefill.groupId); return; }
    // In a group, a CAN ID already defined above it starts from that definition (name, length, Signals).
    const id = `frame-${randomUUID()}`;
    const template = prefill.groupId ? overrideTemplate(this.store.current, prefill.groupId, parsed.canId, parsed.extended, id) : undefined;
    const name = await vscode.window.showInputBox({ title: t('Register CAN Frame', "フレームを登録"), prompt: template ? t(`Frame name (starts from the definition above: ${template.name})`, `フレーム名（上の定義「${template.name}」を元に作成）`) : t('Frame name', "フレーム名"), value: template?.name ?? 'New Frame', validateInput: (value) => value.trim() ? undefined : t('Frame name is required.', "フレーム名を入力してください。") });
    if (!name) return;
    const frame: ManualFrameDefinition = template ? { ...template, name: name.trim() } : {
      id,
      canId: parsed.canId,
      extended: parsed.extended,
      name: name.trim(),
      frameLength: Math.min(64, Math.max(0, prefill.frameLength ?? 8)),
      signals: [],
      derivedSignals: [],
      origin: { type: 'manual' },
    };
    await this.store.update((project) => prefill.groupId ? updateGroup(project, prefill.groupId, (group) => ({ ...group, frames: [...group.frames, frame] })) : ({ ...project, frames: [...project.frames, frame] }));
    this.open(frame.id, undefined, prefill.groupId);
  }

  private readonly pendingFocus = new WeakMap<vscode.WebviewPanel,string>();
  tableRenamed(from: string, to: string): void {
    for (const panel of this.panels.values()) void this.send(panel,{type:'tableRenamed',from,to});
  }
  /** A deleted value table's Signals keep its labels as their own, in open editors too. */
  tableDeleted(name: string, values: Readonly<Record<string, string>>): void {
    for (const panel of this.panels.values()) void this.send(panel,{type:'tableDeleted',name,values});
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

  open(frameId: string, focusSignalId?: string, groupId?: string, preserveFocus = false): void {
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
    this.awaitingReady.set(panel, []);
    panel.onDidDispose(() => { this.panels.delete(panelKey); this.awaitingReady.delete(panel); });
    panel.onDidChangeViewState(({ webviewPanel }) => {
      if (webviewPanel.active) void this.send(webviewPanel, { type: 'sortSignals', ...this.properties() });
    });
    panel.webview.onDidReceiveMessage((message: FrameEditorToExtension) => {
      if (message.type === 'ready') {
        void this.send(panel, { type: 'init', ...this.properties(), frame: this.frames(groupId).find((item) => item.id === frameId) ?? frame, crumbs: this.store.placeCrumbs(groupId ?? ''), listLevel: groupId ?? '', widths: this.savedWidths() });
        for (const signal of this.awaitingReady.get(panel) ?? []) void this.send(panel, { type: 'appendSignal', signal });
        this.awaitingReady.delete(panel);
        const focus = this.pendingFocus.get(panel);
        if (focus) { void this.send(panel,{type:'focusSignal',id:focus}); this.pendingFocus.delete(panel); }
      }
      else if (message.type === 'clipboard') void answerClipboard(panel.webview, message);
      else if (message.type === 'save') void this.save(panel, frameId, message.revision, message.identityRevision, message.frame, groupId);
      else if (message.type === 'saveViewState') void this.saveWidths(message.widths);
      else if (message.type === 'openList') void vscode.commands.executeCommand('sigmixa.openDefinitionsPage', message.level);
      else if (message.type === 'defineAttribute' || message.type === 'saveAttributeDefinition') void (async () => {
        let error: string | undefined;
        try { if (message.type === 'defineAttribute') await defineAttribute(this.store, message); else await saveAttributeDefinition(this.store, message.edit); }
        catch (reason) { error = reason instanceof Error ? reason.message : String(reason); }
        const { objectType, name } = message.type === 'defineAttribute' ? message : message.edit.value;
        await this.send(panel, { type: 'attributeDefined', objectType, name: error ? undefined : name, error, catalog: this.properties().catalog });
      })();
    });
    if (focusSignalId) this.pendingFocus.set(panel,focusSignalId);
  }

  copySignal(frameId: string, groupId: string | undefined, source: ManualSignalDefinition): void {
    const frame = this.frames(groupId).find(item => item.id === frameId);
    if (!frame || frame.origin?.type === 'plugin') { void vscode.window.showErrorMessage(t('Select an editable Frame.', '編集できるフレームを選択してください。')); return; }
    this.open(frameId, undefined, groupId);
    const panel = this.panels.get(`${groupId ?? 'common'}:${frameId}`)!;
    const signal = { ...structuredClone(source), id: randomUUID() };
    const pending = this.awaitingReady.get(panel);
    if (pending) pending.push(signal);
    else void this.send(panel, { type: 'appendSignal', signal });
  }

  /** Shows a definition changed elsewhere (renamed in the sidebar) in its open page. */
  reload(frameId: string, groupId?: string): void {
    const panel = this.panels.get(`${groupId ?? 'common'}:${frameId}`); const frame = this.frames(groupId).find((item) => item.id === frameId); if (!panel || !frame) return;
    panel.title = frame.name; void this.send(panel, { type: 'init', ...this.properties(), frame, crumbs: this.store.placeCrumbs(groupId ?? ''), listLevel: groupId ?? '', widths: this.savedWidths() });
  }

  close(frameId: string, groupId?: string): void { this.panels.get(`${groupId ?? 'common'}:${frameId}`)?.dispose(); }

  private frames(groupId?: string): readonly ManualFrameDefinition[] { return groupId ? this.store.current.analysisGroups?.find((group) => group.id === groupId)?.frames ?? [] : this.store.current.frames; }

  dispose(): void { this.changes.dispose(); for (const panel of this.panels.values()) panel.dispose(); this.panels.clear(); }

  private async save(panel: vscode.WebviewPanel, frameId: string, revision: number, identityRevision: number, candidate: ManualFrameDefinition, groupId?: string): Promise<void> {
    await this.identityWrite.catch(() => undefined);
    const current = this.frames(groupId).find((frame) => frame.id === frameId);
    if (!current) return;
    const currentIdentity = () => this.identityChanges.slice(identityRevision ?? 0).reduce(updateFrameIdentity, candidate);
    let frame = normalizeFrameDefinition({ ...currentIdentity(), id: frameId, origin: current.origin });
    const validation = validateFrameDefinition(frame);
    const diagnostics: Diagnostic[] = [...validation.diagnostics];
    const apply = (project: SigMixaProject): SigMixaProject => {
      const replace = (item: ManualFrameDefinition) => item.id === frameId
        ? reconcileFrameTableReferences(frame, item, project.database?.valueTables ?? []) : item;
      return groupId
        ? updateGroup(project, groupId, group => ({ ...group, frames: group.frames.map(replace) }))
        : { ...project, frames: project.frames.map(replace) };
    };
    const duplicate = this.frames(groupId).find((item) => item.id !== frameId && item.canId === frame.canId && item.extended === frame.extended);
    if (duplicate) diagnostics.push({ id: `definition:FRAME_CAN_ID_DUPLICATE:${frameId}`, source: 'definition', code: 'FRAME_CAN_ID_DUPLICATE', severity: 'error', message: `CAN ID is already registered as “${duplicate.name}”.` });
    // Two J1939 definitions of one PGN need different sources (one of them may match any source).
    const pgnKey = j1939MatchKey(frame);
    const samePgn = !duplicate && pgnKey ? this.frames(groupId).find((item) => item.id !== frameId && j1939MatchKey(item) === pgnKey) : undefined;
    if (samePgn) diagnostics.push({ id: `definition:FRAME_PGN_DUPLICATE:${frameId}`, source: 'definition', code: 'FRAME_PGN_DUPLICATE', severity: 'error', message: t(`PGN ${j1939Pgn(frame.canId).toString(16).toUpperCase()} from this source is already registered as “${samePgn.name}”.`, `この送信元の PGN ${j1939Pgn(frame.canId).toString(16).toUpperCase()} は「${samePgn.name}」として登録済みです。`) });
    const otherSignalIds = new Set(this.frames(groupId).filter((item) => item.id !== frameId).flatMap((item) => [...item.signals, ...(item.derivedSignals ?? [])].map((signal) => signal.id)));
    for (const signal of [...frame.signals, ...(frame.derivedSignals ?? [])]) if (otherSignalIds.has(signal.id)) diagnostics.push({ id: `definition:SIGNAL_ID_PROJECT_DUPLICATE:${signal.id}`, source: 'definition', code: 'SIGNAL_ID_PROJECT_DUPLICATE', severity: 'error', message: `Signal ID “${signal.id}” is already used by another frame.`, details: { signalId: signal.id } });
    // The same check over every place the Frame applies in: an override shares its Signal IDs with the definition it
    // started from, so the two must stay on one CAN ID, or samples of two CAN IDs would be mixed into one Signal.
    if (!diagnostics.length) {
      const next = apply(this.store.current); const before = new Set(sharedSignalIds(this.store.current).map((item) => `${item.place ?? ''}|${item.signalId}`));
      const clash = sharedSignalIds(next).find((item) => !before.has(`${item.place ?? ''}|${item.signalId}`) && item.frames.some((item) => item.id === frameId));
      if (clash) {
        const other = clash.frames.find((item) => item.id !== frameId) ?? clash.frames[0]; const where = clash.place === undefined ? t('the workspace', 'ワークスペース') : this.store.placeLabel(clash.place);
        diagnostics.push({ id: `definition:FRAME_OVERRIDE_CAN_ID:${frameId}`, source: 'definition', code: 'FRAME_OVERRIDE_CAN_ID', severity: 'error',
          message: t(`This Frame and “${formatCanId(other.canId, other.extended)} ${other.name}” define the same Signals (${clash.signalName}, …), so in ${where} both would apply and their values would be mixed. Keep the two on the same CAN ID.`,
            `このフレームと「${formatCanId(other.canId, other.extended)} ${other.name}」は同じシグナル（${clash.signalName} など）を定義しています。CAN ID が異なると${where}で両方が有効になり、値が混ざります。2 つは同じ CAN ID のままにしてください。`) });
      }
    }
    if (diagnostics.length) { await this.send(panel, { type: 'saveResult', revision, saved: false, diagnostics }); return; }
    try {
      const nodesOf = (item: ManualFrameDefinition) => [item.transmitter, ...(item.extraTransmitters ?? []), ...item.signals.flatMap(signal => signal.receivers ?? [])];
      await this.store.update(project => {
        const latest = (groupId ? project.analysisGroups?.find(group => group.id === groupId)?.frames : project.frames)
          ?.find(item => item.id === frameId);
        frame = normalizeFrameDefinition({ ...currentIdentity(), id: frameId, origin: latest?.origin ?? current.origin });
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
      panel.title = frame.name;
      await this.send(panel, { type: 'saveResult', revision, identityRevision: this.identityChanges.length, saved: true, diagnostics: [], frame: this.frames(groupId).find(item => item.id === frameId) ?? frame });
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

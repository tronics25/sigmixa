import { applyCommonEdit, applyCommonRows } from './commonDefinitionEdits';
import { defineAttribute, saveAttributeDefinition } from './defineAttribute';
import { formatCanId } from '../../core/frame/canId';
import type { FrameDefinitionEditor } from './frameDefinitionEditor';
import { usesJ1939 } from '../../core/frame/j1939';
import { isFdFrame, networkOf, projectNetworks, projectUsesJ1939, withGroupChannels } from '../../core/project/networks';
import { applyDefinitionIdentity, type DefinitionIdentityEdit } from '../../core/dbc/definitionIdentity';
import { changedCanIds } from '../../core/project/nodeSources';
import { EditHistory } from '../../core/manual/editHistory';
import { answerClipboard } from './definitionClipboard';
import type { SigMixaProject } from '../../core/project/schema';
import * as vscode from 'vscode';
import type { ProjectStore } from '../storage/projectStore';
import { t } from '../i18n';
import { frameDefinitionHtml } from './frameDefinitionHtml';
import type { AttributeDefined, CommonRowEdit, LabelMessage, LabelPage, CommonSaveResult, CommonListState, NetworkUse, NodeUse, ValueTableUse } from './labelProtocol';

/**
 * A saved step of Common Definitions: the project it left, and how it renamed what other editors refer to, so an undo
 * renames it back in them too.
 */
interface CommonStep { readonly project: SigMixaProject; readonly rename?: DefinitionIdentityEdit; readonly tables?: readonly (readonly [string, string])[] }

/** The one confirmation of a delete on this page: asked only when other definitions lose their link to what is deleted. */
async function confirmDelete(title: string, detail: string): Promise<boolean> {
  const remove = t('Delete', '削除');
  return await vscode.window.showWarningMessage(title, { modal: true, detail }, remove) === remove;
}
/** What an undo of this page puts back: the DBC database and the Frames (a rename reaches into them), not logs or views. */
function definitions(project: SigMixaProject) {
  return { database: project.database, networks: project.networks, frames: project.frames, groups: project.analysisGroups?.map(group => ({ id: group.id, frames: group.frames, channels: group.networkChannels })) };
}
/** Text of a value with its keys in order: a project read again from its files may list them in another order. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item as Record<string, unknown>).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : item);
}
/** The same definitions: the same project, or one read again from its files (the store reads them after writing). */
function sameProject(a: SigMixaProject | undefined, b: SigMixaProject | undefined): boolean {
  return a === b || (!!a && !!b && canonical(definitions(a)) === canonical(definitions(b)));
}
/** The project with the definitions of `target` put back, the rest (logs, views, plugins) as it is now. */
function withDefinitions(project: SigMixaProject, target: SigMixaProject): SigMixaProject {
  return { ...project, database: target.database, networks: target.networks, frames: target.frames,
    analysisGroups: project.analysisGroups?.map(group => {
      const before = target.analysisGroups?.find(item => item.id === group.id);
      return before ? withGroupChannels({ ...group, frames: before.frames }, before.networkChannels ?? {}) : group;
    }) };
}

export class CommonDefinitionsEditor implements vscode.Disposable {
  /** Undo and redo of this page, as the Frame editor keeps its own: each step is a saved state of the project. */
  private readonly history = new EditHistory<CommonStep>();
  private common?: vscode.WebviewPanel;
  private readonly changes: vscode.Disposable;
  private pageSnapshot = '';
  private ready = false;

  constructor(private readonly uri: vscode.Uri, private readonly store: ProjectStore, private readonly frames: FrameDefinitionEditor) {
    this.changes = store.onDidChange(() => {
      if (!this.common || !this.ready) return;
      const page = this.page;
      const snapshot = JSON.stringify(page);
      if (snapshot === this.pageSnapshot) return;
      this.pageSnapshot = snapshot;
      void this.common.webview.postMessage(page);
    });
  }

  private get page(): LabelPage {
    const db = this.store.current.database;
    const tableUses: ValueTableUse[] = [];
    const nodeUses: NodeUse[] = [];
    const networks = projectNetworks(this.store.current); const networkUses: NetworkUse[] = [];
    for (const level of [{id:undefined,name:'',frames:this.store.current.frames}, ...(this.store.current.analysisGroups ?? [])]) {
      for (const frame of level.frames) {
        // Each Frame once per node, whether the node sends it or receives one of its Signals.
        const label = (level.name ? level.name + ' › ' : '') + formatCanId(frame.canId, frame.extended) + ' ' + frame.name;
        // A Plugin's Frames apply on every channel, whatever network they would be in.
        if (frame.origin?.type !== 'plugin') networkUses.push({ network: networkOf(networks, frame).id, frameId: frame.id, groupId: level.id, label,
          ...(usesJ1939(frame) ? { pgn: true } : {}), ...(isFdFrame(frame) ? { fd: true } : {}) });
        const nodes = new Set([frame.transmitter, ...(frame.extraTransmitters ?? []), ...frame.signals.flatMap(signal => signal.receivers ?? [])]);
        for (const node of nodes) if (node) nodeUses.push({ node, frameId: frame.id, groupId: level.id, label });
      }
      for (const frame of level.frames) for (const signal of frame.signals) {
        if (signal.labelSource) tableUses.push({table:signal.labelSource.table,frameId:frame.id,groupId:level.id,signalId:signal.id,
          label:(level.name ? level.name + ' › ' : '') + formatCanId(frame.canId,frame.extended) + ' ' + frame.name + ' › ' + signal.name});
      }
    }
    for (const signal of db?.independentSignals ?? []) {
      if (signal.labelSource) tableUses.push({table:signal.labelSource.table,signalId:signal.id,label:signal.name});
    }
    return { type: 'common', tableUses, nodeUses, workspaceName: this.store.placeCrumbs('')[0]?.label, environmentVariables: db?.environmentVariables ?? [], independentSignals: db?.independentSignals ?? [], tables: db?.valueTables ?? [], nodes: db?.nodes ?? [], networks, networkUses, usesJ1939: projectUsesJ1939(this.store.current), attributeDefinitions: db?.attributeDefinitions ?? [] };
  }

  open(): void {
    if (!this.store.requireWorkspace()) return;
    if (this.common) { this.common.reveal(); return; }
    const title = t('Common Definitions', '共通定義');
    const panel = vscode.window.createWebviewPanel('sigmixa.commonDefinitions', title, vscode.ViewColumn.One, { enableScripts: true, retainContextWhenHidden: true });
    this.common = panel;
    this.ready = false;
    let listState: CommonListState | undefined;
    panel.onDidDispose(() => { this.common = undefined; });
    panel.webview.onDidReceiveMessage(async (message: LabelMessage) => {
      if (message.type === 'ready') {
        this.ready = true; this.history.reset({ project: this.store.current });
        const page = this.page;
        this.pageSnapshot = JSON.stringify(page);
        await panel.webview.postMessage({ ...page, listState });
        return;
      }
      if (message.type === 'openTableUse') { this.frames.open(message.frameId,message.signalId,message.groupId); return; }
      if (message.type === 'openWorkspace') { await vscode.commands.executeCommand('sigmixa.openDefinitionsPage', ''); return; }
      if (message.type === 'openSection') {
        if (message.section === 'list' || message.section === 'independent') {
          if (message.listState) listState = message.listState;
          const entry = message.section === 'independent' ? 'frameDefinition' : 'valueLabels';
          this.ready = false;
          panel.webview.html = frameDefinitionHtml(panel.webview, this.uri, title, vscode.env.language, entry, message.section);
        }
        return;
      }
      if (message.type === 'copyIndependent') { await this.copyIndependent(message.id); return; }
      if (message.type === 'changeIdentity') { await this.changeIdentity(panel, message); return; }
      if (message.type === 'clipboard') { await answerClipboard(panel.webview, message); return; }
      if (message.type === 'stepHistory') { await this.stepHistory(panel, message.redo); return; }
      if (message.type === 'defineAttribute' || message.type === 'saveAttributeDefinition') {
        let error: string | undefined;
        try { if (message.type === 'defineAttribute') await defineAttribute(this.store, message); else await saveAttributeDefinition(this.store, message.edit); }
        catch (reason) { error = reason instanceof Error ? reason.message : String(reason); }
        const { objectType, name } = message.type === 'defineAttribute' ? message : message.edit.value;
        await panel.webview.postMessage({ type: 'attributeDefined', objectType, name: error ? undefined : name, error, page: this.page } satisfies AttributeDefined);
        return;
      }
      let name = '';
      switch (message.type) {
        case 'saveEnvironment': case 'saveNode': name = message.value.name; break;
        case 'saveIndependent': name = message.value.id; break;
        case 'saveCommonRows': name = message.selected; break;
        case 'saveTable': name = message.name; break;
        case 'saveDefinition': name = JSON.stringify([message.value.objectType, message.value.name]); break;
      }
      try {
        // A value table no Signal uses is deleted at once (⌘Z puts it back); one in use is deleted only once confirmed, its
        // Signals keeping its labels as their own, and that cannot be undone here.
        const unlinked: Extract<CommonRowEdit, { type: 'deleteTable' }>[] = [];
        const edits: CommonRowEdit[] = [];
        if (message.type === 'saveCommonRows') {
          for (const edit of message.edits) {
            const users = edit.type === 'deleteTable' ? this.page.tableUses?.filter(use => use.table === edit.name).length ?? 0 : 0;
            if (edit.type !== 'deleteTable' || !users) { edits.push(edit); continue; }
            if (!await confirmDelete(t(`Delete value table “${edit.name}”?`, `値テーブル「${edit.name}」を削除しますか？`),
              t(`${users} Signal(s) use this value table. Deleting it removes the link; each Signal keeps the current labels as its own. This cannot be undone.`,
                `シグナル ${users} 件がこの値テーブルを参照しています。削除すると参照が外れ、各シグナルには今の値ラベルが個別設定として残ります。この操作は元に戻せません。`))) {
              await panel.webview.postMessage({type:'commonSaved',ok:false,name,error:'',page:this.page} satisfies CommonSaveResult);
              return;
            }
            const unlink = { ...edit, unlink: true }; unlinked.push(unlink); edits.push(unlink);
          }
        }
        let base: SigMixaProject | undefined;
        await this.store.update(project => {
          base = project;
          if (message.type !== 'saveCommonRows') return applyCommonEdit(project, message);
          return applyCommonRows(project, edits, id => this.store.placeLabel(id) ?? id);
        });
        this.frames.canIdsChanged(changedCanIds(base!, this.store.current));
        const tables = message.type === 'saveCommonRows' ? message.edits.flatMap(edit =>
          edit.type === 'saveTable' && edit.originalName && edit.originalName !== edit.name ? [[edit.originalName, edit.name] as const] : []) : [];
        for (const edit of unlinked) this.frames.tableDeleted(edit.name, edit.before);
        if (unlinked.length) this.history.reset({ project: this.store.current });
        else this.remember(base!, { tables: tables.length ? tables : undefined }, message.type === 'saveCommonRows' && !!message.join);
        if (message.type === 'saveCommonRows') for (const edit of message.edits) {
          if (edit.type === 'saveTable' && edit.originalName && edit.originalName !== edit.name)
            this.frames.tableRenamed(edit.originalName,edit.name);
        }
        await panel.webview.postMessage({ type: 'commonSaved', ok: true, name, page: this.page } satisfies CommonSaveResult);
      } catch (error) {
        if (message.type !== 'saveCommonRows') void vscode.window.showErrorMessage(String(error));
        await panel.webview.postMessage({ type: 'commonSaved', ok: false, name, error: error instanceof Error ? error.message : String(error), page: this.page } satisfies CommonSaveResult);
      }
    });
    panel.webview.html = frameDefinitionHtml(panel.webview, this.uri, title, vscode.env.language, 'valueLabels');
  }

  private async changeIdentity(panel: vscode.WebviewPanel, request: Extract<LabelMessage, { type: 'changeIdentity' }>): Promise<void> {
    const { target, action } = request;
    const respond = (ok: boolean, name = '', error = '') =>
      panel.webview.postMessage({ type: 'commonSaved', ok, name, error, page: this.page } satisfies CommonSaveResult);
    try {
      // The new name is typed in the table's name cell.
      const replacement = action === 'rename' ? request.replacement : undefined;
      if (action === 'rename' && (replacement === undefined || replacement === target.name)) { await respond(false); return; }
      if (replacement !== undefined && (!replacement.trim() || replacement !== replacement.trim()))
        throw new Error(t('Enter a name without leading or trailing spaces.', '前後に空白のない名前を入力してください。'));
      const edit: DefinitionIdentityEdit = { target, replacement };
      const plan = (project: ProjectStore['current']) => {
        const result = applyDefinitionIdentity(project, edit);
        if ('error' in result) {
          const messages = {
            missing: t('This definition was changed. Reopen it and try again.', '定義が変更されました。開き直して操作してください。'),
            managed: t('SigMixa uses this DBC attribute for a dedicated field.', 'このDBC属性は専用の設定項目で使用しています。'),
            name: t('This name is invalid or already used.', 'この名前は無効か、すでに使用されています。'),
            default: t('Other scopes using this name have a different default.', 'この名前を使う別の対象に異なる既定値があります。'),
            opaque: t('This definition is used in a retained DBC statement that SigMixa cannot update.', 'この定義を参照する未解釈のDBC文が保持されています。'),
          };
          throw new Error(messages[result.error]);
        }
        return result;
      };
      const before = plan(this.store.current);
      // Only a delete that unlinks Frames asks first: it cannot be undone here. One that unlinks none is undone with ⌘Z.
      const allFrames = (project: SigMixaProject) => [...project.frames, ...(project.analysisGroups ?? []).flatMap(group => group.frames)];
      const kept = new Set(allFrames(before.project));
      const frames = action === 'delete' ? allFrames(this.store.current).filter(frame => !kept.has(frame)).length : 0;
      if (frames && !await confirmDelete(target.kind === 'node' ? t(`Delete node “${target.name}”?`, `ノード「${target.name}」を削除しますか？`) : t(`Delete “${target.name}”?`, `「${target.name}」を削除しますか？`),
        target.kind === 'node'
          ? t(`${frames} Frame(s) refer to this node. Deleting it removes those references. This cannot be undone.`, `フレーム ${frames} 件がこのノードを参照しています。削除すると参照が外れます。この操作は元に戻せません。`)
          : t(`${frames} Frame(s) use this attribute. Deleting it removes their values. This cannot be undone.`, `フレーム ${frames} 件がこの属性を使っています。削除すると値が外れます。この操作は元に戻せません。`))) {
        await respond(false); return;
      }
      let base: SigMixaProject | undefined;
      await this.frames.changeIdentity(edit, project => {
        base = project;
        const next = plan(project);
        if (JSON.stringify(next.definition) !== JSON.stringify(before.definition) ||
          (action === 'delete' && JSON.stringify(next.references) !== JSON.stringify(before.references))) {
          throw new Error(t('The definition or its references changed. Review them and try again.', '定義または参照が変更されました。確認してから再度操作してください。'));
        }
        return next.project;
      });
      // A delete that unlinked Frames cannot be undone here: Frame editors already open keep the Frames without the links.
      if (frames) this.history.reset({ project: this.store.current });
      else this.remember(base!, { rename: replacement === undefined ? undefined : edit });
      const key = replacement === undefined ? '' : target.kind === 'node' ? replacement : JSON.stringify([target.scope, replacement]);
      await respond(true, key);
    } catch (error) {
      await respond(false, '', error instanceof Error ? error.message : String(error));
    }
  }

  /** Records a step this page saved; base: the project it was applied to. Changes made elsewhere in between start over. */
  private remember(base: SigMixaProject, step: Omit<CommonStep, 'project'>, join = false): void {
    const known = sameProject(this.history.current?.project, base);
    if (!known) this.history.reset({ project: base });
    const current = this.history.current;
    this.history.record({ project: this.store.current, ...step }, join && known && !step.rename && !step.tables && !current?.rename && !current?.tables);
  }

  /** ⌘Z / ⇧⌘Z: puts back the project before (after) the step, renaming back in the other editors what the step renamed. */
  private async stepHistory(panel: vscode.WebviewPanel, redo: boolean): Promise<void> {
    const respond = (ok: boolean, undone = false, error = '') =>
      panel.webview.postMessage({ type: 'commonSaved', ok, name: '', error, page: this.page, undone } satisfies CommonSaveResult);
    const from = this.history.current;
    if (!from || !sameProject(from.project, this.store.current)) {
      const lost = redo ? this.history.canRedo : this.history.canUndo;
      this.history.reset({ project: this.store.current });
      await respond(!lost, false, lost ? t('The definitions were changed elsewhere, so this cannot be undone here.', '他の画面で定義が変更されたため、ここでは元に戻せません。') : '');
      return;
    }
    const target = this.history.step(redo);
    if (!target) { await respond(true); return; }
    const step = redo ? target : from;
    const swap = (project: SigMixaProject) => {
      if (!sameProject(project, from.project)) throw new Error(t('The definitions were changed elsewhere, so this cannot be undone here.', '他の画面で定義が変更されたため、ここでは元に戻せません。'));
      return withDefinitions(project, target.project);
    };
    try {
      const rename = step.rename;
      if (rename?.replacement !== undefined) {
        await this.frames.changeIdentity(redo ? rename : { target: { ...rename.target, name: rename.replacement }, replacement: rename.target.name }, swap);
      } else await this.store.update(swap);
      this.frames.canIdsChanged(changedCanIds(from.project, target.project));
      for (const [before, after] of step.tables ?? []) this.frames.tableRenamed(redo ? before : after, redo ? after : before);
      this.history.replaceCurrent({ ...target, project: this.store.current });
      await respond(true, true);
    } catch (error) {
      this.history.reset({ project: this.store.current });
      await respond(false, false, error instanceof Error ? error.message : String(error));
    }
  }

  private async copyIndependent(id: string): Promise<void> {
    const project = this.store.current;
    const source = project.database?.independentSignals?.find(signal => signal.id === id);
    if (!source) return;
    const levels = [{ name: t('Workspace', 'ワークスペース'), frames: project.frames, id: undefined }, ...(project.analysisGroups ?? [])];
    const choices = levels.flatMap(level => level.frames.filter(frame => frame.origin?.type !== 'plugin').map(frame => ({
      label: formatCanId(frame.canId, frame.extended) + '  ' + frame.name, description: level.name, frameId: frame.id, groupId: level.id,
    })));
    const selected = await vscode.window.showQuickPick(choices, { title: t('Copy to Frame', 'フレームへコピー'), matchOnDescription: true });
    if (!selected) return;
    const current = this.store.current.database?.independentSignals?.find(signal => signal.id === id);
    if (JSON.stringify(source) !== JSON.stringify(current)) {
      void vscode.window.showErrorMessage(t('The source Signal changed. Select it again.', 'コピー元が変更されました。シグナルを選び直してください。'));
      return;
    }
    this.frames.copySignal(selected.frameId, selected.groupId, source);
  }

  dispose(): void { this.changes.dispose(); this.common?.dispose(); }
}

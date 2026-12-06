import { applyCommonEdit, applyCommonRows } from './commonDefinitionEdits';
import { defineAttribute } from './defineAttribute';
import { formatCanId } from '../../core/frame/canId';
import type { FrameDefinitionEditor } from './frameDefinitionEditor';
import { networkFields } from '../../core/dbc/commonMetadata';
import { applyDefinitionIdentity, type DefinitionIdentityEdit } from '../../core/dbc/definitionIdentity';
import * as vscode from 'vscode';
import type { DbcAttributeObjectType, DbcAttributes, DbcNodeAttributes } from '../../core/dbc/database';
import type { ManualSignalDefinition } from '../../core/manual/manualDefinition';
import type { ProjectStore } from '../storage/projectStore';
import { t } from '../i18n';
import { frameDefinitionHtml } from './frameDefinitionHtml';
import type { AttributeDefined, LabelMessage, LabelPage, CommonSaveResult, CommonListState, ValueTableUse } from './labelProtocol';

/** How many objects have each attribute set, by JSON [objectType, name]: shown beside definitions whose values are set elsewhere. */
function attributeCounts(project: ProjectStore['current']): Record<string, number> {
  const counts: Record<string, number> = {};
  const add = (type: DbcAttributeObjectType, attributes: DbcAttributes | undefined) => {
    for (const name of Object.keys(attributes ?? {})) { const key = JSON.stringify([type, name]); counts[key] = (counts[key] ?? 0) + 1; }
  };
  const relations = (type: DbcAttributeObjectType, values: DbcNodeAttributes | undefined) => { for (const item of Object.values(values ?? {})) add(type, item); };
  const db = project.database;
  add('', db?.attributes);
  for (const node of db?.nodes ?? []) add('BU_', node.attributes);
  for (const variable of db?.environmentVariables ?? []) { add('EV_', variable.attributes); relations('BU_EV_REL_', variable.nodeAttributes); }
  const signals = (items: readonly ManualSignalDefinition[]) => { for (const signal of items) { add('SG_', signal.attributes); relations('BU_SG_REL_', signal.nodeAttributes); } };
  signals(db?.independentSignals ?? []);
  for (const frame of [...project.frames, ...(project.analysisGroups ?? []).flatMap(group => group.frames)]) {
    add('BO_', frame.attributes); relations('BU_BO_REL_', frame.nodeAttributes); signals(frame.signals);
  }
  return counts;
}

export class CommonDefinitionsEditor implements vscode.Disposable {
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
    const frames = this.store.current.frames.map(frame => {
      const senders = new Set(frame.extraTransmitters);
      if (frame.transmitter) senders.add(frame.transmitter);
      return { id: frame.id, name: frame.name, canId: formatCanId(frame.canId, frame.extended), senders: [...senders],
        signals: frame.signals.filter(signal => signal.receivers?.length).map(signal => ({ id: signal.id, name: signal.name, receivers: signal.receivers! })) };
    });
    const tableUses: ValueTableUse[] = [];
    for (const level of [{id:undefined,name:'',frames:this.store.current.frames}, ...(this.store.current.analysisGroups ?? [])]) {
      for (const frame of level.frames) for (const signal of frame.signals) {
        if (signal.labelSource) tableUses.push({table:signal.labelSource.table,frameId:frame.id,groupId:level.id,signalId:signal.id,
          label:(level.name ? level.name + ' › ' : '') + formatCanId(frame.canId,frame.extended) + ' ' + frame.name + ' › ' + signal.name});
      }
    }
    for (const signal of db?.independentSignals ?? []) {
      if (signal.labelSource) tableUses.push({table:signal.labelSource.table,signalId:signal.id,label:signal.name});
    }
    return { type: 'common', tableUses, attributeCounts: attributeCounts(this.store.current), frames, workspaceName: this.store.placeCrumbs('')[0]?.label, environmentVariables: db?.environmentVariables ?? [], independentSignals: db?.independentSignals ?? [], tables: db?.valueTables ?? [], nodes: db?.nodes ?? [], network: networkFields(db), attributeDefinitions: db?.attributeDefinitions ?? [] };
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
        this.ready = true;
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
      if (message.type === 'defineAttribute') {
        let error: string | undefined;
        try { await defineAttribute(this.store, message); }
        catch (reason) { error = reason instanceof Error ? reason.message : String(reason); }
        await panel.webview.postMessage({ type: 'attributeDefined', objectType: message.objectType, name: error ? undefined : message.name, error, page: this.page } satisfies AttributeDefined);
        return;
      }
      let name = '';
      switch (message.type) {
        case 'saveEnvironment': case 'saveNode': name = message.value.name; break;
        case 'saveIndependent': name = message.value.id; break;
        case 'saveCommonRows': name = message.selected; break;
        case 'saveNetwork': name = ''; break;
        case 'saveTable': name = message.name; break;
        case 'saveDefinition': name = JSON.stringify([message.value.objectType, message.value.name]); break;
      }
      try {
        if (message.type === 'saveCommonRows') {
          for (const edit of message.edits) {
            if (edit.type !== 'deleteTable') continue;
            applyCommonRows(this.store.current,[edit]); // Validate before asking, then check again inside the update.
            const action = t('Delete','削除');
            const count = Object.keys(edit.before).length;
            const confirmed = await vscode.window.showWarningMessage(t('Delete value table ' + edit.name + '?','値テーブル「' + edit.name + '」を削除しますか？'),
              {modal:true, detail:t(count + ' value labels will also be deleted.', '値ラベル ' + count + ' 件も一緒に削除されます。')},action);
            if (confirmed !== action) {
              await panel.webview.postMessage({type:'commonSaved',ok:false,name,error:'',page:this.page} satisfies CommonSaveResult);
              return;
            }
          }
        }
        await this.store.update(project => {
          if (message.type !== 'saveCommonRows') return applyCommonEdit(project, message);
          return applyCommonRows(project,message.edits);
        });
        if (message.type === 'saveCommonRows') for (const edit of message.edits) {
          if (edit.type === 'saveTable' && edit.originalName && edit.originalName !== edit.name)
            this.frames.tableRenamed(edit.originalName,edit.name);
        }
        await panel.webview.postMessage({ type: 'commonSaved', ok: true, name, page: this.page } satisfies CommonSaveResult);
      } catch (error) {
        if (message.type !== 'saveCommonRows' && message.type !== 'saveNetwork') void vscode.window.showErrorMessage(String(error));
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
      if (action === 'delete') {
        const { links, assignments } = before.references;
        const remove = t('Delete', '削除');
        const answer = await vscode.window.showWarningMessage(t(`Delete “${target.name}”?`, `「${target.name}」を削除しますか？`),
          { modal: true, detail: t(`This removes ${links} node references and ${assignments} attribute assignments.`,
            `ノード参照 ${links} 件と属性の割当 ${assignments} 件が解除されます。`) }, remove);
        if (answer !== remove) { await respond(false); return; }
      }
      await this.frames.changeIdentity(edit, project => {
        const next = plan(project);
        if (JSON.stringify(next.definition) !== JSON.stringify(before.definition) ||
          (action === 'delete' && JSON.stringify(next.references) !== JSON.stringify(before.references))) {
          throw new Error(t('The definition or its references changed. Review them and try again.', '定義または参照が変更されました。確認してから再度操作してください。'));
        }
        return next.project;
      });
      const key = replacement === undefined ? '' : target.kind === 'node' ? replacement : JSON.stringify([target.scope, replacement]);
      await respond(true, key);
    } catch (error) {
      await respond(false, '', error instanceof Error ? error.message : String(error));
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

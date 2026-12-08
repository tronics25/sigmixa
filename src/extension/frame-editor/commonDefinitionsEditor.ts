import { applyCommonEdit, applyCommonRows } from './commonDefinitionEdits';
import { defineAttribute, saveAttributeDefinition } from './defineAttribute';
import { formatCanId } from '../../core/frame/canId';
import type { FrameDefinitionEditor } from './frameDefinitionEditor';
import { networkFields } from '../../core/dbc/commonMetadata';
import { applyDefinitionIdentity, type DefinitionIdentityEdit } from '../../core/dbc/definitionIdentity';
import { EditHistory } from '../../core/manual/editHistory';
import { answerClipboard } from './definitionClipboard';
import type { SigMixaProject } from '../../core/project/schema';
import * as vscode from 'vscode';
import type { ProjectStore } from '../storage/projectStore';
import { t } from '../i18n';
import { frameDefinitionHtml } from './frameDefinitionHtml';
import type { AttributeDefined, LabelMessage, LabelPage, CommonSaveResult, CommonListState, ValueTableUse } from './labelProtocol';

/**
 * A saved step of Common Definitions: the project it left, and how it renamed what other editors refer to, so an undo
 * renames it back in them too.
 */
interface CommonStep { readonly project: SigMixaProject; readonly rename?: DefinitionIdentityEdit; readonly tables?: readonly (readonly [string, string])[] }

/** What an undo of this page puts back: the DBC database and the Frames (a rename reaches into them), not logs or views. */
function definitions(project: SigMixaProject) {
  return { database: project.database, frames: project.frames, groups: project.analysisGroups?.map(group => ({ id: group.id, frames: group.frames })) };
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
  return { ...project, database: target.database, frames: target.frames,
    analysisGroups: project.analysisGroups?.map(group => ({ ...group, frames: target.analysisGroups?.find(item => item.id === group.id)?.frames ?? group.frames })) };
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
    for (const level of [{id:undefined,name:'',frames:this.store.current.frames}, ...(this.store.current.analysisGroups ?? [])]) {
      for (const frame of level.frames) for (const signal of frame.signals) {
        if (signal.labelSource) tableUses.push({table:signal.labelSource.table,frameId:frame.id,groupId:level.id,signalId:signal.id,
          label:(level.name ? level.name + ' › ' : '') + formatCanId(frame.canId,frame.extended) + ' ' + frame.name + ' › ' + signal.name});
      }
    }
    for (const signal of db?.independentSignals ?? []) {
      if (signal.labelSource) tableUses.push({table:signal.labelSource.table,signalId:signal.id,label:signal.name});
    }
    return { type: 'common', tableUses, workspaceName: this.store.placeCrumbs('')[0]?.label, environmentVariables: db?.environmentVariables ?? [], independentSignals: db?.independentSignals ?? [], tables: db?.valueTables ?? [], nodes: db?.nodes ?? [], network: networkFields(db), attributeDefinitions: db?.attributeDefinitions ?? [] };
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
        let base: SigMixaProject | undefined;
        await this.store.update(project => {
          base = project;
          if (message.type !== 'saveCommonRows') return applyCommonEdit(project, message);
          return applyCommonRows(project,message.edits);
        });
        const tables = message.type === 'saveCommonRows' ? message.edits.flatMap(edit =>
          edit.type === 'saveTable' && edit.originalName && edit.originalName !== edit.name ? [[edit.originalName, edit.name] as const] : []) : [];
        this.remember(base!, { tables: tables.length ? tables : undefined }, message.type === 'saveCommonRows' && !!message.join);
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
          { modal: true, detail: links + assignments ? t(`This removes ${links} node references and ${assignments} attribute assignments. This cannot be undone.`,
            `ノード参照 ${links} 件と属性の割当 ${assignments} 件が解除されます。この操作は元に戻せません。`) : undefined }, remove);
        if (answer !== remove) { await respond(false); return; }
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
      // A delete that unlinked references cannot be undone here: Frame editors already open keep the Frames without them.
      if (action === 'delete' && before.references.links + before.references.assignments > 0) this.history.reset({ project: this.store.current });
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

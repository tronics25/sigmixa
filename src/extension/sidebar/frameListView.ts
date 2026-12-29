import * as vscode from 'vscode';
import { frameIdText, frameTags, parseTag, usedTags, withTags } from '../../core/frame/frameTags';
import { nodesBySourceAddress } from '../../core/frame/j1939';
import { moveFramesToNetwork, networkMoves } from '../../core/project/networkEdits';
import { networkOf, projectNetworks } from '../../core/project/networks';
import type { SigMixaProject } from '../../core/project/schema';
import { frameDefinitionHtml } from '../frame-editor/frameDefinitionHtml';
import { errorText, t } from '../i18n';
import type { ProjectStore } from '../storage/projectStore';
import type { FrameListRow, FrameListToExtension, FrameListToWebview, NetworkChoice } from './frameListProtocol';

/** The FRAME DEFINITIONS view: a page of its own, as VS Code's trees cannot show coloured tags. What its rows do is run as commands. */
export class FrameListView implements vscode.WebviewViewProvider {
  static readonly viewId = 'sigmixa.frames';
  private view: vscode.WebviewView | undefined;
  private ready = false;
  private selected: readonly string[] = [];
  /** What the page shows, as sent, so that a save that changes nothing here is not sent again. */
  private sent = '';
  private handled = 0;
  private revealId: string | undefined;

  constructor(private readonly extensionUri: vscode.Uri, private readonly store: ProjectStore) {}

  /** The selected Frames that are still defined. */
  get selection(): readonly string[] { const ids = new Set(this.store.current.frames.map((frame) => frame.id)); return this.selected.filter((id) => ids.has(id)); }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view; this.ready = false;
    view.webview.options = { enableScripts: true };
    view.webview.onDidReceiveMessage((message: FrameListToExtension) => this.receive(message));
    view.onDidDispose(() => { if (this.view === view) { this.view = undefined; this.ready = false; } });
    view.webview.html = frameDefinitionHtml(view.webview, this.extensionUri, 'SigMixa', vscode.env.language, 'frameList');
  }

  /** Sends the Frames when what the list shows of them changed (or always, with `force`). */
  refresh(force = false): void {
    if (!this.view || !this.ready) return;
    const project = this.store.current; const nodes = nodesBySourceAddress(project.database?.nodes);
    const networks = projectNetworks(project);
    const rows = project.frames.map((frame): FrameListRow => ({ id: frame.id, idText: frameIdText(frame), name: frame.name, ...frameTags(frame, (address) => nodes.get(address)), ...(frame.origin?.type === 'plugin' ? { plugin: true } : networks.length > 1 ? { network: networkOf(networks, frame).name } : {}) }));
    const knownTags = usedTags([...project.frames, ...(project.analysisGroups ?? []).flatMap((group) => group.frames)]);
    const next = JSON.stringify([rows, knownTags]);
    if (next === this.sent && !force) return;
    this.sent = next; this.post({ type: 'frames', rows, knownTags, handled: this.handled });
  }

  /** Shows a Frame just registered; when the view is closed, as soon as it opens. */
  reveal(id: string): void {
    if (!this.view || !this.ready) { this.revealId = id; return; }
    this.refresh(); this.post({ type: 'reveal', id });
  }

  private post(message: FrameListToWebview): void { void this.view?.webview.postMessage(message); }

  private receive(message: FrameListToExtension): void {
    const run = (command: string, ...args: unknown[]) => void vscode.commands.executeCommand(command, ...args);
    // Also when the page is shown again (the view was closed or hidden): it starts over.
    if (message.type === 'ready') { this.ready = true; this.refresh(true); if (this.revealId !== undefined) { this.post({ type: 'reveal', id: this.revealId }); this.revealId = undefined; } }
    else if (message.type === 'select') this.selected = message.ids;
    // Focus stays in the list (as in the Explorer), so the arrow keys, Delete and F2 go on from the clicked row.
    else if (message.type === 'open') { if (message.id === undefined) run('sigmixa.openCommonDefinitions'); else run('sigmixa.openFrame', message.id, { preserveFocus: true }); }
    else if (message.type === 'rename') run('sigmixa.renameFrame', { id: message.id });
    else if (message.type === 'delete') run('sigmixa.deleteFrame', { id: message.ids[0] }, message.ids.map((id) => ({ id })));
    else if (message.type === 'export') { if (message.id === undefined) run('sigmixa.exportDbc'); else run('sigmixa.exportDbc', { id: message.id }); }
    else if (message.type === 'networkChoices') this.post({ type: 'networks', request: message.request, choices: this.networkChoices(this.store.current, message.ids) });
    else if (message.type === 'network') void this.moveTo(message.ids, message.networkId);
    else if (message.type === 'tag') void this.setTag(message.request, message.ids, message.tag, message.on);
  }

  /** The networks for the menu of these Frames; none while there is only one, or for a Plugin's Frames. */
  private networkChoices(project: SigMixaProject, ids: readonly string[]): NetworkChoice[] {
    const networks = projectNetworks(project); const targets = new Set(ids);
    const frames = project.frames.filter((frame) => targets.has(frame.id) && frame.origin?.type !== 'plugin');
    if (networks.length < 2 || !frames.length) return [];
    return networkMoves(project, targets).map(({ id, misfits, conflicts, overridden }) => ({ id, name: networks.find((network) => network.id === id)!.name,
      having: frames.filter((frame) => networkOf(networks, frame).id === id).length, total: frames.length, ...misfits, conflicts, overridden }));
  }
  /** All of the Frames, or none when the definitions changed since the menu was opened so that one no longer can. */
  private async moveTo(ids: readonly string[], networkId: string): Promise<void> {
    try {
      await this.store.update((project) => {
        const choice = this.networkChoices(project, ids).find((item) => item.id === networkId);
        if (!choice || choice.pgn || choice.fd || choice.conflicts || choice.overridden) throw new Error(t('Definitions changed. Review them and try again.', '定義が変更されました。内容を確認してやり直してください。'));
        return moveFramesToNetwork(project, new Set(ids), networkId);
      });
    } catch (error) { void vscode.window.showErrorMessage(t(`The network could not be changed: ${errorText(error)}`, `ネットワークを変更できませんでした: ${errorText(error)}`)); }
  }

  private async setTag(request: number, ids: readonly string[], text: string, on: boolean): Promise<void> {
    const tag = parseTag(text); const targets = new Set(ids); const view = this.view;
    try {
      if (tag) await this.store.update((project) => ({ ...project, frames: project.frames.map((frame) => !targets.has(frame.id) || (frame.tags ?? []).includes(tag) === on ? frame
        : withTags(frame, on ? [...(frame.tags ?? []), tag] : (frame.tags ?? []).filter((item) => item !== tag))) }));
    } catch (error) { void vscode.window.showErrorMessage(t(`The tag could not be saved: ${errorText(error)}`, `タグを保存できませんでした: ${errorText(error)}`)); }
    // Always answered: the page shows its own change until then, and what was saved from then on.
    if (this.view === view) { this.handled = Math.max(this.handled, request); this.refresh(true); }
  }
}

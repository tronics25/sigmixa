import { TABLE_BASE_STYLES, FRAME_TABLE_LABELS } from '../../webview/shared/dataTableStyle';
import { COMPONENT_STYLES, DESIGN_TOKENS } from '../../webview/shared/designTokens';
import { CHOICE_GROUP_STYLES } from '../../webview/shared/choiceGroup';
import { BREADCRUMB_STYLES } from '../../webview/shared/breadcrumb';
import { overlayScrollbarScript } from '../../webview/shared/overlayScrollbars';
import { randomBytes, randomUUID } from 'crypto';
import * as vscode from 'vscode';
import { t, errorText } from '../i18n';
import { frameIdText, frameTags } from '../../core/frame/frameTags';
import { withFreeId } from '../../core/frame/frameIdentity';
import { nodesBySourceAddress, sourceAddressText } from '../../core/frame/j1939';
import { mapSignalIds, type ManualFrameDefinition } from '../../core/manual/manualDefinition';
import { frameKindIconHtml } from '../../webview/shared/frameKindIcon';
import { frameTagsHtml, FRAME_TAG_STYLES } from '../../webview/shared/frameTagChips';
import { overriddenFrames, promoteGroupFrames, resolveGroupProject, updateGroup, type OverriddenFrame } from '../../core/project/analysisGroups';
import { newFrameConflicts } from '../../core/project/networkConflicts';
import { channelsText, parseChannels, projectNetworks, withGroupChannels } from '../../core/project/networks';
import type { SigMixaProject } from '../../core/project/schema';
import { conflictText } from './networkText';
import type { ProjectStore } from '../storage/projectStore';
import type { FrameDefinitionEditor } from './frameDefinitionEditor';

const WIDTHS_KEY = 'group-definition-columns';
/** The workspace's page has fewer columns, so it keeps its own widths. */
const widthsKey = (id: string) => id ? WIDTHS_KEY : 'workspace-definition-columns';
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]!));

/** "EEC1", or "EEC1 (SA 00)" where only these source addresses are taken over. */
const overriddenText = (items: readonly OverriddenFrame[]) => items.map(({ frame, sources }) => sources ? `${frame.name} (SA ${sources.map(sourceAddressText).join(', ')})` : frame.name).join(', ');

export class GroupDefinitionsEditor implements vscode.Disposable {
  private readonly panels = new Map<string, vscode.WebviewPanel>();
  /** What each panel was last rendered from; unrelated project saves (view settings, clips) keep the page as it is. */
  private readonly renderedKeys = new Map<string, string>();
  /** The page whose channels are being saved: it shows them already, and keeps the field being typed in. */
  private savingChannels: string | undefined;
  private readonly subscription: vscode.Disposable;
  constructor(private readonly store: ProjectStore, private readonly editor: FrameDefinitionEditor) {
    this.subscription = store.onDidChange(() => { for (const [id, panel] of this.panels) if (this.renderKey(id) !== this.renderedKeys.get(id)) { if (id === this.savingChannels) this.renderedKeys.set(id, this.renderKey(id)); else this.render(id, panel); } });
  }
  dispose(): void { this.subscription.dispose(); for (const panel of this.panels.values()) panel.dispose(); }
  /** Opens the Frame definitions page of a group, or of the workspace when `id` is ''. */
  open(id: string): void {
    const group = this.store.current.analysisGroups?.find((item) => item.id === id);
    if (id && !group) return;
    const existing = this.panels.get(id); if (existing) { existing.reveal(); return; }
    const panel = vscode.window.createWebviewPanel('sigmixa.groupDefinitions', this.title(id), vscode.ViewColumn.One, { enableScripts: true, retainContextWhenHidden: true, enableFindWidget: true });
    this.panels.set(id, panel); panel.onDidDispose(() => { this.panels.delete(id); this.renderedKeys.delete(id); });
    panel.webview.onDidReceiveMessage(async (message) => {
      try {
        if (message.type === 'add') await this.editor.create(id ? { groupId: id } : {});
        else if (message.type === 'edit' && typeof message.id === 'string') this.editor.open(message.id, undefined, id || undefined);
        else if (message.type === 'navigate' && typeof message.level === 'string') this.open(message.level);
        else if (message.type === 'saveWidths' && message.widths && typeof message.widths === 'object') await this.store.update((project) => ({ ...project, viewStates: { ...project.viewStates, [widthsKey(id)]: message.widths } }));
        else if (message.type === 'channels' && message.values && typeof message.values === 'object') await this.saveChannels(id, panel, message.values);
        else if (message.type === 'delete' && Array.isArray(message.ids)) await this.deleteFrames(id, message.ids);
        else if (message.type === 'duplicate' && typeof message.id === 'string') await this.duplicateFrame(id, message.id);
        else if (message.type === 'promote' && Array.isArray(message.ids)) {
          if (message.revision !== this.store.frameRevision) throw new Error(t('Definitions changed. Review them and try again.', '定義が変更されました。内容を確認してやり直してください。'));
          await this.promote(id, message.ids.filter((value: unknown): value is string => typeof value === 'string'));
        }
      } catch (error) { void vscode.window.showErrorMessage(errorText(error)); }
    });
    this.render(id, panel);
  }
  /** The channels typed for all the networks at once, so two can be swapped: saved when no two Frames would meet by them. */
  private async saveChannels(id: string, panel: vscode.WebviewPanel, values: Readonly<Record<string, unknown>>): Promise<void> {
    const lists = Object.entries(values).map(([network, text]) => [network, typeof text === 'string' ? parseChannels(text) : undefined] as const);
    let error = lists.some(([, list]) => !list) ? t('Enter channel numbers separated by commas, such as 1, 3.', 'CH は「1, 3」のようにカンマ区切りの番号で入力してください。') : '';
    if (!error) {
      this.savingChannels = id;
      try {
        await this.store.update((project) => {
          const known = new Set(projectNetworks(project).map((network) => network.id));
          const next = updateGroup(project, id, (group) => withGroupChannels(group, Object.fromEntries(lists.map(([network, list]) => [network, list ?? []])), known));
          this.refuseConflicts(project, next); return next;
        });
      } catch (reason) { error = errorText(reason); } finally { this.savingChannels = undefined; }
    }
    await panel.webview.postMessage({ type: 'channels', error, revision: this.store.frameRevision });
  }
  private refuseConflicts(project: SigMixaProject, next: SigMixaProject): void {
    const [conflict] = newFrameConflicts(project, next); if (conflict) throw new Error(conflictText(conflict, (level) => this.store.placeLabel(level) ?? level));
  }
  /** Where the networks are on other channels in this group's logs; an empty field follows the level above, shown in it. */
  private channelFields(id: string, parentId: string | undefined): string {
    const above = projectNetworks(resolveGroupProject(this.store.current, parentId)); const own = this.store.current.analysisGroups?.find((item) => item.id === id)?.networkChannels ?? {};
    if (!id || above.length < 2) return '';
    return `<div class="network-channels" role="group" aria-labelledby="network-channels-title"><span id="network-channels-title">${t('Network channels', 'ネットワークの CH')}</span>${above.map((network) =>
      `<label><span>${escapeHtml(network.name)}</span><input type="text" data-network="${escapeHtml(network.id)}" value="${escapeHtml(channelsText(own[network.id]))}" placeholder="${escapeHtml(channelsText(network.channels) || t('All', 'すべて'))}" spellcheck="false"></label>`).join('')}</div><p id="network-problem" role="alert" hidden></p>`;
  }
  private async promote(groupId: string, ids: readonly string[]): Promise<void> {
    const original = this.store.current;
    const group = original.analysisGroups?.find((item) => item.id === groupId); if (!group) return;
    const selected = group.frames.filter((frame) => ids.includes(frame.id)); if (!selected.length) return;
    const accepted = selected;
    await this.store.update((project) => {
      if (JSON.stringify(project.frames) !== JSON.stringify(original.frames) || JSON.stringify(project.analysisGroups) !== JSON.stringify(original.analysisGroups)) throw new Error(t('Definitions changed. Review them again before moving.', '定義が変更されました。内容を再確認してから移動してください。'));
      const next = promoteGroupFrames(project, groupId, accepted.map((frame) => frame.id));
      this.refuseConflicts(project, next); return next;
    });
    for (const frame of accepted) this.editor.close(frame.id, groupId);
  }
  /** Without its own Frame, the group uses the one above again. */
  private async deleteFrames(groupId: string, ids: readonly unknown[]): Promise<void> {
    const targets = this.store.current.analysisGroups?.find((item) => item.id === groupId)?.frames.filter((frame) => ids.includes(frame.id)) ?? []; if (!targets.length) return;
    const remove = t('Delete', '削除');
    const message = targets.length === 1 ? t(`Delete CAN frame “${targets[0].name}”?`, `CANフレーム「${targets[0].name}」を削除しますか？`) : t(`Delete ${targets.length} CAN frames?`, `${targets.length}件のCANフレームを削除しますか？`);
    if (await vscode.window.showWarningMessage(message, { modal: true }, remove) !== remove) return;
    const removed = new Set(targets.map((frame) => frame.id));
    await this.store.update((project) => updateGroup(project, groupId, (group) => ({ ...group, frames: group.frames.filter((frame) => !removed.has(frame.id)) })));
    for (const frameId of removed) this.editor.close(frameId, groupId);
  }
  /** A copy with Signals of its own and the next free ID, opened with that ID selected: how an override gets another ID. */
  private async duplicateFrame(groupId: string, frameId: string): Promise<void> {
    let copy: ManualFrameDefinition | undefined;
    await this.store.update((project) => {
      const group = project.analysisGroups?.find((item) => item.id === groupId); const original = group?.frames.find((frame) => frame.id === frameId); if (!group || !original) return project;
      const names = new Set(group.frames.map((frame) => frame.name)); let n = 2; while (names.has(`${original.name}_${n}`)) n++;
      const ids = new Map<string, string>(); const own = (id: string) => { let next = ids.get(id); if (!next) ids.set(id, next = randomUUID()); return next; };
      const free = withFreeId(original, [...group.frames, ...resolveGroupProject(project, groupId).frames]); if (!free) throw new Error(t('There is no free ID.', '空いている ID がありません。'));
      copy = { ...mapSignalIds(structuredClone(free), own), id: `frame-${randomUUID()}`, name: `${original.name}_${n}`, origin: { type: 'manual' } }; const added = copy;
      const next = updateGroup(project, groupId, (item) => ({ ...item, frames: item.frames.flatMap((frame) => frame.id === frameId ? [frame, added] : [frame]) }));
      this.refuseConflicts(project, next); return next;
    });
    if (copy) this.editor.open(copy.id, undefined, groupId, false, true);
  }
  private renderKey(id: string): string {
    return JSON.stringify([this.store.frameRevision, [...nodesBySourceAddress(this.store.current.database?.nodes)], this.store.current.analysisGroups?.find((item) => item.id === id)?.name]);
  }
  private title(id: string): string {
    const name = id ? this.store.current.analysisGroups?.find((item) => item.id === id)?.name : vscode.workspace.workspaceFolders?.[0]?.name;
    return `${name ?? ''} — ${t('Frame Definitions', 'フレーム定義')}`;
  }
  /** The breadcrumb: the workspace and the groups above link to their own pages; this group (or the workspace) is where you are. */
  private nav(id: string): string {
    const crumbs = this.store.placeCrumbs(id);
    const steps = crumbs.map((crumb, index) => index < crumbs.length - 1 && crumb.level !== undefined ? `<button type="button" class="crumb-link" data-level="${escapeHtml(crumb.level)}">${escapeHtml(crumb.label)}</button>` : escapeHtml(crumb.label));
    return `<nav><h1 class="definition-page-title">${[...steps, t('Frame Definitions', 'フレーム定義')].join(' › ')}</h1></nav>`;
  }
  private render(id: string, panel: vscode.WebviewPanel): void {
    this.renderedKeys.set(id, this.renderKey(id));
    const found = this.store.current.analysisGroups?.find((item) => item.id === id);
    if (id && !found) { panel.dispose(); return; }
    // The workspace's page lists the workspace's own definitions: nothing above it to promote to or override.
    const workspace = !found; const group = found ?? { id: '', name: '', frames: this.store.current.frames, parentId: undefined as string | undefined };
    const token = randomBytes(18).toString('hex');
    // Promotion goes one level up: into the parent level, or into the common definitions for a top-level group.
    const parent = group.parentId ? this.store.current.analysisGroups?.find((item) => item.id === group.parentId) : undefined;
    const up = parent ? { en: `“${parent.name}”`, enUpper: parent.name.toUpperCase(), ja: `「${parent.name}」` } : { en: 'the workspace', enUpper: 'THE WORKSPACE', ja: 'ワークスペース' };
    const targetFrames = parent ? parent.frames : this.store.current.frames;
    const above = resolveGroupProject(this.store.current, group.parentId).frames; const overridden = overriddenFrames(this.store.current, group.parentId);
    const nodes = nodesBySourceAddress(this.store.current.database?.nodes);
    const rows = group.frames.map((frame) => {
      const tags = frameTags(frame, (address) => nodes.get(address));
      // `common`: the definition promotion would replace (in the level above); `shadowed`: the one this group overrides now.
      const shadowed = workspace ? [] : overridden(frame); const common = shadowed.find((item) => item.same && targetFrames.includes(item.frame))?.frame;
      return `<tr>${workspace ? '' : `<td class="table-select"><input type="checkbox" class="frame-check" value="${escapeHtml(frame.id)}" data-label="${escapeHtml(frameIdText(frame) + ' ' + frame.name)}" data-common="${escapeHtml(common?.name ?? '')}" data-conflict="${!!common}" aria-label="${escapeHtml(t(`Select ${frame.name}`, `${frame.name}を選択`))}"></td>`}<td class="table-id">${frameKindIconHtml(tags.kind, t)}<button class="link" data-edit="${escapeHtml(frame.id)}">${escapeHtml(frameIdText(frame))}</button></td><td class="table-name"><button class="link" data-edit="${escapeHtml(frame.id)}">${escapeHtml(frame.name)}</button><div class="tags-below">${frameTagsHtml(tags, escapeHtml)}</div></td><td class="table-tags">${frameTagsHtml(tags, escapeHtml)}</td><td class="table-number">${frame.frameLength} bytes</td><td class="table-number">${frame.signals.length + (frame.derivedSignals?.length ?? 0)}</td>${workspace ? '' : `<td class="rel ${shadowed.length ? 'override' : 'muted'}">${shadowed.length ? escapeHtml(t(`Overrides ${overriddenText(shadowed)}`, `${overriddenText(shadowed)} を上書き`)) : t('This group only', 'このグループのみ')}</td>`}</tr>`;
    }).join('');
    panel.title = this.title(id);
    panel.webview.html = `<!doctype html><html lang="${t('en', 'ja')}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${token}'"><style>${DESIGN_TOKENS}
body{font:var(--sm-font-body) var(--vscode-font-family);color:var(--vscode-foreground);background:var(--vscode-editor-background);margin:0;padding:var(--sm-space-2xl)}.group{color:var(--vscode-charts-purple)}.muted,p{color:var(--vscode-descriptionForeground)}.toolbar{display:flex;align-items:center;gap:var(--sm-space-md);margin:var(--sm-space-2xl) 0 var(--sm-space-lg)}.count{margin-right:auto}button:hover:not(:disabled){background:var(--vscode-button-secondaryHoverBackground)}table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:var(--sm-space-lg);border-bottom:1px solid var(--vscode-panel-border)}th{font-size:var(--sm-font-caption);color:var(--vscode-descriptionForeground)}.link{padding:0;background:transparent;color:inherit}.override{color:var(--vscode-charts-orange)}dialog{color:var(--vscode-foreground);background:var(--vscode-editor-background);border:1px solid var(--vscode-panel-border);border-radius:var(--sm-radius-card);width:min(760px,92vw);padding:0;box-shadow:0 8px 24px #0008}dialog::backdrop{background:#0008}.dhead{padding:var(--sm-space-lg) var(--sm-space-xl) var(--sm-space-md);border-bottom:1px solid var(--vscode-panel-border)}.dhead h2{margin:0;font-size:var(--sm-font-section);font-weight:var(--sm-weight-semibold)}.dhead p{margin:var(--sm-space-xs) 0 0;font-size:var(--sm-font-small);line-height:1.6}.dbody{padding:var(--sm-space-lg) var(--sm-space-xl) var(--sm-space-xs)}.listbox{border:1px solid var(--vscode-panel-border);border-radius:var(--sm-radius-card);overflow:hidden}.lhead{display:flex;align-items:center;gap:var(--sm-space-md);padding:var(--sm-space-sm) var(--sm-space-md);background:var(--vscode-sideBar-background,var(--vscode-editor-background));border-bottom:1px solid var(--vscode-panel-border);font-size:var(--sm-font-caption);color:var(--vscode-descriptionForeground)}.lhead .spacer,.dfoot .spacer{flex:1}.lhead .choice-group{font-size:var(--sm-font-small)}.lhead .choice-group>button{padding:var(--sm-space-2xs) var(--sm-space-md)}.lbody{max-height:320px;overflow-y:auto}.li{display:grid;grid-template-columns:72px minmax(0,1fr) 56px 190px;align-items:center;gap:var(--sm-space-md);min-height:34px;padding:var(--sm-space-2xs) var(--sm-space-md);border-bottom:1px solid color-mix(in srgb,var(--vscode-panel-border) 60%,transparent);font-size:var(--sm-font-small)}.li:last-child{border-bottom:0}.li:hover{background:var(--vscode-list-hoverBackground)}.li .id{font-family:var(--vscode-editor-font-family)}.li .nm{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.li .nm small{color:var(--vscode-descriptionForeground);font-size:var(--sm-font-small)}.status{font-size:var(--sm-font-small);white-space:nowrap}.status.dup{color:var(--vscode-charts-orange)}.status.new{color:var(--vscode-charts-green)}.li .choice-group{font-size:var(--sm-font-small);justify-self:start}.li .choice-group>button{padding:var(--sm-space-2xs) var(--sm-space-md)}.warn{margin-top:var(--sm-space-lg);padding:var(--sm-space-sm) var(--sm-space-md);border-radius:var(--sm-radius-md);font-size:var(--sm-font-small);line-height:1.6;color:var(--vscode-charts-red);background:color-mix(in srgb,var(--vscode-charts-red) 10%,transparent);border:1px solid color-mix(in srgb,var(--vscode-charts-red) 35%,transparent)}.warn[hidden]{display:none}.dfoot{display:flex;align-items:center;gap:var(--sm-space-md);padding:var(--sm-space-md) var(--sm-space-xl);margin-top:var(--sm-space-lg);border-top:1px solid var(--vscode-panel-border)}.dfoot .note{font-size:var(--sm-font-caption);color:var(--vscode-descriptionForeground)}#confirm{color:var(--vscode-charts-yellow);background:color-mix(in srgb,var(--vscode-charts-yellow) 12%,transparent);border:1px solid color-mix(in srgb,var(--vscode-charts-yellow) 45%,transparent)}#confirm:hover:not(:disabled){background:color-mix(in srgb,var(--vscode-charts-yellow) 22%,transparent)}.network-channels{display:flex;flex-wrap:wrap;align-items:center;gap:var(--sm-space-md) var(--sm-space-xl);margin-top:var(--sm-space-2xl)}.network-channels>span{color:var(--vscode-descriptionForeground)}.network-channels>label{display:inline-flex;align-items:center;gap:var(--sm-space-sm)}.network-channels input{width:80px}#network-problem{margin:var(--sm-space-sm) 0 0;color:var(--vscode-errorForeground)}.empty{padding:var(--sm-space-4xl);text-align:center;border:1px dashed var(--vscode-panel-border);border-radius:var(--sm-radius-card)}
${TABLE_BASE_STYLES}.data-table{table-layout:fixed}.data-table th{position:relative;overflow:hidden;text-overflow:ellipsis}.data-table td{overflow:hidden;text-overflow:ellipsis}.data-table th .resize{position:absolute;top:0;bottom:0;cursor:col-resize}.data-table th .resize:focus-visible::after{opacity:1;width:2px;background:var(--vscode-focusBorder)}${FRAME_TAG_STYLES}.data-table .table-id{white-space:nowrap}.table-id>.frame-kind-icon{margin-right:var(--sm-space-sm);vertical-align:middle}.table-id>.link{vertical-align:middle}.data-table .table-tags{text-align:right}.table-tags>.frame-tags{justify-content:flex-end}.data-table:not(.is-wide) .table-tags,.data-table.is-wide .tags-below{display:none}.tags-below:not(:empty){width:0;min-width:100%;padding-top:var(--sm-space-xs)}${CHOICE_GROUP_STYLES}${COMPONENT_STYLES}${BREADCRUMB_STYLES}[hidden]{display:none!important}</style></head><body class="${workspace ? 'workspace' : ''}">${this.nav(id)}${workspace ? '' : `<p>${t('Overrides the Frame definitions above it (those of the workspace and of any group above) that have the same CAN ID, or the same PGN from the same SA.', '同じ CAN ID、または同じ PGN で同じ SA があれば、上位（ワークスペースと上位の解析グループ）のフレーム定義を上書きします。')}</p>`}${this.channelFields(id, group.parentId)}<div class="toolbar"><span class="count">${t(`${group.frames.length} definitions`, `${group.frames.length}件`)}</span><button id="add">${t('+ Add Frame', '＋ フレームを追加')}</button>${workspace ? '' : `<button id="duplicate" disabled>${t('Duplicate', '複製')}</button><button id="delete" disabled>${t('Delete', '削除')}</button>`}<button id="promote" disabled${workspace ? ' hidden' : ''}>${t(`↑ Promote to ${up.en}`, `↑ インポート（${up.ja}へ）`)}</button></div>${rows ? `<div class="table-scroll"><table class="data-table is-wide"><thead><tr>${workspace ? '' : `<th class="table-select"><input id="all" type="checkbox" aria-label="${t('Select all', 'すべて選択')}"></th>`}<th data-col="canId">ID<span class="resize" data-col="canId" tabindex="0" role="separator" aria-orientation="vertical" aria-label="ID"></span></th><th data-col="name">${FRAME_TABLE_LABELS.name}<span class="resize" data-col="name" tabindex="0" role="separator" aria-orientation="vertical" aria-label="${escapeHtml(FRAME_TABLE_LABELS.name)}"></span></th><th data-col="tags" class="table-tags">${t('TAGS', 'タグ')}<span class="resize" data-col="tags" tabindex="0" role="separator" aria-orientation="vertical" aria-label="${t('TAGS', 'タグ')}"></span></th><th data-col="length" class="table-number">${t('LENGTH', '長さ')}<span class="resize" data-col="length" tabindex="0" role="separator" aria-orientation="vertical" aria-label="${escapeHtml(t('LENGTH', '長さ'))}"></span></th><th data-col="signals" class="table-number">Signal<span class="resize" data-col="signals" tabindex="0" role="separator" aria-orientation="vertical" aria-label="${escapeHtml('Signal')}"></span></th>${workspace ? '' : `<th data-col="relation">${t(`RELATION TO ${up.enUpper}`, `${up.ja}との関係`)}<span class="resize" data-col="relation" tabindex="0" role="separator" aria-orientation="vertical" aria-label="${escapeHtml(t(`RELATION TO ${up.enUpper}`, `${up.ja}との関係`))}"></span></th>`}</tr></thead><tbody>${rows}</tbody></table></div>` : workspace ? `<div class="empty">${t('No Frame definitions.', 'フレーム定義はありません。')}</div>` : `<div class="empty">${t('This group has no Frame definitions of its own.', 'このグループ固有のフレーム定義はありません。')}<p>${t(`The ${above.length} Frame definitions above this group apply as they are.`, `上位のフレーム定義（${above.length}件）がそのまま適用されます。`)}</p></div>`}<dialog id="promotion" aria-labelledby="promotion-title"><div class="dhead"><h2 id="promotion-title">${t(`Add to the Frame definitions of ${up.en}`, `${up.ja}のフレーム定義へ追加`)}</h2><p class="muted">${t('For each Frame with the same CAN ID, choose which to keep.', '同じCAN IDの定義は、どちらを残すか選んでください。')}</p></div><div class="dbody"><div class="listbox"><div class="lhead"><span id="conflict-summary"></span><span class="spacer"></span><div class="choice-group bulk-choice" role="group" aria-label="${t('Choose for every conflict', '重複すべての扱い')}"><button id="replace-all" type="button">${t('Override all', 'すべて上書き')}</button><button id="keep-all" type="button">${t(`Keep all ${up.en}`, `すべて${up.ja}を残す`)}</button></div></div><div class="lbody" id="conflicts"></div></div><div class="warn" id="override-warning">${t('Overriding changes the results of every analysis group that uses that definition.', '上書きすると、その定義を使うすべての解析グループの結果が変わります。')}</div></div><div class="dfoot"><span class="note" id="promotion-note"></span><span class="spacer"></span><button id="cancel">${t('Cancel', 'キャンセル')}</button><button id="confirm">${t('Add', '追加する')}</button></div></dialog><script nonce="${token}">${overlayScrollbarScript()}
const api=acquireVsCodeApi();let revision=${this.store.frameRevision};
const channels=Array.from(document.querySelectorAll('[data-network]'));const problem=document.getElementById('network-problem');
for(const input of channels){input.addEventListener('change',()=>api.postMessage({type:'channels',values:Object.fromEntries(channels.map(c=>[c.dataset.network,c.value]))}));input.addEventListener('keydown',(e)=>{if(e.key==='Enter'&&!e.isComposing)input.blur();});}
window.addEventListener('message',(e)=>{if(e.data?.type!=='channels')return;revision=e.data.revision;problem.textContent=e.data.error;problem.hidden=!e.data.error;});
const checks=Array.from(document.querySelectorAll('.frame-check'));const promote=document.getElementById('promote');const duplicate=document.getElementById('duplicate');const remove=document.getElementById('delete');const all=document.getElementById('all');const update=()=>{checks.forEach(c=>c.closest('tr').setAttribute('aria-selected',String(c.checked)));const count=checks.filter(c=>c.checked).length;promote.disabled=!count;if(remove){remove.disabled=!count;duplicate.disabled=count!==1;}if(all){all.checked=count===checks.length;all.indeterminate=count>0&&count<checks.length;}};checks.forEach(c=>c.addEventListener('change',update));all?.addEventListener('change',()=>{checks.forEach(c=>c.checked=all.checked);update();});document.getElementById('add').onclick=()=>api.postMessage({type:'add'});if(remove){remove.onclick=()=>api.postMessage({type:'delete',ids:checks.filter(c=>c.checked).map(c=>c.value)});duplicate.onclick=()=>api.postMessage({type:'duplicate',id:checks.find(c=>c.checked)?.value});}const dialog=document.getElementById('promotion');const conflictList=document.getElementById('conflicts');const confirm=document.getElementById('confirm');const L=${JSON.stringify({ dup: t('Conflict', '重複'), fresh: t('New', '新規'), over: t('Override', '上書き'), keep: t(`Keep ${up.en}`, `${up.ja}を残す`), common: t(`${up.en}: `, `${up.ja}: `), same: t('same name', '同名') })};const fmt=${JSON.stringify({ summary: t(`{d} of {n} already in ${up.en}`, `{n}件中 {d}件が${up.ja}と重複`), over: t('{n} to override', '{n}件を上書き'), keep: t(`{n} keep ${up.en}`, `{n}件は${up.ja}を残す`), fresh: t('{n} new', '{n}件を新規追加') })};const fill=(s,v)=>s.replace(/\\{(\\w)\\}/g,(_,k)=>String(v[k]));
const tally=()=>{const rows=Array.from(conflictList.querySelectorAll('.li'));const dups=rows.filter(r=>r.dataset.dup==='true');const over=dups.filter(r=>r.dataset.choice==='over').length;const fresh=rows.length-dups.length;document.getElementById('conflict-summary').textContent=fill(fmt.summary,{d:dups.length,n:rows.length});document.getElementById('promotion-note').textContent=[[fmt.over,over],[fmt.keep,dups.length-over],[fmt.fresh,fresh]].filter(([,n])=>n>0).map(([f,n])=>fill(f,{n})).join(' / ');document.getElementById('override-warning').hidden=!over;const replaceAll=document.getElementById('replace-all');const keepAll=document.getElementById('keep-all');replaceAll.disabled=keepAll.disabled=!dups.length;replaceAll.setAttribute('aria-pressed',String(dups.length>0&&over===dups.length));keepAll.setAttribute('aria-pressed',String(dups.length>0&&over===0));confirm.disabled=!(over+fresh);};
const setChoice=(row,value)=>{row.dataset.choice=value;row.querySelectorAll('.choice-group button').forEach(b=>{const on=b.dataset.c===value;b.setAttribute('aria-pressed',String(on));b.tabIndex=on?0:-1;});};
promote.onclick=()=>{conflictList.replaceChildren();for(const c of checks.filter(c=>c.checked)){const dup=c.dataset.conflict==='true';const row=document.createElement('div');row.className='li';row.dataset.id=c.value;row.dataset.dup=String(dup);const [id,...rest]=c.dataset.label.split(' ');const idEl=document.createElement('span');idEl.className='id';idEl.textContent=id;const nm=document.createElement('span');nm.className='nm';nm.textContent=rest.join(' ');if(dup){const small=document.createElement('small');small.textContent=' （'+L.common+(c.dataset.common===rest.join(' ')?L.same:c.dataset.common)+'）';nm.append(small);}const status=document.createElement('span');status.className='status '+(dup?'dup':'new');status.textContent=dup?L.dup:L.fresh;row.append(idEl,nm,status);if(dup){const choice=document.createElement('div');choice.className='choice-group';choice.setAttribute('role','group');choice.setAttribute('aria-label',rest.join(' '));for(const [value,label] of [['over',L.over],['keep',L.keep]]){const b=document.createElement('button');b.type='button';b.dataset.c=value;b.textContent=label;b.onclick=()=>{setChoice(row,value);tally();};choice.append(b);}choice.addEventListener('keydown',(e)=>{if(e.key!=='ArrowLeft'&&e.key!=='ArrowRight')return;e.preventDefault();const next=row.dataset.choice==='over'?'keep':'over';setChoice(row,next);tally();choice.querySelector('[aria-pressed=true]').focus();});row.append(choice);setChoice(row,'over');}else row.append(document.createElement('span'));conflictList.append(row);}tally();dialog.showModal();};
document.getElementById('replace-all').onclick=()=>{conflictList.querySelectorAll('.li[data-dup=true]').forEach(r=>setChoice(r,'over'));tally();};document.getElementById('keep-all').onclick=()=>{conflictList.querySelectorAll('.li[data-dup=true]').forEach(r=>setChoice(r,'keep'));tally();};document.getElementById('cancel').onclick=()=>dialog.close();
confirm.onclick=()=>{const ids=Array.from(conflictList.querySelectorAll('.li')).filter(r=>r.dataset.dup!=='true'||r.dataset.choice==='over').map(r=>r.dataset.id);dialog.close();api.postMessage({type:'promote',ids,revision});};document.querySelectorAll('[data-edit]').forEach(b=>b.onclick=()=>api.postMessage({type:'edit',id:b.dataset.edit}));document.querySelectorAll('[data-level]').forEach(b=>b.onclick=()=>api.postMessage({type:'navigate',level:b.dataset.level}));

const savedWidths=${JSON.stringify(this.store.current.viewStates[widthsKey(id)] ?? {})};const table=document.querySelector('.data-table');
if(table){const heads=Array.from(table.querySelectorAll('th[data-col]'));const widths={...savedWidths};
const fitWidth=(th)=>{const index=th.cellIndex;let w=th.scrollWidth;for(const row of Array.from(table.tBodies[0].rows)){const cell=row.cells[index];if(cell)w=Math.max(w,cell.scrollWidth+1);}return Math.max(48,Math.min(th.dataset.col==='tags'?320:Infinity,Math.ceil(w)+16));};
const apply=()=>{for(const th of heads){const w=widths[th.dataset.col];if(w)th.style.width=w+'px';}};
const save=()=>api.postMessage({type:'saveWidths',widths});
/* The tags have a column of their own while the name and they have 480 px together; else they go below the name. */
const layout=()=>{const others=heads.reduce((sum,th)=>sum+(th.dataset.col==='name'||th.dataset.col==='tags'?0:widths[th.dataset.col]||0),0)+(table.querySelector('th.table-select')?.getBoundingClientRect().width||0);table.classList.toggle('is-wide',table.parentElement.clientWidth-others>=480);};
for(const th of heads){if(!savedWidths[th.dataset.col]){th.style.width='auto';}}
table.style.tableLayout='auto';table.style.width='max-content';for(const th of heads){if(!savedWidths[th.dataset.col])widths[th.dataset.col]=fitWidth(th);}table.style.width='';table.style.tableLayout='';apply();
/* No column cuts off its header or cells: widen any that overflow, even past a saved width. */
for(const th of heads){const index=th.cellIndex;let over=th.scrollWidth-th.clientWidth;for(const row of Array.from(table.tBodies[0].rows)){const cell=row.cells[index];if(cell)over=Math.max(over,cell.scrollWidth-cell.clientWidth);}if(over>1)widths[th.dataset.col]=Math.ceil(th.getBoundingClientRect().width+over+2);}apply();layout();new ResizeObserver(layout).observe(table.parentElement);
for(const handle of Array.from(table.querySelectorAll('th .resize'))){const th=handle.parentElement;const col=handle.dataset.col;

const set=(w)=>{widths[col]=Math.max(48,w);apply();layout();};
handle.addEventListener('mousedown',(e)=>{e.preventDefault();const start=e.clientX;const initial=th.getBoundingClientRect().width;const move=(n)=>set(initial+n.clientX-start);const up=()=>{window.removeEventListener('mousemove',move);window.removeEventListener('mouseup',up);save();};window.addEventListener('mousemove',move);window.addEventListener('mouseup',up);});
handle.addEventListener('dblclick',()=>{th.style.width='auto';table.style.tableLayout='auto';table.style.width='max-content';const w=fitWidth(th);table.style.width='';table.style.tableLayout='';set(w);save();});
handle.addEventListener('keydown',(e)=>{if(e.key==='Enter'){e.preventDefault();handle.dispatchEvent(new MouseEvent('dblclick'));return;}if(e.key!=='ArrowLeft'&&e.key!=='ArrowRight')return;e.preventDefault();set(th.getBoundingClientRect().width+(e.shiftKey?32:8)*(e.key==='ArrowRight'?1:-1));save();});}
let hovered;const emphasize=(th,on)=>{if(!th)return;th.style.backgroundColor=on?'color-mix(in srgb, var(--vscode-focusBorder) 12%, var(--vscode-editor-background))':'';th.style.boxShadow=on?'inset 0 0 0 1px color-mix(in srgb, var(--vscode-focusBorder) 45%, transparent)':'';th.style.borderRadius=on?'var(--sm-radius-md)':'';};
table.addEventListener('mouseover',(e)=>{const cell=e.target.closest('td,th');const th=cell?table.tHead.rows[0].cells[cell.cellIndex]:undefined;if(th===hovered)return;emphasize(hovered,false);hovered=th&&th.dataset.col?th:undefined;emphasize(hovered,true);});
table.addEventListener('mouseleave',()=>{emphasize(hovered,false);hovered=undefined;});}
</script></body></html>`;
  }
}

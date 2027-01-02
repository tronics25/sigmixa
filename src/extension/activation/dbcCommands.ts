import { randomUUID } from 'crypto';
import * as vscode from 'vscode';
import { hasCommonDbcDefinitions } from '../../core/dbc/database';
import { decodeDbcText, encodeDbcText, importDbc } from '../../core/dbc/dbc';
import { exportFrameDbc, exportNetworkDbcs } from '../../core/dbc/networkExport';
import { importsToFirstNetwork, networkOfDbc, planDbcImport } from '../../core/dbc/networkImport';
import type { Diagnostic } from '../../core/diagnostics/diagnostic';
import { busTypeOf, channelsText, freeNetworkName, networkDatabase, parseChannels, projectNetworks, protocolOf, type ProjectNetwork } from '../../core/project/networks';
import type { SigMixaProject } from '../../core/project/schema';
import type { FrameDefinitionEditor } from '../frame-editor/frameDefinitionEditor';
import { errorText, t } from '../i18n';
import type { ProjectStore } from '../storage/projectStore';

const fileNameOf = (uri: vscode.Uri) => uri.path.split('/').pop() ?? uri.path;

/** What a network is, in one line: "J1939 · CAN FD · CH 1, 3". */
function networkSummary(network: ProjectNetwork): string {
  const none = t('Not specified', '指定なし');
  return [protocolOf(network) || none, busTypeOf(network) || none, network.channels?.length ? `CH ${channelsText(network.channels)}` : ''].filter(Boolean).join(' · ');
}

/** The network a DBC goes to: a new one with the DBC's own values, or one there is. Undefined: cancelled. */
async function chooseNetwork(project: SigMixaProject, fresh: ProjectNetwork, title: string): Promise<ProjectNetwork | undefined> {
  type Item = vscode.QuickPickItem & { readonly network?: ProjectNetwork };
  const items: Item[] = [
    { label: `$(add) ${t('New network', '新しいネットワーク')}: ${fresh.name}`, description: networkSummary(fresh), network: fresh },
    { label: t('Existing networks', '既存のネットワーク'), kind: vscode.QuickPickItemKind.Separator },
    ...projectNetworks(project).map((network) => ({ label: network.name, description: networkSummary(network), network })),
  ];
  return (await vscode.window.showQuickPick(items, { title, matchOnDescription: true }))?.network;
}

export async function importDbcCommand(store: ProjectStore, frameEditor: FrameDefinitionEditor, output: vscode.OutputChannel): Promise<void> {
  if (!store.requireWorkspace()) return;
  const title = t('Import DBC Frame Definitions', 'DBCからフレーム定義をインポート');
  const selected = await vscode.window.showOpenDialog({ title, canSelectFiles: true, canSelectFolders: false, canSelectMany: false, filters: { 'CAN database': ['dbc'] } });
  if (!selected?.[0]) return;
  const file = selected[0]; const fileName = fileNameOf(file);
  try {
    const { text, encoding } = decodeDbcText(await vscode.workspace.fs.readFile(file));
    const result = importDbc(text, file.fsPath, { encoding });
    writeDbcDiagnostics(output, result.diagnostics);
    if (!result.frames.length && (!hasCommonDbcDefinitions(result.database) || result.diagnostics.some((item) => item.severity === 'error'))) { void vscode.window.showErrorMessage(t(`No valid CAN Frames were imported from ${fileName}. See “SigMixa DBC” output for details.`, `${fileName}から有効なフレームをインポートできませんでした。詳細は「SigMixa DBC」出力を確認してください。`)); return; }
    const project = store.current; const networks = projectNetworks(project); const toFirst = importsToFirstNetwork(project);
    let target: ProjectNetwork;
    if (toFirst) target = networkOfDbc(result, fileName, networks[0].id, []);
    else {
      const fresh = networkOfDbc(result, fileName, `network-${randomUUID()}`, networks);
      const chosen = await chooseNetwork(project, fresh, title); if (!chosen) return;
      target = chosen;
      // Asked only where the CAN IDs are taken: on a channel of its own the new network can have them too.
      if (target === fresh && planDbcImport(project, result, target, 'skip', file.fsPath).conflicts) {
        const channels = await vscode.window.showInputBox({ title: `${title}: ${fresh.name}`, prompt: t('Some CAN IDs are already defined. Enter the channels of this network, such as 1, 3 (empty: all channels)', 'CAN ID が既存の定義と重なります。このネットワークの CH を入力してください（例: 1, 3。空欄はすべての CH）'),
          validateInput: (value) => parseChannels(value) ? undefined : t('Enter channel numbers separated by commas.', 'CH の番号をカンマで区切って入力してください。') });
        if (channels === undefined) return;
        const list = parseChannels(channels); if (list?.length) target = { ...fresh, channels: list };
      }
    }
    const isNew = !networks.some((network) => network.id === target.id);
    const plan = planDbcImport(project, result, target, 'skip', file.fsPath);
    let replace = false;
    if (plan.conflicts || plan.sharedConflicts) {
      const prompt = t(`The import conflicts with ${plan.conflicts} Frame(s) and ${plan.sharedConflicts} shared definition(s). Replace them?`,
        `フレーム${plan.conflicts}件、共通定義${plan.sharedConflicts}件が既存の定義と重複します。置き換えますか？`);
      const answer = await vscode.window.showWarningMessage(prompt, { modal: true }, t('Replace Manual', '手動定義を置換'), t('Skip Duplicates', '重複をスキップ'));
      if (!answer) return;
      replace = answer === t('Replace Manual', '手動定義を置換');
    }
    const definitions = (item: SigMixaProject) => JSON.stringify([item.frames, item.database, item.networks]);
    let done = plan;
    await store.update((latest) => {
      const changed = () => new Error(t('Definitions changed during import. Open the DBC again to review the conflicts.', 'インポート中に定義が変更されました。DBCを開き直して重複を確認してください。'));
      const now = projectNetworks(latest); const place = now.find((network) => network.id === target.id);
      if ((replace || toFirst) && definitions(latest) !== definitions(project) || !isNew && !place) throw changed();
      const into = toFirst ? target : place ?? { ...target, name: freeNetworkName(now, target.name) };
      done = planDbcImport(latest, result, into, replace ? 'replace' : 'skip', file.fsPath);
      return done.project;
    });
    if (done.diagnostics.length) writeDbcDiagnostics(output, [...result.diagnostics, ...done.diagnostics]);
    done.replacedIds.forEach((id) => frameEditor.close(id));
    const { added, replaced, skipped } = done;
    const warnings = result.diagnostics.filter((item) => item.severity !== 'info').length + done.diagnostics.length;
    if (!result.frames.length) void vscode.window.showInformationMessage(t('Imported DBC common definitions.', 'DBCの共通定義をインポートしました。'));
    else void vscode.window.showInformationMessage(t(`DBC import complete: ${added} added, ${replaced} replaced, ${skipped} skipped${warnings ? `, ${warnings} diagnostic(s)` : ''}.`, `DBCをインポートしました: 追加${added}件、置換${replaced}件、スキップ${skipped}件${warnings ? `、診断${warnings}件` : ''}。`));
    if (warnings) output.show(true);
  } catch (error) { void vscode.window.showErrorMessage(t(`DBC import failed: ${errorText(error)}`, `DBCをインポートできませんでした: ${errorText(error)}`)); }
}

/** `settle`: waits until the project has the edits just made on the definition pages. */
export async function exportDbcCommand(store: ProjectStore, settle: () => Promise<void>, output: vscode.OutputChannel, selection?: { id?: string } | string): Promise<void> {
  await settle();
  const selectedId = typeof selection === 'string' ? selection : selection?.id; const project = store.current;
  const candidates = selectedId ? project.frames.filter((frame) => frame.id === selectedId) : project.frames;
  const networks = projectNetworks(project);
  const commonOnly = !selectedId && !candidates.length && networks.some((network) => hasCommonDbcDefinitions(networkDatabase(project.database, network)));
  if (!candidates.length && !commonOnly) { void vscode.window.showInformationMessage(t('There are no CAN Frame definitions to export.', 'エクスポートできるフレーム定義がありません。')); return; }
  const files = selectedId ? [exportFrameDbc(project, candidates[0])] : exportNetworkDbcs(project);
  const diagnostics = files.flatMap((file) => file.result.diagnostics); const frameCount = files.reduce((sum, file) => sum + file.result.frameCount, 0);
  writeDbcDiagnostics(output, diagnostics);
  if (!commonOnly && frameCount === 0) { void vscode.window.showErrorMessage(t('No valid CAN Frame definitions could be exported. See “SigMixa DBC” output for details.', '有効なフレーム定義をエクスポートできませんでした。詳細は「SigMixa DBC」出力を確認してください。')); output.show(true); return; }
  // Each is written in its network's encoding (the one its DBC was read in, unless changed): all of them, or none.
  const written: { readonly fileName: string; readonly bytes: Uint8Array }[] = [];
  for (const { fileName, encoding, result } of files) {
    const encoded = encodeDbcText(result.text, encoding);
    if ('unsupported' in encoded) {
      const name = { 'utf-8': 'UTF-8', shift_jis: 'Shift_JIS', 'windows-1252': 'Windows-1252' }[encoding];
      void vscode.window.showErrorMessage(t(`“${encoded.unsupported}” cannot be written in ${name}. Change the encoding in Common Definitions.`, `「${encoded.unsupported}」は ${name} で書き出せません。共通定義で文字コードを変更してください。`));
      return;
    }
    written.push({ fileName, bytes: encoded.bytes });
  }
  const root = vscode.workspace.workspaceFolders?.[0]?.uri; const title = selectedId ? t('Export CAN Frame as DBC', 'フレームをDBCとしてエクスポート') : t('Export CAN Frames as DBC', 'フレームをDBCとしてエクスポート');
  try {
    let place: string;
    if (written.length === 1) {
      const target = await vscode.window.showSaveDialog({ title, defaultUri: root ? vscode.Uri.joinPath(root, selectedId ? `${dbcFileName(candidates[0].name)}.dbc` : 'sigmixa-frames.dbc') : undefined, filters: { 'CAN database': ['dbc'] } });
      if (!target) return;
      await vscode.workspace.fs.writeFile(target, written[0].bytes); place = fileNameOf(target);
    } else {
      const folder = (await vscode.window.showOpenDialog({ title, canSelectFiles: false, canSelectFolders: true, canSelectMany: false, defaultUri: root, openLabel: t('Export Here', 'ここに書き出す') }))?.[0];
      if (!folder) return;
      const targets = written.map((file) => ({ ...file, uri: vscode.Uri.joinPath(folder, file.fileName) }));
      const there = (await Promise.all(targets.map(async (file) => await vscode.workspace.fs.stat(file.uri).then(() => true, () => false) ? [file.fileName] : []))).flat();
      if (there.length) {
        const overwrite = t('Overwrite', '上書き');
        if (await vscode.window.showWarningMessage(t(`${there.length} file(s) already exist. Overwrite them?`, `${there.length} 件のファイルがすでにあります。上書きしますか？`), { modal: true, detail: there.join('\n') }, overwrite) !== overwrite) return;
      }
      for (const file of targets) await vscode.workspace.fs.writeFile(file.uri, file.bytes);
      place = targets.map((file) => file.fileName).join(', ');
    }
    const warnings = diagnostics.filter((item) => item.severity !== 'info').length;
    if (commonOnly) void vscode.window.showInformationMessage(t(`Exported common definitions to ${place}.`, `${place}に共通定義を書き出しました。`));
    else void vscode.window.showInformationMessage(t(`Exported ${frameCount} CAN Frame definition(s) to ${place}${warnings ? ` with ${warnings} diagnostic(s)` : ''}.`, `${place}にフレーム定義を${frameCount}件エクスポートしました${warnings ? `（診断${warnings}件）` : ''}。`));
    if (warnings) output.show(true);
  } catch (error) { void vscode.window.showErrorMessage(t(`DBC export failed: ${errorText(error)}`, `DBCをエクスポートできませんでした: ${errorText(error)}`)); }
}

function writeDbcDiagnostics(output: vscode.OutputChannel, diagnostics: readonly Diagnostic[]): void {
  output.clear();
  if (!diagnostics.length) { output.appendLine('DBC operation completed without diagnostics.'); return; }
  for (const item of diagnostics) output.appendLine(`${item.severity.toUpperCase()} ${item.code}${item.location?.line ? ` · line ${item.location.line}` : ''}: ${item.message}`);
}

function dbcFileName(value: string): string { return value.trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'frame'; }

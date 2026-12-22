import { j1939FrameLabel } from '../../core/frame/j1939';
import { t } from '../i18n';
import * as vscode from 'vscode';
import type { FrameDefinitionStub, PluginRegistrationStub } from '../../core/project/schema';
import { formatCanId } from '../../core/frame/canId';

type FrameEntry = FrameDefinitionStub | { readonly commonDefinitions: true; readonly id?: undefined };
const common: FrameEntry = { commonDefinitions: true };

export class FrameDefinitionsProvider implements vscode.TreeDataProvider<FrameEntry> {
  private readonly changes = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changes.event;
  private frames: readonly FrameDefinitionStub[] = [];
  private nodes: ReadonlyMap<number, string> = new Map();
  /** `nodes`: node names by J1939 source address, for J1939 Frames with a source. */
  setItems(frames: readonly FrameDefinitionStub[], nodes: ReadonlyMap<number, string> = new Map()): void { this.frames = frames; this.nodes = nodes; this.changes.fire(); }
  getChildren(item?: FrameEntry): FrameEntry[] { return item ? [] : [common, ...this.frames]; }
  getTreeItem(frame: FrameEntry): vscode.TreeItem {
    if ('commonDefinitions' in frame) {
      const item = new vscode.TreeItem(t('Common Definitions', '共通定義'));
      item.iconPath = new vscode.ThemeIcon('library');
      item.command = { command: 'sigmixa.openCommonDefinitions', title: String(item.label) };
      return item;
    }
    const id = formatCanId(frame.canId, frame.extended);
    const item = new vscode.TreeItem(j1939FrameLabel(frame, (address) => this.nodes.get(address)) ?? (frame.name ? `${id}  ${frame.name}` : id));
    // Layers: definitions overlay level by level (common → groups). Orange, like the other kinds' colours.
    item.iconPath = new vscode.ThemeIcon('layers', new vscode.ThemeColor('charts.orange'));
    item.contextValue = frame.origin?.type === 'plugin' ? 'sigmixa.pluginFrame' : 'sigmixa.manualFrame';
    item.command = { command: 'sigmixa.openFrame', title: 'Open frame definition', arguments: [frame.id, { preserveFocus: true }] };
    return item;
  }
}

export class PluginsProvider implements vscode.TreeDataProvider<PluginRegistrationStub> {
  private readonly changes = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changes.event;
  private plugins: readonly PluginRegistrationStub[] = [];
  setItems(plugins: readonly PluginRegistrationStub[]): void { this.plugins = plugins; this.changes.fire(); }
  getChildren(item?: PluginRegistrationStub): PluginRegistrationStub[] { return item ? [] : [...this.plugins]; }
  getTreeItem(plugin: PluginRegistrationStub): vscode.TreeItem {
    const item = new vscode.TreeItem(plugin.id);
    item.description = `${plugin.version}${plugin.enabled ? '' : ' (disabled)'}`;
    item.iconPath = new vscode.ThemeIcon(plugin.enabled ? 'extensions' : 'circle-slash');
    item.contextValue = 'sigmixa.plugin';
    item.command = { command: 'sigmixa.openPlugin', title: 'Open plugin configuration', arguments: [plugin.id, { preserveFocus: true }] };
    return item;
  }
}

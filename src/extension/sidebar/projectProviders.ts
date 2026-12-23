import * as vscode from 'vscode';
import type { PluginRegistrationStub } from '../../core/project/schema';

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

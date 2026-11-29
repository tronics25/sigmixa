import test from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { RawLogDocument } from '../src/extension/editors/rawLogDocument';
import { PluginRegistry } from '../src/core/plugin/pluginHost';
import { emptyProject } from '../src/core/project/schema';

const signal = (id: string, name: string) => ({ id, name, unit: '', byteOffset: 0, bitOffset: 0, lengthBits: 8, signedness: 'unsigned', byteOrder: 'big', conversion: { type: 'scale-offset', lsb: 1, lsbText: '1', offset: 0 } });

test('a Table condition with "for" sees a referenced Signal change between the shown rows', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigmixa-condition-table-'));
  (vscode.workspace as any).workspaceFolders = [{ uri: vscode.Uri.file(root) }];
  (vscode.workspace as any).getWorkspaceFolder = () => vscode.workspace.workspaceFolders![0];
  const file = path.join(root, 'run.asc');
  // The Table shows Door (0x300) at 0 s and 3 s. Speed (0x100) is positive at 0 s, 0 at 1 s and positive again at 2.5 s.
  fs.writeFileSync(file, ['base hex timestamps absolute',
    '0.000000 1 300 Rx d 1 01', '0.000000 1 100 Rx d 1 05', '1.000000 1 100 Rx d 1 00', '2.500000 1 100 Rx d 1 05', '3.000000 1 300 Rx d 1 01'].join('\n') + '\n');
  const project = { ...emptyProject(), frames: [
    { id: 'engine', name: 'Engine', canId: 0x100, extended: false, frameLength: 1, origin: { type: 'manual' }, signals: [signal('speed', 'Speed')] },
    { id: 'body', name: 'Body', canId: 0x300, extended: false, frameLength: 1, origin: { type: 'manual' }, signals: [signal('door', 'Door')] },
  ] } as never;
  const doc = new RawLogDocument(vscode.Uri.file(file), file, project, 1, new PluginRegistry());
  try {
    await doc.whenReady(); doc.conditionNames(project, 1);
    const rows = (condition: string) => { doc.setTableCondition(condition); return (doc.signalTablePage(['door'], 0, 100) as { rows: readonly { timestamp: number }[] }).rows.map((row) => row.timestamp); };
    assert.deepEqual(rows(''), [0, 3], 'the shown rows');
    assert.deepEqual(rows('[Speed] > 0 for 3s'), [], 'Speed was 0 at 1 s: it has held only since 2.5 s at the 3 s row');
    assert.deepEqual(rows('[Speed] > 0 for 0.5s'), [3], 'since 2.5 s it has held for 0.5 s at 3 s');
    assert.deepEqual(rows('[Speed] > 0'), [0, 3]);
  } finally { doc.dispose(); fs.rmSync(root, { recursive: true, force: true }); }
});

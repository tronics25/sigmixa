import test from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { RawLogDocument } from '../src/extension/editors/rawLogDocument';
import { PluginRegistry } from '../src/core/plugin/pluginHost';
import { parseProjectJson } from '../src/core/project/schema';

// The conditions sample/README.md suggests for the city drive find rows in it, so the guide never points at nothing.
const CONDITIONS = [
  '[Brake Phase] == "ABS Active"',
  '[Front Left Wheel Speed] > 55 while [Road Type] == "Highway"',
  '[Transmission Gear] changes',
  '[Forward Collision Warning] == "Collision Warning" for 0.5s',
  'id == 0x300 and [Brake Pressure] > 50',
  '[Brake Phase] == "Hard Braking"',
  '[Front Left Wheel Speed] < 1',
];

test('the condition search examples of the sample README find rows in the city drive', async () => {
  const sample = path.resolve('sample');
  (vscode.workspace as any).workspaceFolders = [{ uri: vscode.Uri.file(sample) }];
  (vscode.workspace as any).getWorkspaceFolder = () => vscode.workspace.workspaceFolders![0];
  const read = (folder: string) => parseProjectJson(fs.readFileSync(path.join(sample, folder, '.sigmixa', 'project.json'), 'utf8'));
  const root = read(''); const drive = read('city-drive');
  const readme = fs.readFileSync(path.join(sample, 'README.md'), 'utf8');
  for (const condition of CONDITIONS) assert.ok(readme.includes(`\`${condition}\``), `README shows ${condition}`);
  const project = { ...root, frames: [...root.frames, ...drive.frames] } as never;
  const file = path.join(sample, 'city-drive', 'drive.asc');
  const doc = new RawLogDocument(vscode.Uri.file(file), file, project, 1, new PluginRegistry());
  try {
    await doc.whenReady();
    for (const condition of CONDITIONS) {
      const query = { offset: 0, limit: 10, filter: { condition } };
      let page = doc.query(query, project, 1);
      const deadline = Date.now() + 5000;
      // An initial empty page can still be searching past its time slice.
      while (page.total === 0 && page.complete === false) {
        assert.ok(Date.now() < deadline, `${condition} finishes searching`);
        await new Promise<void>((resolve) => setImmediate(resolve));
        page = doc.query(query, project, 1);
      }
      assert.ok(page.total > 0, `${condition} finds rows (found ${page.total})`);
    }
  } finally { doc.dispose(); }
});

test('the conditions in the sample README\'s table give the rows it says', async () => {
  const sample = path.resolve('sample'); const file = path.join(sample, 'condition-search', 'conditions.asc');
  const project = parseProjectJson(fs.readFileSync(path.join(sample, 'condition-search', '.sigmixa', 'project.json'), 'utf8'));
  const readme = fs.readFileSync(path.join(sample, 'README.md'), 'utf8');
  const rows = [...readme.matchAll(/^\| `(.+?)` \| (none|[\d., ]+) \| /gm)].map(([, condition, times]) => ({ condition, times: times === 'none' ? [] : times.split(', ').map(Number) }));
  assert.equal(rows.length, 15);
  const doc = new RawLogDocument(vscode.Uri.file(file), file, project, 1, new PluginRegistry());
  try {
    await doc.whenReady();
    for (const { condition, times } of rows) assert.deepEqual(doc.query({ offset: 0, limit: 100, filter: { condition } }, project, 1).rows.map((row) => row.time), times, condition);
  } finally { doc.dispose(); }
});

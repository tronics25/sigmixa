// Exporting DBC right after an edit in a Frame definition page: the file has the edit, however soon the export is started.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { start } from './check';
import { rows } from './sidebar';
import { commands, host, Uri, workspace } from './vscodeHost';

/** Opens the first Frame of the workspace, and gives what a test needs to rename it and export. */
async function openFirstFrame() {
  const harness = await start();
  const row = (await rows('sigmixa.frames')).find((item) => item.contextValue === 'sigmixa.manualFrame'); if (!row) throw new Error('no Frame in the sample');
  const id = (row.node as { id: string }).id;
  await commands.executeCommand('sigmixa.openFrame', id);
  const screen = await harness.waitFor(() => harness.screens[0], 'the Frame definition page');
  const name = screen.page.locator('.frame-name-field input'); await name.waitFor();
  await harness.settle(400);
  let count = 0;
  const exported = async (selection?: unknown) => {
    const target = path.join(harness.workspacePath, '.ui-out', `export-${++count}.dbc`);
    host.answer = (question) => question.kind === 'saveDialog' ? Uri.file(target) : undefined;
    await commands.executeCommand(selection ? 'sigmixa.exportDbc' : 'sigmixa.exportAllDbc', selection);
    return fs.readFileSync(target, 'utf8');
  };
  // Typed, then left as a click outside the page leaves it.
  const rename = async (value: string) => { await name.fill(value); await name.blur(); };
  return { harness, screen, id, exported, rename };
}

test('exporting as soon as a field is left writes what was entered, for all Frames and for one', async () => {
  const { harness, screen, id, exported, rename } = await openFirstFrame();
  try {
    await rename('RenamedAll'); assert.match(await exported(), /^BO_ \d+ RenamedAll:/m);
    await rename('RenamedOne'); assert.match(await exported({ id }), /^BO_ \d+ RenamedOne:/m);
    assert.deepEqual(screen.errors, []);
  } finally { host.answer = undefined; await harness.close(); }
});

test('exporting while the edit is being written to disk writes the edit', async () => {
  const { harness, screen, exported, rename } = await openFirstFrame();
  const write = workspace.fs.writeFile; let writing = false;
  try {
    workspace.fs.writeFile = async (uri, data) => { if (!writing && uri.fsPath.endsWith('project.json.tmp')) { writing = true; await new Promise((resolve) => setTimeout(resolve, 400)); } return write(uri, data); };
    await rename('SlowDisk'); await harness.waitFor(() => writing, 'the save to start');
    assert.match(await exported(), /^BO_ \d+ SlowDisk:/m);
    assert.deepEqual(screen.errors, []);
  } finally { workspace.fs.writeFile = write; host.answer = undefined; await harness.close(); }
});

import test from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { RawLogDocument } from '../src/extension/editors/rawLogDocument';
import { ProjectStore } from '../src/extension/storage/projectStore';
import { PluginRegistry } from '../src/core/plugin/pluginHost';
import { overriddenFrames, resolveGroupProject } from '../src/core/project/analysisGroups';
import type { SigMixaProject } from '../src/core/project/schema';

const open = (root: string): ProjectStore => {
  (vscode.workspace as any).workspaceFolders = [{ uri: vscode.Uri.file(root), name: 'W' }]; (vscode.workspace as any).getWorkspaceFolder = () => vscode.workspace.workspaceFolders![0];
  return new ProjectStore();
};
/** The rows a log of the group shows, those of a condition only when one is given. */
async function rows(project: SigMixaProject, groupId: string, file: string, condition?: string): Promise<string[]> {
  const own = resolveGroupProject(project, groupId); const doc = new RawLogDocument(vscode.Uri.file(file), file, own, 1, new PluginRegistry());
  try {
    await doc.whenReady(); const query = { offset: 0, limit: 50, ...(condition ? { filter: { condition } } : {}) }; let page = doc.query(query, own, 1);
    for (const end = Date.now() + 5000; page.complete === false && Date.now() < end;) { await new Promise<void>((resolve) => setImmediate(resolve)); page = doc.query(query, own, 1); }
    return page.rows.map((row) => `${row.canId} ${row.decodedContent}`);
  } finally { doc.dispose(); }
}

test('a log of the group: the override decodes it, names and Signal IDs are found as before, and its ID follows the Frame above', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigmixa-override-')); const file = path.join(root, 'A/run.asc');
  const frame = (id: string, lsb: number) => ({ id, canId: '300', name: 'Brake', frameLength: 8, signals: [{ id: 'sig-pressure', name: 'Pressure', unit: '', byteOffset: 0, bitOffset: 0, lengthBits: 8, signedness: 'unsigned', byteOrder: 'little', conversion: { type: 'scale-offset', lsb, lsbText: String(lsb), offset: 0 } }],
    derivedSignals: [{ id: 'sig-double', name: 'Double', unit: '', operation: { type: 'expression', expression: '[Pressure] * 2' } }] });
  for (const [folder, value] of [['', frame('above', 1)], ['A', frame('mine', 10)]] as const) { fs.mkdirSync(path.join(root, folder, '.sigmixa'), { recursive: true }); fs.writeFileSync(path.join(root, folder, '.sigmixa/project.json'), JSON.stringify({ schemaVersion: 4, frames: [value] })); }
  fs.writeFileSync(file, 'base hex timestamps absolute\n0.0 1 300 Rx d 1 02\n1.0 1 301 Rx d 1 03\n2.0 1 300 Rx d 1 05\n');
  try {
    const store = open(root); const project = await store.load(); const groupId = project.analysisGroups![0].id;
    assert.deepEqual(resolveGroupProject(project, groupId).frames.map((item) => [item.id, item.signals[0].id]), [['mine', 'sig-pressure']], 'a graph by Signal ID shows the override');
    const all = await rows(project, groupId, file); assert.match(all[0], /Pressure=20\b.*Double=40\b/); assert.doesNotMatch(all[1], /Pressure/); assert.match(all[2], /Pressure=50\b.*Double=100\b/);
    assert.equal((await rows(project, groupId, file, '[Pressure] > 30')).length, 1); assert.equal((await rows(project, groupId, file, '[Double] == 40')).length, 1);

    // The ID above changes: the override follows, still found by the same Signal IDs, and both files are written.
    const above = project.frames[0]; const change = (canId: number, name: string) => store.update((current) => ({ ...current, frames: current.frames.map((item) => ({ ...item, canId, name })) }));
    await change(0x301, 'Brake 2'); const own = resolveGroupProject(store.current, groupId).frames; assert.deepEqual(own.map((item) => [item.id, item.canId, item.name, item.signals[0].id]), [['mine', 0x301, 'Brake 2', 'sig-pressure']]);
    const moved = await rows(store.current, groupId, file); assert.doesNotMatch(moved[0], /Pressure/); assert.match(moved[1], /Pressure=30\b.*Double=60\b/); assert.equal((await rows(store.current, groupId, file, '[Pressure] == 30')).length, 1);
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'A/.sigmixa/project.json'), 'utf8')).frames[0].canId, '301');
    await change(above.canId, above.name); const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value)); assert.deepEqual(plain(resolveGroupProject(store.current, groupId).frames), plain(resolveGroupProject(project, groupId).frames), 'and back');

    // The one above comes to the ID of a Frame of the group's own and goes back: so does that Frame, as the pages' undo needs.
    await store.update((current) => ({ ...current, analysisGroups: current.analysisGroups!.map((group) => ({ ...group, frames: group.frames.map((item) => ({ ...item, canId: 0x306, name: 'Mine' })) })) }));
    await change(0x306, 'Brake'); assert.equal(store.current.analysisGroups![0].frames[0].name, 'Brake'); await store.load(); await change(0x300, 'Brake'); assert.deepEqual([store.current.analysisGroups![0].frames[0].canId, store.current.analysisGroups![0].frames[0].name], [0x306, 'Mine']);
    await store.update((current) => ({ ...current, analysisGroups: current.analysisGroups!.map((group) => ({ ...group, frames: group.frames.map((item) => ({ ...item, canId: 0x300 })) })) })); assert.equal(store.current.analysisGroups![0].frames[0].name, 'Brake');

    // Changed into an ID the group has already: refused as a whole, nothing is written.
    await store.update((current) => ({ ...current, analysisGroups: current.analysisGroups!.map((group) => ({ ...group, frames: [...group.frames, { ...group.frames[0], id: 'other', name: 'Other', canId: 0x305, signals: [], derivedSignals: [] }] })) }));
    const stored = fs.readFileSync(path.join(root, '.sigmixa/project.json'), 'utf8'); await assert.rejects(change(0x305, 'Brake'), /A.*305.*Other/); assert.equal(fs.readFileSync(path.join(root, '.sigmixa/project.json'), 'utf8'), stored); assert.equal(store.current.frames[0].canId, 0x300);

    // Two Frames that apply together never share a Signal ID: a part of the group's definitions made elsewhere.
    fs.writeFileSync(path.join(root, '.sigmixa/project.json'), stored.replace('"canId": "300"', '"canId": "301"')); await store.load();
    const next = store.current; const both = resolveGroupProject(next, groupId).frames.filter((item) => item.signals.length); assert.equal(new Set(both.flatMap((item) => [...item.signals, ...item.derivedSignals!].map((signal) => signal.id))).size, 4, 'no ID in two Frames');
    const split = await rows(next, groupId, file); assert.match(split[0], /Pressure=20\b.*Double=40\b/); assert.match(split[1], /Pressure=3\b.*Double=6\b/); assert.match(split[2], /Pressure=50\b.*Double=100\b/);
    const again = await open(root).load(); assert.deepEqual(resolveGroupProject(again, groupId).frames.filter((item) => item.signals.length), both, 'the same after a restart');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('the sample saved by 2.7.0 opens as it was: its override of 0x300 replaces the one above with every ID kept, and no file is written', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigmixa-sample-')); fs.cpSync('sample', root, { recursive: true, filter: (item) => !item.includes('large-logs') });
  try {
    const file = path.join(root, 'brake-analysis/.sigmixa/project.json'); const before = fs.readFileSync(file, 'utf8'); const project = await open(root).load();
    const group = project.analysisGroups!.find((item) => item.id === 'brake-analysis')!; const stored = (JSON.parse(before) as { frames: { id: string; signals: { id: string }[] }[] }).frames;
    assert.deepEqual(group.frames.map((item) => [item.id, item.signals.map((signal) => signal.id)]), stored.map((item) => [item.id, item.signals.map((signal) => signal.id)]));
    const own = group.frames.find((item) => item.canId === 0x300)!; assert.deepEqual(overriddenFrames(project, undefined)(own).map((item) => [item.frame.id, item.whole]), [['ff-300', true]]);
    assert.deepEqual(resolveGroupProject(project, group.id).frames.filter((item) => item.canId === 0x300), [own]); assert.equal(fs.readFileSync(file, 'utf8'), before);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

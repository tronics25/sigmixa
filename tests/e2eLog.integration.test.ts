import test from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { RawLogDocument } from '../src/extension/editors/rawLogDocument';
import { PluginRegistry } from '../src/core/plugin/pluginHost';
import { emptyProject, migrateProject, type SigMixaProject } from '../src/core/project/schema';
import { validateFrameDefinition } from '../src/core/manual/manualDefinition';
import { computeE2ECrc, E2E_CRC, E2E_JUMP, E2E_REPEATED, type E2EConfig } from '../src/core/e2e/e2e';
import type { ManualFrameDefinition } from '../src/core/manual/manualDefinition';

const signal = (id: string, byteOffset: number, lengthBits: number) => ({ id, name: id, unit: '', byteOffset, bitOffset: 0, lengthBits, signedness: 'unsigned' as const, byteOrder: 'little' as const, conversion: { type: 'scale-offset' as const, lsb: 1, lsbText: '1', offset: 0 } });
const P01: E2EConfig = { profile: 'P01', crcSignalId: 'crc', counterSignalId: 'ctr', dataId: 0x123 };
const frame = (e2e?: E2EConfig): ManualFrameDefinition => ({ id: 'f', canId: 0x2a0, extended: false, name: 'Status', frameLength: 8, signals: [signal('crc', 0, 8), signal('ctr', 1, 4), signal('speed', 2, 8)], ...(e2e ? { e2e } : {}) });
const projectWith = (e2e?: E2EConfig): SigMixaProject => ({ ...emptyProject(), frames: [frame(e2e)] });

/**
 * 0x2A0 every 10 ms on channel 1 (counter 0-14, P01 Data ID 0x123), 0x100 between them. Frame 20 carries a broken CRC,
 * frame 41 repeats the counter of frame 40, 3 frames are left out after frame 60, and channel 2 has its own correct counter.
 */
function writeLog(file: string): void {
  const lines = ['base hex timestamps absolute']; let counter = 0; let counter2 = 0;
  for (let index = 0; index < 100; index++) {
    const time = index * 0.01;
    if (index === 61) counter = (counter + 3) % 15;
    const data = [0, counter, index & 0xff, 0, 0, 0, 0, 0];
    data[0] = computeE2ECrc('P01', data, 0, data[1], P01); if (index === 20) data[0] ^= 0xff;
    lines.push(`${time.toFixed(6)} 1 2A0 Rx d 8 ${data.map((value) => value.toString(16).padStart(2, '0')).join(' ')}`);
    lines.push(`${(time + 0.005).toFixed(6)} 1 100 Rx d 1 ${(index & 0xff).toString(16).padStart(2, '0')}`);
    if (index % 2 === 0) { const other = [0, counter2, 0, 0, 0, 0, 0, 0]; other[0] = computeE2ECrc('P01', other, 0, counter2, P01); lines.push(`${(time + 0.002).toFixed(6)} 2 2A0 Rx d 8 ${other.map((value) => value.toString(16).padStart(2, '0')).join(' ')}`); counter2 = (counter2 + 1) % 15; }
    if (index !== 40) counter = (counter + 1) % 15;
  }
  fs.writeFileSync(file, lines.join('\n') + '\n');
}

async function settle(doc: RawLogDocument): Promise<void> { await doc.whenReady(); await doc.e2eReady(); }

test('E2E failures reach the RAW log filter and rows, frame timing and the Trace', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigmixa-e2e-'));
  (vscode.workspace as any).workspaceFolders = [{ uri: vscode.Uri.file(root) }];
  (vscode.workspace as any).getWorkspaceFolder = () => vscode.workspace.workspaceFolders![0];
  const file = path.join(root, 'e2e.asc'); writeLog(file);
  const project = projectWith(P01);
  const doc = new RawLogDocument(vscode.Uri.file(file), file, project, 1, new PluginRegistry());
  const updates: string[] = []; doc.onDidUpdate((update) => updates.push(update.type));
  try {
    await settle(doc);
    // RAW log: "E2E errors" lists only the failed frames, each with why it failed.
    const failed = doc.query({ offset: 0, limit: 100, filter: { e2eFailures: true } }, project, 1);
    assert.deepEqual(failed.rows.map((row) => [Math.round(row.time * 100), row.channel, row.e2e?.kinds]), [[20, 1, E2E_CRC], [41, 1, E2E_REPEATED], [61, 1, E2E_JUMP]]);
    const crc = failed.rows[0].e2e!; assert.equal(crc.crcBytes, 1); assert.notEqual(crc.crc, crc.expectedCrc);
    const jump = failed.rows[2].e2e!; assert.equal((jump.counter - jump.previous! + 15) % 15, 4, '3 frames left out');
    assert.equal(doc.query({ offset: 0, limit: 1 }, project, 1).rows[0].e2e, undefined, 'a passed frame has no E2E mark');
    // Frame timing: the failed frames of 0x2A0 (both channels), none for 0x100.
    const timing = doc.frameTiming(undefined, 400, 1000).rows;
    const row = timing.find((item) => item.key === 's:672')!;
    assert.equal(row.e2e?.count, 3); assert.deepEqual(row.e2e?.issues.map((issue) => Math.round(issue.time * 100)), [20, 41, 61]);
    assert.equal(timing.find((item) => item.key === 's:256')!.e2e, undefined);
    // Trace: failed frames up to the time position, per channel; none for a CAN ID without E2E settings.
    const trace = await doc.lastFrames(0.5);
    assert.equal(trace.find((item) => item.row.canIdValue === 0x2a0 && item.row.channel === 1)?.e2eFailures, 2);
    assert.equal(trace.find((item) => item.row.canIdValue === 0x2a0 && item.row.channel === 2)?.e2eFailures, 0);
    assert.equal(trace.find((item) => item.row.canIdValue === 0x100)?.e2eFailures, undefined);
    assert.ok(updates.includes('e2e'));

    // Settings changed: checked again; E2E turned off: no marks anywhere.
    const counterOnly = projectWith({ profile: 'counter', counterSignalId: 'ctr' });
    await doc.rebuildSignals(counterOnly, 2); await doc.e2eReady();
    // A 4-bit counter only counts 0-15: the P01 counter's wrap from 14 to 0 is a skipped 15 there; the CRC is not checked.
    const counted = doc.query({ offset: 0, limit: 100, filter: { e2eFailures: true } }, counterOnly, 2).rows;
    assert.ok(!counted.some((row) => row.e2e!.kinds & E2E_CRC));
    assert.equal(counted.find((row) => Math.round(row.time * 100) === 41)?.e2e?.kinds, E2E_REPEATED);
    assert.ok(counted.filter((row) => row.e2e!.kinds === E2E_JUMP).every((row) => row.e2e!.counter === 0 || Math.round(row.time * 100) === 61));
    const off = projectWith(undefined);
    await doc.rebuildSignals(off, 3); await doc.e2eReady();
    assert.equal(doc.query({ offset: 0, limit: 100, filter: { e2eFailures: true } }, off, 3).total, 0);
    assert.equal(doc.frameTiming(undefined, 400, 1000).rows.find((item) => item.key === 's:672')!.e2e, undefined);
  } finally { doc.dispose(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('A Clip counts only the failed frames inside it', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigmixa-e2e-clip-'));
  (vscode.workspace as any).workspaceFolders = [{ uri: vscode.Uri.file(root) }];
  const file = path.join(root, 'e2e.asc'); writeLog(file);
  const project = projectWith(P01);
  const doc = new RawLogDocument(vscode.Uri.file(file), file, project, 1, new PluginRegistry(), { start: 0.3, end: 0.7 });
  try {
    await settle(doc);
    assert.deepEqual(doc.frameTiming(undefined, 400, 1000).rows.find((item) => item.key === 's:672')!.e2e?.issues.map((issue) => Math.round(issue.time * 100)), [41, 61]);
    assert.deepEqual(doc.query({ offset: 0, limit: 100, filter: { e2eFailures: true } }, project, 1).rows.map((row) => Math.round(row.time * 100)), [41, 61]);
    assert.equal((await doc.lastFrames(0.5)).find((item) => item.row.canIdValue === 0x2a0 && item.row.channel === 1)?.e2eFailures, 1);
  } finally { doc.dispose(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('The E2E sample finds exactly its deliberate faults', async () => {
  const folder = path.resolve('sample/e2e-check'); const file = path.join(folder, 'e2e.asc');
  (vscode.workspace as any).workspaceFolders = [{ uri: vscode.Uri.file(path.resolve('sample')) }];
  const stored = migrateProject(JSON.parse(fs.readFileSync(path.join(folder, '.sigmixa/project.json'), 'utf8')));
  for (const definition of stored.frames) assert.deepEqual(validateFrameDefinition(definition).diagnostics, [], definition.name);
  const project = { ...emptyProject(), frames: stored.frames };
  const doc = new RawLogDocument(vscode.Uri.file(file), file, project, 1, new PluginRegistry());
  try {
    await settle(doc);
    const failed = doc.query({ offset: 0, limit: 100, filter: { e2eFailures: true } }, project, 1).rows;
    assert.deepEqual(failed.map((row) => [row.canId, Number(row.time.toFixed(2)), row.e2e!.kinds]), [
      ['150', 3.2, E2E_CRC], ['250', 4, E2E_CRC], ['150', 5.11, E2E_REPEATED], ['350', 6.11, E2E_REPEATED], ['150', 7.02, E2E_JUMP], ['250', 8.56, E2E_JUMP],
    ]);
  } finally { doc.dispose(); }
});

test('A counter jump across a frame too short to check is shown on its RAW row, as counted', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigmixa-e2e-short-'));
  (vscode.workspace as any).workspaceFolders = [{ uri: vscode.Uri.file(root) }];
  // Counter 0, 1, then an empty frame, then 4: the jump 1 → 4 is judged against the last frame that could be checked.
  const counters = [0, 1, undefined, 4, 5];
  const lines = ['base hex timestamps absolute', ...counters.map((counter, index) => {
    const time = (index * 0.01).toFixed(6);
    if (counter === undefined) return `${time} 1 2A0 Rx d 0`;
    const data = [0, counter, 0, 0, 0, 0, 0, 0]; data[0] = computeE2ECrc('P01', data, 0, counter, P01);
    return `${time} 1 2A0 Rx d 8 ${data.map((value) => value.toString(16).padStart(2, '0')).join(' ')}`;
  })];
  const file = path.join(root, 'short.asc'); fs.writeFileSync(file, lines.join('\n') + '\n');
  const project = projectWith(P01);
  const doc = new RawLogDocument(vscode.Uri.file(file), file, project, 1, new PluginRegistry());
  try {
    await settle(doc);
    const timing = doc.frameTiming(undefined, 400, 1000).rows.find((item) => item.key === 's:672')!;
    assert.equal(timing.e2e?.count, 1);
    assert.deepEqual(timing.e2e?.issues.map((issue) => [Math.round(issue.time * 100), issue.kinds, issue.previous, issue.counter]), [[3, E2E_JUMP, 1, 4]]);
    const failed = doc.query({ offset: 0, limit: 100, filter: { e2eFailures: true } }, project, 1);
    assert.equal(failed.total, 1);
    assert.deepEqual(failed.rows.map((row) => [Math.round(row.time * 100), row.e2e?.kinds, row.e2e?.previous, row.e2e?.counter]), [[3, E2E_JUMP, 1, 4]]);
    assert.equal((await doc.lastFrames(1)).find((item) => item.row.canIdValue === 0x2a0)?.e2eFailures, 1);
  } finally { doc.dispose(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('E2E settings of a CAN ID are those of its network: checked on each channel with its own, and not where it has none', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigmixa-e2e-networks-')); const file = path.join(root, 'e2e.asc'); writeLog(file);
  const networks = [{ id: 'a', name: 'A', channels: [1] }, { id: 'b', name: 'B', channels: [2] }];
  const other = (e2e?: E2EConfig): ManualFrameDefinition => ({ ...frame(e2e), id: 'g', networkId: 'b', signals: frame().signals.map((item) => ({ ...item, id: `g-${item.id}` })) });
  const project: SigMixaProject = { ...emptyProject(), networks, frames: [frame(P01), other({ ...P01, crcSignalId: 'g-crc', counterSignalId: 'g-ctr', dataId: 0x456 })] };
  const doc = new RawLogDocument(vscode.Uri.file(file), file, project, 1, new PluginRegistry());
  const failed = (value: SigMixaProject, revision: number) => { const rows = doc.query({ offset: 0, limit: 200, filter: { e2eFailures: true } }, value, revision).rows; return [1, 2].map((channel) => rows.filter((row) => row.channel === channel).length); };
  try {
    await settle(doc); assert.deepEqual(failed(project, 1), [3, 50], 'another Data ID on channel 2');
    const without = { ...project, frames: [project.frames[0], other()] };
    await doc.rebuildSignals(without, 2, true); await doc.e2eReady(); assert.deepEqual(failed(without, 2), [3, 0]);
  } finally { doc.dispose(); fs.rmSync(root, { recursive: true, force: true }); }
});

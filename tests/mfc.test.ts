import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { expandHeatshrink, expandMfcFile, expandMfcToTemp, HeatshrinkDecoder, isMfcFileName, isMfeFileName, readMfcHeader, removeExpandedMfcFiles, type MfcExpandCheck } from '../src/parsers/mdf/mfc';
import { parseMdfFile } from '../src/parsers/mdf/parseMdf';
import { isLogFileName } from '../src/core/project/folderLevels';
import { mfcExpandMessage, RawLogDocument } from '../src/extension/editors/rawLogDocument';
import { PluginRegistry } from '../src/core/plugin/pluginHost';
import { emptyProject } from '../src/core/project/schema';
import { BitWriter, encodeHeatshrink, mfcFile } from './support/heatshrinkEncode';

const FIXTURE = 'tests/fixtures/canedge/sigmixa-basic.MFC';
const FIXTURE_SOURCE = 'sample/basic/sigmixa-basic.mf4';

function bits(build: (writer: BitWriter) => void): Buffer { const writer = new BitWriter(); build(writer); return writer.finish(); }
const literal = (writer: BitWriter, byte: number) => { writer.write(1, 1); writer.write(byte, 8); };
const reference = (writer: BitWriter, distance: number, length: number, windowBits = 8, lookaheadBits = 4) => { writer.write(0, 1); writer.write(distance - 1, windowBits); writer.write(length - 1, lookaheadBits); };

test('heatshrink: hand-made streams of literals and back references', () => {
  // "abc" then 6 bytes from 3 back (overlapping): 3 × 9 + 13 bits = 40 bits, five whole bytes.
  const abc = Buffer.from([0xb0, 0xd8, 0xac, 0x60, 0x25]);
  assert.deepEqual(abc, bits((w) => { literal(w, 0x61); literal(w, 0x62); literal(w, 0x63); reference(w, 3, 6); }));
  assert.equal(expandHeatshrink(abc, 8, 4).toString('latin1'), 'abcabcabc');
  // Before the start of the output the window holds zeros.
  assert.deepEqual([...expandHeatshrink(bits((w) => { reference(w, 4, 2); literal(w, 0x41); }), 8, 4)], [0, 0, 0x41]);
  // The longest copy (16 bytes with lookahead 4), and a wider window (11 bits: the index spans three bytes).
  assert.equal(expandHeatshrink(bits((w) => { literal(w, 0x7a); reference(w, 1, 16, 11, 4); }), 11, 4).toString('latin1'), 'z'.repeat(17));
  // Padding after the last tag (fewer bits than a tag) is not output.
  assert.equal(expandHeatshrink(bits((w) => { literal(w, 0x31); w.write(0, 7); }), 8, 4).toString('latin1'), '1');
  // A tag cut short by the end of the input ends the stream.
  assert.equal(expandHeatshrink(bits((w) => { literal(w, 0x31); literal(w, 0x32); }).subarray(0, 2), 8, 4).toString('latin1'), '1');
});

test('heatshrink: any split of the input into pieces expands the same; long outputs keep the window across flushes', () => {
  const data = Buffer.alloc(300_000);
  let seed = 1; const next = () => (seed = (seed * 1103515245 + 12345) >>> 0) >>> 24;
  for (let at = 0; at < data.length; at++) data[at] = at % 97 < 60 ? next() & 0x0f : data[Math.max(0, at - 200)];
  for (const [windowBits, lookaheadBits] of [[8, 4], [10, 4], [13, 6]]) {
    const stream = encodeHeatshrink(data, windowBits, lookaheadBits);
    assert.ok(stream.length < data.length, 'compressed');
    for (const piece of [1, 7, 1000, stream.length]) {
      const parts: Buffer[] = [];
      const decoder = new HeatshrinkDecoder(windowBits, lookaheadBits, (bytes) => parts.push(Buffer.from(bytes)), 4096);
      for (let at = 0; at < stream.length; at += piece) decoder.push(stream.subarray(at, at + piece));
      decoder.finish();
      assert.ok(Buffer.concat(parts).equals(data), `window ${windowBits}, lookahead ${lookaheadBits}, pieces of ${piece}`);
    }
  }
});

test('MFC header: read, and refused when it is not a CANedge compressed log', () => {
  assert.deepEqual(readMfcHeader(mfcFile(Buffer.alloc(0), { deviceId: 0x12345678, window: 512 })), { deviceId: 0x12345678, windowBits: 9, lookaheadBits: 4 });
  assert.throws(() => readMfcHeader(Buffer.from('MDF     4.11    ')), /Not a CANedge compressed log/);
  const wrong = mfcFile(Buffer.alloc(0)); wrong.write('Generic Fils', 0, 'latin1');
  assert.throws(() => readMfcHeader(wrong), /"Generic File"/);
  assert.throws(() => readMfcHeader(mfcFile(Buffer.alloc(0), { window: 1000 })), /window size 1000/);
  assert.throws(() => readMfcHeader(mfcFile(Buffer.alloc(0), { window: 1 << 20 })), /window size/);
  assert.throws(() => readMfcHeader(mfcFile(Buffer.alloc(0), { lookahead: 16 })), /lookahead 16/);
  assert.throws(() => readMfcHeader(mfcFile(Buffer.alloc(0), { lookahead: 0 })), /lookahead 0/);
  assert.ok(isMfcFileName('00000001.MFC') && isMfcFileName('a.mfc') && !isMfcFileName('a.mf4'));
  assert.ok(isMfeFileName('00000001.MFE') && !isMfeFileName('a.mfc'));
  assert.ok(isLogFileName('00000001.MFC'), 'found in the workspace as a log');
  assert.ok(!isLogFileName('00000001.MFE'));
});

test('MFC file: the fixture expands to its MF4 source and reads the same frames; damaged files are refused', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'sigmixa-mfc-test-'));
  try {
    const target = path.join(root, 'out.mf4');
    const result = await expandMfcFile(FIXTURE, target, { pieceBytes: 4099 });
    assert.equal(result.cancelled, false); assert.equal(result.header.windowBits, 10); assert.equal(result.header.lookaheadBits, 4);
    assert.ok(readFileSync(target).equals(readFileSync(FIXTURE_SOURCE)), 'byte for byte');

    // The footer (4 bytes) is not part of the stream: anything there is ignored.
    const footer = readFileSync(FIXTURE); footer.fill(0xff, footer.length - 4);
    writeFileSync(path.join(root, 'footer.MFC'), footer);
    await expandMfcFile(path.join(root, 'footer.MFC'), target);
    assert.ok(readFileSync(target).equals(readFileSync(FIXTURE_SOURCE)));

    const refused = async (name: string, bytes: Buffer, pattern: RegExp) => { writeFileSync(path.join(root, name), bytes); await assert.rejects(expandMfcFile(path.join(root, name), path.join(root, `${name}.mf4`)), pattern); };
    await refused('short.MFC', Buffer.from('Generic File'), /shorter than its header/);
    await refused('mf4.MFC', readFileSync(FIXTURE_SOURCE), /Not a CANedge compressed log/);
    await refused('empty.MFC', mfcFile(Buffer.alloc(0)), /holds no data/);
    await refused('other.MFC', mfcFile(encodeHeatshrink(Buffer.from('not an MF4 file at all, just some text that is long enough to flush'.repeat(4)), 10, 4)), /does not expand to an MF4 file/);
    // Cut off part way: what is there is expanded, and the MF4 reader reports the rest as missing (no hang, no crash).
    const cut = readFileSync(FIXTURE).subarray(0, 4000);
    writeFileSync(path.join(root, 'cut.MFC'), cut);
    const partial = await expandMfcFile(path.join(root, 'cut.MFC'), target);
    assert.ok(partial.bytesWritten > 0 && partial.bytesWritten < readFileSync(FIXTURE_SOURCE).length);

    // Cancelled: nothing is left behind.
    const controller = new AbortController(); controller.abort();
    assert.equal(await expandMfcToTemp(FIXTURE, { signal: controller.signal }), undefined);
    const expanded = await expandMfcToTemp(FIXTURE);
    assert.ok(expanded && existsSync(expanded.filePath)); assert.equal(path.basename(expanded!.filePath), 'sigmixa-basic.mf4');
    removeExpandedMfcFiles();
    assert.ok(!existsSync(path.dirname(expanded!.filePath)), 'removed when the extension ends');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an expanded copy whose removal is still running, or failed, is removed when the extension ends', async () => {
  const running = await expandMfcToTemp(FIXTURE);
  const removal = running!.remove();
  removeExpandedMfcFiles();
  assert.ok(!existsSync(path.dirname(running!.filePath)), 'removed although the removal had not ended');
  await removal;

  // A folder without write permission keeps its file (not so for root or on Windows).
  if (process.platform === 'win32' || process.getuid?.() === 0) return;
  const failed = await expandMfcToTemp(FIXTURE);
  const folder = path.dirname(failed!.filePath);
  try {
    chmodSync(folder, 0o500);
    await failed!.remove();
    assert.ok(existsSync(failed!.filePath), 'the removal failed');
    chmodSync(folder, 0o700);
    removeExpandedMfcFiles();
    assert.ok(!existsSync(folder), 'removed at the second try');
  } finally { if (existsSync(folder)) { chmodSync(folder, 0o700); rmSync(folder, { recursive: true, force: true }); } }
});

test('an .MFC log opens in the RAW log as its MF4 content; the expanded copy goes when the document closes', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'sigmixa-mfc-doc-'));
  (vscode.workspace as any).workspaceFolders = [{ uri: vscode.Uri.file(root) }];
  (vscode.workspace as any).getWorkspaceFolder = () => vscode.workspace.workspaceFolders![0];
  const file = path.join(root, '00000001.MFC'); writeFileSync(file, readFileSync(FIXTURE));
  const before = new Set(readdirSync(tmpdir()).filter((name) => name.startsWith('sigmixa-mfc-')));
  const doc = new RawLogDocument(vscode.Uri.file(file), file, emptyProject(), 1, new PluginRegistry());
  try {
    const summary = await doc.whenReady();
    assert.equal(summary.framesParsed, 3730); assert.equal(doc.readError, undefined);
    assert.equal(doc.fileName, '00000001.MFC'); assert.equal(doc.filePath, file, 'named and saved by the .MFC file');
    assert.ok(doc.signalCatalog().some((item) => item.source.type === 'mdf-channel'), 'measured signals are read too');
    assert.equal(readdirSync(tmpdir()).filter((name) => name.startsWith('sigmixa-mfc-') && !before.has(name)).length, 1);
  } finally { doc.dispose(); }
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(readdirSync(tmpdir()).filter((name) => name.startsWith('sigmixa-mfc-') && !before.has(name)).length, 0, 'removed on close');

  // A damaged file is reported as a read error that says why.
  const bad = path.join(root, 'bad.MFC'); writeFileSync(bad, Buffer.from('Generic File but nothing else here'));
  const failed = new RawLogDocument(vscode.Uri.file(bad), bad, emptyProject(), 1, new PluginRegistry());
  try { await failed.whenReady(); assert.match(failed.readError ?? '', /CANedge compressed log/); } finally { failed.dispose(); rmSync(root, { recursive: true, force: true }); }
});

/**
 * A crafted .MFC file that expands far more than a CANedge log: an MF4 start, then `references` back references of the
 * longest count (256 bytes with lookahead 8) to the byte before, 19 bits each (about 107 times).
 */
function bomb(references: number): Buffer {
  const stream = bits((w) => {
    for (const byte of Buffer.from('MDF     4.11    ', 'latin1')) literal(w, byte);
    for (let index = 0; index < references; index++) reference(w, 1, 256, 10, 8);
  });
  return mfcFile(stream, { lookahead: 8, window: 1024 });
}
const newTempFolders = (before: ReadonlySet<string>) => readdirSync(tmpdir()).filter((name) => name.startsWith('sigmixa-mfc-') && !before.has(name));
const plenty = async () => 1e15;

test('MFC guard: past 50 times its size the expansion asks; cancelled leaves nothing, allowed goes on to the end', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'sigmixa-mfc-guard-'));
  try {
    // About 10 MB from about 95 KB, at the default limit.
    const file = path.join(root, 'bomb.MFC'); writeFileSync(file, bomb(40_000));
    const before = new Set(readdirSync(tmpdir()).filter((name) => name.startsWith('sigmixa-mfc-')));
    const refused: MfcExpandCheck[] = [];
    assert.equal(await expandMfcToTemp(file, { confirm: async (check) => { refused.push(check); return false; }, freeSpace: plenty }), undefined);
    assert.equal(refused.length, 1); assert.equal(refused[0].reason, 'ratio');
    assert.ok(refused[0].bytesWritten > 50 * refused[0].totalBytes && refused[0].bytesWritten < 40_000 * 256, 'stopped part way');
    assert.deepEqual(newTempFolders(before), [], 'removed when cancelled');

    const allowed: MfcExpandCheck[] = [];
    const expanded = await expandMfcToTemp(file, { confirm: async (check) => { allowed.push(check); return true; }, freeSpace: plenty });
    try {
      assert.deepEqual(allowed.map((check) => check.reason), ['ratio'], 'asked once');
      assert.equal(expanded!.bytesWritten, 16 + 40_000 * 256);
    } finally { await expanded?.remove(); }

    // Without `confirm` it stops at the check.
    assert.equal(await expandMfcToTemp(file, { freeSpace: plenty }), undefined);
    assert.deepEqual(newTempFolders(before), []);
    // Cancelled while asking (the document closed): stopped even when the answer is to go on.
    const controller = new AbortController();
    const result = await expandMfcFile(file, path.join(root, 'out.mf4'), { signal: controller.signal, confirm: async () => { controller.abort(); return true; }, freeSpace: plenty });
    assert.equal(result.cancelled, true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('MFC guard: with little free disk space the expansion asks, again only after it drops further', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'sigmixa-mfc-guard-'));
  try {
    const target = path.join(root, 'out.mf4');
    const refused: MfcExpandCheck[] = [];
    const cancelled = await expandMfcFile(FIXTURE, target, { confirm: async (check) => { refused.push(check); return false; }, freeSpace: async () => 100 << 20 });
    assert.equal(cancelled.cancelled, true); assert.equal(cancelled.bytesWritten, 0, 'asked before the first write');
    assert.deepEqual(refused.map(({ reason, freeBytes }) => ({ reason, freeBytes })), [{ reason: 'disk', freeBytes: 100 << 20 }]);

    // Looked at again after each further MiB written (the output is written 4 MiB at a time): with a limit of 10 000
    // free bytes, asked at 9000, not at 7000 (it has not dropped another half of the limit), again at 3000.
    const file = path.join(root, 'bomb.MFC'); writeFileSync(file, bomb(40_000));
    const free = [9000, 7000, 3000]; const asked: MfcExpandCheck[] = [];
    const result = await expandMfcFile(file, target, { diskCheckBytes: 1 << 20, minFreeBytes: 10_000, freeSpace: async () => free.length > 1 ? free.shift() : free[0], confirm: async (check) => { asked.push(check); return true; } });
    assert.equal(result.cancelled, false); assert.equal(result.bytesWritten, 16 + 40_000 * 256);
    assert.deepEqual(asked.filter((check) => check.reason === 'disk').map((check) => check.freeBytes), [9000, 3000]);
    // The free space not known: no disk check.
    assert.equal((await expandMfcFile(FIXTURE, target, { freeSpace: async () => undefined })).cancelled, false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('MFC guard: a real CANedge-sized expansion is never asked about', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'sigmixa-mfc-guard-'));
  try {
    const asked: MfcExpandCheck[] = [];
    const result = await expandMfcFile(FIXTURE, path.join(root, 'out.mf4'), { confirm: async (check) => { asked.push(check); return true; }, freeSpace: plenty });
    assert.equal(result.cancelled, false); assert.deepEqual(asked, []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('MFC guard: the questions name the file, the limit and the sizes in GB', () => {
  const GB = 1024 ** 3; const base = { bytesRead: 0, totalBytes: 0 };
  const env = vscode.env as any; const language = env.language;
  try {
    env.language = 'ja';
    assert.equal(mfcExpandMessage('sample.MFC', { ...base, reason: 'ratio', bytesWritten: 2.1 * GB }), 'sample.MFC は元のサイズの 50 倍（2.1 GB）を超えて展開されています。CANedge のログとしては大きすぎます。展開を続けますか？');
    assert.equal(mfcExpandMessage('sample.MFC', { ...base, reason: 'disk', bytesWritten: 3.2 * GB, freeBytes: 0.9 * GB }), '空き容量が残り 0.9 GB です。sample.MFC の展開を続けますか？（展開済み 3.2 GB）');
    assert.match(mfcExpandMessage('sample.MFC', { ...base, reason: 'disk', bytesWritten: 0, freeBytes: 50 << 20 }), /残り 50\.0 MB です/, 'not shown as 0.0 GB');
  } finally { env.language = language; }
});

// Real CANedge logs, when they are there (external-samples/ is not in the repository): each expands and reads in full.
const external = 'external-samples/canedge';
const realLogs = existsSync(external) ? (readdirSync(external, { recursive: true }) as string[]).filter(isMfcFileName) : [];
test('real CANedge .MFC logs (local only)', { skip: realLogs.length ? false : 'no .MFC files under external-samples/canedge' }, async () => {
  const known = new Set([120014, 119951]);
  for (const name of realLogs) {
    const expanded = await expandMfcToTemp(path.join(external, name));
    try {
      let frames = 0; const errors: string[] = [];
      const summary = await parseMdfFile(expanded!.filePath, { sourceId: name, onFrames: (items) => { frames += items.length; }, onDiagnostics: (items) => { for (const item of items) if (item.severity === 'error') errors.push(item.message); } });
      assert.equal(summary.framesParsed, frames); assert.deepEqual(errors, [], name);
      assert.ok(known.has(frames), `${name}: ${frames} frames`);
    } finally { await expanded?.remove(); }
  }
});

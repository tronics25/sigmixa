import test from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { RawLogDocument } from '../src/extension/editors/rawLogDocument';
import { PluginRegistry } from '../src/core/plugin/pluginHost';
import { emptyProject, parseProjectJson, serializeProject } from '../src/core/project/schema';
import { concreteSignalId, indexJ1939, j1939CanId, j1939MatchKey, j1939Pgn, lookupFrameDefinition, matchJ1939, sharedSignalNames } from '../src/core/frame/j1939';
import { frameMatchesDefinition } from '../src/core/manual/manualDecoder';
import { validateFrameDefinition, type ManualFrameDefinition } from '../src/core/manual/manualDefinition';
import { parallelLoadSettings } from '../src/parsers/parallel/parallelLoad';
import type { CanFrame } from '../src/core/frame/canFrame';
import { conditionChoices } from '../src/webview/shared/conditionCompletion';
import { conditionProblem } from '../src/webview/shared/conditionInput';

function frame(id: string, canId: number, source?: number, name = 'EEC1'): ManualFrameDefinition {
  return { id, name, canId, extended: true, frameLength: 8, j1939: true, ...(source === undefined ? {} : { j1939Source: source }), origin: { type: 'manual' }, derivedSignals: [],
    signals: [{ id: `${id}-speed`, name: 'EngineSpeed', unit: 'rpm', byteOffset: 3, bitOffset: 0, lengthBits: 16, signedness: 'unsigned', byteOrder: 'little', conversion: { type: 'scale-offset', lsb: 0.125, lsbText: '0.125', offset: 0 } }] };
}
const received = (canId: number): CanFrame => ({ id: '1', sourceId: 's', timestamp: 0, canId, extended: true, direction: 'Rx', channel: 1, dlcCode: 8, dataLength: 8, data: new Uint8Array(8) });

test('J1939 PGN: PDU1 ignores the destination, PDU2 keeps the group extension, priority is ignored', () => {
  assert.equal(j1939Pgn(0x18eaff00), 0xea00);
  assert.equal(j1939Pgn(0x0cea2100), 0xea00);
  assert.equal(j1939Pgn(0x0cf00400), 0xf004);
  assert.equal(j1939Pgn(0x18f00400), j1939Pgn(0x0cf00400));
  assert.notEqual(j1939Pgn(0x18fef100), j1939Pgn(0x18fef200));
  assert.equal(j1939CanId(6, 0xf004, 0xfe), 0x18f004fe);
  assert.equal(j1939CanId(3, 0xea00, 0x21, 0x18ea5500), 0x0cea5521, 'a PDU1 group keeps the destination it had');
});

test('J1939 matching: a definition for the source beats the one for any source; duplicates match nothing', () => {
  const any = frame('any', 0x18f004fe); const engine = frame('engine', 0x0cf00400, 0x00);
  const index = indexJ1939([any, engine]);
  assert.equal(matchJ1939(index, 0x0cf00400), engine);
  assert.equal(matchJ1939(index, 0x18f00400), engine, 'priority does not matter');
  assert.equal(matchJ1939(index, 0x0cf00421), any);
  assert.equal(matchJ1939(index, 0x0cf00521), undefined);
  assert.equal(matchJ1939(indexJ1939([any, frame('any2', 0x0cf00422)]), 0x0cf00421), undefined, 'two for any source');
  assert.equal(matchJ1939(indexJ1939([engine, frame('engine2', 0x18f00400, 0)]), 0x0cf00400), undefined, 'two for one source');
  assert.equal(j1939MatchKey(any), j1939MatchKey(frame('other', 0x0cf00433)));
  assert.notEqual(j1939MatchKey(any), j1939MatchKey(engine));
  assert.equal(j1939MatchKey({ ...any, j1939: undefined }), undefined, 'a CAN ID Frame has no PGN key');
  assert.ok(frameMatchesDefinition(received(0x18f00400), engine));
  assert.ok(!frameMatchesDefinition(received(0x0cf00421), engine), 'another source');
  assert.ok(frameMatchesDefinition(received(0x0cf00421), any));
  assert.ok(!frameMatchesDefinition({ ...received(0x400), extended: false }, frame('std', 0x400)), 'a standard frame never matches by PGN');
  const map = new Map([[`e:${any.canId}`, any], [`e:${engine.canId}`, engine]]);
  assert.equal(lookupFrameDefinition(map, 0x400, false), undefined);
  assert.equal(lookupFrameDefinition(map, 0x0cf00421, true)!.signals[0].id, concreteSignalId('any-speed', 0x0cf00421));
  assert.equal(lookupFrameDefinition(map, 0x0cf00421, true)!.signals[0].id, 'any-speed@0CF00421');
  assert.equal(lookupFrameDefinition(map, 0x18f00400, true)!.signals[0].id, 'engine-speed@18F00400', 'its source with another priority');
});

test('J1939 source: saved and read back, older files unchanged, range checked', () => {
  const project = { ...emptyProject(), frames: [frame('a', 0x0cf00400, 0), frame('b', 0x18f004fe)] };
  const restored = parseProjectJson(JSON.stringify(serializeProject(project)));
  assert.equal(restored.frames[0].j1939Source, 0);
  assert.ok(!('j1939Source' in restored.frames[1]));
  const json = JSON.parse(JSON.stringify(serializeProject(project))) as { frames: { j1939Source?: number }[] }; json.frames[0].j1939Source = 300;
  assert.ok(!('j1939Source' in parseProjectJson(JSON.stringify(json)).frames[0]), 'an invalid source is dropped');
  assert.ok(validateFrameDefinition({ ...frame('c', 0x0cf00400), j1939Source: 256 }).diagnostics.some((item) => item.code === 'FRAME_J1939_SOURCE'));
  assert.ok(validateFrameDefinition(frame('d', 0x0cf00400, 0xff)).valid);
});

/** A log with EEC1 from two sources, and a definition for any source. */
function writeLog(root: string, count: number): string {
  const file = path.join(root, 'eec1.asc');
  const lines = ['base hex timestamps absolute'];
  for (let index = 0; index < count; index++) {
    const value = (4000 + index * 8) & 0xffff; const bytes = ['00', '00', '00', (value & 0xff).toString(16).padStart(2, '0'), (value >> 8).toString(16).padStart(2, '0'), '00', '00', '00'].join(' ');
    lines.push(`${(index * 0.01).toFixed(6)} 1 ${index % 3 ? '0CF00400' : '0CF00421'}x Rx d 8 ${bytes}`);
  }
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
  return file;
}

for (const onWorkers of [false, true]) test(`per-source split: each CAN ID of an any-source J1939 definition gets Signals of its own (${onWorkers ? 'workers' : 'main thread'})`, async () => {
  const saved = { ...parallelLoadSettings };
  if (onWorkers) Object.assign(parallelLoadSettings, { minBytes: 0, ascRangeBytes: 3000, workers: 3, minStoredFrames: 0, storedPieceFrames: 250, workerScript: path.join(__dirname, 'logWorker.js') });
  else Object.assign(parallelLoadSettings, { minBytes: Infinity, minStoredFrames: Infinity });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigmixa-j1939-split-'));
  const count = 3000;
  const file = writeLog(root, count);
  const definition = frame('eec1', 0x18f004fe);
  const project = { ...emptyProject(), frames: [definition] };
  const doc = new RawLogDocument(vscode.Uri.file(file), file, project, 1, new PluginRegistry());
  try {
    await doc.whenReady();
    const check = () => {
      const fromEngine = concreteSignalId('eec1-speed', 0x0cf00400); const fromOther = concreteSignalId('eec1-speed', 0x0cf00421);
      assert.equal(doc.signalTablePage([fromEngine], 0, 10).total, count - Math.ceil(count / 3));
      assert.equal(doc.signalTablePage([fromOther], 0, 10).total, Math.ceil(count / 3));
      assert.equal(doc.signalTablePage(['eec1-speed'], 0, 10).total, 0);
      assert.equal(doc.signalTablePage([fromOther], 0, 1).rows[0].values.get(fromOther)?.value, 4000 * 0.125);
      assert.equal(doc.signalTablePage([fromEngine], 0, 1).rows[0].values.get(fromEngine)?.value, 4008 * 0.125);
      assert.deepEqual(doc.signalCatalog().filter((item) => item.id.startsWith('eec1')).map((item) => [item.id, item.name]), [[fromOther, 'EngineSpeed (0CF00421)'], [fromEngine, 'EngineSpeed (0CF00400)']]);
      assert.deepEqual(doc.query({ offset: 0, limit: 2, filter: {} }, project, 1).rows.map((row) => row.name), ['EEC1 (0CF00421)', 'EEC1 (0CF00400)']);
    };
    check();
    // Decoded again (on workers when allowed): the same Signals.
    await doc.rebuildSignals({ ...project, frames: [{ ...definition, comment: 'again' }, frame('other', 0x123, undefined, 'Other')] }, 2, true);
    check();
  } finally { doc.dispose(); fs.rmSync(root, { recursive: true, force: true }); Object.assign(parallelLoadSettings, saved); }
});

test('per-source split keeps the definition\'s own Signals for its own CAN ID, and one CAN ID keeps the plain name', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigmixa-j1939-one-'));
  const file = path.join(root, 'one.asc');
  fs.writeFileSync(file, 'base hex timestamps absolute\n0 1 18F004FEx Rx d 8 00 00 00 20 00 00 00 00\n1 1 18F004FEx Rx d 8 00 00 00 40 00 00 00 00\n');
  const project = { ...emptyProject(), frames: [frame('eec1', 0x18f004fe)] };
  const doc = new RawLogDocument(vscode.Uri.file(file), file, project, 1, new PluginRegistry());
  try {
    await doc.whenReady();
    assert.equal(doc.signalTablePage(['eec1-speed'], 0, 10).total, 2);
    assert.deepEqual(doc.signalCatalog().map((item) => item.name), ['EngineSpeed']);
    assert.deepEqual(doc.query({ offset: 0, limit: 2, filter: {} }, project, 1).rows.map((row) => row.name), ['EEC1', 'EEC1']);
  } finally { doc.dispose(); fs.rmSync(root, { recursive: true, force: true }); }
});

/** The names each screen and file shows for the Signals of a log, in the order of `ids`. */
async function shownNames(root: string, ids: string[], frames: ManualFrameDefinition[], file = writeLog(root, 30)) {
  const doc = new RawLogDocument(vscode.Uri.file(file), file, { ...emptyProject(), frames }, 1, new PluginRegistry());
  try {
    await doc.whenReady();
    const csv = path.join(root, 'out.csv'); await doc.prepareSignalCsv(ids)(csv);
    const catalog = new Map(doc.signalCatalog().map((item) => [item.id, item.name]));
    return {
      catalog: ids.map((id) => catalog.get(id)),
      graph: doc.signalSeries(ids, undefined).series.map((item) => item.definition.name),
      distribution: doc.distribution(ids, undefined, 10).rows.map((row) => row.name),
      copied: doc.selectedSignalRowsText([{ start: 0, end: 0 }], ids, true).text.split('\r\n')[0].split('\t').slice(1),
      csv: fs.readFileSync(csv, 'utf8').split('\n')[0].replace(/^\uFEFF/, '').split(',').slice(1),
      conditions: doc.conditionNames().filter((item) => !item.absent).map((item) => item.name), canIds: doc.receivedSignalCanIds(),
    };
  } finally { doc.dispose(); }
}

test('Signals of one name from several CAN IDs are told apart by the CAN ID on every screen; other names stay as they are', async () => {
  const saved = { ...parallelLoadSettings }; Object.assign(parallelLoadSettings, { minBytes: Infinity });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigmixa-j1939-names-'));
  try {
    const unit = (names: string[]) => names.map((name) => `${name} (rpm)`);
    const plain = ['EngineSpeed', 'EngineSpeed']; const apart = ['EngineSpeed (0CF00400)', 'EngineSpeed (0CF00421)'];
    // One definition for any source, received with two CAN IDs.
    const any = await shownNames(root, [concreteSignalId('eec1-speed', 0x0cf00400), concreteSignalId('eec1-speed', 0x0cf00421)], [frame('eec1', 0x18f004fe)]);
    assert.deepEqual([any.catalog, any.graph, any.distribution, any.copied, any.csv], [apart, apart, apart, unit(apart), unit(apart)]);
    assert.deepEqual(any.conditions, plain, 'conditions are written as before');
    // A definition per source, with Frame names of their own and the same Signal name. Columns of a CSV file keep their names.
    const two = await shownNames(root, ['a-speed', 'b-speed'], [frame('a', 0x0cf00400, 0, 'EEC1 Engine'), frame('b', 0x0cf00421, 0x21, 'EEC1 Retarder')]);
    assert.deepEqual([two.catalog, two.graph, two.distribution, two.copied, two.csv], [apart, apart, apart, unit(apart), unit(plain)]);
    // Names that differ, and a Frame matched by its CAN ID, stay as they are.
    const second = frame('b', 0x0cf00421, 0x21, 'EEC1 Retarder'); const renamed = { ...second, signals: [{ ...second.signals[0], name: 'RetarderSpeed' }] };
    const different = await shownNames(root, ['a-speed', 'b-speed'], [frame('a', 0x0cf00400, 0, 'EEC1 Engine'), renamed]);
    assert.deepEqual([different.catalog, different.graph, different.csv], [['EngineSpeed', 'RetarderSpeed'], ['EngineSpeed', 'RetarderSpeed'], unit(['EngineSpeed', 'RetarderSpeed'])]);
    const exact = await shownNames(root, ['a-speed', 'b-speed'], [{ ...frame('a', 0x0cf00400), j1939: undefined }, { ...frame('b', 0x0cf00421), j1939: undefined }]);
    assert.deepEqual([exact.catalog, exact.graph], [plain, plain]);
    // Compared logs, each with one CAN ID of that name: apart only when the CAN IDs differ.
    const names = (canId: number) => new Map([['EngineSpeed', new Set([canId])]]);
    assert.deepEqual([...sharedSignalNames([names(0x0cf00400), names(0x0cf00421)])], ['EngineSpeed']);
    assert.deepEqual([...sharedSignalNames([names(0x0cf00400), names(0x0cf00400)])], []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); Object.assign(parallelLoadSettings, saved); }
});

test('a condition names a Signal of one CAN ID by it; the Frame name or the name alone stands for every CAN ID', async () => {
  const saved = { ...parallelLoadSettings }; Object.assign(parallelLoadSettings, { minBytes: Infinity });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigmixa-j1939-condition-'));
  const file = writeLog(root, 30);
  const project = { ...emptyProject(), frames: [frame('eec1', 0x18f004fe), { ...frame('ccvs', 0x18fef100), name: 'CCVS', signals: [{ ...frame('x', 0).signals[0], id: 'ccvs-speed', name: 'WheelSpeed' }] }] };
  const doc = new RawLogDocument(vscode.Uri.file(file), file, project, 1, new PluginRegistry());
  try {
    await doc.whenReady();
    const names = doc.conditionNames();
    assert.deepEqual(conditionChoices('[Eng', 4, names)!.items.map((item) => [item.insert, item.detail]), [
      ['[EngineSpeed]', '0CF00421, 0CF00400 · rpm'], ['[0CF00421].[EngineSpeed]', '0CF00421 · rpm'], ['[0CF00400].[EngineSpeed]', '0CF00400 · rpm']], 'all of them first, then each by its CAN ID');
    assert.equal(conditionProblem('[0CF00421].[EngineSpeed] > 0', names), undefined);
    assert.equal(conditionProblem('[0xCF00421].[EngineSpeed] > 0', names), undefined);
    const list = (condition: string) => doc.query({ offset: 0, limit: 100, filter: { condition } }, project, 1).rows;
    for (const all of ['[EngineSpeed] > 0', '[EEC1].[EngineSpeed] > 0']) {
      assert.equal(conditionProblem(all, names), undefined);
      assert.deepEqual(new Set(list(all).map((row) => row.canIdValue)), new Set([0x0cf00400, 0x0cf00421]), all);
    }
    const rows = list('[0CF00421].[EngineSpeed] > 0');
    assert.equal(rows.length, 10); assert.ok(rows.every((row) => row.canIdValue === 0x0cf00421));
  } finally { doc.dispose(); fs.rmSync(root, { recursive: true, force: true }); Object.assign(parallelLoadSettings, saved); }
});

test('a condition still finds a J1939 Signal by Frame name when one CAN ID has it', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigmixa-j1939-one-name-'));
  const file = path.join(root, 'one.asc');
  fs.writeFileSync(file, 'base hex timestamps absolute\n0 1 0CF00400x Rx d 8 00 00 00 20 00 00 00 00\n');
  const project = { ...emptyProject(), frames: [frame('eec1', 0x18f004fe)] };
  const doc = new RawLogDocument(vscode.Uri.file(file), file, project, 1, new PluginRegistry());
  try {
    await doc.whenReady();
    const names = doc.conditionNames();
    assert.deepEqual(names.map((name) => `[${name.frame}].[${name.name}]`), ['[EEC1].[EngineSpeed]']);
    assert.equal(conditionProblem('[EEC1].[EngineSpeed] > 0', names), undefined);
    assert.equal(conditionProblem('[EngineSpeed] > 0', names), undefined);
    assert.equal(conditionProblem('[0CF00400].[EngineSpeed] > 0', names), undefined);
  } finally { doc.dispose(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('DBC: SigMixaJ1939Source round-trips; without it the source is inferred from Frames of one PGN', async () => {
  const { importDbc, exportDbc } = await import('../src/core/dbc/dbc');
  const lines = (frames: string[], extra: string[] = []) => ['BU_: E1 E2', ...frames, 'BA_DEF_ BO_ "VFrameFormat" ENUM "StandardCAN","ExtendedCAN","reserved","J1939PG";', 'BA_DEF_DEF_ "VFrameFormat" "J1939PG";', ...extra].join('\n');
  const bo = (canId: number, name: string) => [`BO_ ${(canId | 0x80000000) >>> 0} ${name}: 8 E1`, ' SG_ Speed : 24|16@1+ (0.125,0) [0|8031] "rpm" E2'];
  // Two Frames of one PGN from two sources: each its own source. One alone: any source.
  const inferred = importDbc(lines([...bo(0x0cf00400, 'EEC1_Engine'), ...bo(0x0cf00421, 'EEC1_Retarder'), ...bo(0x18fef1fe, 'CCVS1')])).frames;
  assert.deepEqual(inferred.map((frame) => [frame.name, frame.j1939Source]), [['EEC1_Engine', 0], ['EEC1_Retarder', 0x21], ['CCVS1', undefined]]);
  // The attribute wins: -1 is any source.
  const stored = importDbc(lines([...bo(0x0cf00400, 'A'), ...bo(0x0cf00421, 'B')], ['BA_DEF_ BO_ "SigMixaJ1939Source" INT -1 255;', 'BA_DEF_DEF_ "SigMixaJ1939Source" -1;', `BA_ "SigMixaJ1939Source" BO_ ${(0x0cf00421 | 0x80000000) >>> 0} -1;`, `BA_ "SigMixaJ1939Source" BO_ ${(0x0cf00400 | 0x80000000) >>> 0} 0;`])).frames;
  assert.deepEqual(stored.map((frame) => frame.j1939Source), [0, undefined]);
  assert.ok(!stored[0].attributes || !('SigMixaJ1939Source' in stored[0].attributes), 'kept as the field, not an attribute');
  // Export: a source in the CAN ID (any source keeps the CAN ID as imported), the attribute only for a Frame with a source, ProtocolType J1939.
  const frames = [{ ...inferred[0] }, { ...inferred[2], canId: 0x18fef100 }, { ...inferred[1], j1939Source: 0x33 }];
  const text = exportDbc(frames, {}).text;
  assert.match(text, /BA_ "ProtocolType" "J1939";/);
  assert.match(text, new RegExp(`BO_ ${(0x0cf00400 | 0x80000000) >>> 0} EEC1_Engine`));
  assert.match(text, new RegExp(`BO_ ${(0x18fef100 | 0x80000000) >>> 0} CCVS1`));
  assert.match(text, new RegExp(`BO_ ${(0x0cf00433 | 0x80000000) >>> 0} EEC1_Retarder`));
  assert.match(text, /BA_DEF_ BO_ +"SigMixaJ1939Source" INT -1 255;/);
  assert.equal((text.match(/BA_ "SigMixaJ1939Source"/g) ?? []).length, 2);
  const again = importDbc(text).frames;
  assert.deepEqual(again.map((frame) => [frame.name, frame.j1939, frame.j1939Source, frame.canId.toString(16)]), [['EEC1_Engine', true, 0, 'cf00400'], ['CCVS1', true, undefined, '18fef100'], ['EEC1_Retarder', true, 0x33, 'cf00433']]);
  assert.equal(importDbc(text).database.attributes?.ProtocolType, 'J1939');
  // A DBC without SigMixa Frames of a source writes no definition.
  assert.doesNotMatch(exportDbc([inferred[2]], {}).text, /SigMixaJ1939Source/);
  // ProtocolType J1939 without Frame formats: extended Frames are J1939.
  const network = importDbc(['BU_: E1', ...bo(0x18fef1fe, 'CCVS1'), 'BO_ 256 Std: 8 E1', 'BA_DEF_ "ProtocolType" STRING;', 'BA_ "ProtocolType" "J1939";'].join('\n')).frames;
  assert.deepEqual(network.map((frame) => Boolean(frame.j1939)), [true, false]);
});

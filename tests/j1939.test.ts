import test from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { RawLogDocument } from '../src/extension/editors/rawLogDocument';
import { PluginRegistry } from '../src/core/plugin/pluginHost';
import { emptyProject, parseProjectJson, serializeProject } from '../src/core/project/schema';
import { concreteSignalId, indexJ1939, j1939CanId, j1939MatchKey, j1939Pgn, lookupFrameDefinition, matchJ1939 } from '../src/core/frame/j1939';
import { frameMatchesDefinition } from '../src/core/manual/manualDecoder';
import { validateFrameDefinition, type ManualFrameDefinition } from '../src/core/manual/manualDefinition';
import { parallelLoadSettings } from '../src/parsers/parallel/parallelLoad';
import type { CanFrame } from '../src/core/frame/canFrame';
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

test('a condition names a Signal of a shared J1939 Frame name by its CAN ID; the name alone is ambiguous', async () => {
  const saved = { ...parallelLoadSettings }; Object.assign(parallelLoadSettings, { minBytes: Infinity });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigmixa-j1939-condition-'));
  const file = writeLog(root, 30);
  const project = { ...emptyProject(), frames: [frame('eec1', 0x18f004fe), { ...frame('ccvs', 0x18fef100), name: 'CCVS', signals: [{ ...frame('x', 0).signals[0], id: 'ccvs-speed', name: 'WheelSpeed' }] }] };
  const doc = new RawLogDocument(vscode.Uri.file(file), file, project, 1, new PluginRegistry());
  try {
    await doc.whenReady();
    const names = doc.conditionNames();
    assert.deepEqual(names.filter((name) => !name.alias).map((name) => `[${name.frame}].[${name.name}]`).sort(), ['[0CF00400].[EngineSpeed]', '[0CF00421].[EngineSpeed]'], 'offered by CAN ID');
    assert.equal(conditionProblem('[0CF00421].[EngineSpeed] > 0', names), undefined);
    assert.equal(conditionProblem('[0xCF00421].[EngineSpeed] > 0', names), undefined);
    assert.match(conditionProblem('[EEC1].[EngineSpeed] > 0', names)?.message ?? '', /0CF004/, 'ambiguous, with the CAN ID forms to choose');
    const rows = doc.query({ offset: 0, limit: 100, filter: { condition: '[0CF00421].[EngineSpeed] > 0' } }, project, 1).rows;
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
    assert.deepEqual(names.filter((name) => !name.alias).map((name) => `[${name.frame}].[${name.name}]`), ['[EEC1].[EngineSpeed]']);
    assert.equal(conditionProblem('[EEC1].[EngineSpeed] > 0', names), undefined);
    assert.equal(conditionProblem('[EngineSpeed] > 0', names), undefined);
    assert.equal(conditionProblem('[0CF00400].[EngineSpeed] > 0', names), undefined);
  } finally { doc.dispose(); fs.rmSync(root, { recursive: true, force: true }); }
});

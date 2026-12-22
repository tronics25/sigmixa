import test from 'node:test';
import assert from 'node:assert/strict';
import { exportDbc, importDbc } from '../src/core/dbc/dbc';
import type { CanFrame } from '../src/core/frame/canFrame';
import { j1939Pgn, lookupFrameDefinition } from '../src/core/frame/j1939';
import { decodeManualFrame } from '../src/core/manual/manualDecoder';
import { validateFrameDefinition, type ManualFrameDefinition } from '../src/core/manual/manualDefinition';
import { previewDecode } from '../src/core/manual/framePreview';
import { FramePacker } from '../src/parsers/parallel/packedFrames';
import { ChunkDecoder } from '../src/parsers/parallel/chunkDecoder';
import { emptyProject, parseProjectJson, serializeProject } from '../src/core/project/schema';
import { manualAnalysisDelta } from '../src/core/project/analysisDelta';

function received(canId: number, bytes: number[], extended = false): CanFrame {
  return { id: '1', sourceId: 'sample', timestamp: 1, canId, extended, direction: 'Rx', channel: 1, dlcCode: bytes.length,
    dataLength: bytes.length, data: Uint8Array.from(bytes) };
}

test('J1939 PGN matching handles PDU1 and PDU2, exact definitions and ambiguous fallbacks in the worker', () => {
  const imported = importDbc([
    'BU_: ECU',
    `BO_ ${(0x18f00400 | 0x80000000) >>> 0} Engine: 1 ECU`,
    ' SG_ Speed : 0|8@1+ (1,0) [0|255] "" ECU',
    'BA_DEF_ BO_ "VFrameFormat" ENUM "StandardCAN","ExtendedCAN","J1939PG";',
    'BA_DEF_DEF_ "VFrameFormat" "J1939PG";',
  ].join('\n'));
  const definition = imported.frames[0];
  assert.equal(definition.j1939, true);
  assert.equal(j1939Pgn(0x18ea80aa), j1939Pgn(0x0cea55bb));
  assert.notEqual(j1939Pgn(0x18f004aa), j1939Pgn(0x18f005aa));
  const alternative = received(0x0cf00455, [17], true);
  const fallback = received(0x0cf00411, [25], true);
  const otherPgn = received(0x0cf00555, [99], true);
  const exact = { ...definition, id: 'exact', attributes: undefined, j1939: undefined, canId: alternative.canId,
    signals: [{ ...definition.signals[0], id: 'exact-speed' }] };
  const index = new Map([[`e:${definition.canId}`, definition], [`e:${exact.canId}`, exact]]);
  assert.equal(lookupFrameDefinition(index, alternative.canId, true), exact);
  const concrete = lookupFrameDefinition(index, fallback.canId, true)!;
  assert.equal(concrete.canId, fallback.canId);
  assert.equal(concrete.signals[0].id, `${definition.signals[0].id}@0CF00411`);
  assert.equal(lookupFrameDefinition(index, fallback.canId, true), concrete, 'made once per CAN ID');
  assert.equal(lookupFrameDefinition(index, definition.canId, true), definition, 'its own CAN ID keeps its Signal IDs');
  assert.equal(lookupFrameDefinition(index, fallback.canId, false), undefined);
  assert.equal(lookupFrameDefinition(new Map([[`e:${definition.canId}`, definition], ['e:7', { ...definition, canId: fallback.canId + 1 }]]), fallback.canId, true), undefined);
  assert.equal(decodeManualFrame(fallback, definition).decoded[0].sample.value, 25);
  const packer = new FramePacker();
  for (const frame of [alternative, fallback, otherPgn]) packer.push(frame);
  const result = new ChunkDecoder({ definitions: [definition, exact], signalIds: [definition.signals[0].id, exact.signals[0].id], pluginKeys: [] }).decode(packer.finish());
  assert.deepEqual([...result.rowFrames], [0]);
  assert.deepEqual([...result.signals], [1]);
  assert.deepEqual([...result.values], [17]);
  assert.deepEqual([...result.mainFrames], [1], 'a new CAN ID of the PGN is left to the main thread');
  const plain = { ...definition, attributes: undefined, j1939: undefined };
  assert.equal(manualAnalysisDelta({ ...emptyProject(), frames: [plain] }, { ...emptyProject(), frames: [definition] }), undefined);
  const exported = exportDbc([definition, exact], imported.database).text;
  assert.deepEqual(importDbc(exported).frames.map(frame => Boolean(frame.j1939)), [true, false]);
});

test('compound ACTIVE WHEN follows same-frame labels and nested MUX across save and DBC round trips', () => {
  const { frames, database } = importDbc([
    'BU_: ECU', 'BO_ 100 Position: 4 ECU',
    ' SG_ Mode M : 0|4@1+ (2,0) [0|30] "" ECU',
    ' SG_ Inner m1M : 4|4@1+ (1,0) [0|15] "" ECU',
    ' SG_ ValidPosition : 8|8@1+ (1,0) [0|255] "" ECU',
    ' SG_ Longitude m2 : 16|16@1+ (1,0) [0|65535] "" ECU',
    'VAL_ 100 ValidPosition 0 "OFF" 1 "ON";',
    'SG_MUL_VAL_ 100 Inner Mode 1-1;',
    'SG_MUL_VAL_ 100 Longitude Inner 2-2;',
  ].join('\n'));
  const activeWhen = '[ValidPosition] == `ON` and [Mode] == 1';
  const frame: ManualFrameDefinition = { ...frames[0], signals: frames[0].signals.map(signal =>
    signal.name === 'Longitude' ? { ...signal, activeWhen } : signal) };
  assert.equal(validateFrameDefinition(frame).valid, true);
  const project = parseProjectJson(JSON.stringify(serializeProject({ ...emptyProject(), database, frames: [frame] })));
  const exported = exportDbc(project.frames, project.database);
  assert.deepEqual(exported.diagnostics.map(item => item.code), ['DBC_ACTIVE_WHEN_EXTENSION']);
  const reopened = importDbc(exported.text).frames[0];
  assert.equal(reopened.signals.find(signal => signal.name === 'Longitude')?.activeWhen, activeWhen);
  const good = [0x21, 1, 9, 0];
  const bad = [[0x21, 0, 8, 0], [0x22, 1, 8, 0], [0x31, 1, 8, 0], [0x21]];
  const names = (bytes: number[]) => decodeManualFrame(received(100, bytes), reopened).decoded.map(item => item.signal.name);
  assert.ok(names(good).includes('Longitude'));
  for (const bytes of bad) {
    assert.ok(!names(bytes).includes('Longitude'));
    assert.equal(previewDecode(reopened, Uint8Array.from(bytes)).find(item => item.signal.name === 'Longitude')?.status, 'inactive');
  }
  const cyclic = { ...frame, signals: frame.signals.map(signal => signal.name === 'ValidPosition' ? { ...signal, activeWhen: '[Longitude] == 9' } : signal) };
  assert.ok(validateFrameDefinition(cyclic).diagnostics.some(item => item.code === 'SIGNAL_ACTIVE_WHEN_CYCLE'));
});

// A PGN below F0 taken for one destination address (1801 = PGN 1800 to 01), beside the same PGN for any.
import test from 'node:test';
import assert from 'node:assert/strict';
import { exportDbc, importDbc } from '../src/core/dbc/dbc';
import { FrameDefinitions } from '../src/core/frame/definitionSet';
import { frameIdText } from '../src/core/frame/frameTags';
import { j1939Destination, withDestination } from '../src/core/frame/j1939';
import { frameMatchesDefinition } from '../src/core/manual/manualDecoder';
import type { ManualFrameDefinition } from '../src/core/manual/manualDefinition';
import { overrideAbove, overrideTemplate, resolveGroupProject } from '../src/core/project/analysisGroups';
import { frameConflicts } from '../src/core/project/networkConflicts';
import { changedCanIds, followNodeAddresses } from '../src/core/project/nodeSources';
import { emptyProject, parseProjectJson, serializeProject, type SigMixaProject } from '../src/core/project/schema';
import { ChunkDecoder } from '../src/parsers/parallel/chunkDecoder';
import { FramePacker } from '../src/parsers/parallel/packedFrames';

const signal = (id: string) => ({ id, name: id, unit: '', byteOffset: 0, bitOffset: 0, lengthBits: 8, signedness: 'unsigned', byteOrder: 'little', conversion: { type: 'scale-offset', lsb: 1, lsbText: '1', offset: 0 } }) as ManualFrameDefinition['signals'][number];
const pgn = (id: string, canId: number, extra: Partial<ManualFrameDefinition> = {}): ManualFrameDefinition => ({ id, name: id, canId, extended: true, frameLength: 8, j1939: true, signals: [signal(`${id}-s`)], ...extra });
const TO_00 = { destinationAddress: 0 } as const;
const project = (frames: ManualFrameDefinition[], own?: ManualFrameDefinition[]): SigMixaProject => ({ ...emptyProject(), frames, ...(own ? { analysisGroups: [{ id: 'g', name: 'g', sourcePaths: [], frames: own }] } : {}) });
const matched = (value: SigMixaProject, ids: number[]) => { const set = new FrameDefinitions(value); return ids.map((id) => set.lookup(id, true, 1)?.id); };
const kinds = (frames: ManualFrameDefinition[]) => frameConflicts(project(frames)).map((item) => item.kind);

test('the destination is read from the CAN ID: 00 and FE are any, 00 alone is said beside it, and from F0 there is none', () => {
  assert.deepEqual([0x181801fe, 0x181800fe, 0x1818fefe, 0x1818fffe, 0x18ff01fe].map((id) => j1939Destination({ canId: id })), [1, undefined, undefined, 0xff, undefined]);
  assert.equal(j1939Destination({ canId: 0x181800fe, ...TO_00 }), 0);
  assert.deepEqual([undefined, 0xfe, 0, 1, 0xff].map((address) => { const next = withDestination(0x18180521, address); return [next.canId.toString(16), next.destinationAddress]; }), [['18180021', undefined], ['18180021', undefined], ['18180021', 0], ['18180121', undefined], ['1818ff21', undefined]]);
  assert.deepEqual([pgn('a', 0x181801fe), pgn('a', 0x181800fe), pgn('a', 0x181800fe, TO_00), pgn('a', 0x1818fffe), pgn('a', 0x18ff01fe)].map(frameIdText), ['1800 DA 01', '1800', '1800 DA 00', '1800 DA FF', 'FF01']);
});

test('one destination goes before any, whatever the order; a source it is not for goes to the PGN for any', () => {
  const any = pgn('any', 0x181800fe); const one = pgn('one', 0x18180103); const zero = pgn('zero', 0x181800fe, TO_00); const all = pgn('all', 0x1818fffe);
  for (const frames of [[any, one, zero, all], [all, zero, one, any]]) {
    assert.deepEqual(kinds(frames), []);
    assert.deepEqual(matched(project(frames), [0x18180103, 0x0c180103, 0x18180104, 0x18180203, 0x18180003, 0x181800fe, 0x1818ff03]), ['one', 'one', 'any', 'any', 'zero', 'zero', 'all']);
  }
  assert.deepEqual(matched(project([one]), [0x18180103, 0x18180203]), ['one', undefined]);
  // As other tools write it: 00 in the CAN ID, for any destination, beside one for 00.
  const read = pgn('read', 0x18180003); const nodes = [read, pgn('zero', 0x18180003, TO_00)];
  for (const frames of [nodes, [...nodes].reverse()]) { assert.deepEqual(kinds(frames), []); assert.deepEqual(matched(project(frames), [0x18180003, 0x18180103, 0x18180004]), ['zero', 'read', undefined]); }
  const received = (canId: number) => ({ canId, extended: true }) as Parameters<typeof frameMatchesDefinition>[0];
  assert.deepEqual([0x18180104, 0x18180204].map((id) => frameMatchesDefinition(received(id), one)), [true, false]); assert.equal(frameMatchesDefinition(received(0x18180204), any), true);
});

test('two Frames are the same only with the PGN, the destination and a source in common', () => {
  assert.deepEqual(kinds([pgn('a', 0x181800fe), pgn('b', 0x181801fe)]), []); assert.deepEqual(kinds([pgn('a', 0x18180103), pgn('b', 0x18180104)]), []);
  assert.ok(kinds([pgn('a', 0x181801fe), pgn('b', 0x0c1801fe)]).includes('pgn')); assert.ok(kinds([pgn('a', 0x181800fe), pgn('b', 0x1818fefe)]).includes('pgn'), 'FE is any, as 00 is');
  assert.ok(kinds([pgn('a', 0x181800fe, TO_00), pgn('b', 0x0c1800fe, TO_00)]).includes('pgn'));
});

test('a group\'s 1801 stands beside 1800 above and overrides only 1801', () => {
  const own = pgn('own', 0x181801fe); const beside = project([pgn('any', 0x181800fe)], [own]);
  assert.equal(overrideAbove(beside, 'g', own), undefined); assert.deepEqual(matched(resolveGroupProject(beside, 'g'), [0x18180105, 0x18180205]), ['own', 'any']);
  const over = project([pgn('any', 0x181800fe), pgn('one', 0x0c1801fe)], [own]);
  assert.equal(overrideAbove(over, 'g', own)?.id, 'one'); assert.deepEqual(matched(resolveGroupProject(over, 'g'), [0x18180105, 0x0c180105, 0x18180205]), ['own', 'own', 'any']);
  // Destination 00 alone and any have one CAN ID here, and are still two Frames.
  const zero = pgn('own', 0x181800fe, TO_00); const same = project([pgn('any', 0x181800fe)], [zero]); assert.equal(overrideAbove(same, 'g', zero), undefined); assert.deepEqual(matched(resolveGroupProject(same, 'g'), [0x18180005, 0x18180105]), ['own', 'any']);
  assert.equal(overrideTemplate(project([pgn('any', 0x18180003)], []), 'g', 0x0c180103, true, 'n')?.name, 'any');
});

test('worker threads take the same definitions as the main thread', () => {
  const frames = [pgn('any', 0x18180003), pgn('one', 0x18180103), pgn('zero', 0x18180003, TO_00)]; const value = project(frames); const set = new FrameDefinitions(value);
  const ids = [0x18180003, 0x18180103, 0x18180203, 0x18180104]; const expected = ids.map((id) => set.lookup(id, true, 1)?.signals[0].id);
  const definitions = set.values(); const signals = definitions.flatMap((item) => item.signals.map((entry) => entry.id));
  const decoder = new ChunkDecoder({ definitions, signalIds: signals, pluginKeys: [], concrete: definitions.flatMap((item, index) => frames.includes(item) ? [] : [index]), sources: definitions.flatMap((item, index) => { const list = set.sources.get(item); return list ? [[index, list] as const] : []; }) });
  const packer = new FramePacker(); ids.forEach((canId, index) => packer.push({ timestamp: index, canId, extended: true, direction: 'Rx', channel: 1, dlcCode: 8, dataLength: 8, data: new Uint8Array(8).fill(7) } as never));
  const result = decoder.decode(packer.finish()); const got: (string | undefined)[] = ids.map(() => undefined); [...result.rowFrames].forEach((row, index) => { got[row] = signals[result.signals[index]]; });
  assert.deepEqual(got, expected); assert.deepEqual(expected.map((item) => item?.split('-')[0]), ['zero', 'one', 'any', undefined]);
});

test('destination 00 alone is kept in the project and in a DBC; the CAN IDs of a DBC stay as they are', () => {
  const frames = [pgn('Any', 0x18180003), pgn('Zero', 0x18180003, TO_00), pgn('One', 0x181801fe)];
  assert.deepEqual(parseProjectJson(JSON.stringify(serializeProject(project(frames)))).frames.map((item) => [item.canId, item.destinationAddress]), [[0x18180003, undefined], [0x18180003, 0], [0x181801fe, undefined]]);
  const { text } = exportDbc(frames, undefined); const read = importDbc(text).frames;
  assert.equal(new Set(read.map((item) => item.canId)).size, 3, 'a DBC has each CAN ID once'); assert.deepEqual(read.map((item) => [item.name, j1939Destination(item)]), [['Any', undefined], ['Zero', 0], ['One', 1]]);
  assert.match(text, /BA_ "SigMixaJ1939Destination" BO_ \d+ "00";/);
  const plain = exportDbc([frames[0], frames[2]], undefined).text; assert.doesNotMatch(plain, /SigMixaJ1939Destination/); assert.deepEqual(importDbc(plain).frames.map((item) => item.canId), [0x18180003, 0x181801fe]);
});

test('a destination follows its node to another source address, and stays where no node had it', () => {
  const node = (name: string, address: number) => ({ name, attributes: { NmStationAddress: address } });
  const before = { ...project([pgn('one', 0x181801fe), pgn('zero', 0x181900fe, TO_00), pgn('other', 0x181a07fe), pgn('any', 0x181b00fe)]), database: { nodes: [node('Engine2', 1), node('Engine', 0)] } };
  const moved = followNodeAddresses(before, { ...before, database: { nodes: [node('Engine2', 5), node('Engine', 6)] } });
  assert.deepEqual(moved.frames.map((item) => [item.canId.toString(16), item.destinationAddress]), [['181805fe', undefined], ['181906fe', undefined], ['181a07fe', undefined], ['181b00fe', undefined]]);
  assert.deepEqual(changedCanIds(before, moved).map((item) => [item.frameId, item.destination]), [['one', undefined], ['zero', { from: 0, to: undefined }]]);
});

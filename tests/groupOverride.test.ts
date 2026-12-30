import test from 'node:test';
import assert from 'node:assert/strict';
import { FrameDefinitions } from '../src/core/frame/definitionSet';
import { identityText, withFreeId, withIdentityOf } from '../src/core/frame/frameIdentity';
import { usesJ1939 } from '../src/core/frame/j1939';
import type { ManualFrameDefinition } from '../src/core/manual/manualDefinition';
import { copyForOverride, overriddenFrames, overrideAbove, overrideTemplate, promoteGroupFrames, resolveGroupProject, separateSharedSignals } from '../src/core/project/analysisGroups';
import { newFrameConflicts } from '../src/core/project/networkConflicts';
import { emptyProject, migrateProject, serializeProject, type AnalysisGroup, type SigMixaProject } from '../src/core/project/schema';
import { ChunkDecoder } from '../src/parsers/parallel/chunkDecoder';
import { FramePacker } from '../src/parsers/parallel/packedFrames';

const signal = (id: string, extra: object = {}) => ({ id, name: id, unit: '', byteOffset: 0, bitOffset: 0, lengthBits: 8, signedness: 'unsigned', byteOrder: 'little', conversion: { type: 'scale-offset', lsb: 1, lsbText: '1', offset: 0 }, ...extra }) as ManualFrameDefinition['signals'][number];
const frame = (id: string, canId: number, signals: string[] = [], extra: Partial<ManualFrameDefinition> = {}): ManualFrameDefinition => ({ id, name: id, canId, extended: false, frameLength: 8, signals: signals.map((item) => signal(item)), ...extra });
/** A PGN from exactly these source addresses (none: any source). */
const pgn = (id: string, canId: number, sources: number[], signals: string[] = []): ManualFrameDefinition => frame(id, canId, signals, { extended: true, j1939: true, ...(sources.length > 1 ? { sourceAddresses: sources.map((address) => ({ address })) } : {}) });
const project = (frames: ManualFrameDefinition[], ...groups: (Partial<AnalysisGroup> & { frames: ManualFrameDefinition[] })[]): SigMixaProject => ({ ...emptyProject(), frames,
  analysisGroups: groups.map((group, index) => ({ id: index ? `g${index}` : 'g', name: 'g', sourcePaths: [], ...group })) });
/** Which definition each received CAN ID gets in a group, on the main thread. */
const matched = (value: SigMixaProject, group: string | undefined, ids: number[]) => { const set = new FrameDefinitions(resolveGroupProject(value, group)); return ids.map((id) => set.lookup(id, true, 1)?.id); };

test('a group\'s Frame is an override by its CAN ID, or by its PGN and source addresses whatever the priority; anything else is not', () => {
  const value = project([frame('can', 0x100), pgn('EEC1', 0x18f00400, [0]), pgn('two', 0x18f00500, [0, 1]), pgn('any', 0x18f006fe, [])], { frames: [] });
  const above = (own: ManualFrameDefinition) => overrideAbove(value, 'g', own)?.id;
  assert.deepEqual([above(frame('x', 0x100)), above(frame('x', 0x101)), above(frame('x', 0x100, [], { extended: true }))], ['can', undefined, undefined]);
  assert.deepEqual([above(pgn('x', 0x0cf00400, [0])), above(pgn('x', 0x0cf00401, [1])), above(pgn('x', 0x18f00400, [0, 1])), above(pgn('x', 0x18f004fe, []))], ['EEC1', undefined, undefined, undefined]);
  assert.deepEqual([above(pgn('x', 0x0cf00501, [1, 0])), above(pgn('x', 0x18f00500, [0]))], ['two', undefined], 'the same set in any order; a part of it is not the same');
  assert.deepEqual([above(pgn('x', 0x0cf006fe, [])), above(pgn('x', 0x18f00603, [3]))], ['any', undefined]);
  assert.equal(above(frame('x', Number.NaN)), undefined);
  // A received CAN ID of another priority starts from the PGN above.
  assert.equal(overrideTemplate(value, 'g', 0x0cf00400, true, 'n')?.name, 'EEC1'); assert.equal(overrideTemplate(value, 'g', 0x0cf00401, true, 'n'), undefined);
});

test('one PGN from different source addresses is several Frames: in one level and below the one above', () => {
  const level = (...sources: number[][]) => project(sources.map((list, index) => pgn(`f${index}`, 0x18f00400 | (list[0] ?? 0xfe), list)), { frames: [] }); const none = project([], { frames: [] });
  assert.equal(newFrameConflicts(none, level([0], [3], [1, 2], [])).length, 0); assert.equal(newFrameConflicts(none, level([0], [0])).length, 1); assert.equal(newFrameConflicts(none, level([], [])).length, 1); assert.ok(newFrameConflicts(none, level([0], [3, 0])).length);
  for (const sources of [[0], []]) { const value = project([pgn('above', 0x18f00400 | (sources[0] ?? 0xfe), sources)], { frames: [pgn('own', 0x18f00403, [3])] }); assert.equal(overrideAbove(value, 'g', value.analysisGroups![0].frames[0]), undefined); assert.equal(newFrameConflicts(none, value).length, 0); assert.deepEqual(matched(value, 'g', [0x18f00403, 0x18f00400]), ['own', 'above']); }
});

test('it is worked out from the definitions as they are: defined above later, moved away or deleted there', () => {
  const own = frame('own', 0x100, ['mine']); const alone = project([], { frames: [own] });
  assert.equal(overrideAbove(alone, 'g', own), undefined);
  const later = { ...alone, frames: [frame('above', 0x100, ['theirs'])] };
  assert.equal(overrideAbove(later, 'g', own)?.id, 'above'); assert.deepEqual(resolveGroupProject(later, 'g').frames, [own], 'the group keeps its definition');
  assert.equal(overrideAbove({ ...later, frames: [frame('above', 0x101)] }, 'g', own), undefined);
});

test('another priority of the PGN is replaced as well, so its source is decoded by the group\'s Frame', () => {
  const value = project([pgn('above', 0x18f00400, [0])], { frames: [pgn('own', 0x0cf00400, [0])] });
  assert.deepEqual(resolveGroupProject(value, 'g').frames.map((item) => item.id), ['own']);
  assert.deepEqual(matched(value, 'g', [0x18f00400, 0x0cf00400, 0x14f00400, 0x18f00401, 0x18f00500]), ['own', 'own', 'own', undefined, undefined]);
  assert.deepEqual(matched(value, undefined, [0x18f00400, 0x0cf00400]), ['above', 'above']);
});

test('only the source addresses the group sets are replaced; the others still use the Frame above, and unrelated ones neither', () => {
  for (const ownId of [0x18f00400, 0x0cf00400]) {
    const value = separateSharedSignals(project([pgn('above', 0x18f00400, [0, 1], ['s'])], { frames: [pgn('own', ownId, [0], ['s'])] }));
    const ids = [0x18f00400, 0x0cf00400, 0x18f00401, 0x0cf00401, 0x18f00402, 0x18f004fe];
    assert.deepEqual(matched(value, 'g', ids), ['own', 'own', 'above', 'above', undefined, undefined]);
    assert.deepEqual(matched(value, undefined, ids), ['above', 'above', 'above', 'above', undefined, undefined], 'the workspace is as before');
    // Both apply: no Signal ID in common, and those of the one above are the same as everywhere.
    const resolved = new FrameDefinitions(resolveGroupProject(value, 'g')); const signalOf = (id: number) => resolved.lookup(id, true, 1)!.signals[0].id;
    const workspace = new FrameDefinitions(value);
    assert.equal(signalOf(0x18f00401), workspace.lookup(0x18f00401, true, 1)!.signals[0].id); assert.notEqual(signalOf(0x18f00400), signalOf(0x18f00401)); assert.ok(signalOf(0x18f00400).startsWith('s~own'));
  }
});

test('the decoder on worker threads takes the same definitions as the main thread', () => {
  const value = resolveGroupProject(project([pgn('above', 0x18f00400, [0, 1], ['s'])], { frames: [pgn('own', 0x18f00400, [0], ['t'])] }), 'g');
  const set = new FrameDefinitions(value); const ids = [0x18f00400, 0x18f00401, 0x18f00402]; for (const id of ids) set.lookup(id, true, 1);
  const definitions = set.values(); const concrete = definitions.flatMap((item, index) => value.frames.includes(item) ? [] : [index]);
  const signals = definitions.flatMap((item) => item.signals.map((entry) => entry.id));
  const decoder = new ChunkDecoder({ definitions, signalIds: signals, pluginKeys: [], concrete, sources: definitions.flatMap((item, index) => { const list = set.sources.get(item); return list ? [[index, list] as const] : []; }) });
  const packer = new FramePacker(); ids.forEach((canId, index) => packer.push({ timestamp: index, canId, extended: true, direction: 'Rx', channel: 1, dlcCode: 8, dataLength: 8, data: new Uint8Array(8).fill(7) } as never));
  const result = decoder.decode(packer.finish());
  assert.deepEqual([...result.rowFrames].map((row, index) => [row, signals[result.signals[index]]]), [[0, 't'], [1, 's@18F00401']]);
});

test('a PGN from any source and one from some sources stand beside each other, as within one level', () => {
  const value = project([pgn('any', 0x18f004fe, [])], { frames: [pgn('own', 0x18f00403, [3])] });
  assert.deepEqual(matched(value, 'g', [0x18f00403, 0x18f00404]), ['own', 'any']); assert.deepEqual(overriddenFrames(value, undefined)(value.analysisGroups![0].frames[0]), []);
});

test('several Frames of a group share one above between them, and one takes over several', () => {
  const value = project([pgn('above', 0x18f00400, [0, 1, 2])], { frames: [pgn('a', 0x18f00400, [0]), pgn('b', 0x18f00401, [1])] });
  assert.deepEqual(matched(value, 'g', [0x18f00400, 0x18f00401, 0x18f00402, 0x18f00403]), ['a', 'b', 'above', undefined]);
  const all = project([pgn('x', 0x18f00400, [0]), pgn('y', 0x18f00401, [1])], { frames: [pgn('own', 0x18f00400, [0, 1])] });
  assert.deepEqual(resolveGroupProject(all, 'g').frames.map((item) => item.id), ['own']);
  assert.deepEqual(overriddenFrames(all, undefined)(all.analysisGroups![0].frames[0]).map((item) => [item.frame.id, item.same, item.sources]), [['x', false, [0]], ['y', false, [1]]]);
});

test('through two groups: each takes its own source addresses, and a copy starts from what is left above it', () => {
  const value = project([pgn('above', 0x18f00400, [0, 1], ['s'])], { frames: [pgn('mid', 0x18f00400, [0])] }, { parentId: 'g', frames: [] });
  const copy = copyForOverride(value, overrideAbove(value, 'g1', pgn('x', 0x0cf00401, [1]))!, 'low');
  assert.deepEqual([copy.id, copy.canId, copy.sourceAddresses, copy.overriddenSources, copy.signals[0].id], ['low', 0x18f00401, undefined, undefined, 's']);
  const low = { ...value, analysisGroups: value.analysisGroups!.map((group) => group.id === 'g1' ? { ...group, frames: [copy] } : group) };
  assert.deepEqual(matched(low, 'g1', [0x18f00400, 0x18f00401, 0x18f00402]), ['mid', 'low', undefined]); assert.deepEqual(matched(low, 'g', [0x18f00401]), ['above']);
});

test('when both apply after a change above, the group\'s Frame gets Signal IDs of its own, everywhere in it, once', () => {
  const full: Partial<ManualFrameDefinition> = { signals: [signal('mux', { multiplexing: { type: 'multiplexer' } }), signal('sub', { byteOffset: 1, multiplexing: { type: 'conditional', selectorId: 'mux', ranges: [{ from: 1, to: 1 }] } }), signal('only')],
    derivedSignals: [{ id: 'der', name: 'der', unit: '', operation: { type: 'expression', expression: '{mux}*2' } }] as never, signalGroups: [{ name: 'G', repetitions: 1, signalIds: ['mux', 'sub'] }], e2e: { profile: 'counter', counterSignalId: 'mux' } };
  const above = frame('above', 0x300, [], { ...full, signals: full.signals!.slice(0, 2) }); const own = frame('own', 0x300, [], full);
  const value = project([above], { frames: [own] }, { parentId: 'g', frames: [] });
  assert.equal(separateSharedSignals(value).analysisGroups![0].frames[0], own, 'an override shares them: nothing changes');
  const moved = { ...value, frames: [{ ...above, canId: 0x301 }] }; const split = separateSharedSignals(moved); const next = split.analysisGroups![0].frames[0];
  assert.equal(split.frames[0], moved.frames[0], 'the definition above keeps its IDs');
  assert.deepEqual(next.signals.map((item) => item.id), ['mux~own', 'sub~own', 'only']); assert.equal((next.signals[1].multiplexing as { selectorId?: string }).selectorId, 'mux~own');
  assert.deepEqual([next.derivedSignals![0].id, next.signalGroups![0].signalIds, next.e2e?.counterSignalId], ['der~own', ['mux~own', 'sub~own'], 'mux~own']);
  assert.equal(separateSharedSignals(split), split, 'done once');
  // Deleted above: the Frame stays as it is, with its IDs, so what refers to them keeps working.
  assert.equal(separateSharedSignals({ ...value, frames: [] }).analysisGroups![0].frames[0], own);
  // The group's own one moved: the same.
  const child = separateSharedSignals({ ...value, analysisGroups: [{ ...value.analysisGroups![0], frames: [{ ...own, canId: 0x302 }] }, value.analysisGroups![1]] });
  const ids = resolveGroupProject(child, 'g1').frames.flatMap((item) => [...item.signals, ...item.derivedSignals ?? []].map((entry) => entry.id)); assert.equal(new Set(ids).size, ids.length);
});

test('nothing worked out for a group is stored', () => {
  const value = project([pgn('above', 0x18f00400, [0, 1])], { frames: [pgn('own', 0x18f00400, [0])] }); const resolved = resolveGroupProject(value, 'g');
  assert.deepEqual(resolved.frames.find((item) => item.id === 'above')?.overriddenSources, [0]);
  assert.equal(migrateProject(serializeProject(resolved)).frames.some((item) => item.overriddenSources), false); assert.equal(value.frames[0].overriddenSources, undefined); assert.ok(usesJ1939(value.frames[0]));
  assert.equal(resolveGroupProject(value, 'g').frames[0], resolved.frames[0], 'the same object each time');
});

test('promotion replaces the same Frame above, also of another priority; one that shares a part of its sources is refused', () => {
  const same = project([pgn('above', 0x18f00400, [0])], { frames: [pgn('own', 0x0cf00400, [0])] });
  assert.deepEqual(promoteGroupFrames(same, 'g', ['own']).frames.map((item) => item.id), ['own']);
  const part = project([pgn('above', 0x18f00400, [0, 1])], { frames: [pgn('own', 0x0cf00400, [0])] }); const next = promoteGroupFrames(part, 'g', ['own']);
  assert.deepEqual(next.frames.map((item) => item.id), ['above', 'own']); assert.equal(newFrameConflicts(part, next).length, 1);
});

test('the ID of a Frame is put back as a whole, and a copy gets the next free one of its kind', () => {
  const before = frame('f', 0x100, ['s'], { canFd: true, transmitter: 'A', attributes: { VFrameFormat: 14, Keep: 1 } });
  const typed: ManualFrameDefinition = { ...before, name: 'typed', canId: 0x18f00400, extended: true, j1939: true, canFd: undefined, transmitter: 'B', sourceAddresses: [{ address: 0 }], networkId: 'n', attributes: { Keep: 1 } };
  const back = withIdentityOf(typed, before); assert.equal(identityText(back), identityText(before)); assert.deepEqual([back.name, back.transmitter, back.canFd, back.attributes], ['typed', 'A', true, { Keep: 1, VFrameFormat: 14 }]);
  // The sending node of a Frame with a CAN ID says nothing about what it matches.
  assert.equal(withIdentityOf({ ...before, canId: 0x101, transmitter: 'B' }, before).transmitter, 'B');
  assert.equal(withFreeId(frame('a', 0x100), [frame('b', 0x101), frame('c', 0x102, [], { extended: true })])?.canId, 0x102); assert.equal(withFreeId(frame('a', 0x7ff), [])?.canId, 0);
  assert.equal(withFreeId(pgn('a', 0x0cf00403, [3]), [pgn('b', 0x18f00500, [0])])?.canId, 0x0cf00603); 
  // Below F0 the next free one is the next destination: 1801 after 1800. FE is any, as 1800 is.
  assert.equal(withFreeId(pgn('a', 0x18180000, [0]), [])?.canId, 0x18180100); assert.equal(withFreeId(pgn('a', 0x18180000, [0]), [pgn('b', 0x181801fe, [])])?.canId, 0x18180200); assert.equal(withFreeId(pgn('a', 0x1818fd00, [0]), [])?.canId, 0x1818ff00);
  assert.equal(withFreeId(frame('a', 1), Array.from({ length: 0x800 }, (_, canId) => frame(`${canId}`, canId))), undefined);
});

test('a group\'s Frame with the ID of the one above, as in the samples, gets an ID of its own once both apply, with its Plugins', () => {
  const binding = { id: 'b', pluginId: 'p', frameId: 'ff-300', enabled: true };
  const value = project([frame('ff-300', 0x301, ['s'])], { frames: [frame('ff-300', 0x300, ['s'])], definitionDependencies: { plugins: [], pluginBindings: [binding], lookupTables: [], calculations: [], externalCsvSources: [] } as never });
  const next = separateSharedSignals(value).analysisGroups![0]; assert.deepEqual([next.frames[0].id, next.frames[0].signals[0].id, next.definitionDependencies!.pluginBindings[0].frameId], ['ff-300~g', 's~ff-300~g', 'ff-300~g']);
  const same = { ...value, frames: [frame('ff-300', 0x300, ['s'])] }; assert.equal(separateSharedSignals(same), same);
});

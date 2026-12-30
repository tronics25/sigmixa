import test from 'node:test';
import assert from 'node:assert/strict';
import type { ManualFrameDefinition } from '../src/core/manual/manualDefinition';
import { overrideAbove, resolveGroupProject, separateSharedSignals } from '../src/core/project/analysisGroups';
import { newFrameConflicts } from '../src/core/project/networkConflicts';
import { moveFramesToNetwork, networkMoves } from '../src/core/project/networkEdits';
import { followOverrides } from '../src/core/project/overrideFollow';
import { emptyProject, type AnalysisGroup, type SigMixaProject } from '../src/core/project/schema';

const signal = (id: string) => ({ id, name: id, unit: '', byteOffset: 0, bitOffset: 0, lengthBits: 8, signedness: 'unsigned', byteOrder: 'little', conversion: { type: 'scale-offset', lsb: 1, lsbText: '1', offset: 0 } }) as ManualFrameDefinition['signals'][number];
const can = (id: string, canId: number, extra: Partial<ManualFrameDefinition> = {}): ManualFrameDefinition => ({ id, name: 'Brake', canId, extended: false, frameLength: 8, signals: [signal('s')], ...extra });
const pgn = (id: string, canId: number, sources: number[], extra: Partial<ManualFrameDefinition> = {}): ManualFrameDefinition => can(id, canId, { name: 'EEC1', extended: true, j1939: true, ...(sources.length > 1 ? { sourceAddresses: sources.map((address) => ({ address })) } : {}), ...extra });
const project = (frames: ManualFrameDefinition[], ...groups: (Partial<AnalysisGroup> & { frames: ManualFrameDefinition[] })[]): SigMixaProject => ({ ...emptyProject(), frames, analysisGroups: groups.map((group, index) => ({ id: index ? `g${index}` : 'g', name: 'g', sourcePaths: [], ...group })) });
const edit = (value: SigMixaProject, id: string, patch: Partial<ManualFrameDefinition>): SigMixaProject => ({ ...value, frames: value.frames.map((frame) => frame.id === id ? { ...frame, ...patch } : frame) });
const own = (value: SigMixaProject, group = 'g', index = 0) => value.analysisGroups!.find((item) => item.id === group)!.frames[index];

test('the ID and the name of an override follow the Frame above; its Signals, length and Signal IDs stay, and going back brings it back', () => {
  const mine = can('own', 0x300, { frameLength: 4, comment: 'mine', signals: [signal('s'), signal('extra')] }); const before = project([can('above', 0x300)], { frames: [mine] });
  const changed = edit(before, 'above', { canId: 0x18ff0001, extended: true, name: 'Brake 2', frameLength: 2, signals: [] }); const after = followOverrides(before, changed);
  assert.deepEqual(own(after), { ...mine, canId: 0x18ff0001, extended: true, name: 'Brake 2', j1939: undefined, networkId: undefined }); assert.equal(overrideAbove(after, 'g', own(after))?.id, 'above');
  assert.equal(separateSharedSignals(after), after, 'the Signal IDs are still shared, so graphs keep them');
  assert.deepEqual(JSON.parse(JSON.stringify(own(followOverrides(after, before === changed ? after : { ...after, frames: before.frames })))), JSON.parse(JSON.stringify(mine)), 'undone above: as it was');
  // Anything else changed above changes nothing here, and neither does what is not an override.
  const other = edit(before, 'above', { frameLength: 1, signals: [], comment: 'x' }); assert.equal(followOverrides(before, other), other);
  // One named otherwise by an earlier version keeps its name until the one above gets another.
  const named = project([can('above', 0x300)], { frames: [can('own', 0x300, { name: 'Mine' })] }); assert.equal(own(followOverrides(named, edit(named, 'above', { comment: 'x' }))).name, 'Mine'); assert.equal(own(followOverrides(named, edit(named, 'above', { name: 'New' }))).name, 'New');
  const free = project([can('above', 0x300)], { frames: [can('own', 0x301)] }); const moved = edit(free, 'above', { canId: 0x302 }); assert.equal(followOverrides(free, moved), moved);
});

test('a PGN follows with its source addresses, keeping its own priority; one that takes over only a part is not fixed and stays', () => {
  const before = project([pgn('above', 0x18f00400, [0])], { frames: [pgn('own', 0x0cf00400, [0])] });
  const after = followOverrides(before, edit(before, 'above', { canId: 0x18f00501, sourceAddresses: [{ address: 1 }, { address: 2 }] }));
  assert.deepEqual([own(after).canId, own(after).sourceAddresses], [0x0cf00501, [{ address: 1 }, { address: 2 }]]); assert.equal(overrideAbove(after, 'g', own(after))?.id, 'above');
  // Its destination follows as well, also to 00 alone and back to any.
  const toOne = followOverrides(before, edit(before, 'above', { canId: 0x18180100 })); assert.equal(own(toOne).canId, 0x0c180100);
  const toZero = followOverrides(toOne, edit(toOne, 'above', { canId: 0x18180000, destinationAddress: 0 })); assert.deepEqual([own(toZero).canId, own(toZero).destinationAddress], [0x0c180000, 0]); assert.equal(overrideAbove(toZero, 'g', own(toZero))?.id, 'above');
  assert.equal(own(followOverrides(toZero, edit(toZero, 'above', { destinationAddress: undefined }))).destinationAddress, undefined);
  const kind = followOverrides(before, edit(before, 'above', { canId: 0x123, extended: false, j1939: undefined })); assert.deepEqual([own(kind).canId, own(kind).extended, own(kind).j1939], [0x123, false, undefined]);
  const part = project([pgn('above', 0x18f00400, [0, 1])], { frames: [pgn('own', 0x18f00400, [0])] });
  for (const patch of [{ canId: 0x18f00500 }, { canId: 0x18f00401, sourceAddresses: [{ address: 1 }, { address: 2 }] }, { name: 'X' }]) { const changed = edit(part, 'above', patch); assert.equal(followOverrides(part, changed), changed); }
});

test('a Frame that becomes an override has the ID and name of the one above at once, and keeps its Signals', () => {
  // Its own ID entered, as after the question.
  const before = project([pgn('above', 0x18f00400, [0], { transmitter: 'Engine' })], { frames: [pgn('own', 0x0cf00500, [0], { name: 'Mine', signals: [signal('x')] })] });
  const entered = { ...before, analysisGroups: [{ ...before.analysisGroups![0], frames: [{ ...own(before), canId: 0x0cf00400 }] }] }; const after = followOverrides(before, entered);
  assert.deepEqual([own(after).name, own(after).canId, own(after).transmitter, own(after).signals.map((item) => item.id)], ['EEC1', 0x0cf00400, 'Engine', ['x']]);
  // Defined above later, or registered there.
  const alone = project([], { frames: [can('own', 0x300, { name: 'Mine' })] }, { parentId: 'g', frames: [can('low', 0x300, { name: 'Mine' })] }); const added = followOverrides(alone, { ...alone, frames: [can('new', 0x300)] });
  assert.deepEqual([own(added).name, own(added, 'g1').name], ['Brake', 'Brake'], 'and every level below');
});

test('the one above comes to the ID of a Frame of the group and goes back: that Frame is as it was, with what was edited meanwhile', () => {
  const before = project([can('above', 0x3f0)], { frames: [can('own', 0x300, { name: 'Mine' })] });
  let now = followOverrides(before, edit(before, 'above', { canId: 0x300 })); assert.equal(own(now).name, 'Brake');
  now = followOverrides(now, edit(now, 'above', { name: 'Brake 2' })); assert.equal(own(now).name, 'Brake 2');
  now = followOverrides(now, { ...now, analysisGroups: [{ ...now.analysisGroups![0], frames: [{ ...own(now), signals: [signal('new')] }] }] });
  now = followOverrides(now, edit(now, 'above', { name: 'Brake' })); now = followOverrides(now, edit(now, 'above', { canId: 0x3f0 }));
  assert.deepEqual([now.frames[0].canId, own(now).canId, own(now).name, own(now).signals[0].id], [0x3f0, 0x300, 'Mine', 'new']); assert.equal(newFrameConflicts(before, now).length, 0);
  // From then on they are two Frames again.
  assert.equal(own(followOverrides(now, edit(now, 'above', { canId: 0x3f1 }))).canId, 0x300);
  // An override from the start is taken along.
  const always = project([can('above', 0x300)], { frames: [can('own', 0x300)] }); assert.equal(own(followOverrides(always, edit(always, 'above', { canId: 0x3f0 }))).canId, 0x3f0);
});

test('through every level below, and nothing once the Frame above is deleted', () => {
  const before = project([can('w', 0x300)], { frames: [can('a', 0x300)] }, { parentId: 'g', frames: [can('b', 0x300)] }, { parentId: 'g1', frames: [can('c', 0x300)] }, { frames: [can('d', 0x300)] });
  const after = followOverrides(before, edit(before, 'w', { canId: 0x310, name: 'N' })); assert.deepEqual(['g', 'g1', 'g2', 'g3'].map((id) => [own(after, id).canId, own(after, id).name]), Array.from({ length: 4 }, () => [0x310, 'N']));
  // The one in the middle has none of its own: the next one still follows.
  const gap = project([can('w', 0x300)], { frames: [] }, { parentId: 'g', frames: [can('b', 0x300)] }); assert.equal(own(followOverrides(gap, edit(gap, 'w', { canId: 0x310 })), 'g1').canId, 0x310);
  const gone = { ...before, frames: [] }; assert.equal(followOverrides(before, gone), gone);
  const middle = { ...before, analysisGroups: before.analysisGroups!.map((group) => group.id === 'g' ? { ...group, frames: [] } : group) }; assert.equal(followOverrides(before, middle), middle, 'the one above that still has the ID');
  // The samples have one Frame ID on both levels.
  const same = project([can('ff', 0x300)], { frames: [can('ff', 0x300)] }); assert.equal(own(followOverrides(same, edit(same, 'ff', { canId: 0x310 }))).canId, 0x310);
});

test('an ID that another Frame of a group below already has is a conflict of the change above', () => {
  const before = project([can('above', 0x300)], { frames: [can('own', 0x300), can('taken', 0x310, { name: 'Taken' })] }); const changed = edit(before, 'above', { canId: 0x310 });
  const [conflict, ...rest] = newFrameConflicts(before, changed); assert.deepEqual([conflict.place, conflict.frames.map((frame) => frame.id), rest.length], ['g', ['own', 'taken'], 0]);
  assert.equal(newFrameConflicts(before, edit(before, 'above', { canId: 0x311 })).length, 0);
  const alone = project([can('above', 0x300)], { frames: [can('taken', 0x310)] }); assert.equal(newFrameConflicts(alone, edit(alone, 'above', { canId: 0x310 })).length, 0, 'without one that follows, it becomes an override');
});

test('to another network they go together, and the menu counts what they would meet there', () => {
  const networks = [{ id: 'n0', name: 'A', channels: [1] }, { id: 'n1', name: 'B', channels: [2] }]; const before: SigMixaProject = { ...project([can('above', 0x300)], { frames: [can('own', 0x300)] }), networks: networks as never };
  const after = followOverrides(before, moveFramesToNetwork(before, new Set(['above']), 'n1')); assert.equal(own(after).networkId, 'n1'); assert.deepEqual(resolveGroupProject(after, 'g').frames.map((frame) => frame.id), ['own']);
  assert.equal(networkMoves(before, new Set(['above'])).find((item) => item.id === 'n1')!.conflicts, 0);
  const full = { ...before, analysisGroups: [{ ...before.analysisGroups![0], frames: [...before.analysisGroups![0].frames, can('taken', 0x300, { networkId: 'n1' })] }] }; assert.equal(networkMoves(full, new Set(['above'])).find((item) => item.id === 'n1')!.conflicts, 1);
});

test('thousands of Frames: a change above is followed quickly', () => {
  const many = (prefix: string) => Array.from({ length: 5000 }, (_, index) => can(`${prefix}${index}`, 0x10000 + index, { extended: true })); const before = project(many('w'), { frames: many('a') }, { parentId: 'g', frames: many('b') });
  const changed = edit(before, 'w7', { canId: 0x5 }); const start = performance.now(); const after = followOverrides(before, changed); const time = performance.now() - start; assert.equal(own(after, 'g1', 7).canId, 5); assert.ok(time < 1000, `${time} ms`);
});

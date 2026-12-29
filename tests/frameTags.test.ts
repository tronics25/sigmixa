import test from 'node:test';
import assert from 'node:assert/strict';
import { frameIdText, frameKind, frameNodes, mergeTags, normalizeTags, parseTag, TAGS_PER_FRAME_LIMIT, TAG_LENGTH_LIMIT, usedTags, withTags } from '../src/core/frame/frameTags';
import { frameSenders, parseSourceAddress, senderText, toggleSender, withoutSender, withSourceAddress } from '../src/core/frame/frameSenders';
import { emptyProject, migrateProject, serializeProject } from '../src/core/project/schema';
import { manualAnalysisDelta } from '../src/core/project/analysisDelta';
import { exportDbc, importDbc } from '../src/core/dbc/dbc';
import { replaceDbcFrame } from '../src/core/dbc/database';
import { shownAttributeDefinitions, shownAttributes } from '../src/core/dbc/attributeEditing';
import type { ManualFrameDefinition } from '../src/core/manual/manualDefinition';

const frame = (change: Partial<ManualFrameDefinition> = {}): ManualFrameDefinition => ({ id: 'f', canId: 0x2a0, extended: false, name: 'Speed', frameLength: 8, signals: [], ...change });
const pgn = (change: Partial<ManualFrameDefinition> = {}) => frame({ id: 'p', canId: 0x0cf00400, extended: true, j1939: true, name: 'EEC1', ...change });

test('a Frame kind and ID come from its own ID settings alone', () => {
  assert.deepEqual([frame(), frame({ extended: true, canId: 0x18fef100 }), pgn(), frame({ j1939: true })].map(frameKind), ['standard', 'extended', 'pgn', 'standard']);
  assert.deepEqual([frame(), frame({ extended: true, canId: 0x123 }), pgn(), pgn({ canId: Number.NaN })].map(frameIdText), ['2A0', '123x', 'F004', 'NAN']);
});

test('sending nodes: the source of a PGN first, each node once', () => {
  const nodes = new Map([[0, 'Engine']]); const of = (address: number) => nodes.get(address);
  assert.deepEqual(frameNodes(frame({ transmitter: 'A', extraTransmitters: ['B', 'A'] }), of), ['A', 'B']);
  assert.deepEqual(frameNodes(pgn({ canId: 0x18f00400, transmitter: 'Engine' }), of), ['Engine']);
  assert.deepEqual(frameNodes(pgn({ canId: 0x18f00400 })), ['SA 00']);
  assert.deepEqual(frameNodes(pgn({ canId: 0x18f00421, transmitter: 'Gateway' }), of), ['Gateway']);
  assert.deepEqual(frameNodes(frame({ canId: 0x18f00400, extended: true }), of), [], 'a source counts only for a PGN');
});

test('tags: trimmed, on one line, each once, without commas and within the limits', () => {
  assert.equal(parseTag('  走行 \n 系  '), '走行 系');
  assert.deepEqual([parseTag(''), parseTag(' \t'), parseTag('a,b'), parseTag(3), parseTag('x'.repeat(TAG_LENGTH_LIMIT + 1))], [undefined, undefined, undefined, undefined, undefined]);
  assert.equal(parseTag('😀'.repeat(TAG_LENGTH_LIMIT))?.length, TAG_LENGTH_LIMIT * 2, 'counted in characters');
  assert.deepEqual(normalizeTags(['a', ' a ', null, 'b', {}, 'c,d']), ['a', 'b']);
  assert.equal(normalizeTags(Array.from({ length: 50 }, (_, index) => `t${index}`)).length, TAGS_PER_FRAME_LIMIT);
  for (const broken of [undefined, null, 'a', 1, { 0: 'a' }]) assert.deepEqual(normalizeTags(broken), []);
  assert.ok(!('tags' in withTags(frame({ tags: ['a'] }), [])));
  assert.deepEqual(usedTags([frame({ tags: ['t10', 't2'] }), frame({ tags: ['t2', 'a'] })]), ['a', 't2', 't10']);
});

test('tags changed in an open editor and in the list are both kept', () => {
  assert.deepEqual(mergeTags(['a'], ['a', 'mine'], ['a', 'theirs']), ['a', 'theirs', 'mine']);
  assert.deepEqual(mergeTags(['a', 'b'], ['b'], ['a', 'b', 'c']), ['b', 'c'], 'removed in the editor');
  assert.deepEqual(mergeTags(['a', 'b'], ['a', 'b'], ['b']), ['b'], 'removed in the list');
});

test('project.json keeps tags, drops broken ones and never fails on them', () => {
  const stored = (tags: unknown) => migrateProject(JSON.parse(JSON.stringify({ ...(serializeProject({ ...emptyProject(), frames: [frame()] }) as object), frames: [{ ...frame(), canId: '2A0', tags }] })));
  assert.deepEqual(stored(['走行', ' 走行', 5, '', 'a,b', '試験']).frames[0].tags, ['走行', '試験']);
  for (const broken of ['x', 7, {}, null, [], [null]]) { const project = stored(broken); assert.equal(project.frames[0].name, 'Speed'); assert.ok(!('tags' in project.frames[0])); }
  const again = migrateProject(JSON.parse(JSON.stringify(serializeProject({ ...emptyProject(), frames: [frame({ tags: ['走行', '試験'] })] }))));
  assert.deepEqual(again.frames[0].tags, ['走行', '試験']);
});

test('changing tags does not decode the log again', () => {
  const before = { ...emptyProject(), frames: [frame(), pgn()] };
  const delta = manualAnalysisDelta(before, { ...before, frames: [frame({ tags: ['a'] }), pgn({ tags: ['b'] })] });
  assert.ok(delta, 'no full rebuild'); assert.deepEqual([[...delta.frameIds], delta.canRefs], [[], []]);
});

test('DBC: SigMixaTags round-trips and is not shown as an attribute', () => {
  const tags = ['走行', 'say "hi"', 'back\\slash'];
  const text = exportDbc([frame({ tags }), pgn()], {}).text;
  assert.match(text, /BA_DEF_ BO_ +"SigMixaTags" STRING/);
  assert.equal((text.match(/BA_ "SigMixaTags"/g) ?? []).length, 1);
  const read = importDbc(text);
  assert.deepEqual(read.frames.map((item) => item.tags), [tags, undefined]);
  assert.equal(read.diagnostics.filter((item) => item.severity !== 'info').length, 0);
  assert.deepEqual(shownAttributes(read.frames[0].attributes, 'BO_').filter(([name]) => name.startsWith('SigMixa')), []);
  assert.deepEqual(shownAttributeDefinitions(read.database, 'BO_').filter((item) => item.name.startsWith('SigMixa')), []);
  assert.deepEqual(importDbc(exportDbc(read.frames, read.database).text).frames.map((item) => item.tags), [tags, undefined]);
  assert.doesNotMatch(exportDbc([frame()], {}).text, /SigMixaTags/);
  // A list written elsewhere: spaces, repeats and empty entries.
  assert.deepEqual(importDbc(text.replace(/(BA_ "SigMixaTags" BO_ \d+ )".*";/, '$1" a, b,,a ";')).frames[0].tags, ['a', 'b']);
});

test('replacing a Frame by the one of a DBC keeps its tags, then adds those of the DBC up to the limit', () => {
  const names = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => `${prefix}${index}`);
  const replace = (own?: string[], dbc?: string[]) => replaceDbcFrame(frame({ id: 'own', comment: 'old', e2e: undefined, ...(own ? { tags: own } : {}) }), frame({ id: 'dbc', name: 'New', ...(dbc ? { tags: dbc } : {}) }));
  assert.deepEqual(replace(['走行', 'b'], undefined), { frame: frame({ id: 'own', name: 'New', tags: ['走行', 'b'] }), diagnostics: [] });
  assert.deepEqual(replace(['b', 'a'], ['c', 'a']).frame.tags, ['b', 'a', 'c']); assert.deepEqual(replace(undefined, ['c']).frame.tags, ['c']); assert.ok(!('tags' in replace().frame));
  assert.equal(replace(names('a', 18), ['a0', 'x', 'y']).diagnostics.length, 0, 'exactly the limit');
  const over = replace(names('a', 18), ['x', 'a0', 'y', 'z', 'w']); assert.deepEqual(over.frame.tags, [...names('a', 18), 'x', 'y']);
  assert.deepEqual(over.diagnostics.map((item) => [item.code, item.severity]), [['DBC_FRAME_TAGS_LIMIT', 'warning']]); assert.match(over.diagnostics[0].message, /“New”.*: z, w\.$/);
  // A DBC with more than a Frame can have, written elsewhere.
  const text = exportDbc([frame({ tags: ['t'] })], {}).text.replace(/(BA_ "SigMixaTags" BO_ \d+ )".*";/, `$1"${names('t', 22).join(',')}";`); const read = importDbc(text);
  assert.deepEqual(read.frames[0].tags, names('t', 20)); assert.match(read.diagnostics.find((item) => item.code === 'DBC_FRAME_TAGS_LIMIT')?.message ?? '', /: t20, t21\.$/);
});

test('the sending node field: nodes with their source addresses, an address alone, and what choosing them does to the CAN ID', () => {
  const nodes = [{ name: 'Engine', attributes: { NmStationAddress: 0 } }, { name: 'Trans', attributes: { NmStationAddress: 3 } }, { name: 'Gateway' }];
  const text = (item: ManualFrameDefinition) => frameSenders(item, nodes).map(senderText).join(', ');
  const make = (source: number, ...names: string[]) => pgn({ canId: 0x0cf00400 | source, transmitter: names[0], extraTransmitters: names.length > 1 ? names.slice(1) : undefined });
  assert.deepEqual([make(0, 'Engine'), make(0xfe, 'Engine', 'Trans'), make(0xfe), make(0xfe, 'Gateway'), make(0x21, 'Gateway'), make(0x21), make(0), make(0, 'Engine', 'Gateway')].map(text),
    ['Engine (00)', 'Engine (00), Trans (03)', '', 'Gateway', 'Gateway (21)', 'SA 21', 'Engine (00)', 'Engine (00), Gateway']);
  assert.equal(text(frame({ transmitter: 'Engine' })), 'Engine', 'only the name on a CAN ID Frame');
  const after = (item: ManualFrameDefinition, patch: Partial<ManualFrameDefinition>) => { const next = { ...item, ...patch }; return [text(next), (next.canId & 0xff).toString(16)]; };
  const toggled = (item: ManualFrameDefinition, name: string) => after(item, toggleSender(item, nodes, { name, source: { Engine: 0, Trans: 3 }[name] })); const typed = (item: ManualFrameDefinition, address: number) => after(item, withSourceAddress(item, nodes, address));
  assert.deepEqual(toggled(make(0xfe), 'Trans'), ['Trans (03)', '3']); assert.deepEqual(toggled(make(0, 'Engine'), 'Trans'), ['Engine (00), Trans (03)', '0']);
  assert.deepEqual(toggled(make(0, 'Engine', 'Trans'), 'Engine'), ['Trans (03)', '3']); assert.deepEqual(toggled(make(0, 'Engine'), 'Engine'), ['', 'fe']);
  assert.deepEqual(toggled(make(0), 'Engine'), ['', 'fe'], 'shown by the address of the CAN ID, taken out'); assert.deepEqual(toggled(make(0), 'Gateway'), ['Engine (00), Gateway', '0']);
  assert.deepEqual(toggled(make(0x21), 'Gateway'), ['SA 21, Gateway', '21'], 'the address stays as it is'); assert.deepEqual(toggled(make(0, 'Engine', 'Gateway'), 'Engine'), ['Gateway', 'fe'], 'the address went with its node');
  assert.deepEqual(typed(make(0, 'Engine'), 0x21), ['Engine (00), Engine (21)', '0'], 'beside the one the node has'); assert.deepEqual(typed(make(0xfe, 'Gateway'), 0x21), ['Gateway (21)', '21']);
  assert.deepEqual(typed(make(0xfe), 3), ['Trans (03)', '3']); assert.deepEqual(typed(make(0x21), 0), ['Engine (00), SA 21', '21']); assert.deepEqual(typed(make(0, 'Engine'), 0xfe), ['', 'fe']);
  assert.deepEqual(after(make(0, 'Engine', 'Trans'), withoutSender(make(0, 'Engine', 'Trans'))), ['', 'fe']);
  const standard = frame({ canId: 0x2a0, transmitter: 'Engine' }); assert.equal({ ...standard, ...withoutSender(standard) }.canId, 0x2a0, 'the CAN ID of another Frame stays');
  assert.deepEqual(['21', '0x0', ' fe ', '100', 'g', ''].map(parseSourceAddress), [0x21, 0, 0xfe, undefined, undefined, undefined]);
});

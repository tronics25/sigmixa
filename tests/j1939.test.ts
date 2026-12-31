import test from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { RawLogDocument } from '../src/extension/editors/rawLogDocument';
import { PluginRegistry } from '../src/core/plugin/pluginHost';
import { emptyProject, parseProjectJson, serializeProject } from '../src/core/project/schema';
import { FrameDefinitions } from '../src/core/frame/definitionSet';
import { concreteSignalId, FrameIndex, j1939CanId, j1939Pgn, j1939Sources, nodeAddresses, sharedSignalNames } from '../src/core/frame/j1939';
import { frameSenders, senderText, toggleSender, withSourceAddress } from '../src/core/frame/frameSenders';
import { frameNodes } from '../src/core/frame/frameTags';
import { applyDefinitionIdentity } from '../src/core/dbc/definitionIdentity';
import { planDbcImport } from '../src/core/dbc/networkImport';
import { projectNetworks } from '../src/core/project/networks';
import { frameMatchesDefinition } from '../src/core/manual/manualDecoder';
import { frameConflicts } from '../src/core/project/networkConflicts';
import { changedCanIds, followNodeAddresses } from '../src/core/project/nodeSources';
import { manualAnalysisDelta } from '../src/core/project/analysisDelta';
import { applyCommonRows } from '../src/extension/frame-editor/commonDefinitionEdits';
import { exportDbc, importDbc } from '../src/core/dbc/dbc';
import { type ManualFrameDefinition } from '../src/core/manual/manualDefinition';
import { parallelLoadSettings } from '../src/parsers/parallel/parallelLoad';
import type { CanFrame } from '../src/core/frame/canFrame';
import { conditionChoices } from '../src/webview/shared/conditionCompletion';
import { conditionProblem } from '../src/webview/shared/conditionInput';

function frame(id: string, canId: number, nodes: readonly string[] = [], name = 'EEC1'): ManualFrameDefinition {
  return { id, name, canId, extended: true, frameLength: 8, j1939: true, ...(nodes[0] ? { transmitter: nodes[0] } : {}), ...(nodes[1] ? { extraTransmitters: nodes.slice(1) } : {}), origin: { type: 'manual' }, derivedSignals: [],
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

const node = (name: string, address?: number | string) => ({ name, ...(address === undefined ? {} : { attributes: { NmStationAddress: address } }) });
const NODES = [node('Engine', 0x00), node('Trans', 0x03), node('Gateway'), node('Tool', '33'), node('Null', 0xfe)];
const project = (frames: ManualFrameDefinition[], nodes = NODES) => ({ ...emptyProject(), frames, database: { nodes } });
/** Which definition frames of EEC1 from these sources get. */
const found = (frames: ManualFrameDefinition[], sources: number[], nodes = NODES) => { const set = new FrameDefinitions(project(frames, nodes)); return sources.map((source) => set.lookup(0x0cf00400 | source, true, 1)?.name); };
const ALL = [0x00, 0x03, 0x21, 0xfe];

test('J1939 sources: those of the sending nodes, else the one in the CAN ID, else any', () => {
  const sources = (canId: number, ...nodes: string[]) => j1939Sources(frame('x', canId, nodes), nodeAddresses(NODES));
  assert.deepEqual(sources(0x0cf004fe, 'Engine'), [0]); assert.deepEqual(sources(0x0cf00421, 'Engine'), [0, 0x21], 'a CAN ID none of the nodes has the address of counts beside them');
  assert.deepEqual(sources(0x0cf004fe, 'Engine', 'Trans'), [0, 3]); assert.deepEqual(sources(0x0cf004fe, 'Engine', 'Gateway'), [0]); assert.deepEqual(sources(0x0cf00403, 'Engine', 'Trans'), [0, 3], 'one of several nodes has it'); assert.deepEqual(sources(0x0cf00421, 'Engine', 'Trans'), [0, 3, 0x21], 'none of several');
  assert.deepEqual(sources(0x0cf00421, 'Gateway'), [0x21], 'a node without an address'); assert.deepEqual(sources(0x0cf00400), [0], 'no node');
  assert.deepEqual(sources(0x0cf00421, 'Unknown'), [0x21]); assert.deepEqual(sources(0x0cf00421, 'Null'), [0x21], 'the null address is none'); assert.deepEqual(sources(0x0cf004fe, 'Tool'), [33], 'an address kept as text');
  assert.equal(sources(0x0cf004fe), undefined); assert.equal(sources(0x0cf004fe, 'Gateway'), undefined);
  assert.equal(j1939Sources({ ...frame('id', 0x0cf00400), j1939: undefined }, nodeAddresses(NODES)), undefined, 'a CAN ID Frame has none');
});

test('J1939 matching: only the sources of a definition match, whatever says them', () => {
  const x = (canId: number, ...nodes: string[]) => found([frame('x', canId, nodes, 'X')], ALL).map(Boolean);
  assert.deepEqual(x(0x18f00400), [true, false, false, false], 'the CAN ID alone: 03 and 21 do not match');
  assert.deepEqual(x(0x18f004fe, 'Engine'), [true, false, false, false], 'a node, FE in the CAN ID');
  assert.deepEqual(x(0x0cf00421, 'Engine'), [true, false, true, false], 'its node and the CAN ID, no other');
  assert.deepEqual(x(0x0cf004fe, 'Engine'), [true, false, false, false], 'nor is FE');
  assert.deepEqual(x(0x0cf00400, 'Engine', 'Trans'), [true, true, false, false]);
  assert.deepEqual(x(0x0cf00421, 'Gateway'), [false, false, true, false]);
  assert.deepEqual(x(0x0cf004fe), [true, true, true, true]); assert.deepEqual(x(0x0cf004fe, 'Gateway'), [true, true, true, true]);
  // The other parts of the identifier.
  const set = new FrameDefinitions(project([frame('e', 0x0cf00400)]));
  assert.ok(set.lookup(0x18f00400, true, 1), 'priority does not matter'); assert.equal(set.lookup(0x0cf00500, true, 1), undefined, 'another PGN'); assert.equal(set.lookup(0x400, false, 1), undefined, 'a standard frame');
});

test('J1939 matching: two Frames of one PGN', () => {
  const engine = frame('e', 0x0cf004fe, ['Engine'], 'E'); const trans = frame('t', 0x18f004fe, ['Trans'], 'T'); const any = frame('a', 0x14f004fe, [], 'A');
  assert.deepEqual(found([engine, trans], ALL), ['E', 'T', undefined, undefined]);
  assert.deepEqual(found([engine, { ...trans, canId: engine.canId }], ALL), ['E', 'T', undefined, undefined], 'with one CAN ID');
  assert.deepEqual(found([any, engine], ALL), ['E', 'A', 'A', 'A'], 'a source comes before any source');
  assert.deepEqual(found([any, frame('b', 0x10f004fe, [], 'B')], [0x21]), [undefined], 'two for any source');
  assert.deepEqual(found([frame('both', 0x14f004fe, ['Engine', 'Trans'], 'ET'), trans], [0, 3]), ['ET', undefined], 'only what both claim matches neither');
  // Clashes are told where a source is claimed twice, and only there.
  const clash = (...frames: ManualFrameDefinition[]) => frameConflicts(project(frames)).map((item) => item.kind);
  assert.deepEqual(clash(engine, trans), []); assert.deepEqual(clash(any, engine), []); assert.deepEqual(clash(engine, frame('x', 0x18f00400)), ['pgn']);
  assert.deepEqual(clash(frame('both', 0x14f004fe, ['Engine', 'Trans']), trans), ['pgn']); assert.deepEqual(clash(any, frame('b', 0x10f004fe, ['Gateway'])), ['pgn']);
});

test('J1939 matching: another source address of a node counts at once', () => {
  const engine = frame('e', 0x0cf00400, ['Engine'], 'E'); const moved = [node('Engine', 0x05), ...NODES.slice(1)];
  assert.deepEqual(found([engine], [0x00, 0x05]), ['E', undefined]); assert.deepEqual(found(followNodeAddresses(project([engine]), project([engine], moved)).frames, [0x00, 0x05], moved), [undefined, 'E']);
  const before = project([engine, frame('t', 0x0cf00403, ['Trans']), frame('fe', 0x0cf005fe, ['Engine']), frame('own', 0x0cf00600), frame('gw', 0x0cf00700, ['Gateway'])]); const after = { ...before, database: { nodes: moved } };
  assert.equal(manualAnalysisDelta(before, after), undefined, 'the log is decoded again as a whole');
  assert.ok(manualAnalysisDelta(before, { ...before, database: { nodes: NODES.map((item) => ({ ...item, comment: 'c' })) } }), 'not for a comment');
  assert.notEqual(new FrameDefinitions(before).signature, new FrameDefinitions(after).signature);
  // The CAN ID of a Frame that had the node's address follows, so an exported DBC says the same.
  const followed = followNodeAddresses(before, after);
  assert.deepEqual(followed.frames.map((item) => item.canId.toString(16)), ['cf00405', 'cf00403', 'cf005fe', 'cf00600', 'cf00700']);
  assert.deepEqual(changedCanIds(before, followed), [{ frameId: 'e', from: 0x0cf00400, to: 0x0cf00405 }]);
  // Two nodes change places; one Frame cannot take another's CAN ID.
  const swapped = applyCommonRows(before, [{ type: 'saveNode', before: NODES[0], value: node('Engine', 0x03) }, { type: 'saveNode', before: NODES[1], value: node('Trans', 0x00) }]);
  assert.deepEqual(swapped.frames.slice(0, 2).map((item) => item.canId.toString(16)), ['cf00403', 'cf00400']);
  assert.throws(() => applyCommonRows(before, [{ type: 'saveNode', before: NODES[0], value: node('Engine', 0x03) }]), /PGN/, 'two Frames of one PGN from one source');
});

/** ETC2 with 03 in its CAN ID, sent by Engine, which has 05. */
const MISMATCH = (nodes = 'Engine', address = 5, id = 0x18f00503) => ['BU_: Engine Trans Gateway', '', `BO_ ${(id | 0x80000000) >>> 0} ETC2: 8 ${nodes.split(',')[0]}`, ' SG_ Gear : 0|8@1+ (1,0) [0|255] "" Gateway', '',
  ...(nodes.includes(',') ? [`BO_TX_BU_ ${(id | 0x80000000) >>> 0} : ${nodes};`] : []), 'BA_DEF_ BU_  "NmStationAddress" HEX 0 255;', 'BA_DEF_ BO_  "VFrameFormat" ENUM  "StandardCAN","ExtendedCAN","reserved","J1939PG";',
  `BA_ "NmStationAddress" BU_ Engine ${address};`, 'BA_ "NmStationAddress" BU_ Trans 6;', `BA_ "VFrameFormat" BO_ ${(id | 0x80000000) >>> 0} 3;`].join('\n');

const open = (text: string, from = project([], [])) => { const plan = planDbcImport(from, importDbc(text), projectNetworks(from)[0], 'replace', 'm.dbc'); return plan.project; };
const TRIED = [0x03, 0x05, 0x06, 0x07, 0x21, 0xfe];
const matched = (value: Pick<ReturnType<typeof open>, 'frames' | 'database'>, name = 'ETC2') => { const set = new FrameDefinitions(value); return TRIED.filter((source) => set.lookup(0x18f00500 | source, true, 1)?.name === name); };
const shown = (value: Pick<ReturnType<typeof open>, 'frames' | 'database'>, name = 'ETC2') => frameSenders(value.frames.find((item) => item.name === name)!, value.database?.nodes).map(senderText).join(', ');
const exported = (value: ReturnType<typeof open>) => exportDbc(value.frames, value.database).text;
const change = (value: ReturnType<typeof open>, edit: (frame: ManualFrameDefinition, nodes: NonNullable<typeof value.database>['nodes']) => object) => ({ ...value, frames: value.frames.map((item) => item.name === 'ETC2' ? { ...item, ...edit(item, value.database?.nodes) } : item) });
const toggle = (value: ReturnType<typeof open>, name: string | undefined, source?: number) => change(value, (item, nodes) => toggleSender(item, nodes, { name, source }));
const typed = (value: ReturnType<typeof open>, source: number) => change(value, (item, nodes) => withSourceAddress(item, nodes, source));
const setAddress = (value: ReturnType<typeof open>, name: string, address: number) => { const before = value.database!.nodes!.find((item) => item.name === name)!; return applyCommonRows(value, [{ type: 'saveNode', before, value: { ...before, attributes: { ...before.attributes, NmStationAddress: address } } }]); };

test('J1939 senders: a DBC Frame whose CAN ID and node have different addresses is matched by both, and by no other', () => {
  const own = open(MISMATCH()); assert.equal(shown(own), 'Engine (05), Engine (03)'); assert.deepEqual(matched(own), [0x03, 0x05]); assert.equal(own.frames[0].canId, 0x18f00503); assert.equal(own.frames[0].sourceAddresses, undefined);
  for (const [text, label, sources] of [[MISMATCH('Engine', 3), 'Engine (03)', [3]], [MISMATCH('Engine', 5, 0x18f005fe), 'Engine (05)', [5]], [MISMATCH('Gateway'), 'Gateway (03)', [3]], [MISMATCH('Gateway', 5, 0x18f005fe), 'Gateway', TRIED],
    [MISMATCH('Engine,Trans'), 'Engine (05), Engine (03), Trans (06)', [3, 5, 6]], [MISMATCH('Engine,Trans', 3), 'Engine (03), Trans (06)', [3, 6]], [MISMATCH('Gateway,Trans'), 'Gateway (03), Trans (06)', [3, 6]]] as const) {
    const value = open(text); assert.equal(shown(value), label); assert.deepEqual(matched(value), sources, label);
    assert.deepEqual(matched(open(exported(value))), sources); assert.doesNotMatch(exported(value), /SigMixaJ1939Sources/, 'an import is exported as it was');
  }
});

test('J1939 senders: each entry is taken out and put back on its own, and stays so saved, exported and read again', () => {
  const own = open(MISMATCH());
  const same = (value: ReturnType<typeof open>, label: string, sources: number[], attribute: boolean) => {
    assert.equal(shown(value), label); assert.deepEqual(matched(value), sources);
    const saved = { ...value, ...parseProjectJson(JSON.stringify(serializeProject(value))) }; assert.equal(shown(saved), label); assert.deepEqual(matched(saved), sources);
    const text = exported(value); assert.equal(/SigMixaJ1939Sources/.test(text), attribute, label); assert.match(text, /"NmStationAddress" BU_ Engine 5;/);
    const again = open(text); assert.equal(shown(again), label); assert.deepEqual(matched(again), sources); assert.ok(!again.database?.attributeDefinitions?.some((item) => item.name === 'SigMixaJ1939Sources' && again.frames[0].attributes?.SigMixaJ1939Sources !== undefined)); assert.equal(exported(again), text);
  };
  const only03 = toggle(own, 'Engine', 5); same(only03, 'Engine (03)', [3], true); assert.equal(only03.frames[0].canId, 0x18f00503);
  const only05 = toggle(own, 'Engine', 3); same(only05, 'Engine (05)', [5], false); assert.equal(only05.frames[0].canId, 0x18f00505);
  const back = toggle(only03, 'Engine', 5); same(back, 'Engine (05), Engine (03)', [3, 5], false); assert.equal(back.frames[0].sourceAddresses, undefined);
  same(toggle(only05, 'Engine', 3), 'Engine (05), Engine (03)', [3, 5], true);
  const none = toggle(only03, 'Engine', 3); assert.equal(shown(none), ''); assert.deepEqual(matched(none), TRIED); assert.equal(none.frames[0].canId, 0x18f005fe);
  same(toggle(own, 'Trans', 6), 'Engine (05), Engine (03), Trans (06)', [3, 5, 6], false); same(toggle(only03, 'Trans', 6), 'Engine (03), Trans (06)', [3, 6], true); same(toggle(only03, 'Gateway'), 'Engine (03), Gateway', [3], true);
  // Typed: the node that has it, the only node, or the address alone; what is ticked stays.
  same(typed(only05, 0x21), 'Engine (05), Engine (21)', [5, 0x21], true); same(typed(own, 6), 'Engine (05), Engine (03), Trans (06)', [3, 5, 6], false); same(typed(own, 5), 'Engine (05), Engine (03)', [3, 5], false);
  same(typed(toggle(own, 'Trans', 6), 0x21), 'Engine (05), Engine (03), Trans (06), SA 21', [3, 5, 6, 0x21], true);
  same(typed(typed(none, 0x21), 7), 'SA 21, SA 07', [7, 0x21], true); assert.deepEqual(matched(typed(own, 0xfe)), TRIED);
  // Another program gave the Frame another CAN ID: what was chosen says nothing any more.
  assert.deepEqual(matched(open(exported(only03).replaceAll(String((0x18f00503 | 0x80000000) >>> 0), String((0x18f00507 | 0x80000000) >>> 0)))), [5, 7]);
  assert.deepEqual(frameNodes(typed(none, 0x21).frames[0]), ['SA 21']); assert.deepEqual(frameNodes(typed(toggle(own, 'Trans', 6), 0x21).frames[0]), ['Engine', 'Trans', 'SA 21']);
});

test('J1939 senders: NODES changes the address that was the node\'s own, and no other', () => {
  const own = open(MISMATCH()); const only03 = toggle(own, 'Engine', 5); const three = typed(own, 0x21);
  assert.equal(shown(setAddress(own, 'Engine', 7)), 'Engine (07), Engine (03)'); assert.deepEqual(matched(setAddress(own, 'Engine', 7)), [3, 7]);
  assert.equal(shown(setAddress(only03, 'Engine', 7)), 'Engine (03)'); assert.deepEqual(matched(setAddress(only03, 'Engine', 7)), [3]);
  assert.equal(shown(setAddress(three, 'Engine', 7)), 'Engine (07), Engine (03), Engine (21)'); assert.deepEqual(matched(setAddress(three, 'Engine', 7)), [3, 7, 0x21]);
  const equal = setAddress(own, 'Engine', 3); assert.equal(shown(equal), 'Engine (03)'); assert.deepEqual(matched(equal), [3]); assert.deepEqual(matched(setAddress(equal, 'Engine', 7)), [7]);
  // The address in the CAN ID was the node's own.
  const typedOn05 = typed(toggle(own, 'Engine', 3), 0x21); const moved = setAddress(typedOn05, 'Engine', 7); assert.equal(moved.frames[0].canId, 0x18f00507); assert.deepEqual(matched(moved), [7, 0x21]);
  assert.deepEqual(changedCanIds(typedOn05, moved).map((item) => [item.from, item.to, item.sources?.to?.map((source) => source.address)]), [[0x18f00505, 0x18f00507, [7, 0x21]]]);
  const identity = (value: ReturnType<typeof open>, name: string, replacement?: string) => { const result = applyDefinitionIdentity(value, { target: { kind: 'node', name }, replacement }); if ('error' in result) throw new Error(result.error); return result.project; };
  assert.equal(shown(identity(own, 'Engine', 'Motor')), 'Motor (05), Motor (03)'); assert.equal(shown(identity(three, 'Engine', 'Motor')), 'Motor (05), Motor (03), Motor (21)');
  assert.equal(shown(identity(three, 'Engine')), 'SA 05, SA 03, SA 21'); assert.deepEqual(matched(identity(three, 'Engine')), [3, 5, 0x21]); assert.deepEqual(matched(identity(only03, 'Engine')), [3]);
});

/** ETC2 (03 in its CAN ID) and another Frame of the PGN, both sent by Engine, which has 05. */
const WITH_OTHER = (id: number, sender = 'Engine') => { const dbc = (id | 0x80000000) >>> 0; return MISMATCH().replace('BA_DEF_ BU_', `BO_ ${dbc} OTHER: 8 ${sender}\n SG_ Gear : 0|8@1+ (1,0) [0|255] "" Gateway\n\nBA_DEF_ BU_`) + `\nBA_ "VFrameFormat" BO_ ${dbc} 3;`; };
test('J1939 senders: an address another Frame of the PGN has stays that Frame\'s', () => {
  const both = open(WITH_OTHER(0x18f00505)); assert.equal(both.frames.length, 2); assert.equal(shown(both), 'Engine (03)'); assert.equal(shown(both, 'OTHER'), 'Engine (05)'); assert.deepEqual([matched(both), matched(both, 'OTHER')], [[3], [5]]); assert.deepEqual(frameConflicts(both), []);
  assert.doesNotMatch(exported(both), /SigMixaJ1939Sources/); assert.deepEqual(matched(open(exported(both))), [3]);
  // By its node alone (FE), and of another PGN.
  const any = open(WITH_OTHER(0x18f005fe)); assert.deepEqual([matched(any), matched(any, 'OTHER')], [[3], [5]]); assert.deepEqual(matched(open(WITH_OTHER(0x18f00605))), [3, 5]);
  // Both differ from the one node they share: its address would be claimed twice.
  const twice = open(WITH_OTHER(0x18f00507)); assert.deepEqual([matched(twice), matched(twice, 'OTHER')], [[3], [7]]); assert.deepEqual(frameConflicts(twice), []); assert.doesNotMatch(exported(twice), /SigMixaJ1939Sources/); assert.deepEqual(matched(open(exported(twice)), 'OTHER'), [7]);
  // The other is there already; the same DBC again changes nothing.
  const there = open(MISMATCH(), project([frame('o', 0x18f00505, ['Engine'], 'OTHER')], [node('Engine', 5)])); assert.deepEqual([matched(there), matched(there, 'OTHER')], [[3], [5]]);
  const again = open(MISMATCH(), open(MISMATCH())); assert.equal(again.frames.length, 1); assert.deepEqual(matched(again), [3, 5]);
  // Another network has its own.
  const first = project([frame('o', 0x18f00505, ['Engine'], 'OTHER')], [node('Engine', 5)]); const separate = planDbcImport(first, importDbc(MISMATCH()), { id: 'n2', name: 'Second', channels: [2] }, 'replace', 'm.dbc').project;
  assert.equal(shown(separate), 'Engine (05), Engine (03)');
  // Chosen twice by hand it is refused as before.
  assert.deepEqual(frameConflicts(toggle(both, 'Engine', 5)).map((item) => item.kind), ['pgn']);
  // Alone, what was left out must be written.
  assert.match(exportDbc([both.frames[0]], both.database, { selection: true }).text, /BA_ "SigMixaJ1939Sources" BO_ \d+ "03 Engine";/);
});

test('J1939 mismatch: a DBC that changes the address of a node there moves the Frames that had it, not its own', () => {
  const nodes = [node('Engine', 0x05)]; const before = project([frame('old', 0x0cf00405, ['Engine'], 'OLD')], nodes); const imported = importDbc(MISMATCH('Engine', 0x21));
  const [network] = projectNetworks(before); const plan = planDbcImport(before, imported, network, 'replace', 'm.dbc');
  assert.deepEqual(plan.project.frames.map((item) => item.canId.toString(16)), ['cf00421', '18f00503']);
  // The same Frame again: found by its CAN ID, before or after the node's change.
  for (const id of [0x18f00505, 0x18f00521]) { const result = planDbcImport(project([frame('old', 0x18f00505, ['Engine'], 'ETC2')], nodes), importDbc(MISMATCH('Engine', 0x21, id)), network, 'replace', 'm.dbc'); assert.deepEqual([result.conflicts, result.project.frames.map((item) => item.canId)], [1, [id]]); }
});

test('J1939 definitions: own Signal IDs for the own CAN ID, one set per other CAN ID', () => {
  const none = () => undefined; const any = frame('any', 0x18f004fe); const index = new FrameIndex([any], none);
  assert.equal(index.lookup(0x18f004fe, true), any); assert.equal(index.lookup(0x400, false), undefined);
  assert.equal(index.lookup(0x0cf00421, true)!.signals[0].id, concreteSignalId('any-speed', 0x0cf00421)); assert.equal(concreteSignalId('any-speed', 0x0cf00421), 'any-speed@0CF00421');
  assert.equal(index.lookup(0x0cf00421, true), index.lookup(0x0cf00421, true));
  assert.ok(frameMatchesDefinition(received(0x0cf00421), index.lookup(0x0cf00421, true)!));
  assert.ok(!frameMatchesDefinition({ ...received(0x400), extended: false }, frame('std', 0x400)), 'a standard frame never matches by PGN');
});

test('J1939: a project saved by a test version opens, its extra source field left out', () => {
  const value = JSON.parse(JSON.stringify(serializeProject(project([frame('a', 0x0cf00400)])))) as { frames: { j1939Source?: number }[] }; value.frames[0].j1939Source = 0;
  const [restored] = parseProjectJson(JSON.stringify(value)).frames; assert.ok(!('j1939Source' in restored)); assert.equal(restored.canId, 0x0cf00400); assert.equal(restored.j1939, true);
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
    await doc.rebuildSignals({ ...project, frames: [{ ...definition, comment: 'again' }, frame('other', 0x123, [], 'Other')] }, 2, true);
    check();
  } finally { doc.dispose(); fs.rmSync(root, { recursive: true, force: true }); Object.assign(parallelLoadSettings, saved); }
});

for (const onWorkers of [false, true]) test(`a log is decoded from the sources of the nodes only, and again when they change (${onWorkers ? 'workers' : 'main thread'})`, async () => {
  const saved = { ...parallelLoadSettings };
  if (onWorkers) Object.assign(parallelLoadSettings, { minBytes: 0, ascRangeBytes: 3000, workers: 3, minStoredFrames: 0, storedPieceFrames: 250, workerScript: path.join(__dirname, 'logWorker.js') });
  else Object.assign(parallelLoadSettings, { minBytes: Infinity, minStoredFrames: Infinity });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigmixa-j1939-nodes-')); const count = 3000; const file = writeLog(root, count); const other = Math.ceil(count / 3);
  const first = project([frame('eec1', 0x0cf004fe, ['Engine'])], [node('Engine', 0x21)]);
  const doc = new RawLogDocument(vscode.Uri.file(file), file, first, 1, new PluginRegistry());
  const totals = () => ['eec1-speed', concreteSignalId('eec1-speed', 0x0cf00400), concreteSignalId('eec1-speed', 0x0cf00421)].map((id) => doc.signalTablePage([id], 0, 1).total);
  try {
    await doc.whenReady(); assert.deepEqual(totals(), [0, 0, other]);
    await doc.rebuildSignals(project([frame('eec1', 0x0cf004fe, ['Engine'])], [node('Engine', 0x00)]), 2, true); assert.deepEqual(totals(), [0, count - other, 0]);
    await doc.rebuildSignals(project([frame('eec1', 0x0cf004fe, ['Engine'])], [node('Engine', 0x05)]), 3, true); assert.deepEqual(totals(), [0, 0, 0]);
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
    const two = await shownNames(root, ['a-speed', 'b-speed'], [frame('a', 0x0cf00400, [], 'EEC1 Engine'), frame('b', 0x0cf00421, [], 'EEC1 Retarder')]);
    assert.deepEqual([two.catalog, two.graph, two.distribution, two.copied, two.csv], [apart, apart, apart, unit(apart), unit(plain)]);
    // Names that differ, and a Frame matched by its CAN ID, stay as they are.
    const second = frame('b', 0x0cf00421, [], 'EEC1 Retarder'); const renamed = { ...second, signals: [{ ...second.signals[0], name: 'RetarderSpeed' }] };
    const different = await shownNames(root, ['a-speed', 'b-speed'], [frame('a', 0x0cf00400, [], 'EEC1 Engine'), renamed]);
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

test('DBC: the source of a J1939 Frame is the same read from a DBC, set in the editor and read back', () => {
  const lines = (frames: string[], extra: string[] = []) => ['BU_: Engine Trans Gateway', ...frames, 'BA_DEF_ BO_ "VFrameFormat" ENUM "StandardCAN","ExtendedCAN","reserved","J1939PG";', 'BA_DEF_ BU_ "NmStationAddress" HEX 0 255;', ...extra,
    'BA_DEF_DEF_ "VFrameFormat" "J1939PG";', 'BA_DEF_DEF_ "NmStationAddress" 254;', 'BA_ "NmStationAddress" BU_ Engine 0;', 'BA_ "NmStationAddress" BU_ Trans 3;'].join('\n');
  const bo = (canId: number, name: string, sender: string) => [`BO_ ${(canId | 0x80000000) >>> 0} ${name}: 8 ${sender}`, ' SG_ Speed : 24|16@1+ (0.125,0) [0|8031] "rpm" Gateway'];
  const sources = (text: string) => { const { frames, database } = importDbc(text); return frames.map((item) => [item.name, j1939Sources(item, nodeAddresses(database.nodes))]); };
  // One Frame of a PGN alone has its source too; two with FE in the CAN ID have those of their nodes.
  const text = lines([...bo(0x0cf00400, 'Alone', 'Gateway'), ...bo(0x0cf002fe, 'ByEngine', 'Engine'), ...bo(0x18f002fe, 'ByTrans', 'Trans'), ...bo(0x18fef1fe, 'Any', 'Gateway'), ...bo(0x18fef221, 'NoNode', 'Vector__XXX')]);
  const expected = [['Alone', [0]], ['ByEngine', [0]], ['ByTrans', [3]], ['Any', undefined], ['NoNode', [0x21]]];
  assert.deepEqual(sources(text), expected);
  const read = importDbc(text); const written = exportDbc(read.frames, read.database).text;
  assert.deepEqual(sources(written), expected); assert.doesNotMatch(written, /SigMixaJ1939Source/); assert.match(written, /BA_ "ProtocolType" "J1939";/);
  assert.deepEqual(importDbc(written).frames.map((item) => item.canId.toString(16)), read.frames.map((item) => item.canId.toString(16)), 'the CAN IDs stay');
  // The attribute test versions wrote says nothing the CAN ID does not.
  const old = importDbc(lines(bo(0x0cf00421, 'A', 'Vector__XXX'), ['BA_DEF_ BO_ "SigMixaJ1939Source" INT -1 255;', 'BA_DEF_DEF_ "SigMixaJ1939Source" -1;', `BA_ "SigMixaJ1939Source" BO_ ${(0x0cf00421 | 0x80000000) >>> 0} 33;`]));
  assert.ok(!old.frames[0].attributes || !('SigMixaJ1939Source' in old.frames[0].attributes)); assert.deepEqual(j1939Sources(old.frames[0], new Map()), [0x21]);
  // ProtocolType J1939 without Frame formats: extended Frames are J1939.
  const network = importDbc(['BU_: E1', ...bo(0x18fef1fe, 'CCVS1', 'E1'), 'BO_ 256 Std: 8 E1', 'BA_DEF_ "ProtocolType" STRING;', 'BA_ "ProtocolType" "J1939";'].join('\n')).frames;
  assert.deepEqual(network.map((item) => Boolean(item.j1939)), [true, false]);
});

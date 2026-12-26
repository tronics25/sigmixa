import test from 'node:test';
import assert from 'node:assert/strict';
import type { ManualFrameDefinition } from '../src/core/manual/manualDefinition';
import { exportDbc, importDbc } from '../src/core/dbc/dbc';
import { exportNetworkDbcs, exportFrameDbc } from '../src/core/dbc/networkExport';
import { importsToFirstNetwork, networkOfDbc, planDbcImport } from '../src/core/dbc/networkImport';
import { FrameDefinitions } from '../src/core/frame/definitionSet';
import { frameConflicts, newFrameConflicts } from '../src/core/project/networkConflicts';
import { applyNetworks, moveFramesToNetwork, networkMoves } from '../src/core/project/networkEdits';
import { busTypeAllowsFd, isFdFrame, networkMisfit, networkOnChannel, networkOf, parseChannels, projectNetworks, projectUsesJ1939, protocolAllowsPgn, type ProjectNetwork } from '../src/core/project/networks';
import { overrideTemplate, promoteGroupFrames, resolveGroupProject, sharedSignalIds } from '../src/core/project/analysisGroups';
import { composeWorkspace, splitWorkspace } from '../src/core/project/folderLevels';
import { emptyProject, parseProjectJson, serializeProject, type AnalysisGroup, type SigMixaProject } from '../src/core/project/schema';

const frame = (id: string, canId: number, networkId?: string, more: Partial<ManualFrameDefinition> = {}): ManualFrameDefinition =>
  ({ id, name: id, canId, extended: canId > 0x7ff, frameLength: 8, signals: [], ...(networkId ? { networkId } : {}), ...more });
const pgn = (id: string, canId: number, networkId?: string, source?: number) => frame(id, canId, networkId, { j1939: true, ...(source === undefined ? {} : { j1939Source: source }) });
const network = (id: string, channels: number[] = [], attributes?: ProjectNetwork['attributes']): ProjectNetwork => ({ id, name: id.toUpperCase(), ...(channels.length ? { channels } : {}), ...(attributes ? { attributes } : {}) });
const project = (networks: ProjectNetwork[], frames: ManualFrameDefinition[] = [], groups: Partial<AnalysisGroup>[] = []): SigMixaProject => ({ ...emptyProject(), networks, frames,
  ...(groups.length ? { analysisGroups: groups.map((group) => ({ id: 'G', name: 'G', folder: 'G', sourcePaths: [], frames: [], ...group }) as AnalysisGroup) } : {}) });
const stored = (value: SigMixaProject) => parseProjectJson(JSON.stringify(serializeProject(value)));
const ok = (result: ReturnType<typeof applyNetworks>): SigMixaProject => { assert.ok('project' in result, JSON.stringify(result)); return result.project; };

test('a project without networks has one, "Network 1", and saves nothing for it', () => {
  const plain = stored({ ...emptyProject(), frames: [frame('a', 0x100)] });
  assert.deepEqual(projectNetworks(plain).map((item) => item.name), ['Network 1']);
  assert.doesNotMatch(JSON.stringify(serializeProject(plain)), /network/i);
  // Renamed and named back: nothing is stored again.
  const renamed = ok(applyNetworks(plain, projectNetworks(plain), [{ ...projectNetworks(plain)[0], name: 'Body' }]));
  assert.equal(stored(renamed).networks?.[0].name, 'Body');
  assert.equal('networks' in ok(applyNetworks(renamed, projectNetworks(renamed), [{ ...projectNetworks(renamed)[0], name: 'Network 1' }])), false);
});

test('the values an earlier version kept in the database become the first network\'s, in the workspace and in a group\'s own file', () => {
  const old = { schemaVersion: 4, frames: [], database: { version: '1.2', bitTiming: '500', comment: 'c', attributes: { ProtocolType: 'J1939', BusType: 'CAN', DBName: 'X', Baudrate: 500 }, sourceEncoding: 'shift_jis', nodes: [{ name: 'N' }], unknownStatements: ['X_ 1;'] } };
  const read = parseProjectJson(JSON.stringify(old));
  assert.deepEqual(read.networks, [{ id: 'network-1', name: 'Network 1', version: '1.2', bitTiming: '500', comment: 'c', attributes: old.database.attributes, sourceEncoding: 'shift_jis' }]);
  assert.deepEqual(read.database, { nodes: [{ name: 'N' }], unknownStatements: ['X_ 1;'] });
  assert.deepEqual(stored(read), read);
});

test('networks survive storage and the split into level files; broken ones are put right', () => {
  const value = project([network('a', [1, 3], { ProtocolType: 'J1939' }), { ...network('b', [2]), comment: 'body' }], [frame('x', 0x100), frame('y', 0x100, 'b')], [{ networkChannels: { a: [2], b: [1] }, frames: [frame('z', 0x200, 'b')] }]);
  const files = splitWorkspace(value, ['', 'G'], []); const read = (folder: string) => ({ folder, project: stored(files.get(folder)!) });
  const back = composeWorkspace([read(''), read('G')], []);
  assert.deepEqual(back.networks, value.networks); assert.deepEqual(back.frames.map((item) => item.networkId), [undefined, 'b']);
  assert.deepEqual(back.analysisGroups?.[0].networkChannels, { a: [2], b: [1] }); assert.equal(back.analysisGroups?.[0].frames[0].networkId, 'b');
  const odd = parseProjectJson(JSON.stringify({ schemaVersion: 4, frames: [], networks: [{ id: 'a', name: 'A', channels: [2, 'x', 2, -1] }, { id: 'a', name: 'B' }, 5, { id: 'c', name: ' ' }] }));
  assert.deepEqual(odd.networks?.[0], { id: 'a', name: 'A', channels: [2] });
  assert.equal(new Set(odd.networks?.map((item) => item.id)).size, odd.networks?.length); assert.ok(odd.networks?.every((item) => item.name.trim()));
});

test('channels are written as "1, 3"; empty is every channel', () => {
  assert.deepEqual(parseChannels('3, 1,3'), [1, 3]); assert.deepEqual(parseChannels('１、２'), [1, 2]); assert.deepEqual(parseChannels(' '), []);
  for (const text of ['a', '1-3', '-1', '1.5', '70000']) assert.equal(parseChannels(text), undefined, text);
});

test('a received frame gets the network that names its channel first, then the one for every channel; within each: CAN ID, PGN with source, PGN', () => {
  const id = 0x0cf00400;
  const frames = [pgn('a-any', 0x18f004fe, 'a'), pgn('a-src', 0x0cf00400, 'a', 0), frame('b-id', id, 'b'), frame('b-std', 0x100, 'b'), frame('a-std', 0x100, 'a'), frame('b-only', 0x200, 'b')];
  const set = new FrameDefinitions(project([network('a', [1, 3]), network('b')], frames));
  const found = (canId: number, extended: boolean, channel: number) => set.lookup(canId, extended, channel)?.name;
  assert.equal(found(0x100, false, 1), 'a-std'); assert.equal(found(0x100, false, 3), 'a-std'); assert.equal(found(0x100, false, 2), 'b-std');
  assert.equal(found(0x200, false, 1), 'b-only', 'not in the network of the channel: the one for every channel');
  assert.equal(found(id, true, 1), 'a-src', 'a PGN on its channel beats a CAN ID of the network for every channel');
  assert.equal(found(id, true, 2), 'b-id'); assert.equal(found(0x0cf00421, true, 1), 'a-any'); assert.equal(found(0x0cf00421, true, 2), undefined);
  const plugin = new FrameDefinitions(project([network('a', [1]), network('b', [2])], [frame('p', 0x300, undefined, { origin: { type: 'plugin', pluginId: 'x' } as never })]));
  for (const channel of [1, 2, 9]) assert.equal(plugin.lookup(0x300, false, channel)?.name, 'p', 'a Plugin\'s Frame applies on every channel');
});

test('double definitions are only those in one network, on a channel both name, or where neither names one', () => {
  const both = (a: number[], b: number[]) => frameConflicts(project([network('a', a), network('b', b)], [frame('x', 0x100), frame('y', 0x100, 'b')])).length;
  assert.deepEqual([both([], []), both([1], []), both([1], [2]), both([1, 2], [2, 3])], [1, 0, 0, 1]);
  assert.equal(frameConflicts(project([network('a')], [frame('x', 0x100), frame('y', 0x100)])).length, 1);
  const pgns = (a: number[], b: number[]) => frameConflicts(project([network('a', a), network('b', b)], [pgn('x', 0x18f004fe), pgn('y', 0x0cf004fe, 'b')])).map((item) => item.kind);
  assert.deepEqual([pgns([], []), pgns([1], [1]), pgns([1], [2])], [['pgn'], ['pgn'], []]);
});

test('the table of networks is saved as a whole: channels can be swapped, a change that makes two Frames meet cannot be saved', () => {
  const value = project([network('a', [1]), network('b', [2])], [frame('x', 0x100), frame('y', 0x100, 'b')]); const [a, b] = projectNetworks(value);
  const half = applyNetworks(value, [a, b], [{ ...a, channels: [2] }, b]); assert.equal('error' in half && half.error, 'conflict');
  const swapped = ok(applyNetworks(value, [a, b], [{ ...a, channels: [2] }, { ...b, channels: [1] }]));
  assert.deepEqual(projectNetworks(swapped).map((item) => item.channels), [[2], [1]]);
  const error = (next: ProjectNetwork[], before = [a, b]) => { const result = applyNetworks(value, before, next); return 'error' in result ? result.error : 'saved'; };
  assert.equal(error([{ ...a, name: ' ' }, b]), 'name'); assert.equal(error([{ ...a, name: 'b' }, b]), 'duplicateName'); assert.equal(error([]), 'last');
  assert.equal(error([a]), 'used', 'a network with Frames stays'); assert.equal(error([a, b, network('c')]), 'saved'); assert.equal(error([a, b], [b, a]), 'changed');
  // Another network first: every Frame stays in its own.
  const turned = ok(applyNetworks(value, [a, b], [b, a])); const names = (item: SigMixaProject) => item.frames.map((entry) => networkOf(projectNetworks(item), entry).id);
  assert.deepEqual(names(turned), ['a', 'b']);
});

test('channels of a group apply to its logs and to the groups in it, and are checked for Frames that would meet', () => {
  const value = project([network('a', [1]), network('b', [2])], [frame('x', 0x100), frame('y', 0x100, 'b')], [{ id: 'G', networkChannels: { a: [2], b: [1] } }, { id: 'G/H', parentId: 'G', networkChannels: { a: [5] } }]);
  const at = (group: string | undefined, channel: number) => new FrameDefinitions(resolveGroupProject(value, group)).lookup(0x100, false, channel)?.id;
  assert.deepEqual([at(undefined, 1), at('G', 1), at('G', 2)], ['x', 'y', 'x']);
  assert.deepEqual([at('G/H', 5), at('G/H', 1), at('G/H', 2)], ['x', 'y', undefined], 'the nearest level above gives what a group does not');
  assert.deepEqual(frameConflicts(value), []);
  const bad = { ...value, analysisGroups: value.analysisGroups!.map((group) => group.id === 'G' ? { ...group, networkChannels: { a: [2] } } : group) };
  assert.deepEqual(frameConflicts(bad).map((item) => item.place), ['G']);
});

test('a group\'s Frame takes the place of the one above with its CAN ID and network only', () => {
  const value = project([network('a', [1]), network('b', [2])], [frame('x', 0x100), frame('y', 0x100, 'b')], [{ frames: [frame('own', 0x100, 'b')] }]);
  assert.deepEqual(resolveGroupProject(value, 'G').frames.map((item) => item.id).sort(), ['own', 'x']);
  assert.equal(overrideTemplate(value, 'G', 0x100, false, 'n', 'b')?.networkId, 'b'); assert.equal(overrideTemplate(value, 'G', 0x100, false, 'n')?.name, 'x');
  assert.deepEqual(promoteGroupFrames(value, 'G', ['own']).frames.map((item) => item.id).sort(), ['own', 'x']);
});

test('what a protocol and a bus type allow', () => {
  assert.deepEqual(['CAN', 'CANopen', 'J1939', '', 'NMEA2000'].map(protocolAllowsPgn), [false, false, true, true, true]);
  assert.deepEqual(['CAN', 'CAN FD', '', 'LIN'].map(busTypeAllowsFd), [false, true, true, true]);
  const classic = network('a', [], { ProtocolType: 'CAN', BusType: 'CAN' });
  assert.deepEqual([frame('x', 1), pgn('p', 0x18f004fe), frame('f', 1, undefined, { frameLength: 12 }), frame('s', 1, undefined, { canFd: true })].map((item) => networkMisfit(item, classic)), [undefined, 'pgn', 'fd', 'fd']);
  // A protocol that Frames of the network, a group's too, do not fit cannot be chosen.
  const value = project([network('a')], [pgn('p', 0x18f004fe)], [{ frames: [pgn('q', 0x18f005fe)] }]);
  const refused = applyNetworks(value, projectNetworks(value), [classic]); assert.deepEqual('error' in refused && refused.error === 'misfit' && [refused.misfit, refused.count], ['pgn', 2]);
  assert.equal(projectUsesJ1939(value), true); assert.equal(projectUsesJ1939(project([network('a')], [frame('x', 1)])), false);
});

test('the Frames chosen in the list move together or not at all', () => {
  const value = project([network('a', [1]), network('b', [2], { ProtocolType: 'CAN' }), network('c')], [pgn('p', 0x18f004fe), frame('x', 0x100), frame('y', 0x100, 'b')]);
  const moves = networkMoves(value, new Set(['p', 'x']));
  assert.deepEqual(moves.map((item) => [item.id, item.misfits.pgn, item.conflicts]), [['a', 0, 0], ['b', 1, 1], ['c', 0, 0]]);
  assert.deepEqual(moveFramesToNetwork(value, new Set(['p', 'x']), 'c').frames.map((item) => item.networkId), ['c', 'c', 'b']);
  // Overridden in a group: the two would both apply, with the same Signals.
  const signal = { id: 's', name: 'S', unit: '', byteOffset: 0, bitOffset: 0, lengthBits: 8, signedness: 'unsigned', byteOrder: 'little', conversion: { type: 'scale-offset', lsb: 1, lsbText: '1', offset: 0 } } as const;
  const over = project([network('a'), network('b')], [frame('x', 0x100, undefined, { signals: [signal] })], [{ frames: [frame('own', 0x100, undefined, { signals: [signal] })] }]);
  assert.equal(networkMoves(over, new Set(['x'])).find((item) => item.id === 'b')?.overridden, 1);
});

test('what keeps Frames from moving is the same as comparing the whole project before and after: groups, their channels, PGN, CAN FD', () => {
  const signals = (id: string) => ({ signals: [{ id, name: id }] as unknown as ManualFrameDefinition['signals'] });
  const value = project([network('a', [1]), network('b', [2], { ProtocolType: 'CAN' }), network('c', [3], { BusType: 'CAN' }), network('d')], [
    frame('x', 0x100, undefined, signals('sx')), frame('xb', 0x100, 'b', signals('sxb')), frame('xc', 0x100, 'c'), frame('fd', 0x200, undefined, { canFd: true, ...signals('sfd') }), frame('fdb', 0x200, 'b', { frameLength: 16 }),
    pgn('p', 0x18f004fe), pgn('pc', 0x0cf004fe, 'c'), pgn('src', 0x0cf00400, 'd', 0), pgn('src2', 0x18f00400, 'a', 0), frame('far', 0x18ff1234, 'c', signals('far')),
    // Two of one CAN ID in one network: the later hides the other in a group until it is moved away.
    pgn('under', 0x18f00511), pgn('over', 0x18f00511), pgn('meets', 0x0cf00522, 'b')], [
    { id: 'G', frames: [frame('own', 0x100, undefined, signals('sx')), frame('other', 0x300, 'b', signals('sfd'))] },
    { id: 'H', parentId: 'G', networkChannels: { a: [2], b: [1], c: [2] }, frames: [pgn('hp', 0x18f004fe, 'b')] }, { id: 'I', networkChannels: { a: [2] } }]);
  const place = (item: ReturnType<typeof sharedSignalIds>[number]) => JSON.stringify([item.place, item.signalId]);
  const known = new Set(sharedSignalIds(value).map(place)); const names = value.frames.map((item) => item.id); let conflicts = 0; let overridden = 0;
  for (const chosen of [...names.map((name) => [name]), ...names.slice(1).map((name, index) => [names[index], name]), names]) {
    const ids = new Set(chosen);
    for (const move of networkMoves(value, ids)) {
      const moved = moveFramesToNetwork(value, ids, move.id);
      const met = new Set(newFrameConflicts(value, moved).map((item) => item.frames.find((entry) => ids.has(entry.id))?.id ?? item.frames[0].id));
      const shared = new Set(sharedSignalIds(moved).filter((item) => !known.has(place(item))).flatMap((item) => item.frames.map((entry) => entry.id)).filter((id) => ids.has(id)));
      assert.deepEqual([move.conflicts, move.overridden], [met.size, shared.size], `${chosen} to ${move.id}`); conflicts += met.size; overridden += shared.size;
    }
  }
  assert.ok(conflicts && overridden);
});

test('the network of a received channel', () => {
  const networks = [network('a', [1]), network('b'), network('c', [2, 3])];
  assert.deepEqual([1, 2, 3, 4, undefined].map((channel) => networkOnChannel(networks, channel).id), ['a', 'c', 'c', 'b', 'a']);
});

// ---- DBC ----

const dbc = (frames: string[], extra: string[] = []) => importDbc(['VERSION "1"', 'BU_: N1 N2', ...frames, ...extra].join('\n'));
const attribute = (name: string, value: string) => [`BA_DEF_ "${name}" STRING ;`, `BA_DEF_DEF_ "${name}" "";`, `BA_ "${name}" "${value}";`];
const speed = (id = 256, name = 'Speed') => [`BO_ ${id} ${name}: 8 N1`, ' SG_ Value : 0|8@1+ (1,0) [0|0] "" N2'];

test('import: the first DBC becomes the untouched first network, named by its DBName or its file', () => {
  const value = emptyProject(); assert.equal(importsToFirstNetwork(value), true);
  const named = networkOfDbc(dbc(speed(), attribute('DBName', 'Powertrain')), 'file.dbc', 'network-1', []); assert.equal(named.name, 'Powertrain');
  assert.equal(networkOfDbc(dbc(speed()), 'body.dbc', 'network-1', []).name, 'body');
  const { project: next, added } = planDbcImport(value, dbc(speed(), attribute('DBName', 'Powertrain')), named, 'skip', 'f');
  assert.equal(added, 1); assert.deepEqual(projectNetworks(next).map((item) => [item.name, item.version]), [['Powertrain', '1']]); assert.equal(next.frames[0].networkId, undefined); assert.equal(importsToFirstNetwork(next), false);
});

test('import: a second DBC with the same CAN IDs into a network of its own: a conflict without channels, none with them, and IDs of its own', () => {
  const first = dbc(speed()); const second = dbc([...speed(256, 'Door'), ...speed(512, 'Lamp')], attribute('ProtocolType', 'J1939'));
  const value = planDbcImport(emptyProject(), first, { ...networkOfDbc(first, 'a.dbc', 'network-1', []), channels: [1] }, 'skip', 'a').project;
  const fresh = networkOfDbc(second, 'a.dbc', 'n2', projectNetworks(value)); assert.equal(fresh.name, 'a 2');
  assert.equal(planDbcImport(value, second, fresh, 'skip', 'b').conflicts, 0, 'the first has a channel, the second is for the rest');
  assert.equal(planDbcImport(value, second, { ...fresh, channels: [1, 2] }, 'skip', 'b').conflicts, 1);
  const { project: next, added, sharedConflicts } = planDbcImport(value, second, { ...fresh, channels: [2] }, 'skip', 'b');
  assert.equal(added, 2); assert.equal(sharedConflicts, 0, 'network attributes are no conflict');
  assert.deepEqual(next.frames[0], value.frames[0], 'the IDs there already stay');
  const ids = next.frames.flatMap((item) => [item.id, ...item.signals.map((signal) => signal.id)]); assert.equal(new Set(ids).size, ids.length); assert.deepEqual(ids.slice(0, 2), ['dbc-s-100', 'dbc-s-100-value']);
  assert.deepEqual(frameConflicts(next), []);
  // Read again into its network: replaced there, with the same Signal IDs, and the other network is left alone.
  const own = projectNetworks(next).find((item) => item.id === 'n2')!; const again = planDbcImport(next, second, own, 'replace', 'b');
  assert.deepEqual([again.conflicts, again.replaced, again.added], [2, 2, 0]); assert.deepEqual(again.project.frames[0], value.frames[0]);
  assert.deepEqual(again.project.frames.flatMap((item) => item.signals.map((signal) => signal.id)), next.frames.flatMap((item) => item.signals.map((signal) => signal.id)));
});

test('import: an existing network keeps its values and its Frames fit it; a DBC that says CAN and has PGN and CAN FD Frames', () => {
  const eec = [`BO_ ${(0x0cf004fe | 0x80000000) >>> 0} EEC1: 8 N1`, ' SG_ S : 0|8@1+ (1,0) [0|0] "" N2', 'BO_ 300 Long: 64 N1', ' SG_ L : 0|8@1+ (1,0) [0|0] "" N2'];
  const format = ['BA_DEF_ BO_ "VFrameFormat" ENUM "StandardCAN","ExtendedCAN","reserved","J1939PG","StandardCAN_FD";', 'BA_DEF_DEF_ "VFrameFormat" "StandardCAN";', `BA_ "VFrameFormat" BO_ ${(0x0cf004fe | 0x80000000) >>> 0} 3;`, 'BA_ "VFrameFormat" BO_ 300 4;'];
  const mixed = dbc(eec, [...attribute('ProtocolType', 'CAN'), ...attribute('BusType', 'CAN'), ...format]);
  const fresh = networkOfDbc(mixed, 'm.dbc', 'n', []); assert.deepEqual([fresh.attributes?.ProtocolType, fresh.attributes?.BusType], ['J1939', 'CAN FD']);
  const value = project([{ ...network('a', [], { ProtocolType: 'CANopen', DBName: 'Mine' }), comment: 'kept' }, network('b')], [frame('x', 0x100)]);
  const next = planDbcImport(value, mixed, projectNetworks(value)[0], 'skip', 'f').project; const own = projectNetworks(next)[0];
  assert.deepEqual([own.name, own.comment, own.attributes?.DBName, own.attributes?.ProtocolType, own.attributes?.BusType], ['A', 'kept', 'Mine', 'J1939', 'CAN FD']);
  assert.ok(next.frames.every((item) => !networkMisfit(item, networkOf(projectNetworks(next), item))));
});

test('export: one DBC per network, with the nodes and tables its Frames use and those no Frame uses, reads back as it was', () => {
  const value: SigMixaProject = { ...project([
    { ...network('a', [1], { ProtocolType: 'J1939', BusType: 'CAN' }), comment: 'エンジン', sourceEncoding: 'shift_jis' }, network('b', [2], { ProtocolType: 'NMEA2000' }), network('c', [3], { ProtocolType: 'CANopen', BusType: 'CAN FD' })],
  [pgn('EEC1', 0x18f004fe), frame('Std', 0x100, undefined, { transmitter: 'Engine' }), frame('Ext', 0x18ff1234), frame('Door', 0x100, 'b', { transmitter: 'Body' }), pgn('Wind', 0x19fd0200, 'b'), frame('Nmt', 0x700, 'c', { canFd: true })]),
  database: { nodes: [{ name: 'Engine' }, { name: 'Body' }, { name: 'Spare' }] } };
  const files = exportNetworkDbcs(value); assert.deepEqual(files.map((file) => [file.fileName, file.encoding]), [['A.dbc', 'shift_jis'], ['B.dbc', 'utf-8'], ['C.dbc', 'utf-8']]);
  const read = files.map((file) => importDbc(file.result.text));
  assert.deepEqual(read.map((item) => item.database.nodes?.map((node) => node.name)), [['Engine', 'Spare'], ['Body', 'Spare'], ['Spare']]);
  assert.deepEqual(read.map((item) => [item.database.attributes?.ProtocolType, item.database.attributes?.BusType]), [['J1939', 'CAN'], ['NMEA2000', undefined], ['CANopen', 'CAN FD']]);
  assert.equal(read[0].database.comment, 'エンジン');
  const shape = (items: readonly ManualFrameDefinition[]) => items.map((item) => [item.name, item.canId, item.extended, !!item.j1939, item.frameLength, isFdFrame(item)]);
  read.forEach((item, index) => assert.deepEqual(shape(item.frames), shape(value.frames.filter((entry) => networkOf(value.networks!, entry) === value.networks![index]))));
  const one = importDbc(exportFrameDbc(value, value.frames[4]).result.text); assert.deepEqual([one.frames.length, one.database.attributes?.ProtocolType], [1, 'NMEA2000']);
});

test('export: names that are no file names, or would be one file', () => {
  const names = exportNetworkDbcs(project([{ id: 'a', name: 'A/B' }, { id: 'b', name: 'a:b' }, { id: 'c', name: 'C.' }])).map((file) => file.fileName);
  assert.deepEqual(names, ['A-B.dbc', 'a-b 2.dbc', 'C.dbc']);
});

test('export fix: an extended Frame of a J1939 network is not read back as a PGN; CAN FD Frames are not written as BusType CAN', () => {
  for (const selection of [false, true]) {
    const written = exportDbc([frame('Ext', 0x18ff1234)], { attributes: { ProtocolType: 'J1939' } }, { selection }).text; assert.match(written, /BA_ "VFrameFormat" BO_ \d+ 1;/);
    assert.deepEqual(importDbc(written).frames.map((item) => [item.canId, item.extended, !!item.j1939]), [[0x18ff1234, true, false]]);
    const fd = importDbc(exportDbc([frame('Fd', 0x100, undefined, { frameLength: 16 })], { attributes: { BusType: 'CAN' } }, { selection }).text);
    assert.equal(fd.database.attributes?.BusType, 'CAN FD');
  }
});

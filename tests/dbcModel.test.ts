import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { decodeDbcText, exportDbc, importDbc, readDbcStatements } from '../src/core/dbc/dbc';
import { shownAttributeDefinitions, shownAttributes, validNodeAttributes, withNodeAttributes } from '../src/core/dbc/attributeEditing';
import { applyAttributeDefinition, sameDefault } from '../src/core/dbc/attributeDefinitionEdit';
import { applyCommonMetadata } from '../src/core/dbc/commonMetadata';
import { applyNetworks } from '../src/core/project/networkEdits';
import { networkDatabase, projectNetworks, splitDatabase } from '../src/core/project/networks';
import { applyIndependentList, applyStandaloneEdit } from '../src/core/dbc/standaloneEditing';
import { hasCommonDbcDefinitions, mergeDbcDatabase, type DbcAttributeDefinition, type DbcDatabase } from '../src/core/dbc/database';
import { createManualSignal, decodeProjection } from '../src/core/manual/manualDefinition';
import { emptyProject, parseProjectJson, serializeProject, type SigMixaProject } from '../src/core/project/schema';
import { composeWorkspace, splitWorkspace } from '../src/core/project/folderLevels';

const fixture = (name: string) => readFileSync(path.resolve('tests/fixtures/dbc', name));
const full = () => { const { text, encoding } = decodeDbcText(fixture('full.dbc')); return { text, ...importDbc(text, 'full.dbc', { encoding }) }; };
const codes = (diagnostics: readonly { code: string }[]) => diagnostics.map((item) => item.code);

test('relation edits validate the current scope and retain unchanged imported values', () => {
  const definitions: DbcDatabase = { attributeDefinitions: [
    { name: 'Limit', objectType: 'BU_BO_REL_', valueType: 'INT', minimum: 0, maximum: 20 },
    { name: 'Limit', objectType: 'BU_SG_REL_', valueType: 'INT', minimum: 0, maximum: 10 },
  ] };
  const before = { ECU: { Limit: 21 }, Bench: { Imported: 'original' } };
  const after = withNodeAttributes(before, 'Drive', { Limit: 15 });
  assert.equal(validNodeAttributes(definitions, 'BU_BO_REL_', before, after), true);
  assert.equal(validNodeAttributes(definitions, 'BU_SG_REL_', before, after), false);
  assert.equal(validNodeAttributes(definitions, 'BU_BO_REL_', before, { ECU: { Limit: 22 } }), false);
  assert.deepEqual(withNodeAttributes(after, 'Drive', undefined), before);
  assert.equal(withNodeAttributes({ ECU: { Limit: 0 } }, 'ECU', undefined), undefined);
});

test('relation assignments accept DBC identifiers that are also ordinary object property names', () => {
  const imported = importDbc([
    'BU_: __proto__ constructor',
    'BO_ 100 Frame: 1 constructor',
    'BA_DEF_REL_ BU_BO_REL_ "__proto__" INT 0 7;',
    'BA_REL_ "__proto__" BU_BO_REL_ __proto__ 100 0;',
    'BA_REL_ "__proto__" BU_BO_REL_ constructor 100 2;',
  ].join('\n'));
  const previous = imported.frames[0].nodeAttributes;
  assert.deepEqual(previous, { ['__proto__']: { ['__proto__']: 0 }, constructor: { ['__proto__']: 2 } });
  const frame = { ...imported.frames[0], nodeAttributes: withNodeAttributes(previous, '__proto__', { ['__proto__']: 4 }) };
  const saved = parseProjectJson(JSON.stringify(serializeProject({ ...emptyProject(), frames: [frame], database: imported.database })));
  const again = importDbc(exportDbc(saved.frames, saved.database).text);
  assert.deepEqual(again.frames[0].nodeAttributes, { ['__proto__']: { ['__proto__']: 4 }, constructor: { ['__proto__']: 2 } });
});

test('a full DBC is read completely: nodes, comments, attributes, environment variables, Signal groups and the rest', () => {
  const { frames, database, diagnostics } = full();
  assert.deepEqual(codes(diagnostics), []);
  const byName = new Map(frames.map((frame) => [frame.name, frame]));
  const engine = byName.get('EngineStatus')!;
  assert.equal(engine.transmitter, 'Engine'); assert.deepEqual(engine.extraTransmitters, ['Gateway', 'Dashboard']);
  assert.equal(engine.comment, 'Engine status; sent every 10 ms');
  assert.deepEqual(engine.attributes, { GenMsgDelayTime: 255, GenMsgSendType: 'Cyclic' }, 'GenMsgCycleTime and VFrameFormat become fields; the send type name is kept to be written back');
  assert.equal(engine.expectedPeriodMs, 10); assert.equal(engine.sendMode, 'periodic');
  assert.deepEqual(engine.nodeAttributes, { Gateway: { GenMsgTimeout: 250 } });
  const [speed, coolant, gear, lamp] = engine.signals;
  assert.deepEqual(speed.receivers, ['Gateway', 'Dashboard']); assert.equal(speed.comment, 'Crankshaft speed');
  assert.deepEqual(speed.attributes, { GenSigStartValue: 800.5 }); assert.deepEqual(speed.nodeAttributes, { Dashboard: { GenSigTimeoutTime: 500 } });
  assert.deepEqual(gear.attributes, { GenSigSendType: 'OnWrite' }, 'an ENUM value is kept as its name');
  assert.equal(gear.valueTableName, 'GearTable'); assert.equal(lamp.valueTableName, 'OnOff'); assert.equal(coolant.valueTableName, undefined);
  assert.deepEqual(engine.signalGroups, [{ name: 'EngineGroup', repetitions: 1, signalIds: [speed.id, coolant.id] }]);
  assert.equal(byName.get('ExtendedStatus')!.signals[1].receivers, undefined, 'Vector__XXX is no receiver');
  assert.deepEqual([byName.get('FdShort')!.canFd, byName.get('FdShort')!.extended], [true, true]);
  assert.equal(byName.get('FdLong')!.canFd, undefined, 'a Frame longer than 8 bytes is CAN FD anyway');
  assert.equal(byName.get('FdLong')!.sendMode, 'event');
  assert.deepEqual(byName.get('J1939Frame')!.attributes, { VFrameFormat: 'J1939PG' });
  // Long names replace the shortened DBC names; Signal IDs keep the DBC name.
  const long = byName.get('LongMessageNameThatIsDefinitelyOver32')!;
  assert.equal(long.transmitter, 'VeryLongNodeNameThatExceedsTheLimitOfCANdb');
  assert.equal(long.signals[0].name, 'ThisSignalNameIsLongerThanThirtyTwoCharacters'); assert.equal(long.signals[0].id, 'dbc-s-400-thissignalnameislongerthanthirty');
  const muxed = byName.get('Muxed')!;
  assert.deepEqual(muxed.signals.map((signal) => signal.name), ['Mode', 'Inner', 'ValueA', 'ValueB', 'Leaf', 'Plain']);
  const leaf = muxed.signals.find(signal => signal.name === 'Leaf')!;
  assert.deepEqual(leaf.multiplexing, { type: 'conditional', selectorId: muxed.signals[1].id, ranges: [{ from: 5, to: 5 }] });
  assert.equal(leaf.comment, 'Selected by Inner');
  assert.deepEqual(leaf.attributes, { GenSigStartValue: 3 });
  assert.deepEqual(leaf.valueLabels, { 0: 'Zero' });
  assert.deepEqual(database.version, '1.2.3'); assert.equal(database.bitTiming, '500 : 12,34'); assert.equal(database.newSymbols?.length, 28);
  assert.equal(database.comment, 'Network comment\nspanning two lines with a "quote"');
  assert.deepEqual(database.attributes, { BusType: 'CAN FD', ProtocolType: '', DBName: 'Full' });
  assert.deepEqual(database.nodes, [
    { name: 'Engine', comment: 'The engine ECU', attributes: { ILUsed: 'Yes' } }, { name: 'Gateway', attributes: { NodeLayerModules: 'CANoeILNVector.dll' } },
    { name: 'Dashboard' }, { name: 'VeryLongNodeNameThatExceedsTheLimitOfCANdb' },
  ]);
  assert.deepEqual(database.valueTables, [{ name: 'GearTable', values: { 0: 'Park', 1: 'Reverse', 2: 'Neutral', 3: 'Drive' } }, { name: 'OnOff', values: { 0: 'Off', 1: 'On' } }]);
  const definitions = new Map(database.attributeDefinitions!.map((definition) => [`${definition.objectType} ${definition.name}`, definition]));
  assert.equal(definitions.size, 19, 'definitions are kept as read, consumed ones included');
  assert.deepEqual(definitions.get('BO_ GenMsgDelayTime'), { name: 'GenMsgDelayTime', objectType: 'BO_', valueType: 'HEX', minimum: 0, maximum: 65535, default: 0 });
  assert.deepEqual(definitions.get('BU_EV_REL_ EnvAccess'), { name: 'EnvAccess', objectType: 'BU_EV_REL_', valueType: 'ENUM', values: ['Read', 'Write'], default: 'Read' });
  assert.deepEqual(database.environmentVariables![0], {
    name: 'EngineMode', type: 0, minimum: 0, maximum: 3, unit: '', initialValue: 1, id: 1, accessType: 'DUMMY_NODE_VECTOR1', accessNodes: ['Engine', 'Gateway'],
    comment: 'Mode of the engine', attributes: { EnvPriority: 7 }, nodeAttributes: { Engine: { EnvAccess: 'Write' } }, valueLabels: { 0: 'Off', 1: 'Idle', 2: 'Run' },
  });
  assert.equal(database.environmentVariables![1].name, 'EnvVarWithAVeryLongNameBeyondThe32Limit'); assert.equal(database.environmentVariables![2].dataSize, 4);
  assert.deepEqual(database.independentSignals!.map((signal) => [signal.id, signal.name, signal.comment, signal.valueLabels]), [['dbc-independent-orphan', 'Orphan', 'Not sent in any frame', { 0: 'None' }]]);
  assert.deepEqual(database.unknownStatements, ['SGTYPE_ TempType : 8@1+ (1,-40) [-40|215] "degC" 0 , OnOff;', 'CAT_DEF_ 1 Powertrain 0;']);
  assert.equal(database.sourceEncoding, 'utf-8');
});

test('import → export → import keeps every DBC item, and unknown statements are written back verbatim', () => {
  const first = full();
  const exported = exportDbc(first.frames, first.database);
  assert.deepEqual(exported.diagnostics, []);
  for (const statement of first.database.unknownStatements!) assert.ok(exported.text.includes(`${statement}\n`), statement);
  for (const statement of first.frames.flatMap((frame) => frame.unsupportedStatements ?? [])) assert.ok(exported.text.includes(statement), statement);
  assert.match(exported.text, /^BO_ 1024 LongMessageNameThatIsDefinitelyO: 8 VeryLongNodeNameThatExceedsTheLi$/m, 'a long name is written shortened, with its LongSymbol');
  assert.match(exported.text, /BA_ "SystemSignalLongSymbol" SG_ 1024 ThisSignalNameIsLongerThanThirty "ThisSignalNameIsLongerThanThirtyTwoCharacters";/);
  assert.match(exported.text, /SG_ Inner m3M :/, 'the inner selector stays a nested Multiplexer');
  const second = importDbc(exported.text, 'again.dbc', { encoding: 'utf-8' });
  assert.deepEqual(codes(second.diagnostics), []);
  assert.deepEqual(second.frames, first.frames);
  assert.deepEqual(second.database, first.database);
});

test('a Shift_JIS DBC keeps its Japanese comments, units and labels, and remembers its encoding', () => {
  const { text, encoding } = decodeDbcText(fixture('full-shift_jis.dbc'));
  assert.equal(encoding, 'shift_jis');
  const imported = importDbc(text, 'sjis.dbc', { encoding }); assert.deepEqual(imported.diagnostics, []);
  const [frame] = imported.frames;
  assert.equal(frame.comment, '状態フレーム'); assert.equal(frame.signals[0].unit, '℃'); assert.equal(frame.signals[0].comment, '冷却水温度');
  assert.deepEqual(frame.signals[0].attributes, { DisplayName: '水温' }); assert.deepEqual(frame.signals[1].valueLabels, { 0: '停止', 1: '走行', 2: '異常' });
  assert.deepEqual([imported.database.version, imported.database.comment, imported.database.sourceEncoding], ['日本語', '車両ネットワーク\n二行目', 'shift_jis']);
  const again = importDbc(exportDbc(imported.frames, imported.database).text, 'again.dbc', { encoding });
  assert.deepEqual([again.frames, again.database], [imported.frames, imported.database]);
});

test('the statement reader keeps semicolons and line breaks inside quotes, and does not let a missing semicolon swallow the next statement', () => {
  const statements = readDbcStatements('CM_ BO_ 1 "a; b\nBO_ c";  BA_ "X" 1;\nBA_DEF_ "Y" INT 0 1\nBO_ 2 F: 8 N\n SG_ S : 0|8@1+ (1,0) [0|0] "" N\nVAL_ 2 S 1 "x"\n  0 "y";\n');
  assert.deepEqual(statements.map((item) => [item.keyword, item.line, item.terminated]), [['CM_', 1, true], ['BA_', 2, true], ['BA_DEF_', 3, false], ['BO_', 4, true], ['SG_', 5, true], ['VAL_', 6, true]]);
  assert.equal(statements[0].text, 'CM_ BO_ 1 "a; b\nBO_ c";');
  const imported = importDbc('BA_DEF_ BO_ "Ok" INT 0 1\nBO_ 2 F: 8 N\n SG_ S : 0|8@1+ (1,0) [0|0] "" N\n');
  assert.equal(imported.frames.length, 1); assert.deepEqual(codes(imported.diagnostics), ['DBC_STATEMENT_SYNTAX']);
  assert.deepEqual(imported.database.unknownStatements, ['BA_DEF_ BO_ "Ok" INT 0 1']);
});

test('nothing is dropped silently: unknown references and undefined attributes are kept and reported', () => {
  const source = 'BU_: A\nBO_ 1 F: 8 A\n SG_ S : 0|8@1+ (1,0) [0|0] "" A\nCM_ BO_ 9 "x";\nCM_ BU_ Nobody "y";\nBA_ "Free" BO_ 1 5;\nBA_ "Free" BO_ 9 5;\nSIG_GROUP_ 1 G 1 : S Missing;\nBO_TX_BU_ 9 : A;\n';
  const imported = importDbc(source);
  assert.deepEqual(codes(imported.diagnostics), ['DBC_COMMENT_REFERENCE', 'DBC_COMMENT_REFERENCE', 'DBC_ATTRIBUTE_UNDEFINED', 'DBC_ATTRIBUTE_REFERENCE', 'DBC_SIGNAL_GROUP_REFERENCE', 'DBC_TRANSMITTER_REFERENCE']);
  assert.deepEqual(imported.frames[0].attributes, { Free: 5 }, 'a value without BA_DEF_ is kept as written');
  assert.deepEqual(imported.database.unknownStatements, ['CM_ BO_ 9 "x";', 'CM_ BU_ Nobody "y";', 'BA_ "Free" BO_ 9 5;', 'BO_TX_BU_ 9 : A;']);
  const exported = exportDbc(imported.frames, imported.database);
  assert.deepEqual(codes(exported.diagnostics), ['DBC_ATTRIBUTE_UNDEFINED']);
  assert.match(exported.text, /BA_DEF_ BO_ {2}"Free" INT /); assert.match(exported.text, /BA_ "Free" BO_ 1 5;/);
});

test('VECTOR__INDEPENDENT_SIG_MSG is no longer an error: its Signals are kept in the database', () => {
  const imported = importDbc('BO_ 3221225472 VECTOR__INDEPENDENT_SIG_MSG: 0 Vector__XXX\n SG_ Lone : 0|8@1+ (1,0) [0|255] "" Vector__XXX\n');
  assert.deepEqual(imported.diagnostics, []); assert.equal(imported.frames.length, 0);
  assert.deepEqual(imported.database.independentSignals?.map((signal) => signal.name), ['Lone']);
});

test('VFrameFormat ExtendedCAN marks a Frame extended even without the ID flag', () => {
  const imported = importDbc('BO_ 300 F: 8 N\n SG_ S : 0|8@1+ (1,0) [0|0] "" N\nBA_DEF_ BO_ "VFrameFormat" ENUM "StandardCAN","ExtendedCAN";\nBA_ "VFrameFormat" BO_ 300 1;\n');
  assert.deepEqual(imported.diagnostics, []);
  assert.deepEqual([imported.frames[0].id, imported.frames[0].extended, imported.frames[0].signals[0].id, imported.frames[0].attributes], ['dbc-e-12c', true, 'dbc-e-12c-s', undefined]);
});

test('exporting selected Frames writes only what they refer to', () => {
  const { frames, database } = full();
  const text = exportDbc(frames.filter((frame) => frame.name === 'EngineStatus'), database, { selection: true }).text;
  assert.match(text, /^BU_: Engine Gateway Dashboard$/m);
  assert.match(text, /VAL_TABLE_ GearTable/); assert.match(text, /VAL_TABLE_ OnOff/);
  assert.match(text, /BA_DEF_ BO_ {2}"GenMsgDelayTime"/); assert.doesNotMatch(text, /EnvPriority|^SGTYPE_ |^CAT_DEF_ |VECTOR__INDEPENDENT_SIG_MSG|^EV_ |"DBName"/m);
  assert.match(text, /^VERSION "1\.2\.3"$/m);
  const again = importDbc(text); assert.deepEqual(again.diagnostics, []);
  assert.deepEqual(again.frames, frames.filter((frame) => frame.name === 'EngineStatus'));
});

test('importing into a level that has a database merges it by name', () => {
  const existing: DbcDatabase = { version: 'old', nodes: [{ name: 'A', comment: 'mine' }], attributeDefinitions: [{ name: 'X', objectType: 'BO_', valueType: 'INT', minimum: 0, maximum: 1 }], unknownStatements: ['FILTER 1;'] };
  const imported: DbcDatabase = { version: 'new', nodes: [{ name: 'A', comment: 'theirs' }, { name: 'B' }], attributeDefinitions: [{ name: 'X', objectType: 'SG_', valueType: 'STRING' }], unknownStatements: ['FILTER 1;', 'CAT_ 1;'] };
  const skipped = mergeDbcDatabase(existing, imported, 'skip');
  assert.deepEqual(skipped.database, { version: 'old', nodes: [{ name: 'A', comment: 'mine' }, { name: 'B' }], attributeDefinitions: [existing.attributeDefinitions![0], imported.attributeDefinitions![0]], unknownStatements: ['FILTER 1;', 'CAT_ 1;'] });
  assert.deepEqual(codes(skipped.diagnostics), ['DBC_DATABASE_MERGE_CONFLICT']);
  const replaced = mergeDbcDatabase(existing, imported, 'replace');
  assert.deepEqual(replaced.database?.nodes, [{ name: 'A', comment: 'theirs' }, { name: 'B' }]); assert.deepEqual(replaced.diagnostics, []);
  assert.deepEqual(mergeDbcDatabase(undefined, {}, 'skip').database, undefined, 'an empty import adds no database');
});

test('project.json keeps the database and every DBC field; a project without DBC data is stored as before', () => {
  const { frames, database } = full();
  const group = { id: 'A', name: 'A', folder: 'A', sourcePaths: [], frames, database: { version: 'group' } };
  const project: SigMixaProject = { ...emptyProject(), frames, database, analysisGroups: [group] };
  const restored = parseProjectJson(JSON.stringify(serializeProject(project)));
  assert.deepEqual(restored.frames.map((frame) => [frame.transmitter, frame.extraTransmitters, frame.nodeAttributes, frame.canFd]), frames.map((frame) => [frame.transmitter, frame.extraTransmitters, frame.nodeAttributes, frame.canFd]));
  assert.deepEqual(restored.frames.map((frame) => [frame.comment, frame.attributes, frame.signalGroups, frame.unsupportedStatements, frame.signals.map((signal) => [signal.receivers, signal.comment, signal.attributes, signal.nodeAttributes, signal.valueTableName])]),
    frames.map((frame) => [frame.comment, frame.attributes, frame.signalGroups, frame.unsupportedStatements, frame.signals.map((signal) => [signal.receivers, signal.comment, signal.attributes, signal.nodeAttributes, signal.valueTableName])]));
  // A database saved with its network's values in it (as before there were networks): the first network has them, and none is lost.
  assert.deepEqual(JSON.parse(JSON.stringify(networkDatabase(restored.database, restored.networks![0]))), JSON.parse(JSON.stringify(database)));
  assert.deepEqual(Object.keys(restored.database!).filter((key) => ['version', 'bitTiming', 'comment', 'attributes', 'sourceEncoding'].includes(key)), []);
  assert.deepEqual(restored.analysisGroups?.[0].database, { version: 'group' });
  // Malformed DBC data is dropped instead of failing the project.
  const odd = parseProjectJson(JSON.stringify({ schemaVersion: 4, frames: [{ id: 'f', name: 'F', canId: '0x1', frameLength: 8, signals: [], comment: 5, attributes: { a: {}, b: 'ok' }, signalGroups: [{ name: 1 }] }], database: { nodes: [{}, { name: 'N' }], attributeDefinitions: [{ name: 'X', objectType: 'XX', valueType: 'INT' }] } }));
  assert.deepEqual([odd.frames[0].comment, odd.frames[0].attributes, odd.frames[0].signalGroups, odd.database], [undefined, { b: 'ok' }, undefined, { nodes: [{ name: 'N' }] }]);
  assert.equal(parseProjectJson(JSON.stringify({ schemaVersion: 4, frames: [], database: {} })).database, undefined);
  // Every shipped project.json: no new keys appear, and saving it twice gives the same text.
  const files = (directory: string): string[] => readdirSync(directory).flatMap((name) => { const file = path.join(directory, name); return statSync(file).isDirectory() ? files(file) : name === 'project.json' ? [file] : []; });
  const samples = files(path.resolve('sample')); assert.ok(samples.length >= 5);
  for (const file of samples) {
    const once = JSON.stringify(serializeProject(parseProjectJson(readFileSync(file, 'utf8'))), null, 2);
    assert.doesNotMatch(once, /"(database|networks|networkId|networkChannels|receivers|transmitter|extraTransmitters|nodeAttributes|valueTableName|canFd|signalGroups|unsupportedStatements)"/, file);
    assert.equal(JSON.stringify(serializeProject(parseProjectJson(once)), null, 2), once, file);
  }
});

test('a group level database survives composing and splitting the workspace', () => {
  const root = { ...emptyProject(), database: { version: 'root' } }; const groupLevel = { ...emptyProject(), database: { comment: 'group' } };
  const composed = composeWorkspace([{ folder: '', project: root }, { folder: 'A', project: groupLevel }], []);
  assert.deepEqual(composed.database, { version: 'root' }); assert.deepEqual(composed.analysisGroups?.[0].database, { comment: 'group' });
  const split = splitWorkspace(composed, ['', 'A'], []);
  assert.deepEqual(split.get('')!.database, { version: 'root' }); assert.deepEqual(split.get('A')!.database, { comment: 'group' });
  assert.equal('database' in splitWorkspace({ ...emptyProject() }, [''], []).get('')!, false, 'no empty database key');
});

test('the decode projection leaves out what decoding does not use', () => {
  const [frame] = full().frames;
  const projected = decodeProjection(frame);
  assert.deepEqual(Object.keys(projected).filter((key) => ['comment', 'attributes', 'nodeAttributes', 'transmitter', 'extraTransmitters', 'signalGroups', 'unsupportedStatements'].includes(key)), []);
  assert.ok(projected.signals.every((signal) => !('receivers' in signal) && !('comment' in signal) && !('attributes' in signal) && !('valueTableName' in signal) && !('nodeAttributes' in signal)));
  assert.equal(projected.expectedPeriodMs, frame.expectedPeriodMs);
});

test('a 50k-line DBC is read in linear time', () => {
  const lines: string[] = ['BA_DEF_ BO_  "GenMsgCycleTime" INT 0 65535;']; const tail: string[] = [];
  for (let id = 1; lines.length + tail.length < 50_000; id++) {
    lines.push(`BO_ ${id} F${id}: 8 A`);
    for (let index = 0; index < 8; index++) { lines.push(` SG_ S${index} : ${index * 8}|8@1+ (1,0) [0|255] "" B`); tail.push(`VAL_ ${id} S${index} 0 "Off" 1 "On" ;`); }
    tail.push(`CM_ BO_ ${id} "Frame ${id}";`, `BA_ "GenMsgCycleTime" BO_ ${id} 10;`);
  }
  const text = [...lines, ...tail].join('\n');
  importDbc(text); // warm up
  const start = performance.now(); const result = importDbc(text); const elapsed = performance.now() - start;
  assert.ok(result.frames.length > 2000);
  // The target is under 100 ms on an M4; the bound here leaves room for slow test machines.
  assert.ok(elapsed < 1000, `${elapsed.toFixed(0)} ms`);
});

test('a new Signal does not take over the DBC comment and attributes of the Signal above it', () => {
  const previous = full().frames[0].signals[0];
  const created = createManualSignal('new', previous);
  assert.deepEqual([created.comment, created.attributes, created.nodeAttributes, created.receivers], [undefined, undefined, undefined, previous.receivers]);
});

test('names that are no DBC identifier are written as ASCII names and read back from SigMixaOriginalName', () => {
  const source = 'BU_: ECU\nBO_ 291 F: 8 ECU\n SG_ A : 0|8@1+ (1,0) [0|255] "" ECU\n SG_ B : 8|8@1+ (1,0) [0|255] "" ECU\n SG_ C : 16|8@1+ (1,0) [0|255] "" ECU\n SG_ D : 24|8@1+ (1,0) [0|255] "" ECU\n';
  const [frame] = importDbc(source).frames;
  const renamed = {
    ...frame, name: 'エンジン状態', transmitter: 'エンジンECU',
    signals: [{ ...frame.signals[0], name: '回転数', receivers: ['メーター'] }, { ...frame.signals[1], name: 'Speed速度' }, { ...frame.signals[2], name: '2速' }, { ...frame.signals[3], name: '速度' }],
  };
  const exported = exportDbc([renamed], { nodes: [{ name: 'エンジンECU' }, { name: 'メーター' }] });
  assert.deepEqual(exported.diagnostics.map((item) => [item.code, item.severity]), [['DBC_NAME_NORMALIZED', 'info'], ['DBC_NAME_NORMALIZED', 'info'], ['DBC_NAME_NORMALIZED', 'info'], ['DBC_NAME_NORMALIZED', 'info']]);
  assert.match(exported.diagnostics[0].message, /SigMixaOriginalName/);
  // Fallback names by position, kept ASCII letters, a name left starting with a digit falls back, and names stay unique.
  assert.match(exported.text, /^BU_: ECU_2 Node_2 ECU$/m, 'the node really named ECU keeps its name; “エンジンECU” becomes ECU_2');
  assert.match(exported.text, /^BO_ 291 Frame_123: 8 ECU_2$/m);
  assert.match(exported.text, /SG_ Signal_1 : .* Node_2$/m); assert.match(exported.text, /SG_ Speed : .* ECU$/m); assert.match(exported.text, /SG_ Signal_3 : /); assert.match(exported.text, /SG_ Signal_4 : /);
  assert.doesNotMatch(exported.text, /__/, 'no "___" names');
  for (const type of ['BU_', 'BO_', 'SG_']) assert.match(exported.text, new RegExp(`BA_DEF_ ${type}  "SigMixaOriginalName" STRING ;`));
  assert.equal(exported.text.match(/BA_DEF_DEF_ {2}"SigMixaOriginalName"/g)?.length, 1, 'one default for the attribute name');
  assert.doesNotMatch(exported.text, /BA_DEF_ EV_ {2}"SigMixaOriginalName"/, 'only the object types that need it');
  const again = importDbc(exported.text);
  assert.deepEqual(again.diagnostics, []);
  assert.deepEqual([again.frames[0].name, again.frames[0].transmitter, again.frames[0].signals.map((signal) => signal.name), again.frames[0].signals[0].receivers], ['エンジン状態', 'エンジンECU', ['回転数', 'Speed速度', '2速', '速度'], ['メーター']]);
  assert.deepEqual(again.database.nodes?.map((node) => node.name), ['エンジンECU', 'メーター', 'ECU']);
  assert.deepEqual(again.frames[0].signals.map((signal) => signal.receivers), [['メーター'], ['ECU'], ['ECU'], ['ECU']]);
  assert.equal(again.frames[0].attributes, undefined, 'the name attribute is not kept as an attribute');
  assert.deepEqual(again.frames[0].signals.map((signal) => signal.id), ['dbc-s-123-signal_1', 'dbc-s-123-speed', 'dbc-s-123-signal_3', 'dbc-s-123-signal_4'], 'IDs come from the DBC identifiers');
  // Two names that drop to the same ASCII name stay unique.
  const twins = exportDbc([{ ...frame, signals: [{ ...frame.signals[0], name: 'Aあ' }, { ...frame.signals[1], name: 'Aい' }] }]).text;
  assert.match(twins, /SG_ A : /); assert.match(twins, /SG_ A_2 : /);
  assert.deepEqual(importDbc(twins).frames[0].signals.map((signal) => signal.name), ['Aあ', 'Aい']);
  // An all-ASCII export has no SigMixaOriginalName at all.
  const { frames, database } = full();
  assert.doesNotMatch(exportDbc(frames, database).text, /SigMixaOriginalName/);
});

test('nested multiplexing follows renamed Signals and a changed CAN ID, and every multiplexed Signal gets its SG_MUL_VAL_', () => {
  const { frames } = full();
  const muxed = frames.find((frame) => frame.name === 'Muxed')!;
  const edited = { ...muxed, canId: 0x234, signals: muxed.signals.map((signal) => signal.name === 'Inner' ? { ...signal, name: '内側' } : signal) };
  const text = exportDbc([edited]).text;
  assert.match(text, /SG_ Signal_2 m3M :/, 'the renamed selector stays a nested Multiplexer');
  assert.match(text, /^SG_MUL_VAL_ 564 Leaf Signal_2 5-5;$/m);
  assert.match(text, /^SG_MUL_VAL_ 564 ValueB Mode 2-2;$/m); assert.match(text, /^SG_MUL_VAL_ 564 Signal_2 Mode 3-3;$/m);
  assert.match(text, /^VAL_ 564 Leaf 0 "Zero";$/m);
  const again = importDbc(text);
  assert.deepEqual(codes(again.diagnostics), []);
  assert.deepEqual(again.frames[0].signals.map((signal) => signal.name), ['Mode', '内側', 'ValueA', 'ValueB', 'Leaf', 'Plain']);
});

test('only explicit workspace table references follow updates across level files and DBC export', () => {
  const { frames, database } = full();
  const frame = frames.find(item => item.name === 'EngineStatus')!;
  const lamp = frame.signals.find(signal => signal.valueTableName === 'OnOff')!;
  const individual = { 0: 'My off' };
  const values = { 0: 'Disabled', 1: 'Enabled' };
  const root = { ...emptyProject(), frames: [frame], database: { ...database, valueTables: [{ name: 'OnOff', values }] } };
  const group = { ...emptyProject(), frames: [{ ...frame, signals: [{ ...lamp, labelSource: { table: 'OnOff', individual } }] }] };
  const composed = composeWorkspace([{ folder: '', project: root }, { folder: 'A', project: group }], []);
  assert.deepEqual(composed.frames[0].signals.find(signal => signal.id === lamp.id)!.valueLabels, lamp.valueLabels);
  const linked = composed.analysisGroups![0].frames[0];
  assert.deepEqual(linked.signals[0].valueLabels, values);
  const exported = exportDbc([linked], composed.database, { selection: true }).text;
  assert.match(exported, /^VAL_TABLE_ OnOff /m);
  const again = importDbc(exported).frames[0].signals[0];
  assert.deepEqual(again.valueLabels, values); assert.equal(again.labelSource, undefined);
  const files = splitWorkspace(composed, ['', 'A'], []);
  const stored = JSON.stringify(serializeProject(files.get('A')!));
  assert.doesNotMatch(stored, /Enabled|Disabled/);
  const opened = composeWorkspace([{ folder: '', project: root }, { folder: 'A', project: parseProjectJson(stored) }], []);
  const read = opened.analysisGroups![0].frames[0].signals[0];
  assert.deepEqual(read.labelSource?.individual, individual);
  assert.deepEqual(read.valueLabels, values);
});

test('editing common definitions without Frames survives project storage and DBC exchange', () => {
  const imported = importDbc('BU_: ECU\nBA_DEF_ BU_ "Priority" INT 0 7;\nVAL_TABLE_ State 0 "Off";\n');
  assert.equal(hasCommonDbcDefinitions(imported.database), true);
  assert.equal(hasCommonDbcDefinitions({ sourceEncoding: 'utf-8' }), false);
  const edit = { type: 'saveNode', before: imported.database.nodes![0], value: { name: 'ECU', comment: '温度\nセンサー', attributes: { Priority: 7 } } } as const;
  const saved = applyCommonMetadata(imported.database, edit);
  assert.ok('database' in saved);
  assert.deepEqual(applyCommonMetadata(saved.database, edit), { error: 'conflict' });
  assert.deepEqual(applyCommonMetadata(imported.database, { ...edit, value: { ...edit.value, attributes: { Priority: 8 } } }), { error: 'attribute' });
  const project = { ...emptyProject(), database: splitDatabase(saved.database).shared };
  const network = applyNetworks(project, projectNetworks(project), [{ ...projectNetworks(project)[0], version: '2.7', comment: '社内 "CAN"' }]);
  assert.ok('project' in network);
  const stored = parseProjectJson(JSON.stringify(serializeProject(network.project)));
  const database = networkDatabase(stored.database, stored.networks![0]);
  const again = importDbc(exportDbc([], database).text);
  assert.deepEqual(again.database, database);
  assert.deepEqual(again.diagnostics, []);
});

test('a Signal group keeps its name and repetition count after removing its last member', () => {
  const source = 'BU_: ECU\nBO_ 10 F: 8 ECU\n SG_ S : 0|8@1+ (1,0) [0|255] "" ECU\nSIG_GROUP_ 10 Data 2 : S;\n';
  const frame = importDbc(source).frames[0];
  const empty = { ...frame, signals: [], signalGroups: [{ ...frame.signalGroups![0], signalIds: [] }] };
  const stored = parseProjectJson(JSON.stringify(serializeProject({ ...emptyProject(), frames: [empty] })));
  const dbc = exportDbc(stored.frames);
  assert.deepEqual(dbc.diagnostics, []);
  assert.deepEqual(importDbc(dbc.text).frames[0].signalGroups, empty.signalGroups);
});

test('switching the last Frame with an inherited send mode and period back to automatic survives export', () => {
  const source = 'BU_: ECU\nBO_ 10 F: 8 ECU\nBA_DEF_ BO_ "GenMsgSendType" ENUM "Cyclic","NoMsgSendType";\nBA_DEF_DEF_ "GenMsgSendType" "Cyclic";\nBA_DEF_ BO_ "GenMsgCycleTime" INT 0 1000;\nBA_DEF_DEF_ "GenMsgCycleTime" 10;\n';
  const { frames, database } = importDbc(source);
  assert.equal(frames[0].sendMode, 'periodic');
  assert.equal(frames[0].expectedPeriodMs, 10);
  assert.deepEqual(exportDbc(frames, database).diagnostics, []);
  for (const sendMode of [undefined, 'periodic', 'event', 'mixed'] as const) {
    const dbc = exportDbc([{ ...frames[0], expectedPeriodMs: undefined, sendMode }], database);
    const frame = importDbc(dbc.text).frames[0];
    assert.equal(frame.sendMode, sendMode);
    assert.equal(frame.expectedPeriodMs, undefined);
  }
});

test('full and single Frame exports keep the J1939 protocol and imported Frame format', () => {
  const { frames, database } = importDbc('BO_ 256 Message: 8 Node\nBA_DEF_ BO_ "VFrameFormat" ENUM "StandardCAN","J1939PG";\nBA_ "VFrameFormat" BO_ 256 1;\n');
  for (const selection of [true, false]) {
    const written = exportDbc(frames, { ...database, attributes: { ProtocolType: 'J1939' } }, { selection });
    assert.deepEqual(written.diagnostics, []);
    const again = importDbc(written.text);
    assert.equal(again.database.attributes?.ProtocolType, 'J1939');
    assert.equal(again.frames[0].attributes?.VFrameFormat, 'J1939PG');
  }
});

test('the effective J1939 Frame format survives export with either an inherited or an explicit format', () => {
  const definitions = 'BA_DEF_ BO_ "VFrameFormat" ENUM "StandardCAN_FD","J1939PG";';
  const messages = 'BO_ 256 DefaultFormat: 8 ECU\nBO_ 257 OtherFormat: 8 ECU';
  for (const inheritedJ1939 of [true, false]) {
    const source = [messages, definitions, `BA_DEF_DEF_ "VFrameFormat" "${inheritedJ1939 ? 'J1939PG' : 'StandardCAN_FD'}";`,
      `BA_ "VFrameFormat" BO_ 257 ${inheritedJ1939 ? 0 : 1};`].join('\n');
    const { frames, database } = importDbc(source);
    for (const selection of [false, true]) {
      const written = exportDbc(frames, database, { selection });
      assert.deepEqual(written.diagnostics, []);
      const restored = importDbc(written.text).frames;
      const j1939 = restored.find(frame => frame.canId === (inheritedJ1939 ? 256 : 257))!;
      const fd = restored.find(frame => frame.canId === (inheritedJ1939 ? 257 : 256))!;
      assert.equal(j1939.attributes?.VFrameFormat, 'J1939PG');
      assert.ok(!j1939.canFd);
      assert.equal(fd.canFd, true);
    }
  }
});

test('attribute definitions, assignments and scoped defaults survive workspace and DBC round trips', () => {
  const source = 'BU_: ECU\nBO_ 256 F: 8 ECU\n SG_ S : 0|8@1+ (1,0) [0|255] "" ECU\n';
  const { frames } = importDbc(source);
  let db: DbcDatabase = {};
  const add = (def: DbcAttributeDefinition) => {
    const result = applyAttributeDefinition(db, frames, { type: 'saveDefinition', create: true, value: def,
      before: db.attributeDefinitions?.filter(other => sameDefault(other, def)) ?? [] });
    assert.ok('database' in result);
    db = result.database;
  };
  for (const objectType of ['', 'BO_', 'BU_', 'SG_', 'EV_', 'BU_BO_REL_', 'BU_SG_REL_', 'BU_EV_REL_'] as const) {
    add({ objectType, name: 'OperatingMode', valueType: 'ENUM', values: ['Off', '運転'], default: 'Off' });
  }
  const family = db.attributeDefinitions!.filter(item => item.name === 'OperatingMode' && item.objectType.endsWith('_REL_'));
  const edit = { type: 'saveDefinition', create: false, value: { ...family[0], default: '運転' }, before: family } as const;
  const result = applyAttributeDefinition(db, frames, edit);
  assert.ok('database' in result);
  assert.deepEqual(applyAttributeDefinition(result.database, frames, edit), { error: 'conflict' });
  const project = parseProjectJson(JSON.stringify(serializeProject({ ...emptyProject(), frames, database: result.database })));
  const written = exportDbc(project.frames, project.database);
  assert.equal(written.text.match(/^BA_DEF_DEF_REL_ /gm)?.length, 1);
  assert.deepEqual(written.diagnostics, []);
  const again = importDbc(written.text);
  assert.equal(again.database.attributeDefinitions?.length, 8);
  for (const def of again.database.attributeDefinitions!) assert.equal(def.default, def.objectType.endsWith('_REL_') ? '運転' : 'Off');
});

test('definition edits check assigned values, numeric bounds, and empty string defaults', () => {
  const old = { name: 'Weight', objectType: 'BU_', valueType: 'INT', minimum: 0, maximum: 12 } as const;
  const db: DbcDatabase = { nodes: [{ name: 'ECU', attributes: { Weight: 8 } }], attributeDefinitions: [old] };
  const edit = (patch: Partial<DbcAttributeDefinition>) => applyAttributeDefinition(db, [], {
    type: 'saveDefinition', create: false, before: [old], value: { ...old, ...patch } });
  assert.deepEqual(edit({ maximum: 7 }), { error: 'assigned' });
  assert.deepEqual(edit({ minimum: 15 }), { error: 'definition', problem: 'order' });
  assert.deepEqual(edit({ default: 13 }), { error: 'definition', problem: 'default' });
  assert.deepEqual(edit({ maximum: undefined }), { error: 'definition', problem: 'maximum' });
  assert.deepEqual(edit({ valueType: 'ENUM', minimum: undefined, maximum: undefined }), { error: 'definition', problem: 'choices' });
  const value = { name: 'Note', objectType: '', valueType: 'STRING', default: '' } as const;
  const created = applyAttributeDefinition(db, [], { type: 'saveDefinition', create: true, before: [], value });
  assert.ok('database' in created);
  const reopened = importDbc(exportDbc([], created.database).text).database;
  assert.equal(reopened.attributeDefinitions?.find(item => item.name === 'Note')?.default, '');
});

test('a vendor attribute that shares a dedicated field name on a different object keeps its own meaning', () => {
  const source = 'BU_: ECU\nBO_ 256 F: 8 ECU\nBA_DEF_ BU_ "GenMsgCycleTime" INT 0 9;\nBA_DEF_DEF_ "GenMsgCycleTime" 7;\nBA_DEF_ BU_ "SystemSignalLongSymbol" STRING;\nBA_ "SystemSignalLongSymbol" BU_ ECU "test";';
  const { database, frames } = importDbc(source);
  assert.equal(frames[0].expectedPeriodMs, undefined);
  assert.equal(shownAttributeDefinitions(database, 'BU_').length, 2);
  assert.deepEqual(shownAttributes(database.nodes![0].attributes, 'BU_'), [['SystemSignalLongSymbol', 'test']]);
  const again = importDbc(exportDbc(frames, database).text);
  assert.deepEqual(again.database.nodes, database.nodes);
  assert.equal(again.frames[0].expectedPeriodMs, undefined);
});

test('edited environment variables and independent Signals reopen in the workspace and round-trip through full DBC output', () => {
  const { database, frames } = full();
  const variable = database.environmentVariables![0], signal = database.independentSignals![0];
  const env = { ...variable, name: 'BenchMode', type: 1 as const, unit: '%', minimum: -1, maximum: 5.5, initialValue: 0.5,
    id: 0, dataSize: 0, accessType: 'DUMMY_NODE_VECTOR3', accessNodes: ['Bench'], comment: '設定\n確認', valueLabels: { 0: '停止' }, attributes: { EnvPriority: 2 } };
  const edited = applyStandaloneEdit(database, { type: 'saveEnvironment', before: variable, value: env });
  assert.ok('database' in edited);
  const sig = { ...signal, name: 'BenchSpeed', byteOrder: 'big' as const, byteOffset: 1, bitOffset: 7, lengthBits: 16, signedness: 'signed' as const,
    unit: 'rpm', minimum: -5, maximum: 250, conversion: { ...signal.conversion, lsb: 0.5, lsbText: '0.5', offset: -5 },
    comment: '速度', receivers: ['Bench'], valueLabels: database.valueTables![1].values, labelSource: { table: 'OnOff', individual: signal.valueLabels } };
  const saved = applyStandaloneEdit(edited.database, { type: 'saveIndependent', before: signal, value: sig });
  assert.ok('database' in saved);
  const file = splitWorkspace({ ...emptyProject(), frames, database: saved.database }, [''], []).get('')!;
  const reopened = parseProjectJson(JSON.stringify(serializeProject(file)));
  assert.deepEqual(reopened.database?.independentSignals?.[0].labelSource, sig.labelSource);
  const result = exportDbc(reopened.frames, reopened.database);
  assert.equal(result.frameCount, reopened.frames.length);
  assert.equal(exportDbc([], reopened.database).frameCount, 0);
  const imported = importDbc(result.text);
  assert.deepEqual(imported.database.environmentVariables?.find(item => item.name === env.name), env);
  const again = imported.database.independentSignals![0];
  for (const key of ['name', 'byteOrder', 'byteOffset', 'bitOffset', 'lengthBits', 'signedness', 'unit', 'minimum', 'maximum', 'receivers', 'valueLabels', 'comment'] as const)
    assert.deepEqual(again[key], sig[key], key);
  assert.equal(again.conversion.lsb, 0.5); assert.equal(again.conversion.offset, -5);
  assert.ok(imported.database.nodes?.some(node => node.name === 'Bench'));
  const selected = importDbc(exportDbc(reopened.frames, reopened.database, { selection: true }).text);
  assert.equal(selected.database.environmentVariables, undefined);
  assert.equal(selected.database.independentSignals, undefined);
});

test('standalone edits reject conflicting snapshots, invalid inputs and stale linked labels', () => {
  const { database } = full();
  const v = database.environmentVariables![0], s = database.independentSignals![0];
  assert.deepEqual(applyStandaloneEdit(database, { type: 'saveEnvironment', before: v, value: { ...v, dataSize: -1 } }), { error: 'variable' });
  assert.deepEqual(applyStandaloneEdit(database, { type: 'saveEnvironment', before: v, value: { ...v, attributes: { EnvPriority: 11 } } }), { error: 'attribute' });
  assert.deepEqual(applyStandaloneEdit(database, { type: 'saveIndependent', before: s, value: { ...s, bitOffset: 8 } }), { error: 'signal' });
  assert.deepEqual(applyStandaloneEdit(database, { type: 'saveIndependent', before: s, value: { ...s, labelSource: { table: 'OnOff' } } }), { error: 'conflict' });
  const create = applyStandaloneEdit(database, { type: 'saveEnvironment', value: { ...v, name: 'NewMode' } });
  assert.ok('database' in create);
  assert.deepEqual(applyStandaloneEdit(create.database, { type: 'saveEnvironment', before: v, value: { ...v, name: 'NewMode' } }), { error: 'name' });
  assert.deepEqual(applyStandaloneEdit(database, { type: 'saveIndependent', before: { ...s, name: 'Old' }, value: s }), { error: 'conflict' });
});

test('independent Signal table edits are atomic and allow overlapping bit layouts', () => {
  const { database } = full();
  const before = database.independentSignals!;
  const base = before[0], second = { ...base, id: 'second', name: 'Second' };
  const edited = applyIndependentList(database, before, [base, second]);
  assert.ok('database' in edited);
  assert.equal(edited.database.independentSignals?.length, 2);
  assert.deepEqual(applyIndependentList(edited.database, before, []), { error: 'conflict' });
  assert.deepEqual(applyIndependentList(database, before, [base, { ...second, name: base.name }]), { error: 'name' });
  const renamed = applyIndependentList(edited.database, [base, second], [{ ...base, name: second.name }, { ...second, name: base.name }]);
  assert.ok('database' in renamed);
  const remaining = [renamed.database.independentSignals![1]];
  const removed = applyIndependentList(renamed.database, renamed.database.independentSignals!, remaining);
  assert.ok('database' in removed);
  assert.deepEqual(removed.database.independentSignals, remaining);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { applyDefinitionIdentity, updateFrameIdentity, type DefinitionIdentityEdit } from '../src/core/dbc/definitionIdentity';
import { exportDbc, importDbc } from '../src/core/dbc/dbc';
import { emptyProject, parseProjectJson, serializeProject, type SigMixaProject } from '../src/core/project/schema';

function fixture(): SigMixaProject {
  const { frames, database } = importDbc([
    'BU_: ECU Other',
    'BO_ 123 Frame: 1 ECU',
    ' SG_ Speed : 0|8@1+ (1,0) [0|255] "" ECU',
    'BO_ 3221225472 VECTOR__INDEPENDENT_SIG_MSG: 0 Vector__XXX',
    ' SG_ Spare : 0|8@1+ (1,0) [0|255] "" ECU',
    'BO_TX_BU_ 123 : Other;',
    'EV_ Mode : 0 [0|1] "" 0 1 DUMMY_NODE_VECTOR0 ECU;',
    'BA_DEF_REL_ BU_BO_REL_ "Timeout" INT 0 100;',
    'BA_DEF_REL_ BU_SG_REL_ "Timeout" INT 0 100;',
    'BA_DEF_DEF_REL_ "Timeout" 5;',
    'BA_REL_ "Timeout" BU_BO_REL_ ECU 123 20;',
    'BA_REL_ "Timeout" BU_SG_REL_ ECU SG_ 123 Speed 30;',
    'BA_REL_ "Timeout" BU_SG_REL_ ECU SG_ 3221225472 Spare 40;',
  ].join('\n'));
  return { ...emptyProject(), frames, database, analysisGroups: [{ id: 'g', name: 'G', sourcePaths: [], frames }] };
}

function apply(project: SigMixaProject, edit: DefinitionIdentityEdit): SigMixaProject {
  const next = applyDefinitionIdentity(project, edit);
  if ('error' in next) assert.fail(next.error);
  return next.project;
}

test('node rename and deletion update all structured references across project levels and DBC', () => {
  const project = fixture();
  const edit = { target: { kind: 'node', name: 'ECU' }, replacement: '制御' } as const;
  assert.deepEqual(applyDefinitionIdentity(project, { ...edit, replacement: 'Other' }), { error: 'name' });
  const updated = apply(project, edit);
  assert.equal(updated.frames[0].transmitter, '制御');
  assert.deepEqual(updated.frames[0].signals[0].receivers, ['制御']);
  assert.deepEqual(updated.analysisGroups?.[0].frames[0].nodeAttributes, { 制御: { Timeout: 20 } });
  assert.deepEqual(updated.database?.independentSignals?.[0].nodeAttributes, { 制御: { Timeout: 40 } });
  assert.deepEqual(updated.database?.environmentVariables?.[0].accessNodes, ['制御']);
  // The operation also applies to a Frame editor draft saved against the old name.
  assert.deepEqual(updateFrameIdentity({ ...project.frames[0], comment: 'draft' }, edit), { ...updated.frames[0], comment: 'draft' });
  const saved = parseProjectJson(JSON.stringify(serializeProject(updated)));
  const roundTrip = importDbc(exportDbc(saved.frames, saved.database).text);
  assert.equal(roundTrip.frames[0].transmitter, '制御');
  assert.deepEqual(roundTrip.frames[0].signals[0].nodeAttributes, { 制御: { Timeout: 30 } });
  const removed = apply(saved, { target: { kind: 'node', name: '制御' } });
  assert.equal(removed.frames[0].transmitter, 'Other');
  assert.equal(removed.frames[0].signals[0].receivers, undefined);
  assert.deepEqual(removed.database?.environmentVariables?.[0].accessNodes, []);
  assert.doesNotMatch(exportDbc(removed.frames, removed.database).text, /BA_REL_|制御/);
});

test('attribute rename and deletion affect only their scope, preserving same-name defaults and DBC assignments', () => {
  const project = fixture();
  const rename = { target: { kind: 'attribute', name: 'Timeout', scope: 'BU_SG_REL_' }, replacement: 'Watchdog' } as const;
  const changed = apply(project, rename);
  assert.deepEqual(changed.frames[0].nodeAttributes, { ECU: { Timeout: 20 } });
  assert.equal(changed.analysisGroups?.[0].frames[0].signals[0].nodeAttributes?.ECU.Watchdog, 30);
  assert.equal(changed.analysisGroups?.[0].frames[0].signals[0].nodeAttributes?.ECU.Timeout, undefined);
  const exported = importDbc(exportDbc(changed.frames, changed.database).text);
  assert.deepEqual(exported.database.independentSignals?.[0].nodeAttributes, { ECU: { Watchdog: 40 } });
  assert.deepEqual(exported.database.attributeDefinitions?.filter(item => item.objectType.endsWith('_REL_')).map(item => [item.name, item.default]),
    [['Timeout', 5], ['Watchdog', 5]]);
  const removed = apply(changed, { target: { ...rename.target, name: 'Watchdog' } });
  assert.equal(removed.database?.independentSignals?.[0].nodeAttributes, undefined);
  assert.deepEqual(removed.frames[0].nodeAttributes, { ECU: { Timeout: 20 } });
  assert.ok(!exportDbc(removed.frames, removed.database).text.includes('Watchdog'));
});

test('identity edits preserve opaque DBC references and reject a shared default collision', () => {
  const original = fixture();
  const project = { ...original, database: { ...original.database, unknownStatements: ['BU_SG_REL_ ECU SG_ 123 Speed;'] } };
  assert.deepEqual(applyDefinitionIdentity(project, { target: { kind: 'node', name: 'ECU' } }), { error: 'opaque' });
  const definitions = [...original.database!.attributeDefinitions!, {
    name: 'OtherLimit', objectType: 'BU_EV_REL_' as const, valueType: 'INT' as const, default: 10,
  }];
  assert.deepEqual(applyDefinitionIdentity({ ...original, database: { ...original.database, attributeDefinitions: definitions } },
    { target: { kind: 'attribute', name: 'Timeout', scope: 'BU_SG_REL_' }, replacement: 'OtherLimit' }), { error: 'default' });
});

import { reconcileFrameTableReferences } from '../src/core/dbc/valueTableReferences';
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyCommonRows } from '../src/extension/frame-editor/commonDefinitionEdits';
import { emptyProject, serializeProject, parseProjectJson } from '../src/core/project/schema';
import { exportDbc, importDbc } from '../src/core/dbc/dbc';

test('a multi-row definition edit writes all requested rows or leaves the original project intact', () => {
  const project = emptyProject();
  const add = (name: string, comment: string) => ({ type: 'saveNode' as const, value: {name,comment} });
  assert.throws(() => applyCommonRows(project,[add('Sender','送信'),add('Sender','受信')]));
  assert.equal(project.database, undefined);
  const next = applyCommonRows(project,[add('Sender','送信'),add('Receiver','受信')]);
  const dbc = importDbc(exportDbc(next.frames,next.database).text);
  assert.deepEqual(dbc.database.nodes?.map(n => [n.name,n.comment]),[['Sender','送信'],['Receiver','受信']]);
});

test('pasted attribute rows reconcile a shared default, reject conflicting defaults and detect concurrent edits', () => {
  const before = (['BO_', 'SG_'] as const).map(objectType => ({name:'Priority',objectType,valueType:'INT' as const,minimum:0,maximum:7,default:1}));
  const project = { ...emptyProject(), database:{attributeDefinitions:before} };
  const edit = (i: number, def: number) => ({type:'saveDefinition' as const, before,create:false,value:{...before[i],maximum:i ? 5 : 7,default:def}});
  const next = applyCommonRows(project,[edit(0,2),edit(1,1)]);
  const dbc = importDbc(exportDbc(next.frames,next.database).text);
  assert.deepEqual(dbc.database.attributeDefinitions?.map(d => [d.objectType,d.maximum,d.default]),[['BO_',7,2],['SG_',5,2]]);
  assert.throws(() => applyCommonRows(project,[edit(0,2),edit(1,3)]));
  assert.throws(() => applyCommonRows(next,[edit(0,4)]));
  assert.equal(project.database.attributeDefinitions[0].default,1);
});

const tableDbc = [
  'VAL_TABLE_ DriveState 0 "Stopped" 1 "Moving";',
  'VAL_TABLE_ Keep 7 "Ready";',
  'BO_ 100 Drive: 1 Vector__XXX',
  ' SG_ Mode : 0|8@1+ (1,0) [0|255] "" Vector__XXX',
  'VAL_ 100 Mode 0 "Stopped" 1 "Moving";',
].join('\n');

test('deleting a named table survives workspace and DBC round trips, preserving other tables and individual labels', () => {
  const { frames, database } = importDbc(tableDbc);
  const project = { ...emptyProject(), frames, database };
  const table = database.valueTables!.find(item => item.name === 'DriveState')!;
  const remove = {type:'deleteTable' as const, name:table.name, before:table.values};
  assert.throws(() => applyCommonRows(project,[{...remove,before:{}}]));
  const saved = parseProjectJson(JSON.stringify(serializeProject(applyCommonRows(project,[remove]))));
  assert.deepEqual(saved.database?.valueTables,[{name:'Keep',values:{7:'Ready'}}]);
  const exported = exportDbc(saved.frames,saved.database).text;
  assert.doesNotMatch(exported,/^VAL_TABLE_ DriveState /m);
  const again = importDbc(exported);
  assert.deepEqual(again.database.valueTables,saved.database?.valueTables);
  assert.deepEqual(again.frames[0].signals[0].valueLabels,table.values);
});

test('deleting a shared table identifies references in Frames, group Frames and independent Signals', () => {
  const { frames, database } = importDbc(tableDbc);
  const table = database.valueTables!.find(item => item.name === 'DriveState')!;
  const linked = {...frames[0].signals[0],labelSource:{table:table.name,individual:{2:'Backup'}}};
  const frame = {...frames[0],signals:[linked]};
  const project = {...emptyProject(),database};
  const remove = {type:'deleteTable' as const,name:table.name,before:table.values};
  for (const referenced of [
    {...project,frames:[frame]},
    {...project,analysisGroups:[{id:'g',name:'Group',sourcePaths:[],frames:[frame]}]},
    {...project,database:{...database,independentSignals:[linked]}},
  ]) assert.throws(() => applyCommonRows(referenced,[remove]),/Mode/);
});

test('renaming a value table updates workspace links and preserves individual labels across workspace and DBC round trips', () => {
  const {frames,database} = importDbc(tableDbc);
  const original = database.valueTables![0];
  const imported = frames[0].signals[0];
  const linked = {...imported,labelSource:{table:original.name,individual:{8:'Backup'}}};
  const frame = {...frames[0],signals:[linked]};
  const project = {...emptyProject(),frames:[frame],database:{...database,independentSignals:[linked]},
    analysisGroups:[{id:'g',name:'Group',sourcePaths:[],frames:[frame]}]};
  const edit = {type:'saveTable' as const,originalName:original.name,name:'DriveMode',before:original.values,values:{0:'Idle'}};
  assert.throws(() => applyCommonRows(project,[{...edit,name:'Keep'}]));
  assert.throws(() => applyCommonRows(project,[{...edit,before:{7:'stale'}}]));
  const saved = parseProjectJson(JSON.stringify(serializeProject(applyCommonRows(project,[edit]))));
  for (const signal of [saved.frames[0].signals[0],saved.analysisGroups![0].frames[0].signals[0],saved.database!.independentSignals![0]]) {
    assert.deepEqual(signal.labelSource,{table:'DriveMode',individual:{8:'Backup'}});
    assert.deepEqual(signal.valueLabels,{0:'Idle'});
  }
  const delayed = {...frame, signals:[{...linked,unit:'rpm'}]};
  const reconciled = reconcileFrameTableReferences(delayed, saved.frames[0], saved.database!.valueTables!);
  assert.equal(reconciled.signals[0].unit,'rpm');
  assert.deepEqual(reconciled.signals[0].labelSource,saved.frames[0].signals[0].labelSource);
  const individualEdit = {...frame, signals:[{...linked,labelSource:undefined}]};
  assert.equal(reconcileFrameTableReferences(individualEdit, saved.frames[0], saved.database!.valueTables!),individualEdit);
  const again = importDbc(exportDbc(saved.frames,saved.database).text);
  assert.ok(again.database.valueTables?.some(table => table.name === 'DriveMode'));
  assert.ok(!again.database.valueTables?.some(table => table.name === original.name));
  assert.deepEqual(again.frames[0].signals[0].valueLabels,{0:'Idle'});
  const individual = applyCommonRows({...emptyProject(),frames,database},[edit]).frames[0].signals[0];
  assert.equal(individual.labelSource,undefined);
  assert.deepEqual(individual.valueLabels,imported.valueLabels);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { CONDITION_COMBINATION_LIMIT, conditionCombinations } from '../src/core/condition/conditionCombinations';
import { parseCondition, referencedSignals, type ConditionSignalName } from '../src/core/condition/conditionExpression';
import { busEventMatches } from '../src/core/frame/busEventRows';
import type { BusEvent } from '../src/core/frame/busEvent';
import { PluginRegistry } from '../src/core/plugin/pluginHost';
import { emptyProject } from '../src/core/project/schema';
import { RawLogDocument } from '../src/extension/editors/rawLogDocument';
import { conditionChoices, signalWritings } from '../src/webview/shared/conditionCompletion';
import { conditionPairProblem, conditionProblem } from '../src/webview/shared/conditionInput';
import { rawFindTargets } from '../src/webview/raw/rawFind';
import { tableFindCells } from '../src/webview/shared/findTargets';

const named = (frame: string, canId: number, ...signals: string[]): ConditionSignalName[] => signals.map((name) => ({ id: `${name}@${canId.toString(16)}`, name, frame, frameIds: [`0x${canId.toString(16).toUpperCase()}`], frameRef: { canId, extended: false } }));
/** The IDs each combination takes, in the order of the condition's Signals. */
const combined = (names: readonly ConditionSignalName[], ...texts: string[]) => {
  const result = conditionCombinations(texts.map((text) => parseCondition(text, { signalPresence: true }).node!), names);
  assert.ok('combinations' in result, JSON.stringify(result));
  return result.combinations.map((item) => [...item.ids.values()].join(' '));
};
const ENGINES = [...named('ECU1', 0x100, 'Speed', 'Torque'), ...named('ECU2', 0x200, 'Speed', 'Torque'), ...named('Body', 0x300, 'Door')];

test('Signals of the same frames are read from one frame; beside another frame a name has to be of one', () => {
  const problem = (names: readonly ConditionSignalName[], text: string) => conditionProblem(text, names, { frameFields: false })?.message;
  assert.deepEqual(combined(ENGINES, '[Speed] > 1'), ['Speed@100', 'Speed@200']);
  assert.deepEqual(combined(ENGINES, '[Speed] > 1 and [Torque] > 5'), ['Speed@100 Torque@100', 'Speed@200 Torque@200'], 'one engine\'s speed never meets the other\'s torque');
  assert.deepEqual(combined(ENGINES, '[Speed] > 1 and [Speed] < 9'), ['Speed@100 Speed@100', 'Speed@200 Speed@200']);
  assert.equal(problem(ENGINES, '[Door] == 1 and [Speed] > 1'), '[Speed] comes from 2 sources, so with [Door] it is not clear which one is meant. Write one: [ECU1].[Speed], [ECU2].[Speed]');
  assert.deepEqual(combined(ENGINES, '[ECU2].[Speed] > 1 and [Door] == 1'), ['Speed@200 Door@300']);
  assert.deepEqual(combined(ENGINES, '[Speed] > 1 or [Door] == 1'), ['Speed@100 Door@300', 'Speed@200 Door@300'], 'the sides of `or` are judged one by one');
  assert.match(problem(ENGINES, '([Speed] > 1 or [Door] == 1) for 1s')!, /^\[Speed\] comes from 2 sources, so with \[Door\]/, 'a `for` lasts over both sides');
  assert.match(problem(ENGINES, '[Speed] > [Door]')!, /^\[Speed\] comes from 2 sources/); assert.match(problem(ENGINES, 'not ([Speed] > 1 or [Door] == 1)')!, /^\[Speed\] comes/); assert.equal(problem(ENGINES, 'not ([Speed] > 1 and [Door] == 1)'), undefined);
  assert.match(problem(ENGINES, '[ECU1].[Speed] > 1 and [Speed] < 9')!, /^\[Speed\] comes from 2 sources, so with \[ECU1\]\.\[Speed\]/);
  assert.match(problem([...ENGINES, ...named('Rear', 0x400, 'Door')], '[Speed] > 1 and [Door] == 1')!, /^\[Speed\] comes from 2 sources/, 'the first of the two');
  assert.deepEqual(combined(ENGINES, '[ECU1].[Speed] > [ECU2].[Speed]'), ['Speed@100 Speed@200'], 'written frames are compared as written');
});

test('a start and an end condition take the same frames', () => {
  const nodes = ['[Speed] > 1', '[Torque] > 5'].map((text) => parseCondition(text).node!);
  const result = conditionCombinations(nodes, ENGINES); assert.ok('combinations' in result);
  assert.deepEqual(result.combinations.map((item) => [...item.ids.values()]), [['Speed@100', 'Torque@100'], ['Speed@200', 'Torque@200']]);
  assert.deepEqual(result.combinations.map((item) => item.frames), [['ECU1'], ['ECU2']]);
  assert.match(conditionPairProblem('[Door] == 1', '[Speed] > 1', ENGINES) ?? '', /^\[Speed\] comes from 2 sources, so with \[Door\]/);
});

test('a frame that lacks one of the Signals still counts for the other; one that only has not sent it is never lent another\'s', () => {
  const partial = [...named('ECU1', 0x100, 'Speed', 'Torque'), ...named('ECU2', 0x200, 'Speed')];
  assert.deepEqual(combined(partial, '[Speed] > 1 or [Torque] > 5'), ['Speed@100 Torque@100', 'Speed@200 Torque@100']);
  const silent = [...partial, { ...named('ECU2', 0x200, 'Torque')[0], absent: true as const }];
  assert.deepEqual(combined(silent, '[Speed] > 1 and [Torque] > 5'), ['Speed@100 Torque@100', 'Speed@200 Torque@200']);
  assert.deepEqual(combined(silent, '[Torque] > 5'), ['Torque@100'], 'a Signal without values is no combination of its own');
  const result = conditionCombinations([parseCondition('[ECU2].[Torque] > 5').node!], silent);
  assert.ok('error' in result && result.error.japanese === '[ECU2].[Torque]: このログにはありません');
});

test('a frame\'s name and another frame\'s CAN ID written alike stand for both; exact spelling still comes first', () => {
  const names = [...named('0x200', 0x100, 'Speed'), ...named('ECU2', 0x200, 'Speed'), ...named('ecu2', 0x300, 'Speed')];
  assert.deepEqual(combined(names, '[0x200].[Speed] > 1'), ['Speed@100', 'Speed@200']);
  assert.deepEqual(combined(names, '[ecu2].[Speed] > 1'), ['Speed@300']);
  assert.deepEqual(combined(names, '[Ecu2].[Speed] > 1'), ['Speed@200', 'Speed@300'], 'ignoring case when nothing is spelled so');
});

test('too many combinations are refused with a message, on the screen too', () => {
  const many = (name: string, from: number, count: number) => Array.from({ length: count }, (_, index) => named(`${name}${index}`, from + index, name)[0]);
  const names = [...many('A', 0, 40), ...many('B', 100, 40), ...many('C', 200, 40)];
  assert.equal(conditionProblem('[A] > 1', names), undefined);
  assert.equal(conditionProblem('[A] > 1 and [B] > 1', names)?.message, '[A] comes from 40 sources, so with [B] it is not clear which one is meant. Write one: [A0].[A], [A1].[A], [A2].[A], … (40)');
  assert.equal(conditionProblem('[A] > 1 or [B] > 1', names), undefined, 'a row of A reads its own A');
  assert.match(conditionProblem('[A] > 1 or [B] > 1', names, { frameFields: false })?.message ?? '', /More than 1,000 combinations of frames/);
  assert.equal(conditionPairProblem('[A] > 1', '[A] < 1', names), undefined);
  assert.equal(combined(many('A', 0, CONDITION_COMBINATION_LIMIT), '[A] > 1').length, CONDITION_COMBINATION_LIMIT);
  // Frames with the same Signals stay one combination each, however many Signals are read.
  const same = Array.from({ length: 300 }, (_, index) => named(`F${index}`, index, 'P', 'Q', 'R')).flat();
  assert.equal(combined(same, '[P] > 1 and [Q] > 1 and [R] > 1').length, 300);
});

test('a shared name is offered alone first, then by the shortest way to tell its frames apart', () => {
  const j1939 = (canId: string, name = 'Wheel') => ({ id: `${name}@${canId}`, name, unit: 'km/h', frame: 'CCVS1', frameIds: [canId, `0x${canId}`], frameRef: { canId: parseInt(canId, 16), extended: true } });
  const names = [...ENGINES, j1939('18FEF100'), j1939('18FEF10B')];
  const inserts = (text: string) => conditionChoices(text, text.length, names)!.items.map((item) => [item.insert, item.detail]);
  assert.deepEqual(inserts('[Tor'), [['[Torque]', 'ECU1, ECU2'], ['[ECU1].[Torque]', 'ECU1'], ['[ECU2].[Torque]', 'ECU2']]);
  assert.deepEqual(inserts('[Whe'), [['[Wheel]', '18FEF100, 18FEF10B · km/h'], ['[18FEF100].[Wheel]', '18FEF100 · km/h'], ['[18FEF10B].[Wheel]', '18FEF10B · km/h']]);
  assert.deepEqual(inserts('[Do'), [['[Door]', 'Body']], 'a name of one frame is written alone, as before');
  assert.deepEqual(inserts('[ECU2].[Sp'), [['[ECU2].[Speed]', 'ECU2']]);
  assert.deepEqual(inserts('[18FEF10B].[W').map(([insert]) => insert), ['[18FEF10B].[Wheel]']);
  // A third frame of the name: the Frame name written stands for two of the three.
  const three = [...names, ...named('Other', 0x400, 'Wheel')];
  assert.deepEqual(conditionChoices('[CCVS1].[W', 10, three)!.items.map((item) => item.insert), ['[CCVS1].[Wheel]', '[18FEF100].[Wheel]', '[18FEF10B].[Wheel]']);
  assert.equal(referencedSignals('[CCVS1].[Wheel]', three).length, 2); assert.equal(referencedSignals('[Wheel]', three).length, 3);
  // Every way offered reads back as what it was offered for.
  const { own, shared } = signalWritings(three);
  for (const name of three) { assert.deepEqual(referencedSignals(own.get(name)!.insert, three), [name]); const all = shared.get(name); if (all) assert.deepEqual(referencedSignals(all.insert, three), all.signals); }
});

test('the find bar marks the Signal of every frame a name stands for', () => {
  assert.deepEqual(rawFindTargets('[Speed] > 1', ENGINES).signals.map((item) => item.frameRef?.canId), [0x100, 0x200]);
  assert.deepEqual([...tableFindCells('[Speed] > 1', ENGINES, ['Speed@100', 'Speed@200', 'Door@300']).ids], ['Speed@100', 'Speed@200']);
});

test('a bus event is not listed by a condition of a name two frames have, and still by its direction', () => {
  const event = { kind: 'error', timestamp: 1, channel: 1, direction: 'Rx' } as unknown as BusEvent;
  assert.equal(busEventMatches(event, { condition: '[Speed] > 1' }, ENGINES), false);
  assert.equal(busEventMatches(event, { condition: 'dir == Rx' }, ENGINES), true);
});

const signal = (id: string, name: string, byteOffset: number) => ({ id, name, unit: '', byteOffset, bitOffset: 0, lengthBits: 8, signedness: 'unsigned', byteOrder: 'big', conversion: { type: 'scale-offset', lsb: 1, lsbText: '1', offset: 0 } });
const definition = (name: string, canId: number, ...signals: string[]) => ({ id: name, name, canId, extended: false, frameLength: 2, origin: { type: 'manual' }, signals: signals.map((item, index) => signal(`${name}-${item}`, item, index)) });

/** A log of ECU1 (0x100) and ECU2 (0x200), each with Speed and Torque, and Body (0x300) with Door: `[time, id, bytes, direction?]`. */
async function withLog(rows: readonly (readonly [number, string, string, string?])[], run: (log: { csv(condition: string): Promise<string[]>; raw(condition: string): string[]; table(condition: string, ids?: string[]): string[]; search(start: string, end?: string, within?: number): Promise<unknown> }) => Promise<void>): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigmixa-condition-frames-')); const file = path.join(root, 'run.asc');
  fs.writeFileSync(file, `${['base hex timestamps absolute', ...rows.map(([time, id, data, direction]) => `${time.toFixed(6)} 1 ${id} ${direction ?? 'Rx'} d ${data.split(' ').length} ${data}`)].join('\n')}\n`);
  const project = { ...emptyProject(), frames: [definition('ECU1', 0x100, 'Speed', 'Torque'), definition('ECU2', 0x200, 'Speed', 'Torque'), definition('Body', 0x300, 'Door')] } as never;
  const doc = new RawLogDocument(vscode.Uri.file(file), file, project, 1, new PluginRegistry());
  try {
    await doc.whenReady();
    const label = (time: number, id: string) => `${time}:${id}`; const idAt = new Map(rows.map(([time, id]) => [time, id]));
    await run({
      csv: async (condition) => { const out = path.join(root, 'out.csv'); await doc.prepareSignalCsv(['ECU1-Speed', 'ECU2-Speed'], undefined, condition)(out); return fs.readFileSync(out, 'utf8').trim().split(/\r?\n/).slice(1); },
      raw: (condition) => doc.query({ offset: 0, limit: 1000, filter: { condition } }, project, 1).rows.map((row) => label(row.time, row.canId)),
      table: (condition, ids = ['ECU1-Speed', 'ECU2-Speed', 'Body-Door']) => { doc.setTableCondition(condition); return doc.signalTablePage(ids, 0, 1000).rows.map((row) => label(row.timestamp, idAt.get(row.timestamp)!)); },
      search: async (start, end, within) => (await doc.findConditionIntervals({ start, end, within, margin: 0 }, () => false))?.intervals,
    });
  } finally { doc.dispose(); fs.rmSync(root, { recursive: true, force: true }); }
}

test('RAW Log and Table: each source\'s rows by its own values, never by what another source still holds', async () => {
  // ECU1 runs at 10 (0x0A), ECU2 at 5; Torque 1 and 9. Door between them.
  await withLog([[0, '100', '0A 01'], [1, '200', '05 09'], [2, '300', '01'], [3, '100', '0A 01'], [4, '200', '05 09']], async ({ raw, table, csv }) => {
    assert.deepEqual([(await csv('')).length, (await csv('[Speed] > 4')).length, (await csv('[Speed] > 7')).length], [4, 4, 2], 'the CSV file has the Table\'s rows');
    for (const rows of [raw, table]) {
      assert.deepEqual(rows('[Speed] > 4'), ['0:100', '1:200', '3:100', '4:200'], 'both sources');
      assert.deepEqual(rows('[Speed] > 7'), ['0:100', '3:100'], 'ECU2 is not listed while ECU1 holds 10');
      assert.deepEqual(rows('[Speed] > 7 and [Torque] > 7'), [], 'ECU1\'s speed and ECU2\'s torque are not mixed');
      assert.deepEqual(rows('[Speed] > 7 and [Torque] < 7'), ['0:100', '3:100']);
      assert.deepEqual(rows('[Speed] > 7 or [Torque] > 7'), ['0:100', '1:200', '3:100', '4:200']);
      assert.deepEqual(rows('not [Speed] > 7'), ['1:200', '4:200'], '"not" of its own value');
      assert.deepEqual(rows('[Speed] != 10'), ['1:200', '4:200']);
      assert.deepEqual(rows('[Speed]'), ['0:100', '1:200', '3:100', '4:200'], 'a name alone: rows that carry it');
      assert.deepEqual(rows('[Speed] > 7 and [Door] == 1'), [], 'whose Speed is meant at a Door is not said');
      assert.deepEqual(rows('[ECU1].[Speed] > 7 and [Door] == 1'), ['2:300', '3:100']); assert.deepEqual(rows('[ECU2].[Speed] > 7 and [Door] == 1'), []);
      assert.deepEqual(rows('[Speed] and [ECU1].[Speed] > 7 and [Door] == 1'), ['3:100', '4:200']);
    }
    assert.deepEqual(raw('[Speed] > 7 and dir == Rx'), ['0:100', '3:100']);
    assert.deepEqual(raw('[ECU2].[Speed] > 4 and dir == Rx'), ['1:200', '4:200'], 'one frame: its rows only');
    assert.deepEqual(raw('[Speed] > 4 and id == 0x200'), ['1:200', '4:200']);
    assert.deepEqual(raw('[0x200].[Speed] > 4'), ['1:200', '4:200']);
  });
});

test('"changes" and "for" keep each source\'s own state', async () => {
  // Two steady sources with different values: nothing changes. ECU2 changes once, at 5.
  await withLog([[0, '100', '0A 01'], [1, '200', '05 01'], [2, '100', '0A 01'], [3, '200', '05 01'], [4, '100', '0A 01'], [5, '200', '14 01'], [6, '100', '0A 01'], [7, '200', '14 01']], async ({ raw, table, search }) => {
    for (const rows of [raw, table]) {
      assert.deepEqual(rows('[Speed] changes'), ['5:200']);
      assert.deepEqual(rows('[Speed] > 7 for 2s'), ['2:100', '4:100', '6:100', '7:200'], 'ECU2 has held only since 5');
      assert.deepEqual(rows('[Speed] > 7 for 5s'), ['6:100']);
    }
    assert.deepEqual(await search('[Speed] > 7'), [{ start: 0, end: 7, frame: 'ECU1' }, { start: 5, end: 7, frame: 'ECU2' }]);
    assert.deepEqual(await search('[ECU2].[Speed] > 7'), [{ start: 5, end: 7 }], 'one frame: no frame beside the result');
  });
});

test('Visualize pairs a start with the end of the same source', async () => {
  // ECU1's speed rises at 1 and its torque at 6; ECU2's torque rises at 3, its speed at 4 and its torque again at 8.
  await withLog([[0, '100', '00 00'], [0.5, '200', '00 00'], [1, '100', '0A 00'], [3, '200', '00 09'], [4, '200', '0A 00'], [6, '100', '0A 09'], [8, '200', '0A 09']], async ({ search }) => {
    assert.deepEqual(await search('[Speed] > 7', '[Torque] > 7'), [{ start: 1, end: 6, frame: 'ECU1' }, { start: 4, end: 8, frame: 'ECU2' }], 'ECU1 does not end at ECU2\'s torque at 3');
    assert.deepEqual(await search('[Speed] > 7', '[Torque] > 7', 4.5), [{ start: 4, end: 8, frame: 'ECU2' }]);
  });
});

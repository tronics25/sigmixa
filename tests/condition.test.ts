import test from 'node:test';
import assert from 'node:assert/strict';
import { conditionCombinations } from '../src/core/condition/conditionCombinations';
import { parseCondition, resolveConditionSignals, signalReference, type ConditionSignalName } from '../src/core/condition/conditionExpression';
import { ConditionRunner, findIntervals, type ConditionSeries } from '../src/core/condition/conditionEngine';
import { finishScan } from '../src/core/frame/widestText';

const names: ConditionSignalName[] = [
  { id: 'speed', frame: 'Vehicle', name: 'Speed' }, { id: 'accel', frame: 'Pedal', name: 'Accel' }, { id: 'vaccel', frame: 'Vehicle', name: 'Accel' },
  { id: 'gear', frame: 'Vehicle', name: 'Gear', hasValueLabels: true },
];
const series = (samples: readonly (readonly [number, number, string?])[]): ConditionSeries => ({
  length: samples.length, time: (index) => samples[index][0], value: (index) => samples[index][1], label: (index) => samples[index][2], usable: (index) => Number.isFinite(samples[index][1]),
});
function runner(text: string, data: Record<string, ConditionSeries>): ConditionRunner {
  const parsed = parseCondition(text); assert.ok(parsed.node, `${text}: ${parsed.error?.message}`);
  const combined = conditionCombinations([parsed.node!], names); assert.ok('combinations' in combined, JSON.stringify(combined)); assert.equal(combined.combinations.length, 1);
  return new ConditionRunner(parsed.node!, combined.combinations[0].ids, (id) => data[id]);
}

test('conditions are read into tokens and a tree; mistakes say where and why', () => {
  const parsed = parseCondition('[Vehicle].[Speed] > 100 and [Gear] == "D" for 3s');
  assert.deepEqual(parsed.tokens.map((token) => token.kind), ['signal', 'operator', 'number', 'keyword', 'signal', 'operator', 'string', 'keyword', 'duration']);
  assert.equal(parsed.node?.kind, 'hold', '"for" holds the whole condition before it');
  assert.equal(parseCondition('').node, undefined); assert.equal(parseCondition('   ').error, undefined, 'empty is no condition and no error');
  assert.equal(parseCondition('Vehicle.Speed >= 0x10 && !(Gear = 1) || data[0] & 0x80 != 0').error, undefined, 'bare names, hex, symbols, masks');
  const cases: [string, string][] = [
    ['[Speed] >', '条件が途中で終わっています'], ['[Speed] 100', '「100」の前に比較'], ['([Speed] > 1', '「)」がありません'],
    ['[Speed > 1', '「]」がありません'], ['[Speed] > 1 [Gear] > 1', 'and / or でつないで'], ['[Speed] > 1 for', '「for」の後に時間'], ['[Speed] # 1', '「#」は使えません'],
    ['3 changes', '「changes」の前にはシグナル'],
  ];
  for (const [text, expected] of cases) { const error = parseCondition(text).error; assert.ok(error?.japanese.includes(expected), `${text}: ${error?.japanese}`); }
  const missing = parseCondition('[Body].[Door] == 1'); const resolved = resolveConditionSignals(missing.node!, names);
  assert.ok('error' in resolved && resolved.error.japanese === '[Body].[Door]: このログにはありません' && resolved.error.start === 0 && resolved.error.end === 13);
  const shared = resolveConditionSignals(parseCondition('[Accel] > 1').node!, names);
  assert.ok('signals' in shared); assert.deepEqual([...shared.signals.values()].map((found) => found.map((item) => item.id)), [['accel', 'vaccel']], 'a name two frames use stands for both');
  assert.ok('signals' in resolveConditionSignals(parseCondition('[pedal].[accel] > 1').node!, names), 'case is ignored when nothing matches exactly');
  assert.equal(parseCondition('x'.repeat(2001) + ' > 1').error?.japanese, '条件が 2000 文字を超えています');
  assert.equal(parseCondition('('.repeat(200) + '[Speed] > 1' + ')'.repeat(200)).error?.japanese, '条件の入れ子が深すぎます', 'deep nesting is refused, not a stack overflow');
  assert.equal(signalReference({ frame: 'A]B', name: 'S' }), '[A]]B].[S]');
});

test('a Signal holds its last usable value until the next sample; no value yet never matches', () => {
  const run = runner('[Speed] > 100', { speed: series([[1, 50], [2, 150], [3, Number.NaN], [4, 90]]) });
  assert.deepEqual([0.5, 1, 2, 2.5, 3, 3.5, 4].map((time) => run.evaluate(time)), [false, false, true, true, true, true, false], 'an invalid sample keeps the value before it');
  const back = runner('[Speed] > 100', { speed: series([[1, 50], [2, 150], [4, 90]]) });
  assert.equal(back.evaluate(4), false); assert.equal(back.evaluate(2.5), true, 'going back in time finds the value again');
  const names2 = runner('[Gear] == "d" and [Gear] != "R"', { gear: series([[0, 1, 'P'], [1, 4, 'D']]) });
  assert.deepEqual([0, 1].map((time) => names2.evaluate(time)), [false, true], 'state names compare as text, ignoring case');
  const not = runner('not [Speed] > 100', { speed: series([[1, 50]]) });
  assert.equal(not.evaluate(0), false, 'without a value yet it is neither true nor false, also under "not"'); assert.equal(not.evaluate(1), true);
});

test('"changes" is true only at the sample whose value differs from the one before', () => {
  const run = runner('[Speed] changes', { speed: series([[0, 1], [1, 1], [2, 2], [3, 2], [4, 1]]) });
  assert.deepEqual([0, 1, 2, 2.5, 3, 4].map((time) => run.evaluate(time)), [false, false, true, false, false, true]);
});

test('"for" holds only once the condition has lasted that long, and remembers when it began', () => {
  const run = runner('[Speed] > 100 for 2s', { speed: series([[0, 150], [1, 150], [2, 150], [3, 50], [4, 150], [5, 150]]) });
  assert.deepEqual([0, 1, 2].map((time) => run.evaluate(time)), [false, false, true]); assert.equal(run.since, 0);
  assert.deepEqual([3, 4, 5].map((time) => run.evaluate(time)), [false, false, false], 'a break starts the count again');
  assert.equal(parseCondition('[Speed] > 1 for 500ms').node?.kind === 'hold' && (parseCondition('[Speed] > 1 for 500ms').node as { seconds: number }).seconds, 0.5);
});

test('frame fields read the RAW row; bytes can be masked', () => {
  const run = runner('id == 0x2A0 and dir == Tx and ch == 1 and dlc >= 8 and data[0] & 0x80 != 0 and data[9] != 1', {});
  const frame = { canId: 0x2a0, channel: 1, direction: 'Tx' as const, dlcCode: 8, data: new Uint8Array([0x81, 0, 0, 0, 0, 0, 0, 0]), timestamp: 1 };
  assert.equal(runner('id == 0x2A0 and dir == Tx and ch == 1 and dlc >= 8 and data[0] & 0x80 != 0', {}).evaluate(1, frame), true);
  assert.equal(run.evaluate(1, frame), false, 'a byte the frame does not have never matches');
  assert.equal(runner('dir == "rx"', {}).evaluate(1, frame), false);
});

const search = (start: string, end: string | undefined, data: Record<string, ConditionSeries>, options: { within?: number; margin?: number; range?: { start: number; end: number }; limit?: number } = {}) =>
  finishScan(findIntervals({ start: runner(start, data), end: end ? runner(end, data) : undefined, within: options.within, margin: options.margin ?? 0, range: options.range, bounds: { start: 0, end: 100 }, limit: options.limit ?? 10_000 }));

test('an interval starts when the start condition turns true and ends at the first end condition after it', () => {
  // Speed rises over 100 at 1, 5 and 9; Accel drops to 0 at 2 and 8 (and is 0 from the start).
  const data = { speed: series([[0, 50], [1, 150], [3, 50], [5, 150], [6, 50], [9, 150]]), accel: series([[0, 0], [0.5, 10], [2, 0], [4, 10], [8, 0], [9.5, 10]]) };
  assert.deepEqual(search('[Speed] > 100', '[Pedal].[Accel] == 0', data).intervals, [{ start: 1, end: 2 }, { start: 5, end: 8 }], 'Accel already 0 does not count; only a change to 0 does');
  assert.deepEqual(search('[Speed] > 100', '[Pedal].[Accel] == 0', data, { within: 2 }).intervals, [{ start: 1, end: 2 }], 'an end later than "within" is no interval');
  assert.deepEqual(search('[Speed] > 100', '[Pedal].[Accel] == 0', data, { margin: 1 }).intervals, [{ start: 0, end: 3 }, { start: 4, end: 9 }], 'margins on both sides');
  assert.deepEqual(search('[Speed] > 100', undefined, data).intervals, [{ start: 1, end: 3 }, { start: 5, end: 6 }, { start: 9, end: 100 }], 'no end condition: while the start holds (to the end of the log when it never stops)');
  assert.deepEqual(search('[Speed] > 100', undefined, data, { range: { start: 4, end: 7 } }).intervals, [{ start: 5, end: 6 }], 'an opened Clip limits the search');
  const capped = search('[Speed] > 100', undefined, data, { limit: 2 }); assert.equal(capped.intervals.length, 2); assert.equal(capped.truncated, true);
});

test('"for" is met when its time runs out, also between sparse samples', () => {
  // True at 0, false at 10: it has held 3 s at 3, though no sample comes then.
  const data = { speed: series([[0, 150], [10, 50]]) };
  assert.deepEqual(search('[Speed] > 100 for 3s', undefined, data).intervals, [{ start: 0, end: 10 }], 'a held start with no sample at 3 s');
  assert.deepEqual(search('[Speed] > 100', '[Speed] > 100 for 3s', data).intervals, [{ start: 0, end: 3 }], 'a held end at the moment it is met');
  assert.deepEqual(search('[Speed] > 100 for 30s', undefined, data).intervals, [], 'not held long enough');
  // Times of a Unix-time log are large; the moment it is met is still found.
  const unix = { speed: series([[1_700_000_000.1, 150], [1_700_000_010.1, 50]]) };
  assert.equal(finishScan(findIntervals({ start: runner('[Speed] > 100', unix), end: runner('[Speed] > 100 for 3s', unix), margin: 0, limit: 10 })).intervals.length, 1);
});

test('a "for" that would be met only after the log ends finds nothing', () => {
  // A 0–1 s log: Speed holds over 100 for its whole length, never for 5 s.
  const data = { speed: series([[0, 150], [0.5, 150], [1, 150]]) };
  const within = (start: string, end?: string) => finishScan(findIntervals({ start: runner(start, data), end: end ? runner(end, data) : undefined, margin: 0, bounds: { start: 0, end: 1 }, limit: 10 })).intervals;
  assert.deepEqual(within('[Speed] > 100 for 5s'), [], 'a start condition');
  assert.deepEqual(within('[Speed] > 100', '[Speed] > 100 for 5s'), [], 'an end condition');
  assert.deepEqual(within('[Speed] > 100 for 1s'), [{ start: 0, end: 1 }], 'met at the last moment of the log');
});

test('with "within", an end pairs with the earliest start still inside it', () => {
  const data = { speed: series([[0, 150], [1, 50], [1.5, 150], [2, 50]]), accel: series([[0, 10], [3, 0]]) };
  assert.deepEqual(search('[Speed] > 100', '[Pedal].[Accel] == 0', data, { within: 2 }).intervals, [{ start: 1.5, end: 3 }]);
  assert.deepEqual(search('[Speed] > 100', '[Pedal].[Accel] == 0', data).intervals, [{ start: 0, end: 3 }], 'without "within", from the first start');
  assert.deepEqual(search('[Speed] > 100 for 1s', undefined, { speed: series([[0, 150], [0.5, 150], [1.2, 150], [2, 50]]) }).intervals, [{ start: 0, end: 2 }], 'a held start begins where it began to hold');
});

test('Visualize includes an end exactly at the within limit', () => {
  const data = { speed: series([[0.1, 150]]), accel: series([[0.1, 0], [0.4, 1]]) };
  assert.deepEqual(search('[Speed] > 100', '[Pedal].[Accel] == 1', data, { within: 0.3 }).intervals, [{ start: 0.1, end: 0.4 }]);
  assert.deepEqual(search('[Speed] > 100', '[Pedal].[Accel] == 1', data, { within: 0.299999999 }).intervals, []);
  assert.deepEqual(search('[Speed] > 100', '[Pedal].[Accel] == 1', data, { range: { start: 0, end: 0.3999999999 } }).intervals,
    [{ start: 0.1, end: 0.3999999999 }], 'a Clip end is compared at the same resolution as a row time');
});

test('a long log is searched in steps, in time linear in its samples', () => {
  const count = 2_000_000; const times = new Float64Array(count); const values = new Float64Array(count);
  for (let index = 0; index < count; index++) { times[index] = index / 100; values[index] = (index % 1000) < 500 ? 150 : 50; }
  const data = { speed: { length: count, time: (index: number) => times[index], value: (index: number) => values[index], label: () => undefined, usable: () => true } };
  const started = performance.now(); const generator = findIntervals({ start: runner('[Speed] > 100', data), margin: 0, limit: 10_000 });
  let yields = 0; let result = generator.next(); while (!result.done) { yields++; result = generator.next(); }
  assert.equal(result.value.intervals.length, 2000); assert.ok(yields >= 30, 'yields while it works');
  assert.ok(performance.now() - started < 3000, `took ${performance.now() - started} ms`);
});

test('the condition box offers Signals while a name is typed, comparisons after a Signal, and joiners after a comparison', async () => {
  const { conditionChoices } = await import('../src/webview/shared/conditionCompletion');
  const typed = conditionChoices('[Veh', 4, names)!;
  assert.equal(typed.kind, 'signal'); assert.deepEqual(typed.items.map((item) => item.insert), ['[Speed]', '[Vehicle].[Accel]', '[Gear]'], 'by frame or name; a name only one frame has is written alone');
  assert.deepEqual([typed.from, typed.to], [0, 4]);
  assert.deepEqual(conditionChoices('[Pedal].[Ac', 11, names)!.items.map((item) => item.insert), ['[Pedal].[Accel]'], 'a frame narrows to its Signals');
  assert.equal(conditionChoices('[Vehicle].[Speed] ', 18, names)?.kind, 'operator');
  assert.equal(conditionChoices('[Vehicle].[Speed] > 3 ', 22, names)?.kind, 'joiner');
  assert.equal(conditionChoices('[Vehicle].[Speed] > ', 20, names), undefined, 'a value is typed, not picked');
  const clicked = conditionChoices('[Vehicle].[Speed] > 3', 19, names, true)!;
  assert.equal(clicked.kind, 'operator'); assert.deepEqual([clicked.from, clicked.to], [18, 19], 'a clicked comparison is replaced whole');
  const name = conditionChoices('[Vehicle].[Speed] > 3', 3, names, true)!;
  assert.equal(name.items.length, 5, 'a clicked Signal offers every Signal, and the name two frames share'); assert.deepEqual([name.from, name.to], [0, 17]);
  const aliased = names.map((item) => item.id === 'speed' ? { ...item, frameIds: ['0x2A0'] } : item);
  assert.ok(conditionChoices('', 0, aliased)!.items.every((item) => !item.insert.startsWith('[0x')), 'CAN ID aliases are not offered');
  assert.equal(conditionChoices('[Spe', 4, aliased)!.items[0].insert, '[Speed]', 'its CAN ID does not make a name shared');
  // A name with spaces typed without brackets is one name, and is replaced whole.
  const spaced = [...names, { id: 'vs', frame: 'Powertrain', name: 'Vehicle Speed' }, { id: 'ws', frame: 'Wheels', name: 'Wheel Speed' }];
  const words = conditionChoices('Vehicle Sp', 10, spaced)!;
  assert.deepEqual(words.items.map((item) => item.insert), ['[Vehicle Speed]']); assert.deepEqual([words.from, words.to], [0, 10]);
  const word = conditionChoices('[Gear] > 1 and Vehicle ', 23, spaced)!;
  assert.equal(word.kind, 'signal'); assert.ok(word.items.some((item) => item.insert === '[Vehicle Speed]')); assert.equal(word.from, 15);
});

test('the condition box splits into the parts the form shows: its top-level "and", a final "for", and Signal comparisons', async () => {
  const { splitConditionParts, splitConditionHold, parseSignalPart } = await import('../src/webview/shared/conditionForm');
  const split = splitConditionParts('dir == Tx and [A and B].[Speed] > 1 && "x and y" and /a and b/ and ([Gear] == 1 or [Gear] == 2)');
  assert.equal(split.or, false);
  assert.deepEqual(split.parts.map((part) => part.text), ['dir == Tx', '[A and B].[Speed] > 1', '"x and y"', '/a and b/', '([Gear] == 1 or [Gear] == 2)'], 'nothing splits inside brackets, quotes, slashes or parentheses');
  const text = 'ch == 1 and  [Speed] > 3'; const second = splitConditionParts(text).parts[1];
  assert.equal(text.slice(second.start, second.end), '[Speed] > 3', 'where each part is in the text');
  assert.equal(splitConditionParts('[Speed] > 1 or dir == Rx').or, true, 'an "or" at the top level');
  assert.deepEqual(splitConditionHold('[Speed] > 100 and [Gear] == 3 for 2.5s'), { body: '[Speed] > 100 and [Gear] == 3', hold: { value: '2.5', unit: 's' } });
  assert.deepEqual(splitConditionHold('[Speed] > 1 for 500ms').hold, { value: '500', unit: 'ms' });
  const heldOr = '[Speed] > 1 or [Gear] == 1 for 3s';
  assert.deepEqual(splitConditionHold(heldOr), { body: '[Speed] > 1 or [Gear] == 1', hold: { value: '3', unit: 's' } });
  const held = parseCondition(heldOr).node;
  assert.equal(held?.kind === 'hold' && held.item.kind, 'or', 'the engine applies the duration to the whole OR');
  assert.deepEqual(parseSignalPart('[Powertrain].[Vehicle Speed] >= 50.5'), { signal: '[Powertrain].[Vehicle Speed]', operator: '>=', value: '50.5' });
  assert.deepEqual(parseSignalPart('[Gear] == "D"'), { signal: '[Gear]', operator: '==', value: '"D"' });
  assert.deepEqual(parseSignalPart('[Gear] changes'), { signal: '[Gear]', operator: 'changes', value: '' });
  assert.deepEqual(parseSignalPart('[Brake].[Brake Pressure]', true), { signal: '[Brake].[Brake Pressure]', operator: '', value: '' });
  assert.equal(parseSignalPart('[Brake].[Brake Pressure]'), undefined, 'presence is available only in row filters');
  assert.equal(parseSignalPart('not [Gear] == 1'), undefined); assert.equal(parseSignalPart('[Gear] == 1 for 3s'), undefined); assert.equal(parseSignalPart('id == 1'), undefined);
});

test('the RAW Log\'s box offers its frame fields with the Signals, and a field\'s values after its comparison', async () => {
  const { conditionChoices } = await import('../src/webview/shared/conditionCompletion');
  const extras = { fields: [{ label: 'dir', insert: 'dir' }, { label: 'ch', insert: 'ch' }], values: (field: string) => field === 'dir' ? [{ label: 'Tx', insert: 'Tx' }, { label: 'Rx', insert: 'Rx' }] : [] };
  assert.deepEqual(conditionChoices('', 0, names, false, extras)!.items.slice(0, 3).map((item) => item.insert), ['dir', 'ch', '[Speed]']);
  assert.deepEqual(conditionChoices('d', 1, names, false, extras)!.items.map((item) => item.insert)[0], 'dir', 'fields that fit what is typed');
  const values = conditionChoices('dir == ', 7, names, false, extras)!;
  assert.equal(values.kind, 'value'); assert.deepEqual(values.items.map((item) => item.insert), ['Tx', 'Rx']);
  assert.equal(conditionChoices('[Speed] > ', 10, names, false, extras), undefined, 'a Signal\'s value is typed');
  assert.equal(conditionChoices('dir == Tx ', 10, names, false, extras)?.kind, 'joiner', 'after a field\'s value: and, or');
});

test('a name in brackets is always a Signal: [Rx] and [Tx] are not direction names', () => {
  for (const text of ['[Rx] != "Tx"', '[Tx] != "Rx"', 'dir == [Tx]']) {
    const resolved = resolveConditionSignals(parseCondition(text).node!, names);
    assert.ok('error' in resolved && /not in this log/.test(resolved.error.message), `${text}: ${JSON.stringify(resolved)}`);
  }
  const withLink = [...names, { id: 'rx', frame: 'Link', name: 'Rx' }];
  const resolved = resolveConditionSignals(parseCondition('[Rx] != "Tx"').node!, withLink);
  assert.ok('signals' in resolved && [...resolved.signals.values()].flat().some((item) => item.id === 'rx'));
  // Bare Rx / Tx beside `dir` stay direction names when the log has no such Signal.
  const bare = resolveConditionSignals(parseCondition('dir == Tx').node!, names);
  assert.ok('signals' in bare && bare.signals.size === 0);
});

test('C191: beside dir, bare Rx and Tx are directions even in a log with Signals of those names, alone or combined', () => {
  const withRx: ConditionSignalName[] = [...names, { id: 'rx', frame: 'Link', name: 'Rx' }, { id: 'tx', frame: 'Link', name: 'Tx' }];
  const resolve = (text: string) => { const node = parseCondition(text).node; assert.ok(node, text); return resolveConditionSignals(node!, withRx); };
  for (const text of ['dir == Rx', 'dir == Rx and time > 10', 'time > 10 and dir != Tx', 'dir == rx or ch == 2', 'Rx == dir', '(dir == Rx) and [Speed] > 1']) {
    const resolved = resolve(text);
    assert.ok('signals' in resolved, `${text}: ${JSON.stringify(resolved)}`);
    assert.ok(![...resolved.signals.values()].flat().some(({ id }) => id === 'rx' || id === 'tx'), `${text}: Rx / Tx beside dir is a direction, not the Signal`);
  }
  // A Rx row after 10 s matches `dir == Rx and time > 10`, as `dir == Rx` alone matches it.
  const frame = (direction: 'Rx' | 'Tx', timestamp: number) => ({ canId: 0x100, channel: 1, direction, dlcCode: 8, data: new Uint8Array(8), timestamp });
  const matches = (text: string, direction: 'Rx' | 'Tx', timestamp: number) => {
    const node = parseCondition(text).node!; const combined = conditionCombinations([node], withRx); assert.ok('combinations' in combined);
    return new ConditionRunner(node, combined.combinations[0].ids, () => series([[0, 1]])).evaluate(timestamp, frame(direction, timestamp));
  };
  assert.equal(matches('dir == Rx', 'Rx', 11), true);
  assert.equal(matches('dir == Rx and time > 10', 'Rx', 11), true);
  assert.equal(matches('dir == Rx and time > 10', 'Tx', 11), false);
  // In brackets it is always the Signal (C186); elsewhere a bare Rx is still the log's Signal.
  for (const text of ['dir == [Rx]', '[Rx] > 0', 'Rx > 0']) {
    const resolved = resolve(text); assert.ok('signals' in resolved && [...resolved.signals.values()].flat().some((item) => item.id === 'rx'), text);
  }
});

test('time in a condition is seconds from the measurement start, as the RAW Log\'s time bounds read it', () => {
  // A BLF-like log: timestamps are clock seconds, the measurement started at 1000 s.
  const node = parseCondition('time >= 2 or id == 0x7FF').node!;
  const frame = (timestamp: number) => ({ canId: 0x100, channel: 1, direction: 'Rx' as const, dlcCode: 8, data: new Uint8Array(8), timestamp });
  const runner = new ConditionRunner(node, new Map(), () => undefined, { timeReference: { start: 1000, offset: 0 } });
  assert.equal(runner.evaluate(1001, frame(1001)), false, '1 s from the start');
  assert.equal(runner.evaluate(1002, frame(1002)), true, '2 s from the start');
});


test('the form retains and/or joiners and leaves quoted values intact', async () => {
  const { splitConditionParts, parseSignalPart, joinConditionForm } = await import('../src/webview/shared/conditionForm');
  const typed = `[Speed] > 10 || [Gear] == 'Park or Drive (auto)' && [Other].[Speed] < 20`;
  const split = splitConditionParts(typed);
  assert.equal(split.complete, true);
  assert.deepEqual(split.parts.map((part) => part.joiner), [undefined, 'or', 'and']);
  assert.equal(parseSignalPart(split.parts[1].text)?.value, "'Park or Drive (auto)'");
  const rewritten = joinConditionForm([], split.parts, []);
  assert.equal(rewritten, `[Speed] > 10 or [Gear] == 'Park or Drive (auto)' and [Other].[Speed] < 20`);
  assert.deepEqual(parseCondition(rewritten).node, parseCondition(typed.replace('||', 'or').replace('&&', 'and')).node);
  assert.equal(splitConditionParts('[Speed] > 10 ||').complete, false);
});

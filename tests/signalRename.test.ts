import test from 'node:test';
import assert from 'node:assert/strict';
import { renameExpressionSignal } from '../src/core/calculation/expression';
import { SignalRename } from '../src/core/manual/signalRename';
import { createManualSignal, validateFrameDefinition, type ManualDerivedOperation, type ManualFrameDefinition } from '../src/core/manual/manualDefinition';

const frameOf = (names: readonly string[], derived: readonly (readonly [string, ManualDerivedOperation])[]): ManualFrameDefinition => ({
  id: 'f', canId: 1, extended: false, name: 'F', frameLength: 8,
  signals: names.map((name, index) => ({ ...createManualSignal(`s${index}`), name, byteOffset: index })),
  derivedSignals: derived.map(([name, operation], index) => ({ id: `d${index}`, name, unit: '', operation })),
});
const expression = (text: string): ManualDerivedOperation => ({ type: 'expression', expression: text });
/** Types each name into the name field of a Signal, as the Frame editor does. */
function type(frame: ManualFrameDefinition, id: string, rename: SignalRename, ...names: string[]): ManualFrameDefinition {
  for (const name of names) {
    const derivedSignals = rename.derivedSignals(frame, name)?.map((item) => item.id === id ? { ...item, name } : item);
    frame = { ...frame, derivedSignals, signals: frame.signals.map((item) => item.id === id ? { ...item, name } : item) };
  }
  return frame;
}
const references = (frame: ManualFrameDefinition) => frame.derivedSignals!.map(({ operation }) => operation.type === 'expression' ? operation.expression : operation.input);

test('an expression renames whole references only', () => {
  const rename = (text: string, before = 'Speed', after = 'Vehicle Speed') => renameExpressionSignal(text, before, after);
  assert.equal(rename('[Speed] + [Speed Limit] + [ Speed ]*2'), '[Vehicle Speed] + [Speed Limit] + [Vehicle Speed]*2');
  assert.equal(rename('Speed + Speed2 + MaxSpeed'), '[Vehicle Speed] + Speed2 + MaxSpeed');
  assert.equal(rename('Speed*2', 'Speed', 'Velocity'), 'Velocity*2', 'a bare name stays bare where it can');
  assert.equal(rename('max(max, [max], 1) + [max] (2)', 'max', 'Top'), 'max(Top, [Top], 1) + [max] (2)', 'a function of the same name stays');
  assert.equal(rename('[速度]*3.6', '速度', '車速 (km/h)'), '[車速 (km/h)]*3.6');
  assert.equal(rename('[Speed] *'), '[Vehicle Speed] *', 'an expression not finished yet');
  assert.equal(rename('[Speed] + [Spe'), '[Speed] + [Spe', 'text that cannot be read stays');
  assert.equal(rename('[Speed]] + 1'), '[Speed]] + 1', '"]]" is no escape in an expression');
  assert.equal(rename('[A] - [B]', 'A', '$&'), '[$&] - [B]');
});

test('expression, lookup and filter follow a Signal, and a Derived Signal the ones after it', () => {
  let frame = frameOf(['Speed', 'Speed Limit'], [
    ['Ratio', expression('[Speed] / [Speed Limit]')],
    ['Zone', { type: 'lookup', input: 'Speed', outOfRange: 'clamp', points: [{ input: 0, output: 0 }, { input: 1, output: 1 }] }],
    ['Smooth', { type: 'filter', input: 'Speed', filter: 'low-pass', timeSeconds: 1 }],
    ['Percent', expression('[Ratio] * 100')],
  ]);
  const untouched = frame.derivedSignals![3];
  frame = type(frame, 's0', new SignalRename('s0', 'Speed'), 'Speed ', 'Speed K', 'Speed KM');
  assert.deepEqual(references(frame), ['[Speed KM] / [Speed Limit]', 'Speed KM', 'Speed KM', '[Ratio] * 100']);
  assert.equal(frame.derivedSignals![3], untouched);
  frame = type(frame, 'd0', new SignalRename('d0', 'Ratio'), 'Rate');
  assert.deepEqual(references(frame), ['[Speed KM] / [Speed Limit]', 'Speed KM', 'Speed KM', '[Rate] * 100']);
  assert.equal(frame.derivedSignals![0].name, 'Rate');
  assert.ok(!validateFrameDefinition(frame).diagnostics.some((item) => item.code.startsWith('DERIVED')));
});

test('an empty, taken or "]" name is not followed; the next good one is', () => {
  const start = frameOf(['Speed', 'Rpm'], [['Twice', expression('[Speed] * 2 + [Rpm] + [Gone]')]]);
  const rename = new SignalRename('s0', 'Speed');
  let frame = type(start, 's0', rename, '', 'Rpm', 'Twice', 'a]');
  assert.deepEqual(references(frame), ['[Speed] * 2 + [Rpm] + [Gone]']);
  // Passing through a name that is taken, or that a broken reference already uses, takes nothing over.
  frame = type(frame, 's0', rename, 'Rpm', 'Rpm2', 'Gone', 'Gone2');
  assert.deepEqual(references(frame), ['[Gone2] * 2 + [Rpm] + [Gone]']);
  assert.deepEqual(references(type(frame, 's0', rename, 'Speed')), references(start), 'typed back');
});

test('two Signals of one name: renaming one leaves the references to the other', () => {
  const frame = frameOf(['Speed', 'Speed'], [['Twice', expression('[Speed] * 2')]]);
  assert.deepEqual(references(type(frame, 's1', new SignalRename('s1', 'Speed'), 'Speed 2')), ['[Speed] * 2']);
});

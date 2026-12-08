import test from 'node:test';
import assert from 'node:assert/strict';
import { EditHistory, TypingSteps } from '../src/core/manual/editHistory';

test('undo puts back each saved state and redo goes forward again until a new edit', () => {
  const history = new EditHistory<string>();
  history.reset('a'); history.record('b'); history.record('c');
  assert.equal(history.step(false), 'b'); assert.equal(history.step(false), 'a'); assert.equal(history.step(false), undefined);
  assert.equal(history.current, 'a');
  assert.equal(history.step(true), 'b');
  history.record('d');
  assert.equal(history.canRedo, false);
  assert.equal(history.step(false), 'b');
});

test('typing on in one text box joins the step before it; a pause, another box or another edit starts one', () => {
  const steps = new TypingSteps(); const box = {}; const other = {};
  assert.equal(steps.joins(box, true, 0), false);
  assert.equal(steps.joins(box, true, 500), true);
  assert.equal(steps.joins(box, true, 1600), false);
  assert.equal(steps.joins(other, true, 1700), false);
  assert.equal(steps.joins(other, false, 1800), false);
  steps.clear(); assert.equal(steps.joins(other, true, 1900), false);
  const history = new EditHistory<string>(); history.reset('');
  history.record('E', false); history.record('EC', true); history.record('ECU', true);
  assert.equal(history.step(false), '');
});

test('the history keeps its limit and is rewritten as a rename elsewhere rewrites the definition', () => {
  const history = new EditHistory<string>(2);
  history.reset('a'); history.record('b'); history.record('c'); history.record('d');
  history.map(state => state.toUpperCase());
  assert.equal(history.current, 'D');
  assert.equal(history.step(false), 'C'); assert.equal(history.step(false), 'B'); assert.equal(history.step(false), undefined);
});

import test from 'node:test';
import { strict as assert } from 'node:assert';
import { findCountText, findKeyAction } from '../src/webview/shared/findBarState';
import { markedRuns, rawFindTargets } from '../src/webview/raw/rawFind';
import { tableFindCells } from '../src/webview/shared/findTargets';
import { rawBoxFilter, rawBoxParts, rawFrameFilter, rawRangeInvalid } from '../src/webview/raw/rawFormParts';
import type { ConditionSignalName } from '../src/core/condition/conditionExpression';

const names: ConditionSignalName[] = [{ id: 'speed', frame: 'Engine', frameIds: ['0x100'], frameRef: { canId: 0x100, extended: false }, name: 'Speed' }, { id: 'pressed', frame: 'Brake', name: 'Pressed' }];

test('the find bar\'s count: n / total, ? off a match, 0 / 0 with none, … while a large log is still searched', () => {
  assert.equal(findCountText(undefined), '');
  assert.equal(findCountText({ total: 45, complete: true, index: 0 }), '1 / 45');
  assert.equal(findCountText({ total: 45, complete: true }), '? / 45');
  assert.equal(findCountText({ total: 0, complete: true }), '0 / 0');
  assert.equal(findCountText({ total: 0, complete: false }), '…');
  assert.equal(findCountText({ total: 12000, complete: false, index: 4 }), `5 / ${(12000).toLocaleString()}…`);
});

test('the find bar\'s keys: Enter / Shift+Enter, F3 / Shift+F3 and ⌘G move; Esc closes; suggestions take Enter and Esc first', () => {
  const key = (name: string, extra: Partial<{ shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; altKey: boolean; isComposing: boolean }> = {}) => ({ key: name, shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, ...extra });
  assert.equal(findKeyAction(key('Enter'), true, false), 'next');
  assert.equal(findKeyAction(key('Enter', { shiftKey: true }), true, false), 'previous');
  assert.equal(findKeyAction(key('Enter'), true, true), undefined, 'a suggestion is chosen instead');
  assert.equal(findKeyAction(key('Escape'), true, false), 'close');
  assert.equal(findKeyAction(key('Escape'), true, true), undefined, 'the suggestions close first');
  assert.equal(findKeyAction(key('Enter'), false, false), undefined, 'Enter on the grid opens the row as before');
  assert.equal(findKeyAction(key('F3'), false, false), 'next');
  assert.equal(findKeyAction(key('F3', { shiftKey: true }), true, true), 'previous');
  assert.equal(findKeyAction(key('g', { metaKey: true }), false, false), 'next');
  assert.equal(findKeyAction(key('G', { ctrlKey: true, shiftKey: true }), false, false), 'previous');
  assert.equal(findKeyAction(key('Enter', { isComposing: true }), true, false), undefined);
  assert.equal(findKeyAction(key('Escape', { isComposing: true }), true, false), undefined);
  assert.equal(findKeyAction(key('a'), true, false), undefined);
});

test('what a RAW find marks: frame fields\' cells, a condition\'s Signals, the keyword where written', () => {
  const signal = rawFindTargets('[Engine].[Speed] > 190', names);
  assert.deepEqual(signal.signals.map(({ frame, name }) => ({ frame, name })), [{ frame: 'Engine', name: 'Speed' }]); assert.equal(signal.keyword, undefined); assert.equal(signal.cells.size, 0);
  const fields = rawFindTargets('dir == Tx and ch == 2 and time >= 1 and id == 0x200 and data[0] == 1', names);
  assert.deepEqual([...fields.cells].sort(), ['canId', 'channel', 'content', 'direction', 'time']);
  const either = rawFindTargets('[Speed] > 1 or [Pressed] == 1', names);
  assert.deepEqual(either.signals.map((item) => item.name), ['Speed', 'Pressed']);
  const keyword = rawFindTargets('brake', names);
  assert.deepEqual(markedRuns('Brake Pressed = 1', keyword.keyword), [['Brake', true], [' Pressed = 1', false]]);
  assert.deepEqual(markedRuns('a.b', rawFindTargets('"a.b"', names).keyword), [['a.b', true]], 'a plain keyword is no pattern');
  assert.deepEqual(markedRuns('A1 B22', rawFindTargets('/\\d+/', names).keyword), [['A', false], ['1', true], [' B', false], ['22', true]]);
  const optional = rawFindTargets('/x*/', names).keyword;
  assert.deepEqual(markedRuns('abc', optional), [['abc', false]], 'zero-length matches have no visible span');
  assert.deepEqual(markedRuns('aXXb', optional), [['a', false], ['XX', true], ['b', false]], 'the same pattern still marks nonempty matches');
  assert.deepEqual(markedRuns('abc', rawFindTargets('"abc "', names).keyword), [['abc', true]], 'plain keyword highlighting uses the query’s whitespace rules');
  assert.deepEqual(markedRuns('x x', rawFindTargets('/ x/', names).keyword), [['x', false], [' x', true]], 'regex whitespace stays significant');
  assert.deepEqual([...rawFindTargets('bus events', names).cells], ['name']);
  assert.deepEqual(markedRuns('abc', undefined), [['abc', false]]);
});

test('what a Table find marks: its Signals\' columns, or the time cell', () => {
  assert.deepEqual([...tableFindCells('[Speed] > 1', names, ['speed', 'pressed']).ids], ['speed']);
  assert.equal(tableFindCells('[Speed] > 1', names, ['speed']).time, false);
  assert.equal(tableFindCells('[Speed] > 1 and time >= 2', names, ['speed']).time, true);
  assert.deepEqual(tableFindCells('dir == Tx', names, ['speed']), { ids: new Set(), time: true }, 'a direction marks the row by its time');
});

test('the find bar\'s text becomes a frame filter as the filter box\'s does', () => {
  const box = rawBoxFilter('dir == Tx and [Speed] > 1 and "brake"', Number);
  assert.deepEqual(rawFrameFilter(box, 'decoded'), { condition: 'dir == Tx and [Speed] > 1', search: 'brake', searchRegex: false, searchContent: 'decoded', direction: 'Tx' });
  assert.deepEqual(rawFrameFilter(rawBoxFilter('bus events', Number), 'raw'), { busEvents: true });
  assert.ok(rawRangeInvalid(rawBoxFilter('time >= 5 and time <= 2', Number)));
  assert.ok(!rawRangeInvalid(rawBoxFilter('time >= 2 and time <= 5', Number)));
  assert.equal(rawBoxParts('dir == Tx &&').complete, false);
  assert.deepEqual(rawFrameFilter(rawBoxFilter('"  "', Number), 'raw'), {});
  assert.equal(rawFrameFilter(rawBoxFilter('/ x/', Number), 'raw').search, ' x');
});

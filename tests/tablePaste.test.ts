import test from 'node:test';
import assert from 'node:assert/strict';
import { formatValueLabels, nextValueLabelPrefix, parseValueLabelText } from '../src/core/manual/valueLabelText';
import { isCellBlock, matchChoice, parseCopiedCells, pasteBlock, pasteLookupPoints, type PasteTarget } from '../src/core/manual/tablePaste';

test('copied cells are rows on lines and cells between tabs', () => {
  assert.deepEqual(parseCopiedCells('Speed\t0\t16\r\nTorque\t16\t12\r\n'), [['Speed', '0', '16'], ['Torque', '16', '12']]);
  assert.deepEqual(parseCopiedCells('Speed'), [['Speed']]);
  assert.deepEqual(parseCopiedCells('a\t\tc'), [['a', '', 'c']], 'an empty cell keeps its place');
  assert.deepEqual(parseCopiedCells(''), []);
});

test('a quoted cell may hold tabs, line breaks and quotes', () => {
  assert.deepEqual(parseCopiedCells('"two\nlines"\t"say ""hi"""\nnext\t1'), [['two\nlines', 'say "hi"'], ['next', '1']]);
});

test('one cell is typed, several cells are spread', () => {
  assert.equal(isCellBlock('Speed'), false); assert.equal(isCellBlock('Speed\n'), false);
  assert.equal(isCellBlock('Speed\tkm/h'), true); assert.equal(isCellBlock('Speed\nTorque'), true);
});

test('a choice is named by its value or its label', () => {
  const choices = [{ value: 'little', label: 'Intel' }, { value: 'big', label: 'Motorola' }];
  assert.equal(matchChoice('Motorola', choices), 'big'); assert.equal(matchChoice(' BIG ', choices), 'big');
  assert.equal(matchChoice('other', choices), undefined); assert.equal(matchChoice('', choices), undefined);
});

test('pasting lookup points keeps the other column and refuses only the cells without a number', () => {
  const original = [{ input: -1, output: -2 }, { input: 0, output: 0 }];
  assert.deepEqual(pasteLookupPoints(original, 1, 1, [['4'], ['5']]), { points: [
    original[0], { input: 0, output: 4 }, { input: 1, output: 5 },
  ], refused: 0 });
  for (const value of ['', ' ', 'NaN', '1e999', 'two']) {
    assert.deepEqual(pasteLookupPoints(original, 0, 0, [['5', '6'], ['3', value]]),
      { points: [{ input: 5, output: 6 }, { input: 3, output: 0 }], refused: 1 });
  }
  assert.deepEqual(original, [{ input: -1, output: -2 }, { input: 0, output: 0 }]);
});

test('a pasted block fills across and down, adds rows, drops cells past the last column and counts refusals', () => {
  const rows: string[][] = [['a', 'b'], ['c', 'd']];
  let room = 1;
  const target: PasteTarget<string[]> = {
    rows: () => rows,
    add: () => { if (!room) return undefined; room--; const row = ['', '']; rows.push(row); return row; },
    set: (row, column, text) => column > 1 ? undefined : text === 'x' ? false : (row[column] = text, true),
  };
  assert.deepEqual(pasteBlock(target, 1, 1, [['1', 'dropped'], ['x'], ['3'], ['4']]), { refused: 1, rowsLeft: 2 });
  assert.deepEqual(rows, [['a', 'b'], ['c', '1'], ['', '']]);
  assert.deepEqual(pasteBlock(target, 0, 0, [['p', 'q']]), { refused: 0, rowsLeft: 0 });
  assert.deepEqual(rows[0], ['p', 'q']);
});

test('inline value labels round trip quoted labels, empty labels and exact RAW integers', () => {
  const values = {'-0x02':' space ', '0':'', '3':'a,"b"\nc\t:d', '0xFFFFFFFFFFFFFFFF':'日本語'};
  const result = parseValueLabelText(formatValueLabels(values));
  assert.ok('values' in result);
  assert.deepEqual(result.values,values);
  for (const text of ['0:Off, 0x0:On','0:"unfinished','0:"closed"x','missing colon','1.5:no']) {
    assert.ok('error' in parseValueLabelText(text));
  }
  const lines = parseValueLabelText('0:停止\r\n1:走行');
  assert.ok('values' in lines); assert.deepEqual(lines.values,{0:'停止',1:'走行'});
});

test('the next RAW follows the last typed pair, skips occupied numbers and preserves hex width', () => {
  assert.equal(nextValueLabelPrefix(''), '0:');
  assert.equal(nextValueLabelPrefix('2:Reserved, 1:Idle'), '3:');
  assert.equal(nextValueLabelPrefix('-0x02:Reverse'), '-0x01:');
  assert.equal(nextValueLabelPrefix('0x000F:"停止,待機"'), '0x0010:');
  assert.equal(nextValueLabelPrefix('0xFFFFFFFFFFFFFFFE:Max'), '0xFFFFFFFFFFFFFFFF:');
  assert.equal(nextValueLabelPrefix('0:"label'), undefined);
});

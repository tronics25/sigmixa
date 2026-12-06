import test from 'node:test';
import assert from 'node:assert/strict';
import { isTableComposition, readDefinitionTablePaste } from '../src/webview/frame-editor/definitionTableInteraction';

test('definition table shortcuts ignore composition and the IME process key', () => {
  assert.equal(isTableComposition({ isComposing: true, keyCode: 13 }), true);
  assert.equal(isTableComposition({ isComposing: false, keyCode: 229 }), true);
  assert.equal(isTableComposition({ isComposing: false, keyCode: 13 }), false);
});

test('definition table paste has a single limit and keeps spreadsheet cells aligned', () => {
  assert.deepEqual(readDefinitionTablePaste(''), []);
  assert.deepEqual(readDefinitionTablePaste('1\t"走行\n中"\t\r\n2\t待機\t\r\n'), [['1', '走行\n中', ''], ['2', '待機', '']]);
  assert.equal(readDefinitionTablePaste('0\t停止\n'.repeat(4096))?.length, 4096);
  assert.equal(readDefinitionTablePaste('0\t停止\n'.repeat(4097)), undefined);
  assert.equal(readDefinitionTablePaste('x'.repeat(1_048_576))?.[0][0].length, 1_048_576);
  assert.equal(readDefinitionTablePaste('x'.repeat(1_048_577)), undefined);
});

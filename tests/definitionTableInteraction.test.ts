import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isTableComposition, isTableFull, readDefinitionTablePaste, restoresOnEscape } from '../src/webview/frame-editor/definitionTableInteraction';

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

test('Esc puts back only a changed value, and a full table is marked on its add button', () => {
  assert.equal(restoresOnEscape('ECU_1', 'ECU_2'), true);
  assert.equal(restoresOnEscape('ECU_1', 'ECU_1'), false);
  assert.equal(restoresOnEscape(undefined, 'x'), false);
  const button = (...names: string[]) => ({ classList: { contains: (name: string) => names.includes(name) } } as unknown as Element);
  assert.equal(isTableFull(button('add-row-button', 'is-full')), true);
  assert.equal(isTableFull(button('add-row-button')), false);
});

test('the Signals list and every shared definition table add, paste and put back through the same functions', () => {
  const read = (file: string) => readFileSync(join(process.cwd(), 'src/webview/frame-editor', file), 'utf8');
  for (const file of ['frameDefinition.ts', 'frameTable.ts']) {
    const source = read(file);
    for (const name of ['appendOrStop', 'restoresOnEscape', 'setCellValue', 'pasteNotice']) assert.match(source, new RegExp(`\\b${name}\\(`), `${file} uses ${name}`);
  }
  // Tables built on frameTable leave Enter, Esc, Tab and pastes to it: none keeps its own paste or drops its row buttons from Tab.
  for (const file of ['nodeTable.ts', 'valueTableBrowser.ts', 'valueLabelGrid.ts']) {
    const source = read(file);
    assert.doesNotMatch(source, /\bfunction paste\(/, `${file} pastes through frameTable`);
    assert.doesNotMatch(source, /remove\.tabIndex\s*=\s*-1/, `${file} keeps its delete button in Tab like the Signals`);
  }
});

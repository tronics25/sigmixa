import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { asOneStep, freeName, historyKey, joinsOneStep, isTableComposition, isTableFull, readDefinitionTablePaste, restoresOnEscape, textKeepsUndo } from '../src/webview/frame-editor/definitionTableInteraction';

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

test('undo keys are the Signals list\'s, and a text box keeps ⌘Z only for typing of its own', () => {
  const key = (key: string, mods: Partial<Record<'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey', boolean>> = {}) =>
    historyKey({ key, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...mods });
  assert.equal(key('z', { metaKey: true }), 'undo');
  assert.equal(key('Z', { metaKey: true, shiftKey: true }), 'redo');
  assert.equal(key('y', { ctrlKey: true }), 'redo');
  assert.equal(key('y', { metaKey: true }), undefined);
  assert.equal(key('z', { metaKey: true, altKey: true }), undefined);
  assert.equal(key('z'), undefined);
  assert.equal(textKeepsUndo(true, 'ECU_1', 'ECU_12'), true);
  assert.equal(textKeepsUndo(true, 'ECU_1', 'ECU_1'), false, 'typed back to what it was: the next ⌘Z undoes the table');
  assert.equal(textKeepsUndo(false, 'ECU_1', 'pasted'), false, 'a paste or ⌘D is a step of the table');
});

test('every definition page undoes through the shared history', () => {
  for (const file of ['src/webview/frame-editor/frameDefinition.ts', 'src/webview/frame-editor/valueLabels.ts']) {
    const source = readFileSync(join(process.cwd(), file), 'utf8');
    assert.match(source, /bindDefinitionHistory\(/, file);
    assert.match(source, /TypingSteps/, file);
  }
  assert.match(readFileSync(join(process.cwd(), 'src/extension/frame-editor/commonDefinitionsEditor.ts'), 'utf8'), /new EditHistory</);
});

test('a pasted row takes a free name, and the edits of one paste are one undo step', async () => {
  const taken = new Set(['ECU_1', 'ECU_1_2']);
  assert.equal(freeName('ECU_1', name => taken.has(name)), 'ECU_1_3');
  assert.equal(freeName(' ECU_9 ', name => taken.has(name)), 'ECU_9');
  assert.equal(joinsOneStep(), false);
  const joined: boolean[] = [];
  await asOneStep(async () => { joined.push(joinsOneStep()); await Promise.resolve(); joined.push(joinsOneStep(), joinsOneStep()); });
  assert.deepEqual(joined, [false, true, true]);
  assert.equal(joinsOneStep(), false);
});

test('a table heading moves down with the scroll, and stops one row above the table end', async () => {
  const { headerShift } = await import('../src/webview/shared/stickyHeader');
  assert.equal(headerShift(0, 40, 500, 30), 0);
  assert.equal(headerShift(0, -100, 500, 30), 100);
  assert.equal(headerShift(50, -300, 100, 30), 340);
});

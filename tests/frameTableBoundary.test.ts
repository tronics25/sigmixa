import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

test('DBC editor screens create editing tables through the F01 entry point', () => {
  const directory = join(process.cwd(), 'src/webview/frame-editor');
  const bypasses = readdirSync(directory, {recursive:true, encoding:'utf8'})
    .filter(file => file.endsWith('.ts') && file !== 'frameTable.ts')
    .filter(file => /['"][^'"]*\/shared\/editableTable['"]/.test(readFileSync(join(directory, file),'utf8')));
  assert.deepEqual(bypasses, [], 'Use frameTable so new definition tables inherit keyboard, clipboard and row actions');
});

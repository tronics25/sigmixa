import * as fs from 'node:fs';
import * as path from 'node:path';
import { Harness, type Screen } from './harness';
import { describe, explore } from './explore';
import { checkResults } from './results';
import type { Pressed } from './harness';
import { isOpenableLogFileName } from '../../src/core/project/folderLevels';

export const repository = process.env.SIGMIXA_REPOSITORY!;
export const start = (language: 'en' | 'ja' = 'en', prepare?: (workspacePath: string) => void) => Harness.start({ repository, buildPath: process.env.SIGMIXA_UI_BUILD!, language, prepare });

/** For `start`: takes the samples with tags (J1939, conditions) out of the copy, for tests that count tags and nodes and know only those they import. */
export function withoutTaggedSamples(workspacePath: string): void {
  for (const folder of ['j1939', 'condition-search']) fs.rmSync(path.join(workspacePath, folder), { recursive: true });
  const file = path.join(workspacePath, '.sigmixa', 'project.json'); const { database: _nodes, ...rest } = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
  fs.writeFileSync(file, JSON.stringify(rest, null, 2));
}

/** Checks the results of each view (results.ts), then presses everything on the screen and fails with the list of what went wrong: an error, or a press that did nothing. */
export async function pressEverything(harness: Harness, screen: Screen, name: string): Promise<Pressed[]> {
  // First, on the screen as it opened: what each view keeps agrees with its filters and its display choices.
  const disagree = await checkResults(harness, screen);
  if (disagree.length) throw new Error(`${name}: ${disagree.length} results disagree with the filters\n  ${disagree.join('\n  ')}`);
  const results = await explore(harness, screen, { outputFolder: path.join(harness.workspacePath, '.ui-out', name.replace(/[^\w.-]+/g, '-')) });
  const report = path.join(repository, 'work', 'ui-test-build', 'reports'); fs.mkdirSync(report, { recursive: true });
  fs.writeFileSync(path.join(report, `${name.replace(/[^\w.-]+/g, '-')}.txt`), describe(results));
  const broken = results.filter((result) => result.errors.length || !result.effect.length);
  if (broken.length) throw new Error(`${name}: ${broken.length} of ${results.length} presses failed\n${describe(broken)}`);
  if (results.length < 5) throw new Error(`${name}: only ${results.length} presses were found; the screen did not open properly`);
  return results;
}

/** Presses everything on the screen of a log of the sample, as opened from the Analysis Groups pane. */
export async function pressLog(log: string, language: 'en' | 'ja' = 'en'): Promise<void> {
  const harness = await start(language);
  try {
    const screen = await harness.openLog(log);
    await harness.settle(600);
    await pressEverything(harness, screen, `${language === 'ja' ? 'ja ' : ''}${log.split('/').pop()}`);
  } finally { await harness.close(); }
}

/** Every log of the sample workspace that the harness copies (the large logs aside), by its path in sample/. */
export function sampleLogs(): string[] {
  const found: string[] = [];
  const walk = (relative: string) => {
    for (const entry of fs.readdirSync(path.join(repository, 'sample', relative), { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.name === 'large-logs') continue;
      const child = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(child); else if (isOpenableLogFileName(entry.name)) found.push(child);
    }
  };
  walk('');
  return found.sort();
}

/** The logs a screen test presses by name (`pressLog('…')` in a file of tests/ui), so the others can be pressed too. */
export function logsPressedByName(): Set<string> {
  const folder = path.join(repository, 'tests', 'ui');
  const named = new Set<string>();
  for (const name of fs.readdirSync(folder).filter((file) => file.endsWith('.ui.ts'))) {
    for (const match of fs.readFileSync(path.join(folder, name), 'utf8').matchAll(/pressLog\(\s*'([^']+)'/g)) named.add(match[1]);
  }
  return named;
}

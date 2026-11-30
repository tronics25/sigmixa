// Every log of the sample workspace that no other screen test presses by name, found on disk: a log added to sample/
// (a new kind of log, a folder for a new feature) is pressed through without a test of its own.
import test from 'node:test';
import { logsPressedByName, pressLog, sampleLogs } from './check';

const named = logsPressedByName();
for (const log of sampleLogs().filter((log) => !named.has(log))) {
  test(`every press on the screen of ${log} does something, without an error`, () => pressLog(log, 'en'));
}

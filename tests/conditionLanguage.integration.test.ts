import test from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { RawLogDocument } from '../src/extension/editors/rawLogDocument';
import { PluginRegistry } from '../src/core/plugin/pluginHost';
import { emptyProject } from '../src/core/project/schema';
import { conditionProblem } from '../src/webview/shared/conditionInput';
import { rawBoxFilter, rawConditionProblem, rawFrameFilter } from '../src/webview/raw/rawFormParts';

const signal = (id: string, name: string, byteOffset: number, more = {}) => ({ id, name, unit: '', byteOffset, bitOffset: 0, lengthBits: 8, signedness: 'unsigned', byteOrder: 'big', conversion: { type: 'scale-offset', lsb: 1, lsbText: '1', offset: 0 }, ...more });
const frame = (id: string, name: string, canId: number, signals: readonly object[], more = {}) => ({ id, name, canId, extended: false, frameLength: 8, origin: { type: 'manual' }, signals, ...more });
const FRAMES = [
  frame('eec1', 'EEC1', 0x100, [signal('speed1', 'Speed', 0), signal('torque1', 'Torque', 1)], { tags: ['エンジン'], transmitter: 'ECU_A' }),
  frame('eec2', 'EEC2', 0x200, [signal('speed2', 'Speed', 0), signal('torque2', 'Torque', 1)], { tags: ['エンジン', '重要'], transmitter: 'ECU_B' }),
  frame('tcu', 'TCU', 0x300, [signal('gear', 'Gear', 0, { valueLabels: { 1: 'N', 2: 'D' } })], { tags: ['変速機'] }),
  frame('speed', 'Speed', 0x400, [signal('x', 'X', 0)]),
];
type Line = readonly [time: number, channel: number, id: number, bytes: readonly number[], direction?: string] | string;
interface Log { readonly doc: RawLogDocument; raw(text: string): number[]; box(text: string): number[]; table(text: string): number[]; find(text: string): number[]; findCount(text: string): number; tableFind(text: string): Promise<number>; csv(text: string): Promise<number>; search(text: string): Promise<unknown>; problem(text: string, place?: 'table' | 'search'): string | undefined }

/** Rows are told by their time (every line has its own). */
async function withLog(lines: readonly Line[], run: (log: Log) => Promise<void> | void, frames: readonly object[] = FRAMES, more: object = {}): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigmixa-condition-language-')); const file = path.join(root, 'run.asc');
  const written = lines.map((line) => typeof line === 'string' ? line : `${line[0].toFixed(6)} ${line[1]} ${line[2].toString(16)}${line[2] > 0x7ff ? 'x' : ''} ${line[4] ?? 'Rx'} d 8 ${Array.from({ length: 8 }, (_, at) => (line[3][at] ?? 0).toString(16).padStart(2, '0')).join(' ')}`);
  fs.writeFileSync(file, ['base hex timestamps absolute', ...written, ''].join('\n'));
  const project = { ...emptyProject(), frames, ...more } as never; const doc = new RawLogDocument(vscode.Uri.file(file), file, project, 1, new PluginRegistry());
  try {
    await doc.whenReady(); const names = doc.conditionElements(project, 1);
    const ids = frames.flatMap((item) => (item as { signals: { id: string }[] }).signals.map(({ id }) => id));
    const page = (filter: object, find?: object) => doc.query({ offset: 0, limit: 1000, filter }, project, 1, find as never).rows as readonly { time: number; found?: boolean }[];
    const filterOf = (text: string) => rawFrameFilter(rawBoxFilter(text, Number), 'decoded');
    await run({
      doc,
      raw: (text) => page({ condition: text }).map((row) => row.time),
      box: (text) => page(filterOf(text)).map((row) => row.time),
      find: (text) => page({}, filterOf(text)).filter((row) => row.found).map((row) => row.time),
      findCount: (text) => { const found = doc.rawFind({ find: filterOf(text), direction: 'count' }, project, 1); assert.equal(found.complete, true); return found.total; },
      table: (text) => { doc.setTableCondition(text); try { return doc.signalTablePage(ids, 0, 1000).rows.map((row) => row.timestamp); } finally { doc.setTableCondition(''); } },
      tableFind: async (text) => (await doc.signalTableFind(ids, text, undefined, 'count'))!.total,
      csv: async (text) => { const out = path.join(root, 'out.csv'); await doc.prepareSignalCsv(ids, undefined, text)(out); return fs.readFileSync(out, 'utf8').trim().split(/\r?\n/).length - 1; },
      search: async (text) => (await doc.findConditionIntervals({ start: text, margin: 0 }, () => false))?.intervals.map(({ start, end }) => [start, end]),
      problem: (text, place) => {
        const problem = conditionProblem(text, names, place === 'table' ? { frameFields: 'direction' } : place === 'search' ? { frameFields: false } : {});
        // The RAW box checks its text in parts: the same answer, at the same place.
        if (!place && rawBoxFilter(text, Number).condition) { const box = rawConditionProblem(text, names); assert.deepEqual(box && [box.message, box.start, box.end], problem && [problem.message, problem.start, problem.end], `box: ${text}`); }
        return problem?.message;
      },
    });
  } finally { doc.dispose(); fs.rmSync(root, { recursive: true, force: true }); }
}

/** The rows of a condition, the same in the RAW Log, its box and find bar, the Table, its find and its CSV file. */
async function same(log: Log, text: string, expected: readonly number[], rowsOnly = false): Promise<void> {
  assert.equal(log.problem(text), undefined, `${text}: ${log.problem(text)}`);
  assert.deepEqual(log.raw(text), expected, `RAW: ${text}`);
  if (text !== 'frames') { assert.deepEqual(log.box(text), expected, `box: ${text}`); assert.deepEqual(log.find(text), expected, `find: ${text}`); assert.equal(log.findCount(text), expected.length, `find count: ${text}`); }
  if (rowsOnly) return;
  assert.equal(log.problem(text, 'table'), undefined, text);
  assert.deepEqual(log.table(text), expected, `Table: ${text}`);
  assert.equal(await log.tableFind(text), expected.length, `Table find: ${text}`); assert.equal(await log.csv(text), expected.length, `CSV: ${text}`);
}

const LOG_A: readonly Line[] = [[1, 1, 0x300, [1]], [2, 1, 0x100, [60, 10]], [3, 1, 0x200, [40, 80]], [4, 1, 0x300, [2]], [5, 1, 0x100, [70, 90]], [6, 1, 0x400, [0]], [7, 2, 0x200, [80, 20]]];
const EXAMPLES_A: readonly (readonly [string, readonly number[]])[] = [
  ['[Speed]', [2, 3, 5, 6, 7]], ['[Speed(frame)]', [6]], ['[Speed(signal)]', [2, 3, 5, 7]], ['[Speed] > 50', [2, 5, 7]], ['not [Speed] > 50', [3]],
  ['[EEC1].[Speed] > 50', [2, 5]], ['[EEC*].[Speed] > 50', [2, 5, 7]], ['not [EEC1]', [1, 3, 4, 6, 7]], ['time >= 3 and time <= 5', [3, 4, 5]], ['ch == 1 and [Speed] > 50', [2, 5]],
  ['[EEC2(ch:2)]', [7]], ['tag == "エンジン"', [2, 3, 5, 7]], ['tag == "エンジン" and [Speed] > 50', [2, 5, 7]], ['[*(tag:エンジン)].[Speed] > 50', [2, 5, 7]],
  ['tag == "エンジン" and tag == "重要"', [3, 7]], ['[*(tag:エンジン, tag:重要)]', [3, 7]], ['(tag == "重要" or tag == "変速機") and [Speed] > 50', [7]],
  ['tag != "エンジン"', [1, 4, 6]], ['tag != "重要" and [Speed] > 50', [2, 5]], ['tag != "*"', [6]], ['tag == "エン*"', [2, 3, 5, 7]],
  ['[Speed] > 50 and [Torque] > 50', [5]], ['[Speed] > 50 or [Gear] == 2', [2, 4, 5, 7]], ['[EEC1].[Speed] > 50 and [Gear] == 2', [4, 5]], ['[Gear] == 2 and [EEC1].[Speed] > 50', [4, 5]], ['[EEC2(ch:2)].[Speed] > 50 and [Gear] == 2', [7]], ['ch == 1 and [EEC2].[Speed] < 50 and [Gear] == 2', [4]],
  ['[EEC1] and [Gear] == 2', [5]], ['[EEC1] and not [Gear] == 2', [2]], ['not [EEC1] and [Gear] == 2', [4]], ['not ([EEC1] and [Gear] == 2)', [1, 3, 4, 6, 7]], ['frames and [Gear] == 2', [4, 5, 6, 7]],
  ['frames and [Gear] == 2 for 2s', [6, 7]], ['[EEC1].[Speed] > 50 and [Gear] == 2 for 1s', [5]], ['frames and [EEC1].[Speed] > 50 and [Gear] == 2', [4, 5, 6, 7]], ['[EEC1] and [Speed] > 50', [2, 5]], ['frames and [Gear] == "D*" or [Gear] == "D"', [4]],
  ['ch == 1 and [Gear] == 2', [4]], ['ch == 2 and [Gear] == 2', []], ['ch == 1 and frames and [Gear] == 2', [4, 5, 6]], ['tag == "エンジン" and [Gear] == 2', []], ['[*(tag:エンジン)] and [Gear] == 2', [5, 7]], ['[EEC2(ch:2)] and [Gear] == 2', [7]],
  ['dlc == 8 and [Gear] == 2', [4]], ['time >= 5 and [Gear] == 2', []], ['time >= 5 and [Gear] == 2 and [Speed]', [5, 6, 7]], ['[EEC1] and time >= 3 and time <= 5', [5]], ['[EEC1].[Speed] > [EEC2(ch:1)].[Speed]', [3, 5]],
  ['[EEC2(ch:2)].[Speed] > [EEC2(ch:1)].[Speed]', [7]], ['[EEC1].[Speed] changes and [Gear] == 2', [5]], ['[Gear] changes and [EEC1].[Speed] > 50', [4]], ['[EEC1].[Speed] > 50 and not [Gear] == 2', [2]],
];

test('the agreed examples of the condition language: the same rows in the RAW Log, the Table, both finds and the CSV file', async () => {
  await withLog(LOG_A, async (log) => { for (const [text, expected] of EXAMPLES_A) await same(log, text, expected); });
});

const LOG_B: readonly Line[] = [[1, 1, 0x100, [60]], [2, 1, 0x300, [2]], [3, 1, 0x100, [70]], [4, 1, 0x300, [2]], [5, 1, 0x100, [40]], [6, 1, 0x300, [2]]];
test('two frames in turn: `and` joins what holds at the same time, whichever frame brings it', async () => {
  await withLog(LOG_B, async (log) => {
    for (const [text, expected] of [
      ['dlc == 8 and [Speed] > 50', [1, 3]], ['not ch == 2 and [Speed] > 50', [1, 3]], ['dir == Rx and [Speed] > 50 for 500ms', [3]], ['[Speed] > 50 or [Gear] == 3', [1, 3]],
      ['dlc == 8 and not [Gear] == 3', [2, 4, 6]], ['[Speed] > 50', [1, 3]], ['[Speed] > 50 and [Gear] == 2', [2, 3, 4]], ['[Gear] == 2 and [Speed] > 50', [2, 3, 4]], ['[Speed] and [Speed] > 50 and [Gear] == 2', [3]], ['[EEC1] and [Gear] == 2', [3, 5]], ['frames and [Gear] == 2', [2, 3, 4, 5, 6]],
      ['id == 0x100 and [Gear] == 2', []], ['time >= 3 and [Speed] > 50 and [Gear] == 2', [3, 4]], ['[Speed] > [Gear]', [2, 3, 4, 5, 6]], ['frames and [Speed] > 50 and [Gear] == 2', [2, 3, 4]],
      ['[Speed] > 50 and [Gear] == 2 for 1s', [3, 4]], ['[Speed] > 50 and ([Gear] == 2 for 1s)', [3, 4]], ['not ([Speed] > 50 and [Gear] == 2)', [5]],
    ] as const) await same(log, text, expected);
    assert.deepEqual(await log.search('[Speed] > 50 and [Gear] == 2'), [[2, 5]], 'Visualize: both hold at the same time');
  });
});

test('names: options, wildcards, CAN IDs, nodes and literal brackets', async () => {
  const frames = [
    ...FRAMES, frame('left', 'エンジン(左)', 0x500, [signal('l', 'Oil', 0)], { tags: ['X(左)'] }), frame('literal', 'Status(extended)', 0x501, [signal('s', 'A]B', 0)]), frame('ext', 'Status', 0x18f00400, [signal('e', 'Oil', 0)], { extended: true }),
    frame('star', 'EEC*', 0x502, [signal('st', 'tag', 0)]),
  ];
  const lines: Line[] = [...LOG_A, [8, 1, 0x500, [1]], [9, 1, 0x501, [2]], '10.000000 1 18F00400x Rx d 8 03 00 00 00 00 00 00 00', [11, 1, 0x502, [9]], [12, 1, 0x600, [1]], [13, 2, 0x100, [10, 1], 'Tx']];
  await withLog(lines, async (log) => {
    for (const [text, expected] of [
      ['[エンジン(左)]', [8]], ['[エンジン*].[Oil] > 0', [8]], ['[*(tag:X(左))]', [8]], ['[Status(extended)()]', [9]], ['[Status(extended)]', [10]], ['[Status*(standard)]', [9]], ['[Status*(extended)]', [10]],
      ['[A]]B] == 2', [9]], ['[18F00400].[Oil] == 3', [10]], ['[100]', [2, 5, 13]], ['[0x100]', [2, 5, 13]], ['[*(id:100)]', [2, 5, 13]], ['[*(id:18F00400)]', [10]], ['[*(id:100x)].[Speed] > 1', undefined],
      ['[*(pgn:F004)]', [10]], ['[*(sa:00, extended)]', [10]], ['[EEC1(dir:tx)]', [13]], ['[EEC1(CH:2, dir:TX)]', [13]], ['[EEC*]', [11]], ['[eec*].[Speed] > 50', [2, 5, 7]], ['[tag] == 9', [11]],
      ['node == "ECU_A"', [2, 5, 13]], ['node == "ecu_*"', [2, 3, 5, 7, 13]], ['[*(node:ECU_B)]', [3, 7]], ['tag != "*" and id == 0x600', [12]], ['[*] and not tag == "*"', [6, 9, 10, 11]], ['id == 256', [2, 5, 13]],
      ['[Gear] == "D"', [4]], ['[Gear] == "D*"', []], ['frames and id == 0x600', [12]], ['FRAMES AND [Gear] == 2 AND time > 10', [11, 12, 13]],
    ] as const) if (expected) await same(log, text, expected, text.includes('0x600') || text.startsWith('FRAMES')); else assert.match(log.problem(text) ?? '', /fits the options/);
  }, frames);
});

test('errors say what to write instead', async () => {
  await withLog(LOG_A, (log) => {
    for (const [text, message] of [
      ['[EEC1(ch:1, ch:2)]', /ch once.*\[EEC1\(ch:1\)\] or \[EEC1\(ch:2\)\]/], ['[EEC1].[Speed(ch:1)] > 1', /\[EEC1\(ch:1\)\]\.\[Speed\]/], ['[EEC1(extend)]', /\(extend\): not an option of \[EEC1\].*standard, extended/],
      ['[エンジン]', /tag == "エンジン"/], ['tag > 5', /== or != only.*\[tag\] > 5/], ['[EEC1(frame)] > 5', /is a Frame, which has no value/], ['[Speed] > "a"', /no order/], ['[EEC1] for 3s', /"for" needs a value condition/],
      ['ch == 1 for 3s', /"for" needs a value condition/], ['[Speed] > 1 or ch == 1 for 3s', /every side/], ['[EEC1] while [Gear] == 2', /"and" instead of "while"/], ['[Speed] > 50 while [Gear] == 2', /"and" instead of "while"/], ['([Speed] > 50 while [Gear] == 2)', /"and" instead of "while"/], ['[(tag:X)]', /\[\*\(tag:X\)\] or tag == "X"/], ['[EEC1(id:0x)]', /id:100/],
      ['frames > 5', /\[frames\]/], ['tag == 5', /quotes/], ['[Nothing] > 5', /not in this log/],
    ] as const) assert.match(log.problem(text) ?? 'no problem', message, text);
    for (const text of ['[EEC1]', 'frames', '[EEC1] and [Gear] == 2', 'frames and [Gear] == 2']) assert.match(log.problem(text, 'search') ?? '', /not needed here/, text);
    assert.match(log.problem('ch == 1', 'search') ?? '', /condition on a value/); assert.equal(log.problem('while > 5'), '[while]: not in this log', 'a plain name'); assert.equal(log.problem('tag == "エンジン" and [Speed] > 50', 'search'), undefined);
    assert.match(log.problem('"abc" or [Speed] > 1', 'table') ?? '', /RAW Log rows only/); assert.equal(log.problem('"abc" or [Speed] > 1'), undefined);
  });
});

test('`changes` and `for` follow the rows of one frame, channel and direction; a row without the Signal does not end them', async () => {
  const mux = frame('mux', 'Mux', 0x100, [signal('m', 'Page', 0, { multiplexing: { type: 'multiplexer' } }), signal('a', 'A', 1, { multiplexing: { type: 'conditional', ranges: [{ from: 0, to: 0 }] } }), signal('b', 'B', 1, { multiplexing: { type: 'conditional', ranges: [{ from: 1, to: 1 }] } })], { multiplexing: true });
  await withLog([[0, 1, 0x100, [0, 5]], [1, 1, 0x100, [1, 0]], [2, 1, 0x100, [0, 5]], [2.5, 2, 0x100, [0, 0]], [3, 1, 0x100, [1, 0]], [4, 1, 0x100, [0, 6]], [4.5, 2, 0x100, [0, 0]], [5, 1, 0x100, [0, 0]], [6, 1, 0x100, [0, 7]], [7, 1, 0x100, [0, 7], 'Tx']], async (log) => {
    await same(log, '[A] > 0', [0, 2, 4, 6, 7]); await same(log, 'not [A] > 0', [2.5, 4.5, 5]);
    await same(log, '[A] > 0 for 2s', [2, 4]); await same(log, '[A] changes', [4, 5, 6]); await same(log, 'not [A] changes', [0, 2, 2.5, 4.5, 7]);
    await same(log, '([A] > 0 and time >= 1) for 2s', [4]);
    // Each channel and direction goes by its own last value.
    await same(log, '[Mux] and [A] > 0', [0, 1, 2, 3, 4, 6, 7]); await same(log, '[Mux] and ch == 1 and [A] > 0', [0, 1, 2, 3, 4, 6, 7]); await same(log, '[Mux] and [A] > 0 for 2s', [2, 3, 4]);
    await same(log, '[A] > 0 and [B] == 0', [1, 2, 3, 4, 6]); await same(log, '[Mux] and [A] changes', [4, 5, 6]); await same(log, '[Mux] and ch == 2 and [A] == 0 for 2s', [4.5]);
    assert.deepEqual(await log.search('ch == 2 and [A] == 0'), [[2.5, 7]]); assert.deepEqual(await log.search('dir == Tx and [A] == 7'), [[7, 7]]);
  }, [mux]);
});

test('names that stand for several Signals: one at a time for the whole expression, and frames are never mixed', async () => {
  const wheels = frame('w', 'Wheels', 0x100, [signal('w1', 'WheelL', 0), signal('w2', 'WheelR', 1)]);
  await withLog([[1, 1, 0x100, [10, 90]], [2, 1, 0x100, [50, 1]], [3, 1, 0x100, [1, 1]]], async (log) => {
    await same(log, '[Wheel*] > 5', [1, 2]); await same(log, '[Wheel*] > 5 and [Wheel*] < 20', [1]); await same(log, '[Wheel*] > 40 and [Wheel*] < 60', [2]); await same(log, 'not [Wheel*] > 5', [2, 3]); await same(log, 'data[0] == [WheelL]', [1, 2, 3]);
  }, [wheels]);
  await withLog(LOG_A, async (log) => { await same(log, 'frames and [EEC1].[Speed] > 65 and [EEC1].[Torque] > 50', [5, 6, 7]); await same(log, 'frames and [EEC2(ch:2)].[Speed] > 65 and [EEC2(ch:2)].[Torque] < 50', [7]); });
});

test('bus events: no frames, with a time, channel and text of their own', async () => {
  const lines: Line[] = [...LOG_A.slice(0, 5), '5.500000 1 ErrorFrame', ...LOG_A.slice(5)];
  await withLog(lines, async (log) => {
    for (const [text, expected] of [
      ['(frames or bus events) and [Gear] == "D"', [4, 5, 5.5, 6, 7]], ['ch == 1 and [Gear] == 2', [4]], ['[EEC1] and [Gear] == 2', [5]], ['frames and [Gear] == 2', [4, 5, 6, 7]], ['bus events and [Gear] == 1', []],
      ['bus events and [EEC1].[Speed] > 50', [5.5]], ['ch == 1 and bus events and [Gear] == 2', [5.5]], ['ch == 2 and bus events and [Gear] == 2', []], ['bus events and [Gear] == 2 for 1s', [5.5]], ['bus events and [Gear] == 2 for 2s', []], ['bus events and [EEC1].[Speed] changes', []],
      ['ch == 1 or [Speed] > 75', [1, 2, 3, 4, 5, 5.5, 6, 7]], ['not [EEC1]', [1, 3, 4, 6, 7]], ['not id == 0x100', [1, 3, 4, 6, 7]], ['"error" or [Speed] > 75', [5.5, 7]], ['not frames', [5.5]], ['bus events or [Gear] == 1', [1, 5.5]],
    ] as const) await same(log, text, expected, true);
    assert.deepEqual(log.box('bus events'), [5.5]); assert.deepEqual(log.box('frames'), [], '`frames` alone in the box is a keyword');
    assert.equal(log.doc.signalTablePage(['gear'], 0, 10).total, 2);
  });
});

test('the RAW box leaves CH, direction and `bus events` in a condition: they also choose its values and rows', async () => {
  await withLog(LOG_A, (log) => {
    assert.deepEqual(rawBoxFilter('ch == 1 and [EEC1] and [Gear] == 2 and time >= 5', Number), { condition: 'ch == 1 and [EEC1] and [Gear] == 2', channel: 1, timeStart: 5 });
    assert.deepEqual(rawBoxFilter('bus events and [Gear] == 2', Number), { condition: 'bus events and [Gear] == 2', decoded: 'bus' }); assert.deepEqual(rawBoxFilter('ch == 1 and dir == Rx', Number), { condition: '', channel: 1, direction: 'Rx' });
    for (const text of ['ch == 1 and [EEC1] and [Gear] == 2 and time >= 5', 'ch == 2 and frames and [Gear] == 2', 'dir == Tx and frames and [Gear] == 2', 'time >= 2 and frames and [Gear] == 2 for 1s']) assert.deepEqual(log.box(text), log.raw(text), text);
    assert.deepEqual(log.box('ch == 2 and frames and [Gear] == 2'), [], 'no Gear on CH 2'); assert.deepEqual(log.box('[EEC2(ch:2)] and [Gear] == 2'), [7]);
  });
});

test('measured values without frames: every Table row is one of `frames`, and conditions read the values of the row', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigmixa-condition-measured-')); const file = path.join(root, 'run.csv');
  fs.writeFileSync(file, ['Time,Speed,Gear', '1,60,1', '2,70,', '3,40,2', '4,80,', '5,90,3', ''].join('\n'));
  const doc = new RawLogDocument(vscode.Uri.file(file), file, emptyProject(), 1, new PluginRegistry());
  try {
    await doc.whenReady(); const ids = doc.conditionNames().map(({ id }) => id);
    const rows = (text: string) => { doc.setTableCondition(text); return doc.signalTablePage(ids, 0, 100).rows.map((row) => row.timestamp); };
    for (const [text, expected] of [['frames', [1, 2, 3, 4, 5]], ['[Speed] > 50', [1, 2, 4, 5]], ['not [Gear] == 2', [1, 5]], ['[Speed] > 50 and [Gear] == 2', [4]], ['[Speed] > 50 for 1s', [2, 5]], ['frames and [Gear] >= 2 for 1s', [4, 5]], ['[Gear] changes', [3, 5]], ['id == 1 or [Speed] == 40', [3]]] as const) assert.deepEqual(rows(text), expected, text);
  } finally { doc.dispose(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('keywords and state words beside a condition in the RAW box', async () => {
  await withLog([...LOG_A.slice(0, 5), '5.500000 1 ErrorFrame', ...LOG_A.slice(5)], (log) => {
    for (const [text, expected] of [
      ['"EEC1" and frames and [Gear] == 2', [5]], ['"EEC1" and [Gear] == 2', []], ['ch == 1 and "EEC1" and [Speed] and [Gear] == 2', [5]], ['/EEC[12]/ and [Speed] and [Gear] == 2', [5, 7]], ['decoded and [Speed] and [Gear] == 2 and time >= 6', [6, 7]],
      ['decoded and frames and [Gear] == 2', [4, 5, 6, 7]], ['bus events and ch == 1 and [Gear] == 2', [5.5]], ['(bus events and [Gear] == 2)', [5.5]], ['"no such text" or [EEC1] and [Gear] == 2', [5]],
    ] as const) assert.deepEqual(log.box(text), expected, text);
    assert.deepEqual(rawBoxFilter('door while open', Number), { condition: '', keyword: 'door while open', regex: false });
  });
});

test('the rows of a Table condition are found in steps; another condition or an edited definition replaces the search', async () => {
  const lines: Line[] = Array.from({ length: 30_000 }, (_, index) => [index / 1000, 1, [0x100, 0x200, 0x300][index % 3], [index % 7, 1]]);
  await withLog(lines, async ({ doc }) => {
    const ids = ['speed1', 'speed2', 'gear']; const total = () => doc.signalTablePage(ids, 0, 10).total;
    doc.setTableCondition('[Speed] and [Gear] == 2'); const first = doc.tableRowsReady(ids); assert.ok(first instanceof Promise);
    doc.setTableCondition('tag == "エンジン"'); const second = doc.tableRowsReady(ids); assert.notEqual(second, true);
    assert.equal(await first, false, 'the condition was replaced'); assert.equal(await second, true); assert.equal(doc.tableRowsReady(ids), true); assert.equal(total(), 20_000);
    // The tag is moved from EEC2 to TCU while the rows are looked for.
    doc.setTableCondition('tag == "重要"'); const third = doc.tableRowsReady(ids); assert.notEqual(third, true);
    const edited = FRAMES.map((item) => ({ ...item, tags: (item as { id: string }).id === 'tcu' ? ['重要'] : [] }));
    doc.query({ offset: 0, limit: 1 }, { ...emptyProject(), frames: edited } as never, 2);
    assert.equal(await third, true); const rows = doc.signalTablePage(ids, 0, 10).rows; assert.deepEqual([...rows[0].values.keys()], ['gear'], 'rows of the Frame that has the tag now'); assert.equal(total(), 10_000);
    assert.equal(doc.query({ offset: 0, limit: 10, filter: { condition: 'tag == "重要"' } }, { ...emptyProject(), frames: edited } as never, 2).rows[0].canId, '300');
  });
});

test('a CAN ID that is another Frame on each channel: a condition reads each channel by its own Frame', async () => {
  const frames = [
    frame('speed', 'VehicleSpeed', 0x100, [signal('speed', 'Speed', 0), signal('speed-count', 'Counter', 1)], { networkId: 'a', tags: ['drive'] }),
    frame('door', 'DoorState', 0x100, [signal('door', 'Door', 0), signal('door-count', 'Counter', 1)], { networkId: 'b', tags: ['body'] }),
  ];
  const networks = [{ id: 'a', name: 'A', channels: [1] }, { id: 'b', name: 'B', channels: [2] }];
  // CH 3 is of no network: its 100 is no Frame at all.
  await withLog([[0, 1, 0x100, [60, 1]], [1, 2, 0x100, [1, 2]], [2, 1, 0x100, [10, 2]], [3, 2, 0x100, [0, 1]], [4, 3, 0x100, [60, 1]]], async (log) => {
    await same(log, '[Speed] > 50', [0]); await same(log, '[Door] == 1', [1]); await same(log, '[Counter] == 1', [0, 3]);
    await same(log, '[VehicleSpeed].[Counter] == 2', [2]); await same(log, '[Speed] > 50 and [VehicleSpeed].[Counter] == 1', [0]); assert.match(log.problem('[Speed] > 50 and [Counter] == 1')!, /^\[Counter\] comes from 2 sources.* Write one: \[VehicleSpeed\]\.\[Counter\], \[DoorState\]\.\[Counter\]$/); await same(log, '[Speed] > 50 and [Door] == 1', [1]);
    await same(log, '[DoorState]', [1, 3], true); await same(log, '[VehicleSpeed]', [0, 2], true); await same(log, 'tag == "body"', [1, 3], true); await same(log, 'tag != "body"', [0, 2, 4], true);
    await same(log, '[Speed] < 50 and [Door] == 1', [2]); await same(log, '[DoorState].[Counter] == 2 and [Speed] > 50', [1]);
    assert.deepEqual(await log.search('[Speed] > 50'), [[0, 2]]); assert.deepEqual(await log.search('[Door] == 1'), [[1, 3]]);
  }, frames, { networks });
});

test('J1939 conditions: 1801 is PGN 1800 to 01, and a node is the one that sent the frame', async () => {
  const pgn = (id: string, name: string, canId: number, more = {}) => frame(id, name, canId, [signal(`${id}-level`, 'Level', 0)], { extended: true, j1939: true, ...more });
  const frames = [pgn('any', 'Any', 0x181800fe), pgn('one', 'ToOne', 0x181801fe), pgn('eec1', 'EEC1', 0x0cf004fe, { transmitter: 'Engine', extraTransmitters: ['Trans'] })];
  const nodes = [['Engine', 0], ['Trans', 3]].map(([name, address]) => ({ name, attributes: { NmStationAddress: address } }));
  await withLog([[0, 1, 0x18180103, [5]], [1, 1, 0x18180203, [5]], [2, 1, 0x1818ff00, [1]], [3, 1, 0x0cf00400, [5]], [4, 1, 0x0cf00403, [5]]], async (log) => {
    await same(log, '[1800]', [0, 1, 2], true); await same(log, '[1801]', [0], true); await same(log, '[ToOne]', [0], true); await same(log, '[Any]', [1, 2], true);
    await same(log, '[Level] > 2', [0, 1, 3, 4], true); await same(log, '[Any].[Level] > 2', [1], true); await same(log, '[ToOne].[Level] > 2', [0], true);
    await same(log, 'node == "Engine"', [2, 3], true); await same(log, 'node == "Trans"', [0, 1, 4], true);
  }, frames, { database: { nodes } });
});

test('a name of several sources beside another frame: it is asked which one is meant, in words that can be used as they are', async () => {
  const pgn = (id: string, name: string, canId: number, signals: readonly object[], more = {}) => frame(id, name, canId, signals, { extended: true, j1939: true, ...more });
  const frames = [pgn('eec1', 'EEC1', 0x0cf004fe, [signal('speed', 'Speed', 0), signal('torque', 'Torque', 1)], { transmitter: 'Engine1', extraTransmitters: ['Engine2'] }), frame('tcu', 'TCU', 0x300, [signal('gear', 'Gear', 0)])];
  const more = { database: { nodes: [['Engine1', 0], ['Engine2', 0x21]].map(([name, address]) => ({ name, attributes: { NmStationAddress: address } })) } };
  const A = 0x0cf00400; const B = 0x0cf00421; const both: Line[] = [[1, 1, 0x300, [2]], [2, 1, A, [60, 90]], [3, 1, B, [40, 10]], [4, 1, 0x300, [2]], [5, 1, A, [60, 90]], [6, 1, 0x300, [2]], [7, 1, B, [40, 10]], [8, 1, 0x300, [2]]];
  await withLog(both, async (log) => {
    // By itself, or with Signals of the same frame: every source, each by its own values.
    await same(log, '[Speed] > 50', [2, 5], true); await same(log, '[EEC1].[Speed] < 50', [3, 7], true); await same(log, '[EEC1]', [2, 3, 5, 7], true); await same(log, '[EEC1].[Speed] > 50 and [EEC1].[Torque] < 50', [], true); await same(log, '[Speed] > 50 and [Torque] > 50', [2, 5], true);
    await same(log, '[Speed] > 50 or [Gear] == 9', [2, 5], true); await same(log, '[EEC1] and [Gear] == 2', [2, 3, 5, 7], true); await same(log, '[EEC1] and [Speed] > 50', [2, 5], true); await same(log, '[Speed] > 50 for 3s', [5], true);
    assert.deepEqual(await log.search('[Speed] > 50'), [[2, 8]]); assert.deepEqual(await log.search('[Speed] < 50'), [[3, 8]]);
    const asked = (other: string) => `[EEC1].[Speed] comes from 2 sources, so with ${other} it is not clear which one is meant. Write one: [EEC1(sa:00)].[Speed], [EEC1(sa:21)].[Speed]`;
    for (const place of [undefined, 'table', 'search'] as const) for (const text of ['[EEC1].[Speed] > 50 and [Gear] == 2', '[Gear] == 2 and [EEC1].[Speed] > 50', 'not ([EEC1].[Speed] > 50 or [Gear] == 2)', '[EEC1].[Speed] > 50 and [Gear] == 2 for 2s', '([EEC1].[Speed] > 50 or [Gear] == 2) for 2s', '[EEC1].[Speed] > [Gear]', '[EEC1].[Speed] changes and [Gear] == 2']) assert.equal(log.problem(text, place), asked('[Gear]'), `${place}: ${text}`);
    assert.equal(log.problem('frames and [EEC1].[Speed] > 50'), asked('frames')); assert.equal(log.problem('bus events and [EEC1].[Speed] > 50'), asked('bus events')); assert.equal(log.problem('[Gear] and [EEC1].[Speed] > 50'), asked('[Gear]')); assert.equal(log.problem('[EEC1(sa:00)].[Speed] > [EEC1].[Speed]'), asked('[EEC1(sa:00)].[Speed]'));
    assert.deepEqual([log.raw('[EEC1].[Speed] > 50 and [Gear] == 2'), log.table('[EEC1].[Speed] > 50 and [Gear] == 2'), await log.search('[EEC1].[Speed] > 50 and [Gear] == 2')], [[], [], undefined]);
    assert.deepEqual(await log.doc.findConditionIntervals({ start: '[EEC1].[Speed] > 50', end: '[Gear] == 2', margin: 0 }, () => false), undefined, 'an end of another frame');
    // The name is marked in the box, wherever it is and however it is spaced.
    const marked = (text: string) => { const { start, end } = rawConditionProblem(text, log.doc.conditionElements())!; return text.slice(start, end); };
    for (const text of ['time >= 2 and [Gear] == 2   and   [EEC1].[Speed] > 50', 'ch == 1 and ([Gear] == 2 and [EEC1].[Speed] > 50) and decoded', 'bus events  and [EEC1].[Speed] > 50']) assert.equal(marked(text), '[EEC1].[Speed]', text);
    // Written so, by its source address, its node, its CAN ID, or a filter of everything.
    for (const name of ['[EEC1(sa:00)].[Speed]', '[EEC1(node:Engine1)].[Speed]', '[CF00400].[Speed]', '[*(sa:00)].[Speed]']) { await same(log, `${name} > 50 and [Gear] == 2`, [2, 4, 5, 6, 8], true); assert.deepEqual(await log.search(`${name} > 50 and [Gear] == 2`), [[2, 8]]); }
    await same(log, '[EEC1(sa:21)].[Speed] > 50 and [Gear] == 2', [], true); await same(log, '[EEC1(sa:21)].[Speed] < 50 and [Gear] == 2', [3, 4, 6, 7, 8], true); await same(log, '[EEC1(sa:00)].[Speed] > [EEC1(sa:21)].[Speed]', [3, 5, 7], true);
  }, frames, more);
  await withLog(both.filter((line) => line[2] !== B), async (log) => { await same(log, '[Speed] > 50 and [Gear] == 2', [2, 4, 5, 6, 8], true); }, frames, more); // one source in this log: nothing to write
  // The same source address on two channels, and sent as well as received.
  await withLog([[1, 1, 0x300, [2]], [2, 1, A, [60]], [3, 2, A, [40]], [4, 1, 0x300, [2]], [5, 1, A, [60]], [6, 2, A, [40]], [7, 2, A, [70], 'Tx']], async (log) => {
    assert.match(log.problem('[Speed] > 50 and [Gear] == 2')!, /comes from 3 sources.* Write one: \[EEC1\(ch:1\)\]\.\[Speed\], \[EEC1\(ch:2, dir:rx\)\]\.\[Speed\], \[EEC1\(dir:tx\)\]\.\[Speed\]$/);
    await same(log, '[EEC1(ch:1)].[Speed] > 50 and [Gear] == 2', [2, 4, 5], true); await same(log, 'ch == 1 and [Speed] > 50 and [Gear] == 2', [2, 4, 5], true); await same(log, 'ch == 1 and ([Speed] > 50 and [Gear] == 2)', [2, 4, 5], true); await same(log, '[Speed] > 50', [2, 5, 7], true); await same(log, '[Speed] > 50 for 3s', [5], true);
    // Visualize reads each channel and direction apart too: CH 2 does not end what CH 1 holds.
    assert.deepEqual((await log.doc.findConditionIntervals({ start: '[Speed] > 50', margin: 0 }, () => false))!.intervals, [{ start: 2, end: 7, frame: 'CH1 Rx' }, { start: 7, end: 7, frame: 'CH2 Tx' }]);
    assert.deepEqual(await log.search('[Speed] > 50 for 3s'), [[2, 7]]); assert.deepEqual(await log.search('[EEC1(ch:1)].[Speed] > 50 for 3s'), [[2, 7]]); assert.deepEqual(await log.search('[Speed] > 50 and [Torque] == 0'), [[2, 7], [7, 7]]);
  }, frames, more);
});

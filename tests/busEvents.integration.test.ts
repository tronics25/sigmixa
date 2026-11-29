import test from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { RawLogDocument } from '../src/extension/editors/rawLogDocument';
import { PluginRegistry } from '../src/core/plugin/pluginHost';
import { emptyProject } from '../src/core/project/schema';
import { busEventMatches, mergedSlice } from '../src/core/frame/busEventRows';
import { BusEventList, stateFromCounters } from '../src/core/frame/busEvent';
import { parallelLoadSettings } from '../src/parsers/parallel/parallelLoad';

const sample = (name: string) => path.resolve('sample/bus-errors', name);

test('mergedSlice puts each event after the frames up to its time', () => {
  // Five frames; events after frame 0 (rank 1), after frame 3 (rank 4) and after the last (rank 5).
  const ranks = [1, 4, 5];
  const whole = mergedSlice(ranks, 5, 0, 100).items.map((item) => 'event' in item ? `e${item.event}` : 'f');
  assert.deepEqual(whole, ['f', 'e0', 'f', 'f', 'f', 'e1', 'f', 'e2']);
  // A page from the middle starts at the right frame.
  const page = mergedSlice(ranks, 5, 3, 3);
  assert.equal(page.frameOffset, 2);
  assert.deepEqual(page.items.map((item) => 'event' in item ? `e${item.event}` : `f`), ['f', 'f', 'e1']);
  // Events before every frame come first.
  assert.deepEqual(mergedSlice([0, 0], 2, 0, 10).items.map((item) => 'event' in item ? 'e' : 'f'), ['e', 'e', 'f', 'f']);
});

test('bus events follow the RAW filter: channel, time, direction, CAN ID, keyword; decoded filters leave them out', () => {
  const event = { timestamp: 2, channel: 1, kind: 'errorFrame' as const, canId: 0x300, extended: false, direction: 'Rx' as const, errorType: 'Stuff error' };
  assert.ok(busEventMatches(event, undefined));
  assert.ok(busEventMatches(event, { channel: 1, timeStart: 1, timeEnd: 3, direction: 'Rx', canIds: [0x300], search: 'stuff' }));
  assert.ok(!busEventMatches(event, { channel: 2 }));
  assert.ok(!busEventMatches(event, { timeStart: 2.5 }));
  assert.ok(!busEventMatches(event, { direction: 'Tx' }));
  assert.ok(!busEventMatches({ ...event, direction: undefined }, { direction: 'Rx' }));
  assert.ok(!busEventMatches(event, { canIds: [0x301] }));
  assert.ok(!busEventMatches(event, { decoded: true }));
  assert.ok(busEventMatches(event, { search: 'Error\\s+Frame', searchRegex: true }));
  assert.ok(!busEventMatches(event, { search: '(', searchRegex: true }));
});

test('a Signal named Rx or Tx in brackets is a Signal, so a condition on it lists no bus event', () => {
  const event = { timestamp: 2, channel: 1, kind: 'errorFrame' as const, direction: 'Rx' as const };
  const names = [{ id: 'rx', frame: 'Link', name: 'Rx' }, { id: 'tx', frame: 'Link', name: 'Tx' }];
  for (const condition of ['[Rx] != "Tx"', '[Tx] != "Rx"', '[Link].[Rx] != "Tx"']) {
    assert.ok(!busEventMatches(event, { condition }, names), `${condition}: reads a Signal`);
    assert.ok(!busEventMatches(event, { condition }), `${condition}: a Signal even when the log has none of that name`);
  }
  // Bare Rx / Tx are Signals too when the log has Signals of those names (as on frames), except beside `dir` (C191).
  assert.ok(!busEventMatches(event, { condition: 'Rx != "Tx"' }, names));
  assert.ok(busEventMatches(event, { condition: 'dir == Rx' }, names));
  assert.ok(!busEventMatches(event, { condition: 'dir == [Rx]' }, names));
  // Without such Signals they are direction names, beside `dir`.
  assert.ok(busEventMatches(event, { condition: 'dir == Rx' }));
  assert.ok(!busEventMatches(event, { condition: 'dir == Tx' }));
  assert.ok(busEventMatches(event, { condition: 'dir == "Rx" and time >= 2' }, names));
});

test('error states: thresholds, and a channel reports only changes', () => {
  assert.deepEqual([stateFromCounters(0, 0), stateFromCounters(96, 0), stateFromCounters(0, 127), stateFromCounters(0, 128), stateFromCounters(255, 0), stateFromCounters(256, 0)], ['errorActive', 'errorWarning', 'errorWarning', 'errorPassive', 'errorPassive', 'busOff']);
  const list = new BusEventList();
  list.add({ timestamp: 1, channel: 1, kind: 'errorActive' });
  list.add({ timestamp: 2, channel: 1, kind: 'errorPassive', tec: 130, rec: 0 });
  list.add({ timestamp: 3, channel: 1, kind: 'errorPassive', tec: 140, rec: 0 });
  list.add({ timestamp: 2.5, channel: 2, kind: 'errorFrame' });
  assert.deepEqual(list.all().map((event) => [event.timestamp, event.kind]), [[2, 'errorPassive'], [2.5, 'errorFrame']]);
  // Ids stay with their events when an earlier one arrives later.
  const ids = new BusEventList(); ids.add({ timestamp: 2, channel: 1, kind: 'errorFrame' }); ids.add({ timestamp: 3, channel: 1, kind: 'overloadFrame' });
  const overload = ids.idAt(1); ids.add({ timestamp: 1, channel: 1, kind: 'errorFrame' });
  assert.equal(ids.all()[ids.positionOf(overload)!].kind, 'overloadFrame'); assert.equal(ids.positionOf(99), undefined);
  const capped = new BusEventList(2); for (let index = 0; index < 5; index++) capped.add({ timestamp: index, channel: 1, kind: 'errorFrame' });
  assert.equal(capped.length, 2); assert.equal(capped.dropped, 3);
});

async function open(file: string) {
  const project = emptyProject();
  const document = new RawLogDocument(vscode.Uri.file(file), file, project, 1, new PluginRegistry());
  await document.whenReady();
  return { document, project };
}

test('the sample ASC log: bus events are listed, placed among the frames, filtered, and found again; none is a diagnostic', async () => {
  const { document, project } = await open(sample('bus-errors.asc'));
  try {
    assert.equal(document.diagnosticCount, 0);
    const list = document.busEventList();
    assert.equal(list.total, 23);
    assert.deepEqual(list.rows.filter((row) => row.kind !== 'errorFrame').map((row) => [row.time, row.label, row.tec ?? null]), [[4.6402, 'Error Warning', 96], [4.7602, 'Error Passive', 136], [5.1202, 'Bus Off', null], [6.6, 'Error Active', 0]]);
    // The frames just before and after Bus Off on CH 1: nothing is logged while the logger is off the bus.
    const busOff = list.rows.find((row) => row.kind === 'busOff')!;
    assert.ok(busOff.before && busOff.before.deltaMs < 0 && busOff.before.deltaMs > -20);
    assert.ok(busOff.after && Math.abs(busOff.after.deltaMs - (6.603 - 5.1202) * 1000) < 0.01, JSON.stringify(busOff.after));
    // The RAW log: every frame and every event, in time order.
    const total = document.query({ offset: 0, limit: 1 }, project, 1).total;
    assert.equal(total, document.store.size + 23);
    const rows: { time: number; event: boolean; name: string }[] = [];
    for (let offset = 0; offset < total; offset += 500) for (const row of document.query({ offset, limit: 500 }, project, 1).rows) rows.push({ time: row.time, event: Boolean(row.busEvent), name: row.name });
    assert.equal(rows.length, total);
    for (let index = 1; index < rows.length; index++) assert.ok(rows[index].time >= rows[index - 1].time, `row ${index} is out of time order`);
    assert.equal(rows.filter((row) => row.event).length, 23);
    // Bus events only.
    const only = document.query({ offset: 0, limit: 100, filter: { busEvents: true } }, project, 1);
    assert.equal(only.total, 23); assert.equal(only.events, 23); assert.ok(only.rows.every((row) => row.busEvent));
    // A filter on CAN ID leaves out the events that name none, and the keyword finds them by name.
    assert.equal(document.query({ offset: 0, limit: 1, filter: { canIds: [0x300] } }, project, 1).events, 0);
    const found = document.query({ offset: 0, limit: 10, filter: { search: 'bus off' } }, project, 1);
    assert.deepEqual(found.rows.map((row) => row.name), ['Bus Off']);
    // Where the list sends you: the row of the event, under the filter in force.
    for (const filter of [undefined, { channel: 1 }, { busEvents: true }, { search: 'off', timeStart: 4.5 }, { timeStart: 5 }]) {
      const row = document.busEventRow(busOff.index, filter, project, 1)!;
      assert.equal(document.query({ offset: row, limit: 1, filter }, project, 1).rows[0].name, 'Bus Off', JSON.stringify(filter));
    }
    assert.equal(document.busEventRow(busOff.index, { direction: 'Rx' }, project, 1), undefined);
    // An event read later but earlier in time (as while the log is still being read) does not make the list's rows point
    // at other events.
    const rowsBefore = document.busEventList().rows;
    (document as unknown as { busEvents: BusEventList }).busEvents.add({ timestamp: 0.001, channel: 1, kind: 'errorFrame' });
    for (const listed of rowsBefore) {
      const row = document.busEventRow(listed.index, undefined, project, 1)!;
      const shown = document.query({ offset: row, limit: 1 }, project, 1).rows[0];
      assert.deepEqual([shown.time, shown.name], [listed.time, listed.label], `event ${listed.index}`);
    }
    assert.equal(document.busEventList().rows.find((row) => row.kind === 'busOff')!.index, busOff.index);
    // Copying a bus event row leaves DLC and LENGTH empty.
    const busOffRow = document.busEventRow(busOff.index, undefined, project, 1)!;
    const copied = document.selectedRowsText([{ start: busOffRow, end: busOffRow }], undefined, project, 1, 'decoded', false).text.replace(/\r\n$/, '').split('\t');
    assert.deepEqual(copied.slice(3), ['Bus Off', '1', '', '', '']);
  } finally { document.dispose(); }
});

test('the sample ASC log: a condition or the E2E errors filter lists no bus event it cannot apply to', async () => {
  const { document, project } = await open(sample('bus-errors.asc'));
  try {
    const query = (filter: object) => document.query({ offset: 0, limit: 2000, filter }, project, 1);
    // Frame fields, Signals and E2E errors are of frames only: no event is listed with them.
    const none = query({ condition: 'id == 0x7FF' });
    assert.deepEqual([none.total, none.events], [0, 0], 'no frame has 0x7FF, and no event is left over');
    const frames = query({ condition: 'id == 0x300' });
    assert.equal(frames.events, 0); assert.ok(frames.total > 0 && frames.rows.every((row) => !row.busEvent));
    assert.equal(query({ condition: 'data[0] >= 0' }).events, 0);
    const e2e = query({ e2eFailures: true });
    assert.deepEqual([e2e.total, e2e.events], [0, 0], 'no frame failed an E2E check (none is set up), and no event is listed');
    // Time and channel apply to events too.
    const late = query({ condition: 'time >= 5 or ch == 9' });
    assert.ok(late.events > 0 && late.rows.filter((row) => row.busEvent).every((row) => row.time >= 5), 'the events from 5 s');
    assert.equal(query({ condition: 'time >= 5 or ch == 9' }).events, query({ timeStart: 5 }).events);
    assert.equal(query({ condition: 'ch == 9 or time > 1000' }).events, 0);
  } finally { document.dispose(); }
});

test('the sample BLF log: error frames with their CAN ID and error, error states from the driver counters, an overload frame', async () => {
  const { document } = await open(sample('bus-errors.blf'));
  try {
    assert.equal(document.diagnosticCount, 0);
    const rows = document.busEventList().rows;
    const first = rows[0];
    assert.deepEqual([first.label, first.canId, first.detail, first.direction], ['Error Frame', '7E0', 'Stuff error · bit 10', 'Tx']);
    // The counters are a byte each, so Bus Off reads as Error Passive (already shown) and is not repeated.
    assert.deepEqual(rows.filter((row) => row.kind !== 'errorFrame').map((row) => row.label), ['Error Warning', 'Error Passive', 'Error Active', 'Overload Frame']);
  } finally { document.dispose(); }
});

test('a large ASC log read on worker threads lists the same bus events', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigmixa-bus-events-'));
  const saved = { ...parallelLoadSettings };
  try {
    const file = path.join(root, 'big.asc');
    const lines = ['base hex  timestamps absolute'];
    for (let index = 0; index < 40_000; index++) { lines.push(`${(index / 1000).toFixed(6)} 1  123             Rx   d 2 01 02`); if (index % 5000 === 2500) lines.push(`${(index / 1000 + 0.0005).toFixed(6)} 1  ErrorFrame`); }
    fs.writeFileSync(file, lines.join('\n') + '\n');
    Object.assign(parallelLoadSettings, { minBytes: 1, ascRangeBytes: 64 << 10, workerScript: path.join(__dirname, 'logWorker.js') });
    const { document, project } = await open(file);
    try {
      assert.equal(document.busEventList().total, 8);
      const only = document.query({ offset: 0, limit: 100, filter: { busEvents: true } }, project, 1);
      assert.deepEqual(only.rows.map((row) => row.time), [2.5005, 7.5005, 12.5005, 17.5005, 22.5005, 27.5005, 32.5005, 37.5005]);
      const row = document.busEventRow(only.rows[3].busEvent!.index, undefined, project, 1)!;
      const around = document.query({ offset: row - 1, limit: 3 }, project, 1).rows.map((item) => item.time);
      assert.deepEqual(around, [17.5, 17.5005, 17.501]);
    } finally { document.dispose(); }
  } finally { Object.assign(parallelLoadSettings, saved); fs.rmSync(root, { recursive: true, force: true }); }
});

test('the sample BLF log read on worker threads lists the same bus events', async () => {
  const saved = { ...parallelLoadSettings };
  const sequential = await open(sample('bus-errors.blf'));
  const expected = sequential.document.busEventList().rows; sequential.document.dispose();
  Object.assign(parallelLoadSettings, { minBytes: 1, blfRangeBytes: 700, workers: 2, workerScript: path.join(__dirname, 'logWorker.js') });
  try {
    const { document } = await open(sample('bus-errors.blf'));
    try { assert.deepEqual(document.busEventList().rows, expected); assert.equal(document.diagnosticCount, 0); } finally { document.dispose(); }
  } finally { Object.assign(parallelLoadSettings, saved); }
});

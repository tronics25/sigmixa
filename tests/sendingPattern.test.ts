import test from 'node:test';
import assert from 'node:assert/strict';
import { crossesSeriesGap } from '../src/webview/shared/chartSeries';
import { InMemorySignalStore } from '../src/core/signal/signalStore';
import type { SignalDefinition } from '../src/core/signal/signal';
import { dropoutLimit, dropouts, estimateSendMode, joinLimit, sentOnEvents } from '../src/core/timing/sendingPattern';

const signal: SignalDefinition = { id: 'frame-a:value', name: 'Value', source: { type: 'manual-can', frameDefinitionId: 'frame-a' } };
/** Deterministic noise in [-1, 1). */
const noise = (index: number) => ((index * 7919 + 13) % 1000) / 500 - 1;
const list = (times: readonly number[]) => ({ length: times.length, at: (index: number) => times[index] });
const sorted = (times: number[]) => times.sort((a, b) => a - b);
/** Every `cycle` s for `count` cycles, each time moved by up to `jitter` s, leaving out the cycles `skip` names. */
const periodic = (cycle: number, count: number, jitter = 0, skip?: (index: number) => boolean) => Array.from({ length: count }, (_, index) => index).filter((index) => !skip?.(index)).map((index) => index * cycle + jitter * noise(index));
/** Events at irregular times over `span` s (intervals of every length), each sent `repeat` times 10 ms apart. */
const events = (count: number, span: number, repeat = 1) => {
  const intervals = Array.from({ length: count }, (_, index) => 1.04 ** ((index * 37) % 120)); const scale = span / intervals.reduce((sum, value) => sum + value, 0);
  let time = 0; return intervals.flatMap((interval) => { time += interval * scale; return Array.from({ length: repeat }, (_, at) => time + at * 0.01); });
};
const gapsOf = (times: readonly number[], frameBreaks?: ConstructorParameters<typeof InMemorySignalStore>[0]) => {
  const store = new InMemorySignalStore(frameBreaks); store.registerDefinitions([signal]);
  store.appendSeries(signal, times.map((timestamp, index) => ({ timestamp, value: index % 7, quality: 'valid' as const })));
  return store.seriesSlice([signal.id], undefined, 50_000_000)[0].gaps;
};

test('the send mode is estimated from the receive times: periodic, periodic + events, or on events', () => {
  const plain = estimateSendMode(list(periodic(0.1, 600, 0.02)));
  assert.equal(plain?.mode, 'periodic', 'jitter of ±20 ms on 100 ms'); assert.ok(Math.abs(plain!.cycle! - 0.1) < 0.01);
  const mixed = estimateSendMode(list(sorted([...periodic(0.1, 600, 0.005), ...events(60, 60)])));
  assert.equal(mixed?.mode, 'mixed', 'events between the cycle frames'); assert.ok(Math.abs(mixed!.cycle! - 0.1) < 0.01);
  assert.equal(estimateSendMode(list(events(300, 600)))?.mode, 'event');
  assert.equal(estimateSendMode(list(events(100, 600, 3)))?.mode, 'event', 'an event sent three times in quick succession');
  assert.equal(estimateSendMode(list(periodic(0.01, 20_000, 0.001)))?.mode, 'periodic', 'many frames: only runs of them are read');
  assert.equal(estimateSendMode(list([0, 0.1, 0.2])), undefined, 'too few frames to tell');
  assert.equal(dropoutLimit('event', 0.1), Infinity); assert.ok(Math.abs(dropoutLimit('periodic', 0.1) - 0.16) < 1e-12);
  assert.deepEqual([...dropouts(list([0, 0.1, 0.2, 0.5, 0.6]), 0.16).starts], [0.2]);
});

test('reception breaks off where a cycle is missing, never between events, and not at events between cycle frames', () => {
  assert.equal(gapsOf(periodic(0.01, 2000, 0, (index) => index === 1000)).length, 1, 'one lost frame of a periodic Signal');
  assert.deepEqual(gapsOf(events(300, 600)), [], 'a Signal sent on events has no dropouts, however long it waits');
  const withEvents = sorted([...periodic(0.1, 600, 0.005, (index) => index >= 300 && index < 310), ...events(60, 60)].filter((time) => time < 30 || time > 31));
  const gaps = gapsOf(withEvents);
  assert.equal(gaps.length, 1, 'periodic + events: only the second without its cycle frames'); assert.ok(gaps[0].startTimestamp < 30 && gaps[0].endTimestamp > 31);
  // The rate changes during the log (10 ms, then 100 ms): neither part is cut.
  assert.deepEqual(gapsOf([...periodic(0.01, 1000), ...periodic(0.1, 1000).map((time) => time + 10)]), []);
});

test('a Signal of a frame breaks where its frame was not received: a multiplexed Signal, in every 8th frame, too', () => {
  // The frame every 10 ms, not received from 5 s to 6 s; the Signal is in every 8th frame (multiplexer value 0).
  const frame = periodic(0.01, 1000).filter((time) => time < 5 || time > 6);
  const multiplexed = frame.filter((_, index) => index % 8 === 0);
  const frameBreaks = () => ({ limit: Infinity, ...dropouts(list(frame), 0.016) });
  const gaps = gapsOf(multiplexed, { frameBreaks });
  assert.equal(gaps.length, 1); assert.ok(gaps[0].startTimestamp < 5 && gaps[0].endTimestamp > 6);
  assert.equal(gapsOf(multiplexed.filter((time) => time < 5 || time > 6), { frameBreaks: () => ({ limit: Infinity }) }).length, 0, 'a frame sent on events gives no breaks');
});

test('a cycle with an event right after each cycle frame is still found, and its dropouts with it', () => {
  // A frame every 100 ms and an event 30 ms after each: the times between neighbours are 30 and 70 ms, never 100 ms.
  const times = sorted([...periodic(0.1, 600), ...periodic(0.1, 600).map((time) => time + 0.03)]);
  const estimate = estimateSendMode(list(times)); assert.equal(estimate?.mode, 'mixed'); assert.ok(Math.abs(estimate!.cycle! - 0.1) < 0.005);
  assert.equal(gapsOf(times.filter((time) => time < 20 || time > 21)).length, 1, 'a second without frames');
});

test('frames sent in bursts at irregular times are sent on events; a cycle with a regular extra send is periodic + events', () => {
  // Bursts of 12 frames 10 ms apart, one at an irregular time every few seconds.
  const bursts = events(40, 200).flatMap((start) => Array.from({ length: 12 }, (_, index) => start + index * 0.01));
  assert.equal(estimateSendMode(list(bursts))?.mode, 'event'); assert.deepEqual(gapsOf(bursts), []);
  // A frame every 100 ms and an extra one 20 ms after each.
  const extra = sorted([...periodic(0.1, 600), ...periodic(0.1, 600).map((time) => time + 0.02)]);
  assert.equal(estimateSendMode(list(extra))?.mode, 'mixed'); assert.equal(gapsOf(extra.filter((time) => time < 20 || time > 21)).length, 1);
});

test('a line is broken at the waits between events, not between the frames one event sends in succession; the gaps stay as they are', () => {
  const slice = (times: readonly number[], options?: ConstructorParameters<typeof InMemorySignalStore>[0], range?: { start: number; end: number }) => {
    const store = new InMemorySignalStore(options); store.registerDefinitions([signal]);
    store.appendSeries(signal, times.map((timestamp, index) => ({ timestamp, value: index % 7, quality: 'valid' as const })));
    return store.seriesSlice([signal.id], range, 50_000_000)[0];
  };
  /** How many frames each stretch of line has. */
  const lines = (times: readonly number[], options?: ConstructorParameters<typeof InMemorySignalStore>[0]) => {
    const { waits, gaps } = slice(times, options); const runs = [1];
    for (let index = 1; index < times.length; index++) if (crossesSeriesGap(waits ?? gaps, times[index - 1], times[index])) runs.push(1); else runs[runs.length - 1]++;
    return runs;
  };
  assert.deepEqual([sentOnEvents('event'), sentOnEvents(undefined), sentOnEvents('periodic'), sentOnEvents('mixed')], [true, true, false, false]);
  // sample/event-sending: each value three times 50 ms apart, with waits of 0.3 s to 27.9 s.
  const sends = [0, 4, 12, 12.4, 20, 28, 40, 68, 68.5, 69.5, 80, 92, 100]; const thrice = sends.flatMap((time) => [time, time + 0.05, time + 0.1]);
  assert.ok(Math.abs(joinLimit(list(thrice)) - 0.08) < 1e-9); assert.deepEqual(lines(thrice), sends.map(() => 3));
  assert.deepEqual(slice(thrice).gaps, [], 'a trajectory reads the gaps: unchanged');
  assert.equal(slice(thrice, undefined, { start: 41, end: 67 }).waits!.length, 1, 'zoomed into a wait');
  // The 6A0 requests and 6A8 responses of the basic sample: four in succession once, the others alone.
  const requests = [2.0081, 2.1081, 2.2081, 2.3081, 10.0081, 15.0081, 20.0081, 20.5081, 30.0081, 35.0081, 40.0081, 44.0081, 48.0081, 52.0081, 56.0081];
  assert.deepEqual(lines(requests), [4, ...Array(11).fill(1)]);
  assert.deepEqual(lines([2.026, 2.129, 2.224, 2.332, 10.043, 15.03, 20.027, 20.525, 30.049, 35.036, 40.031, 44.023, 52.034, 56.028]), [4, ...Array(10).fill(1)]);
  // One frame per event, also when they happen to come mostly 4 s apart; and too few frames to tell.
  assert.deepEqual(lines(events(300, 600)), Array(300).fill(1));
  assert.equal(joinLimit(list([0, 4, 8, 12, 19, 23, 27, 35, 39, 43])), 0);
  assert.deepEqual(lines([0, 40, 68]), [1, 1, 1]); assert.deepEqual(lines([5]), [1]); assert.equal(joinLimit(list([])), 0);
  // Bursts of 12 frames, and groups of three that keep coming every 100 ms: one line, broken only where a second is missing.
  assert.deepEqual(lines(events(40, 200).flatMap((start) => Array.from({ length: 12 }, (_, index) => start + index * 0.01))), Array(40).fill(12));
  const grouped = periodic(0.1, 600).flatMap((time) => [time, time + 0.01, time + 0.02]); const asEvents = (times: readonly number[]) => ({ frameBreaks: () => ({ limit: Infinity, waits: { limit: joinLimit(list(times)) } }) });
  assert.deepEqual(lines(grouped, asEvents(grouped)), [1800]);
  const missing = grouped.filter((time) => time < 20 || time > 21); assert.equal(lines(missing, asEvents(missing)).length, 2);
  // Defined as sent on events, but it keeps coming every 100 ms: nothing broke off.
  const steady = periodic(0.1, 600, 0.004); assert.deepEqual(lines(steady, asEvents(steady)), [600]);
  // Periodic, and periodic + events: only dropouts.
  assert.equal(slice(periodic(0.1, 600)).waits, undefined); assert.equal(slice(sorted([...periodic(0.1, 600, 0.005), ...events(60, 60)])).waits, undefined);
  // A multiplexed Signal, in every second frame: broken where its frame waited, not between the frames of one event.
  const four = [0, 4, 12, 20, 28, 40].flatMap((time) => [time, time + 0.05, time + 0.1, time + 0.15]);
  assert.deepEqual(lines(four.filter((_, index) => index % 2 === 0), { frameBreaks: () => ({ limit: Infinity, waits: { limit: Infinity, ...dropouts(list(four), joinLimit(list(four))) } }) }), Array(6).fill(2));
});

test('events of one frame each at irregular times are seldom taken for frames in succession, and rare successions are found', () => {
  let seed = 11; const random = () => (seed = seed * 48271 % 2147483647) / 2147483647;
  /** `count` events, each of one frame or (with the chance `share`) `repeat` frames 50 ms apart. */
  const log = (count: number, share = 0, repeat = 1) => { let time = 0; const events: number[][] = []; for (let index = 0; index < count; index++) { time += 0.3 - Math.log(random()) * 8; const frames = random() < share ? repeat : 1; events.push(Array.from({ length: frames }, (_, at) => time + at * 0.05)); time += (frames - 1) * 0.05; } return events; };
  const joined = (count: number) => Array.from({ length: 300 }, () => log(count)).filter((events) => { const times = events.flat(); const limit = joinLimit(list(times)); return estimateSendMode(list(times))?.mode === 'event' && times.some((time, index) => index > 0 && time - times[index - 1] <= limit); }).length;
  assert.deepEqual([joined(13) <= 60, joined(40) <= 15, joined(200) <= 3], [true, true, true], `${joined(13)}, ${joined(40)}, ${joined(200)} of 300`);
  const cut = Array.from({ length: 300 }, () => log(200, 0.05, 3)).filter((events) => { const limit = joinLimit(list(events.flat())); return events.some((frames) => frames.length > 1) && limit < 0.05; }).length;
  assert.ok(cut <= 3, `${cut} of 300 logs with a rare succession cut inside it`);
});

test('a few frames at irregular times are sent on events, not on a cycle they come near by chance; a few regular ones still are periodic', () => {
  let seed = 7; const random = () => (seed = seed * 48271 % 2147483647) / 2147483647;
  const irregular = (count: number) => { let time = 0; return Array.from({ length: count }, () => time += -Math.log(random()) * 8); };
  for (const count of [5, 8, 13, 20, 30, 40]) {
    const taken = Array.from({ length: 400 }, () => estimateSendMode(list(irregular(count)))?.mode).filter((mode) => mode !== 'event').length;
    assert.ok(taken <= 400 * 0.08, `${count} frames: ${taken} of 400 taken for a cycle`);
  }
  // The 6A8 responses of the basic sample.
  assert.equal(estimateSendMode(list([2.026, 2.129, 2.224, 2.332, 10.043, 15.03, 20.027, 20.525, 30.049, 35.036, 40.031, 44.023, 52.034, 56.028]))?.mode, 'event');
  for (const count of [5, 8, 13, 20, 40]) assert.equal(estimateSendMode(list(periodic(0.1, count, 0.004)))?.mode, 'periodic', `${count} frames`);
  assert.equal(estimateSendMode(list(periodic(0.1, 20, 0.004, (index) => index >= 9 && index <= 12)))?.mode, 'periodic', 'with a dropout');
  assert.equal(estimateSendMode(list(sorted([...periodic(0.1, 30, 0.002), 0.43, 1.27, 1.31, 2.55])))?.mode, 'mixed');
});

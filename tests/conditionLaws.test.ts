import test from 'node:test';
import assert from 'node:assert/strict';
import { readCondition } from '../src/core/condition/conditionCheck';
import type { ConditionFrame } from '../src/core/condition/conditionEngine';
import type { ConditionSignalName } from '../src/core/condition/conditionExpression';
import type { ConditionLog, ReceivedSeries } from '../src/core/condition/conditionMoment';
import { ConditionFrameMatcher, RowCondition } from '../src/core/condition/conditionRows';
import { rawBoxFilter } from '../src/webview/raw/rawFormParts';

/** Numbers that are the same at every run (mulberry32). */
function randomFrom(seed: number) {
  const next = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const below = (count: number) => Math.floor(next() * count);
  return { below, pick: <T>(items: readonly T[]): T => items[below(items.length)], chance: (part: number) => next() < part };
}
type Random = ReturnType<typeof randomFrom>;

/** F1 and F2 have S and T (T is multiplexed: not in every row), F3 has G, F4 is called S; 0x500 is not defined. */
const FRAMES = [
  { canId: 0x100, name: 'F1', signals: ['S', 'T'], tags: ['X'], nodes: ['N1'] }, { canId: 0x200, name: 'F2', signals: ['S', 'T'], tags: ['X', 'Y'], nodes: ['N2'] },
  { canId: 0x300, name: 'F3', signals: ['G'], tags: ['Z'], nodes: ['N1', 'N2'] }, { canId: 0x400, name: 'S', signals: ['U'], tags: [], nodes: [] },
];
const idOf = (canId: number, signal: string) => `${signal}@${canId}`;
const NAMES: ConditionSignalName[] = FRAMES.flatMap(({ canId, name, signals, tags, nodes }) => {
  const frame = { frame: name, frameIds: [`0x${canId.toString(16)}`], frameRef: { canId, extended: false } };
  return [...signals.map((signal) => ({ id: idOf(canId, signal), name: signal, ...frame })), { id: `frame:${canId}`, name: '', ...frame, absent: true as const, frameTags: { tags, nodes } as never }];
});

function randomLog(random: Random): ConditionLog {
  let time = 0; const frames: ConditionFrame[] = [];
  for (let count = 4 + random.below(26); frames.length < count;) {
    time += random.pick([0, 0.5, 1, 1, 2]);
    frames.push({ canId: random.pick([0x100, 0x100, 0x200, 0x200, 0x300, 0x300, 0x400, 0x500]), extended: false, channel: 1 + random.below(2), direction: random.chance(0.8) ? 'Rx' : 'Tx', dlcCode: random.pick([2, 8]), data: Uint8Array.from([random.below(4), random.below(4), random.below(2)]), timestamp: time });
  }
  const valueAt = (id: string, ordinal: number) => {
    const [name, ref] = id.split('@'); const frame = frames[ordinal]; if (frame?.canId !== Number(ref) || (name === 'T' && frame.data[2] === 0)) return undefined;
    return { number: frame.data[name === 'T' ? 1 : 0] };
  };
  return {
    count: frames.length, frame: (ordinal) => frames[ordinal], names: NAMES, reference: undefined, start: 0, end: time,
    canRefs: [...new Set(frames.map((frame) => frame.canId))].map((canId) => ({ canId, extended: false })),
    ordinals: ({ canId }) => Uint32Array.from(frames.flatMap((frame, ordinal) => frame.canId === canId ? [ordinal] : [])),
    series: (id): ReceivedSeries => {
      const at = frames.flatMap((_, ordinal) => valueAt(id, ordinal) ? [ordinal] : []);
      return { length: at.length, time: (index) => frames[at[index]].timestamp, value: (index) => valueAt(id, at[index])!.number, label: () => undefined, usable: () => true, frameOrdinal: (index) => at[index] };
    },
    reader: (ids) => ({ readFrame: (signal, ordinal) => valueAt(ids[signal], ordinal), carriesFrame: (signal, ordinal) => valueAt(ids[signal], ordinal) !== undefined }),
  };
}

/** The rows a condition matches; undefined when it is not allowed. `steps`: read in many short steps. */
function rows(text: string, log: ConditionLog, steps = false): number[] | undefined {
  const { node } = readCondition(text, 'raw', NAMES, undefined, log.end); if (!node) return undefined;
  const condition = RowCondition.of(node, log)!; const reader = log.reader(condition.signalIds);
  condition.use({ read: (row, signal) => reader.readFrame(signal, row), carries: (row, signal) => reader.carriesFrame(signal, row), ordinalOf: (row) => row });
  const matcher = new ConditionFrameMatcher(condition, log.count, (ordinal) => log.frame(ordinal)); const found: number[] = [];
  for (let row = 0; row < log.count; row++) { if (steps) while (!matcher.ready(row, 0)) { /* the next step */ } if (matcher.matches(row)) found.push(row); }
  return found;
}

const OPERATORS = ['>', '>=', '<', '<=', '==', '!='];
const compare = (random: Random, name: string) => `${name} ${random.pick(OPERATORS)} ${random.below(4)}`;
const SIGNALS = ['[S]', '[T]', '[G]', '[F1].[S]', '[F2].[T]', '[F1(ch:1)].[S]', '[S(dir:rx)]'];
const value = (random: Random) => random.chance(0.15) ? `${random.pick(SIGNALS)} changes` : random.chance(0.1) ? '[F1].[S] > [F1].[T]' : compare(random, random.pick(SIGNALS));
const filter = (random: Random) => random.pick(['ch == 1', 'ch != 2', 'dir == Rx', 'dir == Tx', 'id == 0x100', 'tag == "X"', 'tag != "Y"', 'node == "N1"', '[F1]', '[F3]', '[S(frame)]', '[F2(ch:2)]', '[S]', 'frames']);
const own = (random: Random) => random.chance(0.2) ? random.pick(['dlc == 8', 'data[0] > 1', 'time >= 5', 'time < 9']) : random.chance(0.5) ? value(random) : filter(random);
function expression(random: Random, leaf: (random: Random) => string, depth = 2): string {
  if (!depth || random.chance(0.35)) return leaf(random);
  if (random.chance(0.2)) return `not (${expression(random, leaf, depth - 1)})`;
  if (random.chance(0.12)) return `(${value(random)} for ${random.pick(['1s', '2s', '500ms'])})`;
  return `(${expression(random, leaf, depth - 1)} ${random.pick(['and', 'or'])} ${expression(random, leaf, depth - 1)})`;
}

test('conditions keep the laws of and, or, not and while on random logs', () => {
  const random = randomFrom(20261226); const both = (a: number[], b: number[]) => a.filter((row) => b.includes(row)); const either = (a: number[], b: number[]) => [...new Set([...a, ...b])].sort((x, y) => x - y);
  let whiles = 0; let found = 0; let kept = 0;
  for (let round = 0; round < 400; round++) {
    const log = randomLog(random); const show = () => Array.from({ length: log.count }, (_, row) => { const { timestamp, canId, channel, direction, data } = log.frame(row)!; return `${row}: ${timestamp}s ${canId.toString(16)} ch${channel} ${direction} ${[...data]}`; }).join('\n');
    const same = (actual: number[] | undefined, expected: number[] | undefined, law: string) => { if (JSON.stringify(actual) !== JSON.stringify(expected)) assert.deepEqual(actual, expected, `round ${round}: ${law}\n${show()}`); };
    for (let pair = 0; pair < 6; pair++) {
      const a = expression(random, own); const b = expression(random, own); const inA = rows(a, log); const inB = rows(b, log);
      assert.ok(inA, a); assert.ok(inB, b); found += inA.length;
      same(rows(`(${a}) and (${b})`, log), both(inA, inB), `${a}  AND  ${b}`);
      same(rows(`(${a}) or (${b})`, log), either(inA, inB), `${a}  OR  ${b}`);
      same(rows(`not ((${a}) and (${b}))`, log), rows(`(not (${a})) or (not (${b}))`, log), `NOT  ${a}  AND  ${b}`);
      same(rows(a, log, true), inA, `in steps: ${a}`);
      // The right side: values, with filters that choose whose.
      const side = random.chance(0.5) ? expression(random, value) : `${filter(random)} and ${expression(random, value)}`; const held = rows(`frames while (${side})`, log); if (!held) continue;
      whiles++; kept += held.length;
      same(rows(`(${a}) while (${side})`, log), both(inA, held), `${a}  WHILE  ${side}`); same(rows(`(${a}) while (${side})`, log, true), both(inA, held), `in steps: ${a}  WHILE  ${side}`);
    }
    for (const signal of ['S', 'T', 'G']) for (const tag of ['X', 'Y', 'Z']) same(rows(`tag == "${tag}" and [${signal}] > 0`, log), rows(`[*(tag:${tag})].[${signal}] > 0`, log) ?? [], `tag ${tag} ${signal}`);
    same(rows('ch == 1 and [S] > 0', log), rows('[S(ch:1)] > 0', log), 'ch'); same(rows('dir == Tx and [S] > 0', log), rows('[S(dir:tx)] > 0', log), 'dir');
  }
  assert.ok(whiles > 1000 && found > 5000 && kept > 5000, `${whiles} ${found} ${kept}`);
});

test('`while` reads the value received last, checked against a plain search backwards', () => {
  const random = randomFrom(7); let count = 0;
  for (let round = 0; round < 300; round++) {
    const log = randomLog(random); const limit = random.below(3); const channel = random.pick([0, 1, 2]);
    const last = (row: number, ids: readonly number[], byte: number) => { for (let at = row; at >= 0; at--) { const frame = log.frame(at)!; if (ids.includes(frame.canId) && (!channel || frame.channel === channel)) return frame.data[byte]; } return undefined; };
    const only = channel ? `ch == ${channel} and ` : ''; const all = Array.from({ length: log.count }, (_, row) => row);
    const speed = (row: number, id: number) => last(row, [id], 0) ?? -1; const gear = (row: number) => last(row, [0x300], 0);
    assert.deepEqual(rows(`frames while ${only}[S] > ${limit}`, log), all.filter((row) => speed(row, 0x100) > limit || speed(row, 0x200) > limit));
    assert.deepEqual(rows(`frames while ${only}[S] > ${limit} and [G] == 2`, log), all.filter((row) => gear(row) === 2 && (speed(row, 0x100) > limit || speed(row, 0x200) > limit)));
    const not = rows(`frames while ${only}not [G] == 2`, log)!; assert.deepEqual(not, all.filter((row) => gear(row) !== undefined && gear(row) !== 2)); count += not.length;
  }
  assert.ok(count > 500);
});

test('the RAW box gives the rows of its text read whole, wherever `while` stands', () => {
  const random = randomFrom(99); let split = 0;
  const part = (r: Random) => r.pick(['ch == 1', 'ch == 2', 'dir == Rx', 'dir == Tx', 'time >= 3', 'time <= 9', 'time > 2', '3 <= time']);
  for (let round = 0; round < 1500; round++) {
    const log = randomLog(random); const inner = `${random.pick(['[F1]', 'frames', '[S] > 0', 'ch == 1 and [S]'])} while ${random.pick(['', 'ch == 1 and ', 'time >= 2 and '])}[G] == ${random.below(3)}${random.pick(['', ' and time <= 8', ' for 1s', ' and dir == Rx'])}`;
    const parts = [random.chance(0.3) ? inner : random.pick([`(${inner})`, `not (${inner})`, `(${inner} or [F2])`, value(random), `(${inner}) and [S]`])];
    for (let more = random.below(4); more > 0; more--) if (random.chance(0.7)) parts.unshift(part(random)); else parts.push(part(random));
    const text = parts.join(random.chance(0.15) ? ' or ' : ' and '); const whole = rows(text, log); if (!whole) continue;
    const box = rawBoxFilter(text, Number); assert.equal(box.keyword, undefined, text); assert.equal(box.decoded, undefined, text);
    const conditionRows = box.condition ? rows(box.condition, log) : Array.from({ length: log.count }, (_, row) => row); assert.ok(conditionRows, `${text} → ${box.condition}`);
    if (box.channel !== undefined || box.direction || box.timeStart !== undefined || box.timeEnd !== undefined) split++;
    const kept = conditionRows.filter((row) => { const { channel, direction, timestamp } = log.frame(row)!; return (box.channel === undefined || box.channel === channel) && (!box.direction || box.direction === direction) && (box.timeStart === undefined || (box.timeStartExclusive ? timestamp > box.timeStart : timestamp >= box.timeStart)) && (box.timeEnd === undefined || (box.timeEndExclusive ? timestamp < box.timeEnd : timestamp <= box.timeEnd)); });
    assert.deepEqual(kept, whole, text);
  }
  assert.ok(split > 200, String(split));
});

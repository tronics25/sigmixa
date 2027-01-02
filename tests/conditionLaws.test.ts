import test from 'node:test';
import assert from 'node:assert/strict';
import { readCondition } from '../src/core/condition/conditionCheck';
import { compare as compareValues, type ConditionFrame } from '../src/core/condition/conditionEngine';
import { compareOperands, conditionSignals, isFilter, matchNames, resolveConditionSignals, signalFrameKey, type ConditionNode, type ConditionOperand, type ConditionSignalName, type SignalOperand } from '../src/core/condition/conditionExpression';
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
  let time = 0; const frames: ConditionFrame[] = []; const oneRoute = random.chance(0.5);
  for (let count = 4 + random.below(26); frames.length < count;) {
    time += random.pick([0, 0.5, 1, 1, 2]);
    frames.push({ canId: random.pick([0x100, 0x100, 0x200, 0x200, 0x300, 0x300, 0x400, 0x500]), extended: false, channel: oneRoute ? 1 : 1 + random.below(2), direction: oneRoute || random.chance(0.8) ? 'Rx' : 'Tx', dlcCode: random.pick([2, 8]), data: Uint8Array.from([random.below(4), random.below(4), random.below(2)]), timestamp: time });
  }
  const routesOf = (canId: number) => [...new Map(frames.filter((frame) => frame.canId === canId).map(({ channel, direction }) => [`${channel}${direction}`, { channel, direction }])).values()];
  const valueAt = (id: string, ordinal: number) => {
    const [name, ref] = id.split('@'); const frame = frames[ordinal]; if (frame?.canId !== Number(ref) || (name === 'T' && frame.data[2] === 0)) return undefined;
    return { number: frame.data[name === 'T' ? 1 : 0] };
  };
  return {
    count: frames.length, frame: (ordinal) => frames[ordinal],
    names: NAMES.map((name) => ({ ...name, frameRef: { ...name.frameRef!, routes: routesOf(name.frameRef!.canId) } })), reference: undefined, start: 0, end: time,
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
  const { node } = readCondition(text, 'raw', log.names, undefined, log.end); if (!node) return undefined;
  const condition = RowCondition.of(node, log)!; const reader = log.reader(condition.signalIds);
  condition.use({ special: () => false, read: (row, signal) => reader.readFrame(signal, row), carries: (row, signal) => reader.carriesFrame(signal, row), ordinalOf: (row) => row });
  const matcher = new ConditionFrameMatcher(condition, log.count, (ordinal) => log.frame(ordinal)); const found: number[] = [];
  for (let row = 0; row < log.count; row++) { if (steps) while (!matcher.ready(row, 0)) { /* the next step */ } if (matcher.matches(row)) found.push(row); }
  return found;
}

const OPERATORS = ['>', '>=', '<', '<=', '==', '!='];
const compare = (random: Random, name: string) => `${name} ${random.pick(OPERATORS)} ${random.below(4)}`;
const SIGNALS = ['[S]', '[T]', '[G]', '[F1].[S]', '[F2].[T]', '[F1(ch:1)].[S]', '[S(dir:rx)]', '[F1(ch:1, dir:rx)].[S]', '[F2(ch:1, dir:rx)].[S]', '[F3(ch:1, dir:rx)].[G]'];
const value = (random: Random) => random.chance(0.15) ? `${random.pick(SIGNALS)} changes` : random.chance(0.1) ? '[F1].[S] > [F1].[T]' : compare(random, random.pick(SIGNALS));
const filter = (random: Random) => random.pick(['ch == 1', 'ch != 2', 'dir == Rx', 'dir == Tx', 'id == 0x100', 'tag == "X"', 'tag != "Y"', 'node == "N1"', '[F1]', '[F3]', '[S(frame)]', '[F2(ch:2)]', '[S]', 'frames']);
const own = (random: Random) => random.chance(0.2) ? random.pick(['dlc == 8', 'data[0] > 1', 'time >= 5', 'time < 9']) : random.chance(0.5) ? value(random) : filter(random);
const lasting = (random: Random) => random.pick([value, (r: Random) => `${value(r)} and ${value(r)}`, (r: Random) => `${value(r)} or ${value(r)}`, (r: Random) => `not (${value(r)} and ${value(r)})`, (r: Random) => `${value(r)} and ${filter(r)}`, (r: Random) => `${value(r)} and ${r.pick(['dlc == 8', 'data[0] > 1'])}`, (r: Random) => `(${value(r)} for 1s) and ${value(r)}`])(random);
function expression(random: Random, leaf: (random: Random) => string, depth = 2): string {
  if (!depth || random.chance(0.35)) return leaf(random);
  if (random.chance(0.2)) return `not (${expression(random, leaf, depth - 1)})`;
  if (random.chance(0.12)) return `(${lasting(random)} for ${random.pick(['1s', '2s', '500ms'])})`;
  return `(${expression(random, leaf, depth - 1)} ${random.pick(['and', 'or'])} ${expression(random, leaf, depth - 1)})`;
}

const showLog = (log: ConditionLog) => Array.from({ length: log.count }, (_, row) => { const { timestamp, canId, channel, direction, dlcCode, data } = log.frame(row)!; return `${row}: ${timestamp}s ${canId.toString(16)} ch${channel} ${direction} dlc${dlcCode} ${[...data]}`; }).join('\n');

/**
 * The rows of a condition by the rule itself, looking back from every row: a Signal is the row's own or the one received
 * last; true needs to hold (1), and a row is shown by what it names (3) or by conditions of the row alone (2). No `time` in a `for`.
 */
function byRule(node: ConditionNode, log: ConditionLog): number[] {
  const resolved = resolveConditionSignals(node, NAMES); assert.ok('signals' in resolved); const { signals, frames } = resolved; const reader = log.reader(NAMES.map(({ id }) => id)); const numberOf = new Map(NAMES.map(({ id }, index) => [id, index]));
  const valueOf = (signal: ConditionSignalName, at: number) => reader.readFrame(numberOf.get(signal.id)!, at)?.number;
  const scopes = new Map<SignalOperand, readonly ConditionNode[]>();
  const scope = (item: ConditionNode, filters: readonly ConditionNode[]): void => {
    if (item.kind === 'and') { const flat = (part: ConditionNode): readonly ConditionNode[] => part.kind === 'and' ? part.items.flatMap(flat) : [part]; const all = flat(item); const own = all.filter(isFilter); for (const part of all) scope(part, [...filters, ...own]); }
    else if (item.kind === 'or') item.items.forEach((part) => scope(part, filters)); else if (item.kind === 'not' || item.kind === 'hold') scope(item.item, filters);
    else for (const operand of conditionSignals(item)) scopes.set(operand, filters);
  };
  scope(node, []);
  const definition = (at: number) => FRAMES.find(({ canId }) => canId === log.frame(at)!.canId); const keyAt = (at: number) => `s:${log.frame(at)!.canId}`;
  /** A filter, or a comparison, of a frame. */
  const field = (item: Extract<ConditionNode, { kind: 'compare' }>, at: number, value: (operand: SignalOperand) => number | undefined, time: number): number => {
    const frame = log.frame(at)!; const classOf = compareOperands(item).find((operand) => operand.kind === 'field' && (operand.field === 'tag' || operand.field === 'node'));
    if (classOf?.kind === 'field') { const of = classOf.field === 'tag' ? 'tags' : 'nodes'; const text = (item.right as { value: string }).value; const found = matchNames(text, FRAMES.flatMap((one) => one[of])); const any = definition(at)?.[of].some((one: string) => found.has(one)) ?? false; return (item.operator === '!=' ? !any : any) ? 1 : -1; }
    const read = (operand: ConditionOperand) => {
      if (operand.kind === 'number') return { number: operand.value };
      if (operand.kind === 'data') return operand.index < frame.data.length ? { number: frame.data[operand.index] } : undefined;
      if (operand.kind === 'field') return operand.field === 'time' ? { number: time } : operand.field === 'id' ? { number: frame.canId } : operand.field === 'ch' ? { number: frame.channel } : operand.field === 'dlc' ? { number: frame.dlcCode } : { text: frame.direction as string };
      if (operand.kind !== 'signal') throw new Error(operand.kind);
      if (!signals.has(operand)) return { text: operand.name }; const number = value(operand); return number === undefined ? undefined : { number };
    };
    const left = read(item.left); const right = read(item.right); return left && right ? compareValues(left, item.operator, right) ? 1 : -1 : 0;
  };
  const passes = (filter: ConditionNode, at: number): boolean => filter.kind === 'and' ? filter.items.every((item) => passes(item, at)) : filter.kind === 'or' ? filter.items.some((item) => passes(item, at)) : filter.kind === 'not' ? !passes(filter.item, at) : field(filter as never, at, () => undefined, 0) === 1;
  const fits = (operand: SignalOperand, at: number) => { const { channel, direction } = operand.options ?? {}; const frame = log.frame(at)!; return (channel === undefined || channel === frame.channel) && (direction === undefined || direction === frame.direction); };
  const accepted = (operand: SignalOperand, at: number) => fits(operand, at) && scopes.get(operand)!.every((filter) => passes(filter, at));
  const sameStream = (a: number, b: number) => { const x = log.frame(a)!; const y = log.frame(b)!; return x.canId === y.canId && x.channel === y.channel && x.direction === y.direction; };
  const groups = new Map<string, { operands: SignalOperand[]; signals: readonly ConditionSignalName[] }>();
  for (const operand of conditionSignals(node, false)) { const list = signals.get(operand); if (!list) continue; const key = list.map(({ id }) => id).sort().join(); const known = groups.get(key); if (known) known.operands.push(operand); else groups.set(key, { operands: [operand], signals: list }); }
  const names = [...groups.values()];

  const found: number[] = [];
  for (let row = 0; row < log.count; row++) {
    const isOwn = (operand: SignalOperand, signal: ConditionSignalName) => signalFrameKey(signal) === keyAt(row) && accepted(operand, row);
    const choices = names.map((name) => { const own = name.signals.filter((signal) => name.operands.some((operand) => isOwn(operand, signal))); return own.length ? own : name.signals; });
    const has = (name: number, key: string) => names[name].signals.some((signal) => signalFrameKey(signal) === key);
    let picks: ConditionSignalName[][] = [[]];
    choices.forEach((list, name) => { picks = picks.flatMap((pick) => list.filter((signal) => pick.every((other, at) => { const a = signalFrameKey(signal); const b = signalFrameKey(other); return a === b || !(has(name, b) && has(at, a)); })).map((signal) => [...pick, signal])); });
    const matches = picks.some((pick) => {
      const signalOf = new Map(names.flatMap(({ operands }, at) => operands.map((operand) => [operand, pick[at]] as const)));
      /** Its last two values at `upTo`, as the rows of this stream read it. */
      const last = (operand: SignalOperand, upTo: number): readonly number[] => {
        const signal = signalOf.get(operand)!; const own = isOwn(operand, signal); const values: number[] = [];
        for (let at = upTo; at >= 0 && values.length < 2; at--) { if (own ? !sameStream(at, row) : !accepted(operand, at)) continue; const value = valueOf(signal, at); if (value !== undefined) values.push(value); }
        return values;
      };
      const carried = (operand: SignalOperand) => { const signal = signalOf.get(operand)!; return isOwn(operand, signal) && valueOf(signal, row) !== undefined; };
      const present = (operand: SignalOperand, at: number) => fits(operand, at) && ((frames.get(operand) ?? []).some(({ key }) => key === keyAt(at)) || (signals.get(operand) ?? []).some((signal) => valueOf(signal, at) !== undefined));
      const code = (item: ConditionNode, wanted: boolean): number => {
        const told = (truth: number, shown: number) => { const said = wanted ? truth : -truth; return said === 1 ? shown : said; };
        const join = (list: number[], every: boolean) => !every ? Math.max(...list) : Math.min(...list) < 1 ? Math.min(...list) : list.includes(3) ? 3 : Math.min(...list);
        switch (item.kind) {
          case 'and': case 'or': return join(item.items.map((part) => code(part, wanted)), (item.kind === 'and') === wanted);
          case 'not': return code(item.item, !wanted);
          case 'frames': return told(1, 3);
          case 'present': return told(present(item.signal, row) ? 1 : -1, wanted ? 3 : 2);
          case 'changes': { const values = last(item.signal, row); return values.length ? told(carried(item.signal) && values.length > 1 && values[0] !== values[1] ? 1 : -1, carried(item.signal) ? 3 : 1) : 0; }
          case 'compare': { const used = conditionSignals(item).filter((operand) => signals.has(operand)); return told(field(item, row, (operand) => last(operand, row)[0], log.frame(row)!.timestamp), !used.length ? 2 : used.some(carried) ? 3 : 1); }
          case 'hold': { const now = code(item.item, true); if (now === 0) return 0; const met = now > 0 && holds(item, row, log.frame(row)!.timestamp) === 1; return wanted ? met ? now : -1 : met ? -1 : conditionSignals(item).filter((operand) => signalOf.has(operand)).some(carried) ? 3 : 1; }
          default: throw new Error(item.kind);
        }
      };
      /** What a part of a `for` says when frame `at` has been received: of this stream, its last row. */
      const truth = (item: ConditionNode, at: number, time: number): number => {
        let own = at; while (own >= 0 && !sameStream(own, row)) own--;
        switch (item.kind) {
          case 'and': return Math.min(...item.items.map((part) => truth(part, at, time))); case 'or': return Math.max(...item.items.map((part) => truth(part, at, time))); case 'not': return -truth(item.item, at, time);
          case 'frames': return 1;
          case 'present': { const named = (frames.get(item.signal) ?? []).some(({ key }) => key === keyAt(row)); return named ? fits(item.signal, row) ? 1 : -1 : own < 0 ? 0 : present(item.signal, own) ? 1 : -1; }
          case 'changes': { const values = last(item.signal, at); return !values.length ? 0 : values.length > 1 && values[0] !== values[1] ? 1 : -1; }
          case 'compare': return isFilter(item) ? field(item, row, () => undefined, 0) : compareOperands(item).some(({ kind }) => kind === 'field' || kind === 'data') && own < 0 ? 0 : field(item, Math.max(0, own), (operand) => last(operand, at)[0], Number.NaN);
          case 'hold': return holds(item, at, time);
          default: throw new Error(item.kind);
        }
      };
      // A `for` inside another may be met between two receptions: all times are halves of a second.
      const holds = (item: Extract<ConditionNode, { kind: 'hold' }>, upTo: number, until: number): number => {
        let since = Number.NaN; let now = 0;
        for (let at = 0; at <= upTo; at++) for (let time = log.frame(at)!.timestamp; time === log.frame(at)!.timestamp || (at < upTo ? time < log.frame(at + 1)!.timestamp : time <= until); time += 0.5) {
          now = truth(item.item, at, time); if (now === -1) since = Number.NaN; else if (now === 1 && Number.isNaN(since)) since = time;
        }
        return now < 1 ? now : until - since >= item.seconds ? 1 : -1;
      };
      return code(node, true) >= 2;
    });
    if (matches) found.push(row);
  }
  return found;
}

test('RAW Log rows are those of the rule, checked against a plain search backwards', () => {
  const random = randomFrom(20270101); let found = 0; let others = 0; let holds = 0; let refused = 0;
  for (let round = 0; round < 4000; round++) {
    const log = randomLog(random);
    for (let count = 0; count < 4; count++) {
      let text = expression(random, own); if (random.chance(0.3)) text = `${random.pick(['frames', '[F1]', '[S]', 'not [F2]'])} and ${text}`;
      const { node, error } = readCondition(text, 'raw', log.names, undefined, log.end); if (!node) { assert.match(error!.message, / sources/, text); refused++; continue; }
      const actual = rows(text, log)!; const expected = byRule(node, log);
      if (JSON.stringify(actual) !== JSON.stringify(expected)) assert.deepEqual(actual, expected, `round ${round}: ${text}\n${showLog(log)}`);
      assert.deepEqual(rows(text, log, true), expected, `in steps: ${text}`);
      found += expected.length; if (text.includes(' for ')) holds += expected.length; if (/\[G\].*\[S\]|\[S\].*\[G\]/.test(text)) others += expected.length;
    }
  }
  assert.ok(found > 20_000 && others > 1000 && holds > 1000 && refused > 1000 && refused < 10_000, `${found} ${others} ${holds} ${refused}`);
});

test('the order of `and` and `or` does not matter, and both ways to choose frames give the same rows', () => {
  const random = randomFrom(20261226); const either = (a: number[], b: number[]) => [...new Set([...a, ...b])].sort((x, y) => x - y);
  for (let round = 0; round < 400; round++) {
    const log = randomLog(random); const same = (a: string, b: string) => { const first = rows(a, log); const second = rows(b, log); if (JSON.stringify(first) !== JSON.stringify(second)) assert.deepEqual(first, second, `round ${round}: ${a}  =  ${b}\n${showLog(log)}`); };
    for (let pair = 0; pair < 6; pair++) {
      const [a, b, c] = [0, 0, 0].map(() => expression(random, own));
      same(`${a} and ${b}`, `${b} and ${a}`); same(`${a} and (${b} and ${c})`, `(${c} and ${a}) and ${b}`); same(`${a} or ${b}`, `${b} or ${a}`); same(`not (${a} or ${b})`, `not (${b} or ${a})`);
      const [ofA, ofB] = [rows(a, log), rows(b, log)]; assert.deepEqual(rows(`${a} or ${b}`, log), ofA && ofB && either(ofA, ofB), `${a}  OR  ${b}`);
      const [x, y] = [expression(random, value), expression(random, value)]; same(`not (${x} and ${y})`, `not ${x} or not ${y}`); same(`not (${x} or ${y})`, `not ${x} and not ${y}`);
    }
    for (const signal of ['S', 'T', 'G']) for (const tag of ['X', 'Y', 'Z']) { const first = rows(`tag == "${tag}" and [${signal}] > 0`, log); assert.deepEqual(first, rows(`[*(tag:${tag})].[${signal}] > 0`, log) ?? []); }
    same('ch == 1 and [S] > 0', '[S(ch:1)] > 0'); same('dir == Tx and [S] > 0', '[S(dir:tx)] > 0');
  }
});

test('the RAW box gives the rows of its text read whole', () => {
  const random = randomFrom(99); let split = 0;
  const part = (r: Random) => r.pick(['ch == 1', 'ch == 2', 'dir == Rx', 'dir == Tx', 'time >= 3', 'time <= 9', 'time > 2', '3 <= time']);
  for (let round = 0; round < 1500; round++) {
    const log = randomLog(random); const inner = `${random.pick(['[F1]', 'frames', '[S] > 0', 'ch == 1 and [S]'])} and ${random.pick(['', 'ch == 1 and ', 'time >= 2 and '])}[G] == ${random.below(3)}${random.pick(['', ' and time <= 8', ' for 1s', ' and dir == Rx'])}`;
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

test('what a refused condition is told to write can be written, and a name of several sources is each of them', () => {
  const random = randomFrom(20270102); let fixed = 0; let apart = 0;
  for (let round = 0; round < 1500; round++) {
    const log = randomLog(random); let text = expression(random, own);
    for (let step = 0; ; step++) {
      const { node, error } = readCondition(text, 'raw', log.names, undefined, log.end); if (node) { if (step) fixed++; break; }
      const ways = / Write one: (.*?)(?:, … .*)?$/.exec(error!.message)?.[1].split(/, (?=\[)/); assert.ok(ways?.length, `${text}: ${error!.message}`); assert.ok(step < 20, text);
      text = text.slice(0, error!.start) + random.pick(ways!) + text.slice(error!.end);
    }
    const of = (name: string) => `${name} ${text.length % 2 ? '> 0' : '< 2'}${round % 3 ? '' : ' for 1s'}`; const named = log.names.filter(({ name }) => name === 'S');
    const each = named.flatMap(({ frame, frameRef }) => frameRef!.routes!.map(({ channel, direction }) => rows(of(`[${frame}(ch:${channel}, dir:${direction.toLowerCase()})].[S]`), log)!));
    assert.deepEqual(rows(of('[S]'), log), [...new Set(each.flat())].sort((a, b) => a - b)); if (each.length > 2) apart++;
  }
  assert.ok(fixed > 100 && apart > 300, `${fixed} ${apart}`);
});

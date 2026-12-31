import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { CanFrame } from '../src/core/frame/canFrame';
import { FrameDefinitions } from '../src/core/frame/definitionSet';
import { frameKind } from '../src/core/frame/frameTags';
import { nodesBySourceAddress } from '../src/core/frame/j1939';
import { createManualDecodeContext, decodeManualFrame } from '../src/core/manual/manualDecoder';
import { validateFrameDefinition } from '../src/core/manual/manualDefinition';
import { migrateProject } from '../src/core/project/schema';
import { parseAscFile } from '../src/parsers/asc/parseAscStream';

const read = (folder: string) => migrateProject(JSON.parse(readFileSync(path.resolve('sample', folder, '.sigmixa/project.json'), 'utf8')));

test('the J1939 sample: each source of a PGN has its own values, and F005 is left to register', async () => {
  const group = read('j1939'); const root = read('');
  for (const frame of group.frames) assert.deepEqual(validateFrameDefinition(frame).diagnostics, []);
  assert.deepEqual(new Set(group.frames.map(frameKind)), new Set(['standard', 'extended', 'pgn']));
  assert.deepEqual([...nodesBySourceAddress(root.database?.nodes)], [[0, 'Engine1'], [1, 'Engine2'], [3, 'Transmission'], [0x0b, 'Brakes']]);

  // The workspace's Frames apply too, as in the extension: none of them may take a CAN ID of this log.
  const definitions = new FrameDefinitions({ ...root, frames: [...root.frames, ...group.frames] });
  const context = createManualDecodeContext(); const values = new Map<string, { time: number; value: number }[]>(); const undefinedIds = new Set<string>(); const received: CanFrame[] = [];
  const summary = await parseAscFile(path.resolve('sample/j1939/twin-engine.asc'), { sourceId: 'j1939', onFrames: (frames) => { received.push(...frames); } });
  assert.equal(summary.diagnostics, 0);
  for (const frame of received) {
    const definition = definitions.lookup(frame.canId, frame.extended, frame.channel);
    if (!definition) { undefinedIds.add(frame.canId.toString(16).toUpperCase()); continue; }
    for (const { definition: signal, sample } of decodeManualFrame(frame, definition, context).decoded) { const list = values.get(signal.id) ?? []; list.push({ time: frame.timestamp, value: sample.value }); values.set(signal.id, list); }
  }
  assert.deepEqual([...undefinedIds], ['18F00503']);
  const range = (id: string) => { const all = values.get(id)!.map((item) => item.value); return [Math.min(...all), Math.max(...all)]; };
  const start = received[0].timestamp; const at = (id: string, seconds: number) => values.get(id)!.find((item) => item.time - start >= seconds)!.value;
  // Engine 1 idles, then works through the gears; engine 2 stays at 1500 rpm.
  assert.equal(at('sig-j1939-engine-1-speed', 1), 650); assert.equal(at('sig-j1939-engine-1-speed', 27), 62 * 28);
  assert.ok(range('sig-j1939-engine-1-speed')[1] > 1950);
  const steady = range('sig-j1939-engine-2-speed'); assert.ok(steady[0] >= 1494 && steady[1] <= 1506);
  // One definition for any source: the Signals of each CAN ID are apart.
  assert.equal(at('sig-j1939-wheel-speed@18FEF100', 27), 62); assert.ok(Math.abs(at('sig-j1939-wheel-speed@18FEF10B', 27) - 62 * 0.96) < 0.01);
  assert.equal(values.has('sig-j1939-wheel-speed'), false);
  // What registering F005 with BYTE 3 and OFFSET -125 reads: neutral while parked, each gear, 6th at 25 s.
  const gears = received.filter((frame) => frame.canId === 0x18f00503).map((frame) => ({ time: frame.timestamp - start, gear: frame.data[3] - 125 }));
  assert.equal(gears[0].gear, 0); assert.equal(gears.find((item) => item.time >= 25)!.gear, 6);
  assert.deepEqual(new Set(gears.map((item) => item.gear)), new Set([0, 1, 2, 3, 4, 5, 6]));
});

test('the views of the J1939 sample show Signals the log has', () => {
  const group = read('j1939'); const views = JSON.stringify(group.viewStates);
  const signals = new Set(group.frames.flatMap((frame) => frame.signals.map((signal) => signal.id)));
  const shown = [...views.matchAll(/"(sig-j1939-[^"@]+)(?:@([0-9A-F]{8}))?"/g)]; assert.ok(shown.length >= 6);
  for (const [, id, canId] of shown) { assert.ok(signals.has(id), id); if (canId) assert.ok(['18FEF100', '18FEF10B'].includes(canId)); }
});

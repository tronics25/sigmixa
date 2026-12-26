import assert from 'node:assert/strict';
import test from 'node:test';
import { reframeTrajectoryPlot, reframeTrajectoryScene } from '../src/core/trajectory/trajectoryCamera';
import { projectPoint3d } from '../src/core/trajectory/trajectory';
import { LiveViews } from '../src/webview/raw/liveViews';

function setup() {
  let now = 0; const asked: string[] = []; const wakes: number[] = []; const live = new LiveViews<string>((afterMs) => wakes.push(afterMs), () => now);
  const next = (views: readonly string[], idle: readonly string[] = []) => live.next(views, (view) => { if (idle.includes(view)) return false; asked.push(view); return true; });
  return { asked, live, next, wakes, at: (time: number) => { now = time; } };
}

test('quick views are updated together, each at most once a second', () => {
  const { asked, live, next, at } = setup();
  next(['a', 'b', 'c']); assert.deepEqual(asked, ['a', 'b', 'c']);
  live.answered('a', 1); live.answered('b', 1); at(1500); next(['a', 'b', 'c']); assert.equal(asked.length, 3, 'nothing new while one is still calculated');
  live.answered('c', 1); next(['a', 'b', 'c']); assert.equal(asked.length, 3, 'loading goes on first');
  at(1600); next(['a', 'b', 'c']); assert.equal(asked.length, 6);
  for (const view of ['a', 'b', 'c']) live.answered(view, 1); at(2500); next(['a', 'b', 'c']); assert.equal(asked.length, 6, 'not yet a second');
});

test('slow views take turns, the one updated longest ago first, and wait longer', () => {
  const { asked, live, next, at, wakes } = setup();
  next(['a', 'b']); live.answered('a', 80); live.answered('b', 120); assert.deepEqual(wakes, [1800], 'nine times what both took');
  at(1700); next(['a', 'b']); assert.equal(asked.length, 2);
  at(1800); next(['a', 'b']); assert.deepEqual(asked.slice(2), ['a']);
  live.answered('a', 80); at(2520); next(['a', 'b']); assert.deepEqual(asked.slice(2), ['a', 'b']);
});

test('a view with nothing to ask is passed over, and a removed or forgotten one does not hold up the others', () => {
  const { asked, live, next } = setup();
  next(['a', 'b'], ['a']); assert.deepEqual(asked, ['b']);
  live.answered('a'); next(['a']); assert.deepEqual(asked, ['b'], 'another view\'s answer is not the one awaited');
  live.remove('b'); next(['a']); assert.deepEqual(asked, ['b', 'a']);
  live.clear(); next(['c']); assert.deepEqual(asked, ['b', 'a', 'c']);
});

test('a 3D camera reads the same from the frame of a trajectory that has grown', () => {
  const view = { yaw: .7, pitch: .4, zoom: 3, panX: 2, panY: -1 };
  const from = { center: [1, 2, 3] as const, pixelsPerUnit: 40 }; const to = { center: [10, -4, 6] as const, pixelsPerUnit: 8 };
  for (const system of ['right', 'left'] as const) {
    const moved = reframeTrajectoryScene(view, from, to, system);
    const screen = (frame: typeof from | typeof to, camera: typeof view) => { const at = projectPoint3d({ x: 5 - frame.center[0], y: 7 - frame.center[1], z: 1 - frame.center[2] }, camera, system); return [at.x * frame.pixelsPerUnit, at.y * frame.pixelsPerUnit]; };
    const before = screen(from, view); const after = screen(to, moved);
    before.forEach((value, axis) => assert.ok(Math.abs(value - after[axis]) < 1e-9, `${system} ${value} ${after[axis]}`));
  }
});

test('a 2D camera reads the same from the frame of a plot that has grown', () => {
  const view = { yaw: 0, pitch: 0, zoom: 4, panX: 1.5, panY: -.5 };
  const screen = (plot: { x: number; y: number; kx: number; ky: number }, camera: typeof view, x: number, y: number) => { const unit = Math.min(plot.kx, plot.ky); return [((x - plot.x) * plot.kx + camera.panX * unit) * camera.zoom, ((y - plot.y) * plot.ky + camera.panY * unit) * camera.zoom]; };
  const from = { x: 1, y: 2, kx: 50, ky: 50 }; const to = { x: 9, y: -3, kx: 10, ky: 10 };
  const before = screen(from, view, 4, 6); const after = screen(to, reframeTrajectoryPlot(view, from, to), 4, 6);
  before.forEach((value, axis) => assert.ok(Math.abs(value - after[axis]) < 1e-9));
  // Without equal aspect the axes' ratio may change: the data at the centre of the plot stays there.
  const wide = { x: 9, y: -3, kx: 10, ky: 25 }; const moved = reframeTrajectoryPlot(view, from, wide);
  const centre = { x: from.x - view.panX, y: from.y - view.panY };
  screen(wide, moved, centre.x, centre.y).forEach((value) => assert.ok(Math.abs(value) < 1e-9));
});

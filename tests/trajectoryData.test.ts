import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import * as vscode from 'vscode';
import { decodeDbcBytes, importDbc } from '../src/core/dbc/dbc';
import { PluginRegistry } from '../src/core/plugin/pluginHost';
import { emptyProject } from '../src/core/project/schema';
import type { SignalDefinition, SignalSample } from '../src/core/signal/signal';
import { InMemorySignalStore } from '../src/core/signal/signalStore';
import { finishSteps } from '../src/core/storage/steps';
import { clipTrajectoryEdges, trajectoryDisconnected } from '../src/core/trajectory/trajectory';
import { trajectoryAnalysisSteps, trajectorySourceFromSamples, type TrajectoryDataRequest } from '../src/core/trajectory/trajectoryData';
import { RawLogDocument } from '../src/extension/editors/rawLogDocument';
import { reportSeries } from '../src/extension/report/reportExporter';
import { trajectoryColors } from '../src/webview/shared/trajectoryColor';

const def = (id: string, canId: number, unit?: string, frame = String(canId)): SignalDefinition =>
  ({ id, name: id, unit, frameRef: { canId, extended: false }, source: { type: 'manual-can', frameDefinitionId: frame } });
const samples = (rows: readonly (readonly [number, number])[]): SignalSample[] => rows.map(([timestamp, value]) => ({ timestamp, value }));

test('GNSS excludes invalid positions and aligns signed IMU and altitude before the draw budget', () => {
  const store = new InMemorySignalStore();
  const x = def('Longitude', 103, 'deg'), y = def('Latitude', 103, 'deg'), z = def('Altitude', 104, 'm');
  const imu = def('AngularRateZ', 111, 'deg/s');
  const times = Array.from({ length: 60 }, (_, index) => index / 5);
  store.appendSeries(x, times.map(timestamp => ({ timestamp, value: 139 + timestamp / 1000 })));
  store.appendSeries(y, times.map(timestamp => ({ timestamp, value: 35 + timestamp / 1000 })));
  store.appendSeries(def('PositionValid', 103), times.map((timestamp, index) => ({ timestamp, value: index === 16 ? 0 : 1 })));
  store.appendSeries(z, times.map((time, index) => ({ timestamp: time + .000001, value: 100 + index })));
  store.appendSeries(def('AltitudeValid', 104), times.map((time, index) => ({ timestamp: time + .000001, value: index === 18 ? 0 : 1 })));
  store.appendSeries(imu, times.flatMap((time, index) => index >= 20 && index < 25 ? [] : [{ timestamp: time + .001, value: index < 30 ? -4 : 2 }]));
  store.appendSeries(def('ImuValid', 111), times.flatMap((time, index) => index >= 20 && index < 25 ? [] : [{ timestamp: time + .001, value: index === 27 ? 0 : 1 }]));
  const request: TrajectoryDataRequest = { axes: [{ id: 'drive', x: x.id, y: y.id, z: z.id }], coordinates: 'gnss', color: { mode: 'value', signalId: imu.id } };
  const [all] = finishSteps(store.trajectorySteps(request, 100));
  const [thinned] = finishSteps(store.trajectorySteps(request, 10));
  assert.equal(all.count, 58);
  assert.equal(thinned.count, 58);
  assert.ok(thinned.points.length <= 10);
  assert.deepEqual(thinned.colorRange, [-4, 2]);
  assert.equal(thinned.missingColor, true);
  assert.equal(all.points.find(point => point.timestamp === 3.2), undefined, 'PositionValid=0');
  assert.equal(all.points.find(point => point.timestamp === 3.6), undefined, 'AltitudeValid=0');
  assert.equal(all.points.find(point => point.timestamp === 4.2)?.colorValue, undefined, 'no IMU sample near the fix');
  assert.equal(all.points.find(point => point.timestamp === 5.4)?.colorValue, undefined, 'ImuValid=0');
  assert.equal(all.points.find(point => point.timestamp === 5.6)?.z, 128, 'nearest altitude at +1 µs, not the preceding frame');
  assert.equal(all.points.find(point => point.timestamp === 5.6)?.colorValue, -4);
  assert.equal(all.points.find(point => point.timestamp === 6.2)?.colorValue, 2);
  assert.ok(trajectoryDisconnected(all.points.find(point => point.timestamp === 3)!, all.points.find(point => point.timestamp === 3.4)!, true));
  assert.ok(trajectoryDisconnected(thinned.points[0], thinned.points.at(-1)!, true), 'a removed gap survives the draw budget');
  const [clip] = finishSteps(store.trajectorySteps(request, 100, { start: 3.21, end: 4 }));
  assert.equal(clipTrajectoryEdges(clip.points, { start: 3.21, end: 4 })[0].timestamp, 3.4, 'a clip edge does not recreate an invalid fix');
});

test('color scales distinguish signed, missing and categorical values without changing after thinning', () => {
  const store = new InMemorySignalStore();
  const x = def('x', 1, 'm'), y = def('y', 1, 'm'), z = def('z', 1, 'm');
  const state = def('Gear', 2);
  const rows = [[0, 0], [1, 1], [2, 2], [3, 2], [4, 2], [5, 50], [6, 51]] as const;
  store.appendSeries(x, samples(rows)); store.appendSeries(y, samples(rows)); store.appendSeries(z, samples(rows));
  store.appendSeries(state, [{ timestamp: 0, value: 1, valueLabel: 'Drive' }, { timestamp: 3.5, value: 2, valueLabel: 'Brake' }]);
  const request: TrajectoryDataRequest = { axes: [{ id: 'path', x: x.id, y: y.id, z: z.id }], coordinates: 'xyz', unit: 'm' };
  const [density] = finishSteps(store.trajectorySteps({ ...request, color: { mode: 'density' } }, 10));
  const [thinDensity] = finishSteps(store.trajectorySteps({ ...request, color: { mode: 'density' } }, 2));
  assert.deepEqual(density.colorRange, [2, 5]);
  assert.deepEqual(thinDensity.colorRange, density.colorRange);
  const [speed] = finishSteps(store.trajectorySteps({ ...request, color: { mode: 'velocity' } }, 10));
  assert.equal(speed.points[0].colorValue, undefined);
  assert.equal(speed.points[1].colorValue, Math.sqrt(3));
  assert.equal(speed.points[3].colorValue, 0);
  const [states] = finishSteps(store.trajectorySteps({ ...request, color: { mode: 'state', signalId: state.id } }, 2));
  assert.deepEqual(states.colorStates, [{ value: 1, label: 'Drive' }, { value: 2, label: 'Brake' }]);
  const colors = trajectoryColors({ mode: 'value', signalId: x.id }, [{ points: [
    { timestamp: 0, x: 0, y: 0, colorValue: -2 }, { timestamp: 1, x: 0, y: 0, colorValue: 3 }, { timestamp: 2, x: 0, y: 0 },
  ], colorRange: [-2, 3] }], x)!;
  assert.deepEqual(colors.entries.map(entry => entry.label), ['-2 m', '0 m', '3 m', 'No value']);
  assert.equal(new Set(colors.entries.map(entry => entry.color)).size, 4);
  assert.equal(trajectoryColors({ mode: 'velocity' }, [speed], undefined)?.title, 'Coordinate change per second');
});

test('full-resolution analysis yields in chunks, and report sources keep explicit inactive samples out', () => {
  const axis = { id: 'path', x: 'longitude', y: 'latitude' };
  const data = Array.from({ length: 20_000 }, (_, index): SignalSample =>
    ({ timestamp: index, value: 35 + index * 1e-5, ...(index === 16_383 ? { quality: 'missing' } : {}) }));
  const series = trajectorySourceFromSamples(data, 'deg', undefined);
  const steps = trajectoryAnalysisSteps(axis, { axes: [axis], coordinates: 'gnss', color: { mode: 'density' } }, () => series, 20);
  assert.equal(steps.next().done, false, 'a long analysis yields control between chunks');
  const result = finishSteps(steps);
  assert.equal(result.count, 19_999);
  assert.ok(result.points.length <= 20);
  assert.ok(trajectoryDisconnected(result.points[0], result.points.at(-1)!, true));
});

test('received frames with omitted multiplexed values separate GNSS segments and suppress stale colors in Visualize and reports', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'sigmixa-trajectory-activation-'));
  const file = path.join(root, 'drive.asc');
  const dbc = [
    'BO_ 512 Fix: 3 Vector__XXX',
    ' SG_ Mode M : 0|8@1+ (1,0) [0|255] "" Vector__XXX',
    ' SG_ Longitude m1 : 8|8@1+ (0.001,139) [139|140] "deg" Vector__XXX',
    ' SG_ Latitude m1 : 16|8@1+ (0.001,35) [35|36] "deg" Vector__XXX',
    'BO_ 513 Motion: 2 Vector__XXX',
    ' SG_ MotionMode M : 0|8@1+ (1,0) [0|255] "" Vector__XXX',
    ' SG_ AngularRateZ m1 : 8|8@1- (1,0) [-128|127] "deg/s" Vector__XXX',
  ].join('\n');
  const lines = ['base hex timestamps absolute'];
  for (let index = 0; index < 6; index++) {
    lines.push(`${index}.1 1 201 Rx d 2 ${index === 3 ? '00' : '01'} ${index < 3 ? 'fe' : '03'}`);
    lines.push(`${index}.2 1 200 Rx d 3 ${index === 1 ? '00' : '01'} 0${index} 0${index}`);
  }
  writeFileSync(file, lines.join('\n') + '\n');
  (vscode.workspace as any).workspaceFolders = [{ uri: vscode.Uri.file(root) }];
  (vscode.workspace as any).getWorkspaceFolder = () => vscode.workspace.workspaceFolders![0];
  const project = { ...emptyProject(), frames: importDbc(dbc).frames };
  const document = new RawLogDocument(vscode.Uri.file(file), file, project, 1, new PluginRegistry());
  try {
    await document.whenReady();
    const id = (name: string) => {
      const item = document.signalCatalog().find(item => item.name === name); assert.ok(item, name); return item.id;
    };
    const axis = { id: 'drive', x: id('Longitude'), y: id('Latitude') };
    const colorId = id('AngularRateZ');
    const request: TrajectoryDataRequest = { axes: [axis], coordinates: 'gnss', color: { mode: 'state', signalId: colorId } };
    const result = await document.trajectoryData(request); assert.ok(result);
    const [track] = result;
    assert.deepEqual(track.points.map(point => point.colorValue), [-2, -2, undefined, 3, 3]);
    assert.ok(trajectoryDisconnected(track.points[0], track.points[1], true));
    assert.ok(!trajectoryDisconnected(track.points[1], track.points[2], true));
    const signalIds = [axis.x, axis.y, colorId];
    const embedded = reportSeries(document, signalIds, undefined, new Set(signalIds));
    const embeddedSources = new Map(embedded.map(item => [item.signalId,
      trajectorySourceFromSamples(item.series.samples, item.series.definition.unit, undefined, undefined, item.trajectoryFrames)]));
    const report = finishSteps(trajectoryAnalysisSteps(axis, request, id => embeddedSources.get(id), 100));
    assert.deepEqual(report, track);
  } finally {
    document.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

const corpus = path.resolve('work/mdf4-samples');
const realLogs = path.join(corpus, 'css/Internal (CANedge GPS IMU)/LOG/0BFD7754/00000014');
const can9 = path.join(corpus, 'dbc/can9-database-01.09.dbc');
test('CANedge MF4 documents provide aligned GNSS and selectable IMU values on the normal trajectory request path', { skip: !existsSync(can9) || !existsSync(realLogs) }, async (context) => {
  const parsed = importDbc(decodeDbcBytes(readFileSync(can9)));
  const project = { ...emptyProject(), frames: parsed.frames.filter(frame => ['GnssPos', 'GnssAltitude', 'ImuData'].includes(frame.name)) };
  (vscode.workspace as any).workspaceFolders = [{ uri: vscode.Uri.file(corpus) }];
  (vscode.workspace as any).getWorkspaceFolder = () => vscode.workspace.workspaceFolders![0];
  const files = readdirSync(realLogs).filter(name => name.endsWith('.MF4')).sort();
  assert.equal(files.length, 3);
  const expected = [3352, 10540, 13804];
  for (const [index, name] of files.entries()) {
    const file = path.join(realLogs, name);
    const document = new RawLogDocument(vscode.Uri.file(file), file, project, 1, new PluginRegistry());
    try {
      await document.whenReady();
      assert.equal(document.readError, undefined);
      const id = (name: string) => { const item = document.signalCatalog().find(item => item.name === name); assert.ok(item, name); return item.id; };
      const pose = { id: 'geo', x: id('Longitude'), y: id('Latitude') };
      const tracks = await document.trajectoryData({ axes: [pose, { ...pose, id: '3d', z: id('Altitude') }], coordinates: 'gnss', color: { mode: 'value', signalId: id('AccelerationX') } });
      assert.ok(tracks);
      const [flat, elevated] = tracks;
      assert.equal(flat.count, expected[index]);
      assert.ok(elevated.count >= flat.count * .99);
      assert.ok(flat.points.length <= 10_000 && elevated.points.length <= 10_000);
      assert.ok(flat.points.some(point => (point.colorValue ?? 0) < 0) && flat.points.some(point => (point.colorValue ?? 0) > 0));
      const yawTracks = await document.trajectoryData({ axes: [pose], coordinates: 'gnss', color: { mode: 'value', signalId: id('AngularRateZ') } });
      assert.ok(yawTracks);
      const [yaw] = yawTracks;
      assert.deepEqual(yaw.colorRange, [0, 0]);
      context.diagnostic(`${name} · ${flat.count} fixes · ${elevated.count} with altitude · acceleration ${flat.colorRange?.join('…')} m/s²`);
    } finally { document.dispose(); }
  }
});

test('a trajectory of a frame sent on events is parted at the waits between events only when gaps are not connected', () => {
  const store = new InMemorySignalStore(); const x = def('X', 0x410, 'm'), y = def('Y', 0x410, 'm');
  // As sample/event-sending: three frames 50 ms apart, then a wait.
  const sends = [0, 4, 12, 12.4, 20, 28, 40]; const times = sends.flatMap((time) => [time, time + .05, time + .1]);
  for (const signal of [x, y]) store.appendSeries(signal, times.map((timestamp, index) => ({ timestamp, value: index })));
  const request: TrajectoryDataRequest = { axes: [{ id: 'path', x: x.id, y: y.id }] };
  const runs = (points: Parameters<typeof clipTrajectoryEdges>[0], connect: boolean) => points.reduce<number[]>((found, point, index) => { if (index && !trajectoryDisconnected(points[index - 1], point, connect)) found[found.length - 1]++; else found.push(1); return found; }, []);
  const [all] = finishSteps(store.trajectorySteps(request, 100));
  assert.deepEqual(runs(all.points, false), sends.map(() => 3)); assert.deepEqual(runs(all.points, true), [21]);
  assert.deepEqual([...new Set(all.points.map((point) => point.segment))], [0], 'a wait is no dropout');
  // Speeds, which stop at a dropout, are still found over a wait.
  const [speed] = finishSteps(store.trajectorySteps({ ...request, color: { mode: 'velocity' } }, 100)); assert.equal(speed.points.filter((point) => point.colorValue === undefined).length, 1);
  // The report finds the same from its embedded samples.
  const sources = new Map(store.seriesSlice([x.id, y.id], undefined, 1000).map((series) => [series.definition.id, trajectorySourceFromSamples(series.samples, 'm', undefined, undefined, undefined, (start, end) => series.waits!.some((wait) => wait.startTimestamp < end && wait.endTimestamp > start))]));
  const [report] = [finishSteps(trajectoryAnalysisSteps(request.axes[0], request, (id) => sources.get(id), 100))];
  assert.deepEqual(runs(report.points, false), sends.map(() => 3));
  // A Clip that starts and ends in a wait: no line is drawn over it from the Clip's edge.
  const bounds = { start: 2, end: 10 }; const [clip] = finishSteps(store.trajectorySteps(request, 100, bounds)); const edges = clipTrajectoryEdges(clip.points, bounds);
  assert.deepEqual(edges.map((point) => point.timestamp), [2, 4, 4.05, 4.1, 10]); assert.deepEqual(runs(edges, false), [1, 3, 1]); assert.deepEqual(runs(edges, true), [5]);
  // A periodic frame is parted at its dropout, as before.
  const periodic = new InMemorySignalStore(); const steady = Array.from({ length: 100 }, (_, index) => index * .1).filter((time) => time < 5 || time > 6);
  for (const signal of [x, y]) periodic.appendSeries(signal, steady.map((timestamp, index) => ({ timestamp, value: index })));
  const [path] = finishSteps(periodic.trajectorySteps(request, 1000)); assert.deepEqual(runs(path.points, false).length, 2); assert.equal(path.points.some((point) => point.waits !== undefined), false);
});

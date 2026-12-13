import test from 'node:test';
import assert from 'node:assert/strict';
import { altitudeHoldLimit, buildGnssPoints, geoReference, geoToLocal, gnssAxisMaps, gnssTrajectoryPoints, localToGeo, metersPerDegree, scaleBarLength, trajectoryCoordinatesFrom } from '../src/core/trajectory/trajectoryGeo';
import { axisMapValue, invertedAxisMap, trajectoryMappedAxisScale } from '../src/core/trajectory/trajectory';
import { comparisonTrajectoryAxes, comparisonTrajectorySeries, comparisonTrajectorySignalIds, setComparisonTrajectoryAxis, type ComparisonGraphDefinition } from '../src/core/project/comparison';
import { reportGraphs } from '../src/extension/report/reportGraphs';

const samples = (values: Array<[number, number]>) => values.map(([timestamp, value]) => ({ timestamp, value }));
const near = (actual: number, expected: number, tolerance: number) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`);

test('older settings and files without coordinates are XYZ', () => {
  assert.equal(trajectoryCoordinatesFrom(undefined), 'xyz'); assert.equal(trajectoryCoordinatesFrom('xyz'), 'xyz');
  assert.equal(trajectoryCoordinatesFrom('gnss'), 'gnss'); assert.equal(trajectoryCoordinatesFrom('GNSS'), 'xyz');
});

test('a degree is about 111 km north-south and shrinks east-west with latitude', () => {
  near(metersPerDegree(0).latitude, 110_574, 2); near(metersPerDegree(0).longitude, 111_320, 2);
  near(metersPerDegree(35).latitude, 110_941, 2); near(metersPerDegree(35).longitude, 91_290, 5);
  near(metersPerDegree(60).longitude, 55_800, 50);
});

test('positions go to metres east and north of the middle of their extent and back', () => {
  const reference = geoReference([{ latitude: 35.6, longitude: 139.7 }, { latitude: 35.7, longitude: 139.9 }]);
  near(reference.latitude, 35.65, 1e-12); near(reference.longitude, 139.8, 1e-12);
  const east = geoToLocal(35.65, 139.81, reference); near(east.x, .01 * reference.metersPerDegreeLongitude, 1e-6); near(east.y, 0, 1e-9);
  const north = geoToLocal(35.66, 139.8, reference); near(north.x, 0, 1e-9); near(north.y, .01 * reference.metersPerDegreeLatitude, 1e-6);
  // About 1.1 km per 0.01° north here, and 0.9 km per 0.01° east.
  near(north.y, 1109.6, 1); near(east.x, 905.6, 1);
  const back = localToGeo(east.x, north.y, reference); near(back.latitude, 35.66, 1e-12); near(back.longitude, 139.81, 1e-12);
  // The axes read the plotted metres as degrees.
  const maps = gnssAxisMaps(reference); near(axisMapValue(east.x, maps.x), 139.81, 1e-12); near(axisMapValue(north.y, maps.y), 35.66, 1e-12);
  assert.deepEqual(geoReference([]), { latitude: 0, longitude: 0, metersPerDegreeLatitude: metersPerDegree(0).latitude, metersPerDegreeLongitude: metersPerDegree(0).longitude });
});

test('latitude and longitude pair at their shared times; out-of-range positions are left out', () => {
  const latitude = samples([[0, 35], [1, 35.001], [2, 95], [3, 35.003]]); const longitude = samples([[0, 139], [1, 139.001], [2, 139.002], [3, 200], [4, 139.004]]);
  const { points, outOfRange } = buildGnssPoints(latitude, longitude, undefined);
  assert.deepEqual(points.map((point) => [point.timestamp, point.latitude, point.longitude]), [[0, 35, 139], [1, 35.001, 139.001]]);
  assert.equal(outOfRange, 2);
  assert.deepEqual(buildGnssPoints([{ timestamp: 0, value: 35, quality: 'missing' }], samples([[0, 139]]), undefined).points, []);
});

test('an altitude from another frame is the last one received, and too old or invalid leaves the position out', () => {
  const latitude = samples([[0, 35], [.1, 35], [.2, 35], [.3, 35], [.4, 35], [1.5, 35]]); const longitude = samples([[0, 139], [.1, 139], [.2, 139], [.3, 139], [.4, 139], [1.5, 139]]);
  // Altitude at 0.05 s, 0.25 s and 0.45 s (every 0.2 s: held up to 0.6 s), then nothing until 1.5 s.
  const altitude = [{ timestamp: .05, value: 40 }, { timestamp: .25, value: 41 }, { timestamp: .45, value: 42, quality: 'invalid' as const }];
  near(altitudeHoldLimit(altitude), .6, 1e-12);
  const { points } = buildGnssPoints(latitude, longitude, altitude);
  // 0 s has no altitude yet; 0.1/0.2 s hold 40, 0.3/0.4 s hold 41; 1.5 s holds the invalid 42 from 0.45 s, too old anyway.
  assert.deepEqual(points.map((point) => [point.timestamp, point.altitude]), [[.1, 40], [.2, 40], [.3, 41], [.4, 41]]);
  assert.equal(altitudeHoldLimit(samples([[3, 1]])), 1); assert.equal(altitudeHoldLimit([]), 1);
});

test('GNSS points are drawn in metres, with the altitude up on Z', () => {
  const reference = geoReference([{ latitude: 35, longitude: 139 }, { latitude: 35.002, longitude: 139.002 }]);
  const [first, second] = gnssTrajectoryPoints([{ timestamp: 0, latitude: 35, longitude: 139, altitude: 10 }, { timestamp: 1, latitude: 35.002, longitude: 139.002, carried: true }], reference);
  near(first.x, -.001 * reference.metersPerDegreeLongitude, 1e-6); near(first.y, -.001 * reference.metersPerDegreeLatitude, 1e-6); assert.equal(first.z, 10);
  assert.equal(second.z, undefined); assert.equal(second.carried, true);
});

test('mapped axis ticks are round in the values shown: Signal values, inverted values or degrees', () => {
  const plain = trajectoryMappedAxisScale([0, 10], invertedAxisMap(false)); assert.deepEqual(plain.labels, plain.ticks);
  const inverted = trajectoryMappedAxisScale([-10, 0], invertedAxisMap(true)); assert.deepEqual(inverted.labels, inverted.ticks.map((tick) => tick === 0 ? 0 : -tick));
  const reference = geoReference([{ latitude: 35.68, longitude: 139.76 }, { latitude: 35.69, longitude: 139.77 }]);
  const maps = gnssAxisMaps(reference); const north = [geoToLocal(35.68, 139.76, reference).y, geoToLocal(35.69, 139.77, reference).y];
  const scale = trajectoryMappedAxisScale(north, maps.y);
  assert.ok(scale.labels.length >= 2);
  for (const [index, label] of scale.labels.entries()) { near(axisMapValue(scale.ticks[index], maps.y), label, 1e-9); near(label * 1000, Math.round(label * 1000), 1e-6); }
  assert.ok(scale.minimum <= north[0] && scale.maximum >= north[1]);
});

test('the scale bar is a round 1, 2 or 5 metres length that fits', () => {
  assert.deepEqual(scaleBarLength(1, 140), { meters: 100, pixels: 100, label: '100 m' });
  assert.deepEqual(scaleBarLength(.1, 140), { meters: 1000, pixels: 100, label: '1 km' });
  assert.equal(scaleBarLength(.05, 140)?.label, '2 km'); assert.equal(scaleBarLength(3, 140)?.label, '20 m');
  assert.equal(scaleBarLength(200, 140)?.label, '50 cm'); assert.equal(scaleBarLength(0, 140), undefined); assert.equal(scaleBarLength(1e6, 140), undefined);
});

test('a comparison trajectory keeps its XYZ and GNSS Signals apart and shows those of its coordinates', () => {
  let graph: ComparisonGraphDefinition = { id: 'g', kind: 'trajectory', name: 'Path', signalIds: [] };
  graph = setComparisonTrajectoryAxis(graph, 0, 'x', 'px'); graph = setComparisonTrajectoryAxis(graph, 0, 'y', 'py');
  assert.deepEqual(graph.signalIds, ['px', 'py']);
  // Switching to GNSS shows no Signals yet; setting them leaves X/Y as they were.
  graph = { ...graph, trajectoryCoordinates: 'gnss' }; assert.deepEqual(comparisonTrajectorySignalIds(graph), []);
  graph = setComparisonTrajectoryAxis(graph, 0, 'y', 'lat'); graph = setComparisonTrajectoryAxis(graph, 0, 'x', 'lon'); graph = setComparisonTrajectoryAxis(graph, 0, 'z', 'alt');
  assert.deepEqual(graph.gnssAxes, { latitude: 'lat', longitude: 'lon', altitude: 'alt' }); assert.deepEqual(graph.axes, { x: 'px', y: 'py' });
  assert.deepEqual(graph.signalIds, ['lon', 'lat', 'alt']);
  assert.deepEqual(comparisonTrajectoryAxes(graph, comparisonTrajectorySeries(graph)[0]), { x: 'lon', y: 'lat', z: 'alt' });
  // And back: XYZ finds its Signals again.
  const back = { ...graph, trajectoryCoordinates: 'xyz' as const }; assert.deepEqual(comparisonTrajectorySignalIds(back), ['px', 'py']);
  // Several series: each keeps both kinds.
  const overlaid: ComparisonGraphDefinition = { id: 'o', kind: 'trajectory', name: 'Two', signalIds: [], trajectoryCoordinates: 'gnss', trajectorySeries: [{ id: 'a', name: 'A', color: '#111111', axes: { x: 'ax', y: 'ay' } }, { id: 'b', name: 'B', color: '#222222', axes: {} }] };
  const set = setComparisonTrajectoryAxis(setComparisonTrajectoryAxis(overlaid, 1, 'y', 'blat'), 1, 'x', 'blon');
  assert.deepEqual(set.trajectorySeries?.map((series) => [series.axes, series.gnssAxes]), [[{ x: 'ax', y: 'ay' }, undefined], [{}, { latitude: 'blat', longitude: 'blon' }]]);
  assert.deepEqual(set.signalIds, ['blon', 'blat']);
});

test('a GNSS trajectory saved in Visualize comes back the same and reaches a report with its map setting', () => {
  const settings = { trajectoryCoordinates: 'gnss', trajectoryShowMap: true, trajectorySeries: [
    { id: 'car', name: 'Car', xId: 'x', yId: 'y', latitudeId: 'lat', longitudeId: 'lon', altitudeId: 'alt' },
    { id: 'drone', name: 'Drone', latitudeId: 'dlat', longitudeId: 'dlon' },
    { id: 'xyz-only', name: 'XYZ only', xId: 'x2', yId: 'y2' },
  ] };
  // The view state is saved as JSON: the added fields survive, and nothing else changes.
  const saved = JSON.parse(JSON.stringify({ visualizeViews: [{ id: 't', kind: 'trajectory', name: 'Route', settings }] }));
  assert.deepEqual(saved.visualizeViews[0].settings, settings);
  const [graph] = reportGraphs(saved);
  assert.equal(graph.trajectoryCoordinates, 'gnss'); assert.equal(graph.showMap, true);
  assert.deepEqual(graph.trajectorySeries?.map((series) => [series.name, series.gnssAxes]), [['Car', { latitude: 'lat', longitude: 'lon', altitude: 'alt' }], ['Drone', { latitude: 'dlat', longitude: 'dlon', altitude: undefined }]]);
  assert.deepEqual(graph.signalIds, ['lat', 'lon', 'alt', 'dlat', 'dlon']);
  // The same view in XYZ still reads its X/Y Signals, as files without the new fields do.
  const [xyz] = reportGraphs({ visualizeViews: [{ id: 't', kind: 'trajectory', name: 'Route', settings: { ...settings, trajectoryCoordinates: undefined } }] });
  assert.equal(xyz.trajectoryCoordinates, undefined); assert.equal(xyz.showMap, undefined); assert.deepEqual(xyz.signalIds, ['x', 'y', 'x2', 'y2']);
});

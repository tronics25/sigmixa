import test from 'node:test';
import assert from 'node:assert/strict';
import { affineFromPoints, applyAffine, invertAffine, osmTilesInView } from '../src/core/map/mapGeometry';
import { OSM_MAX_TILES_PER_VIEW, latitudeToTileY, longitudeToTileX, osmTileKey, tileXToLongitude, tileYToLatitude, visibleOsmTiles } from '../src/core/map/osmTiles';
import { projectPoint3d } from '../src/core/trajectory/trajectory';
import { geoReference, geoToLocal, localToGeo } from '../src/core/trajectory/trajectoryGeo';
import { groundMapFrame } from '../src/webview/shared/osmTileLayer';
import { gnssOutOfRangeWarning } from '../src/webview/shared/trajectoryLabels';

const near = (actual: number, expected: number, tolerance = 1e-9) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`);
const viewport = { left: 0, top: 0, width: 800, height: 500 };

test('a tile is laid on the screen by the transform that takes its corners to their projected places', () => {
  // Three corners decide the plane; the fourth lands where the projection puts it, since an orthographic view is linear.
  const project = (x: number, y: number) => projectPoint3d({ x, y, z: -3 }, { yaw: .7, pitch: .5, zoom: 2, panX: 1, panY: -2 });
  const plane = affineFromPoints(project(0, 0), project(256, 0), project(0, 256), 256, 256);
  for (const [u, v] of [[0, 0], [256, 0], [0, 256], [256, 256], [100, 30]]) { const point = applyAffine(plane, u, v); const expected = project(u, v); near(point.x, expected.x); near(point.y, expected.y); }
  const back = invertAffine(plane)!; const point = applyAffine(back, ...Object.values(applyAffine(plane, 40, 70)) as [number, number]); near(point.x, 40); near(point.y, 70);
  // Edge-on, the ground covers no area: there is no way back.
  assert.equal(invertAffine(affineFromPoints({ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 })), undefined);
});

test('from straight above the tiles in view are those of the area, as in 2D', () => {
  const bounds = { west: 139.76, east: 139.775, south: 35.675, north: 35.685 };
  const toScreen = (latitude: number, longitude: number) => ({ x: (longitude - bounds.west) / (bounds.east - bounds.west) * viewport.width, y: (bounds.north - latitude) / (bounds.north - bounds.south) * viewport.height });
  const corners = [{ latitude: bounds.north, longitude: bounds.west }, { latitude: bounds.north, longitude: bounds.east }, { latitude: bounds.south, longitude: bounds.east }, { latitude: bounds.south, longitude: bounds.west }];
  const inView = osmTilesInView(corners, 16, toScreen, viewport); const flat = visibleOsmTiles(bounds, 16);
  assert.equal(inView.zoom, flat.zoom); assert.deepEqual(inView.tiles.map(osmTileKey).sort(), flat.tiles.map(osmTileKey).sort());
});

test('seen at an angle, only the tiles of the ground on screen are asked for, from a coarser level when it reaches far', () => {
  const geo = geoReference([{ latitude: 35.68, longitude: 139.76 }, { latitude: 35.69, longitude: 139.77 }]);
  const view = { yaw: .6, pitch: .35, zoom: 1, panX: 0, panY: 0 }; const scale = .5;
  const project = (x: number, y: number, z: number) => { const value = projectPoint3d({ x, y, z }, view); return { x: 400 + value.x * scale, y: 250 - value.y * scale }; };
  const frame = groundMapFrame(project, 0, geo, viewport)!;
  // The frame goes from the ground to the screen and back.
  const local = geoToLocal(35.684, 139.765, geo); const screen = project(local.x, local.y, 0); const position = frame.toScreen(35.684, 139.765);
  near(position.x, screen.x, 1e-6); near(position.y, screen.y, 1e-6); const ground = frame.fromScreen(screen.x, screen.y); near(ground.latitude, 35.684, 1e-9); near(ground.longitude, 139.765, 1e-9);
  near(frame.pixelsPerMeter, scale, 1e-9);
  const corners = [frame.fromScreen(0, 0), frame.fromScreen(800, 0), frame.fromScreen(800, 500), frame.fromScreen(0, 500)];
  const { zoom, tiles } = osmTilesInView(corners, 17, frame.toScreen, viewport);
  assert.ok(tiles.length > 0 && tiles.length <= OSM_MAX_TILES_PER_VIEW, `${tiles.length} tiles`);
  // Every tile asked for shows on screen; the tile under the middle of the screen is among them.
  const centre = frame.fromScreen(400, 250); assert.ok(tiles.some((tile) => tile.x === Math.floor(longitudeToTileX(centre.longitude, zoom)) && tile.y === Math.floor(latitudeToTileY(centre.latitude, zoom))));
  for (const tile of tiles) {
    const outline = [[tile.x, tile.y], [tile.x + 1, tile.y], [tile.x + 1, tile.y + 1], [tile.x, tile.y + 1]].map(([x, y]) => frame.toScreen(tileYToLatitude(y, zoom), tileXToLongitude(x, zoom)));
    assert.ok(Math.max(...outline.map((point) => point.x)) >= 0 && Math.min(...outline.map((point) => point.x)) <= 800 && Math.max(...outline.map((point) => point.y)) >= 0 && Math.min(...outline.map((point) => point.y)) <= 500);
  }
  // Fewer than the box around the ground in view: the corners of that box are off screen and not asked for.
  const west = Math.min(...corners.map((corner) => corner.longitude)); const east = Math.max(...corners.map((corner) => corner.longitude)); const south = Math.min(...corners.map((corner) => corner.latitude)); const north = Math.max(...corners.map((corner) => corner.latitude));
  const box = (Math.floor(longitudeToTileX(east, zoom)) - Math.floor(longitudeToTileX(west, zoom)) + 1) * (Math.floor(latitudeToTileY(south, zoom)) - Math.floor(latitudeToTileY(north, zoom)) + 1);
  assert.ok(tiles.length < box, `${tiles.length} of ${box}`);
  // Looking almost level, the ground reaches far: a coarser level keeps the tiles within the limit.
  const low = { ...view, pitch: .05 }; const lowProject = (x: number, y: number, z: number) => { const value = projectPoint3d({ x, y, z }, low); return { x: 400 + value.x * scale, y: 250 - value.y * scale }; };
  const lowFrame = groundMapFrame(lowProject, 0, geo, viewport)!;
  const far = osmTilesInView([lowFrame.fromScreen(0, 0), lowFrame.fromScreen(800, 0), lowFrame.fromScreen(800, 500), lowFrame.fromScreen(0, 500)], 17, lowFrame.toScreen, viewport);
  assert.ok(far.zoom < zoom && far.tiles.length <= OSM_MAX_TILES_PER_VIEW, `${far.zoom}: ${far.tiles.length}`);
  // Level, the ground is edge-on: no map.
  assert.equal(groundMapFrame((x, y, z) => { const value = projectPoint3d({ x, y, z }, { ...view, pitch: 0 }); return { x: value.x, y: -value.y }; }, 0, geo, viewport), undefined);
  assert.ok(localToGeo(0, 0, geo).latitude === geo.latitude);
});

test('the out-of-range warning says how many positions were left out', () => {
  assert.equal(gnssOutOfRangeWarning(3), '3 positions outside the latitude/longitude range were not drawn.');
});

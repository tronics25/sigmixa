import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as vscode from 'vscode';
import { OSM_DEFAULT_TILE_LIFETIME_MS, OSM_MAX_TILES_PER_VIEW, OsmTileQueue, isOsmTile, latitudeToTileY, longitudeToTileX, osmTileCacheEntry, osmTileKey, osmTileRequestHeaders, osmTileUrl, osmTileZoom, osmUserAgent, tileXToLongitude, tileYToLatitude, visibleOsmTiles } from '../src/core/map/osmTiles';
import { OSM_CONSENT_KEY, OsmConsentGate, requestOsmConsent, type OsmConsentStore } from '../src/core/map/osmConsent';
import { OsmTileService } from '../src/extension/map/osmTileService';

const near = (actual: number, expected: number, tolerance: number) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`);

test('tile numbers follow Web Mercator, as OpenStreetMap numbers its tiles', () => {
  // Tokyo Station at zoom 16 is tile 58211/25806 (x = (lon + 180) / 360 · 2^z).
  assert.equal(Math.floor(longitudeToTileX(139.7671, 16)), 58211); assert.equal(Math.floor(latitudeToTileY(35.6812, 16)), 25806);
  assert.equal(longitudeToTileX(-180, 3), 0); assert.equal(longitudeToTileX(0, 3), 4); near(latitudeToTileY(0, 3), 4, 1e-12);
  for (const [x, y, z] of [[3, 5, 4], [58210, 25806, 16]]) { near(longitudeToTileX(tileXToLongitude(x, z), z), x, 1e-9); near(latitudeToTileY(tileYToLatitude(y, z), z), y, 1e-9); }
  assert.equal(osmTileUrl({ z: 16, x: 58210, y: 25806 }), 'https://tile.openstreetmap.org/16/58210/25806.png');
  assert.equal(isOsmTile({ z: 2, x: 3, y: 0 }), true); assert.equal(isOsmTile({ z: 2, x: 4, y: 0 }), false); assert.equal(isOsmTile({ z: 20, x: 0, y: 0 }), false); assert.equal(isOsmTile({ z: 1.5, x: 0, y: 0 }), false);
});

test('the zoom level matches the screen scale', () => {
  // At the equator a zoom-0 tile pixel covers about 156.5 km; zoom 17 about 1.19 m.
  assert.equal(osmTileZoom(1 / 1.194, 0), 17); assert.equal(osmTileZoom(1 / 156_543, 0), 0);
  // Further north a tile pixel covers fewer metres (cos latitude), so the same screen scale takes a coarser level.
  assert.equal(osmTileZoom(1 / 1.194, 60), 16); assert.equal(osmTileZoom(1e6, 0), 19); assert.equal(osmTileZoom(0, 0), 0);
});

test('only the tiles the view covers are asked for, and a large area from a coarser level', () => {
  const bounds = { west: 139.760, east: 139.775, south: 35.675, north: 35.685 };
  const { zoom, tiles } = visibleOsmTiles(bounds, 16);
  assert.equal(zoom, 16);
  const columns = [Math.floor(longitudeToTileX(bounds.west, 16)), Math.floor(longitudeToTileX(bounds.east, 16))]; const rows = [Math.floor(latitudeToTileY(bounds.north, 16)), Math.floor(latitudeToTileY(bounds.south, 16))];
  // Exactly the covering tiles: none around them (no prefetch).
  assert.equal(tiles.length, (columns[1] - columns[0] + 1) * (rows[1] - rows[0] + 1));
  for (const tile of tiles) { assert.ok(tile.x >= columns[0] && tile.x <= columns[1]); assert.ok(tile.y >= rows[0] && tile.y <= rows[1]); }
  assert.equal(new Set(tiles.map(osmTileKey)).size, tiles.length);
  const wide = visibleOsmTiles({ west: 139, east: 141, south: 35, north: 36.5 }, 16);
  assert.ok(wide.zoom < 16); assert.ok(wide.tiles.length <= OSM_MAX_TILES_PER_VIEW); assert.ok(wide.tiles.length > 0);
  assert.deepEqual(visibleOsmTiles({ west: Number.NaN, east: 1, south: 0, north: 1 }, 5).tiles, []);
  assert.deepEqual(visibleOsmTiles({ west: -180, east: 180, south: -85, north: 85 }, 0).tiles, [{ z: 0, x: 0, y: 0 }]);
});

test('a tile is kept as long as its headers allow, else 7 days', () => {
  const now = 1_000_000;
  assert.deepEqual(osmTileCacheEntry({ cacheControl: 'public, max-age=3600', etag: '"a"' }, now), { store: true, freshUntil: now + 3_600_000, etag: '"a"' });
  assert.equal(osmTileCacheEntry({ expires: 'Thu, 01 Jan 2026 01:00:00 GMT', date: 'Thu, 01 Jan 2026 00:00:00 GMT' }, now).freshUntil, now + 3_600_000);
  assert.equal(osmTileCacheEntry({}, now).freshUntil, now + OSM_DEFAULT_TILE_LIFETIME_MS); assert.equal(OSM_DEFAULT_TILE_LIFETIME_MS, 7 * 24 * 3600 * 1000);
  assert.equal(osmTileCacheEntry({ cacheControl: 'no-store' }, now).store, false);
  // no-cache: kept, but revalidated before it is used again.
  assert.deepEqual(osmTileCacheEntry({ cacheControl: 'no-cache', lastModified: 'x' }, now), { store: true, freshUntil: now, lastModified: 'x' });
});

test('requests carry SigMixa\'s own User-Agent and only validators, never a cache bypass', () => {
  assert.equal(osmUserAgent('2.6.0'), 'SigMixa/2.6.0 (+https://github.com/tronics25/sigmixa)');
  assert.doesNotMatch(osmUserAgent('2.6.0'), /@/);
  assert.deepEqual(osmTileRequestHeaders('2.6.0'), { 'User-Agent': 'SigMixa/2.6.0 (+https://github.com/tronics25/sigmixa)' });
  const headers = osmTileRequestHeaders('2.6.0', { freshUntil: 0, etag: '"e"', lastModified: 'Mon, 01 Jan 2024 00:00:00 GMT' });
  assert.deepEqual(Object.keys(headers).sort(), ['If-Modified-Since', 'If-None-Match', 'User-Agent']);
  assert.ok(!Object.keys(headers).some((name) => /cache-control|pragma/i.test(name)));
});

test('the queue fetches only what views show now, two at a time, each tile once', () => {
  const queue = new OsmTileQueue<string>(2); const tile = (x: number) => ({ z: 10, x, y: 0 });
  queue.want('a', [tile(1), tile(2), tile(3)]); queue.want('b', [tile(2), tile(4)]);
  assert.deepEqual(queue.next(), tile(1)); assert.deepEqual(queue.next(), tile(2)); assert.equal(queue.next(), undefined); assert.equal(queue.runningCount, 2);
  assert.deepEqual(queue.clientsOf(tile(2)).sort(), ['a', 'b']);
  // View a scrolled: tile 3 is no longer wanted and is never fetched.
  queue.want('a', [tile(5)]); queue.done(tile(1)); queue.done(tile(2));
  const rest: string[] = []; for (let next = queue.next(); next; next = queue.next()) { rest.push(osmTileKey(next)); queue.done(next); }
  assert.deepEqual(rest.sort(), ['10/4/0', '10/5/0']);
  queue.want('a', [tile(6)]); queue.want('a', []); assert.equal(queue.next(), undefined);
});

test('consent is asked once, remembered when given, and asked again after a cancel', async () => {
  const values = new Map<string, unknown>(); const store: OsmConsentStore = { get: (key) => values.get(key), update: async (key, value) => { values.set(key, value); } } as OsmConsentStore;
  let asked = 0;
  assert.equal(await requestOsmConsent(store, async () => { asked++; return false; }), false);
  assert.equal(values.has(OSM_CONSENT_KEY), false);
  assert.equal(await requestOsmConsent(store, async () => { asked++; return true; }), true);
  assert.equal(values.get(OSM_CONSENT_KEY), true);
  assert.equal(await requestOsmConsent(store, async () => { asked++; return false; }), true);
  assert.equal(asked, 2);
});

test('the OSM service replies from its PNG cache for the latest viewport and drops a closed view', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sigmixa-osm-'));
  const tile = { z: 1, x: 0, y: 0 };
  const other = { z: 1, x: 0, y: 1 };
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a2xoAAAAASUVORK5CYII=';
  try {
    const cache = path.join(root, 'osm-tiles', '1', '0');
    await mkdir(cache, { recursive: true });
    for (const item of [tile, other]) {
      await writeFile(path.join(cache, `${item.y}.png`), Buffer.from(png, 'base64'));
      await writeFile(path.join(cache, `${item.y}.json`), JSON.stringify({ freshUntil: Date.now() + 60_000 }));
    }
    const state = { get: () => true } as unknown as vscode.Memento;
    const service = new OsmTileService(vscode.Uri.file(root), '2.7.0', state);
    const delivered: [string, string | undefined][] = [];
    const client = { deliver: (item: typeof tile, data: string | undefined) => delivered.push([osmTileKey(item), data]) };
    await Promise.all([service.want(client, [tile]), service.want(client, [other])]);
    assert.deepEqual(delivered, [['1/0/1', png]]);
    const closing = service.want(client, [tile]);
    service.forget(client);
    await closing;
    assert.deepEqual(delivered, [['1/0/1', png]]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a map saved as on asks before its first tile, once; after a no only the checkbox asks again', async () => {
  const values = new Map<string, unknown>(); const store = { get: (key: string) => values.get(key), update: async (key: string, value: unknown) => { values.set(key, value); } } as OsmConsentStore;
  let asked = 0; let answer = false; let release: () => void = () => undefined;
  const gate = new OsmConsentGate(store, () => new Promise<boolean>((resolve) => { asked++; release = () => resolve(answer); }));
  // Three views ask for tiles at once: one question.
  const waiting = [gate.allowed(), gate.allowed(), gate.allowed()]; release();
  assert.deepEqual(await Promise.all(waiting), [false, false, false]); assert.equal(asked, 1);
  // Declined: later tile requests are refused without asking.
  assert.equal(await gate.allowed(), false); assert.equal(asked, 1);
  // The user turns the map on: asked again; agreed, it is remembered and nothing more is asked.
  answer = true; const turnedOn = gate.request(); release(); assert.equal(await turnedOn, true); assert.equal(asked, 2);
  assert.equal(values.get(OSM_CONSENT_KEY), true); assert.equal(await gate.allowed(), true); assert.equal(asked, 2);
});

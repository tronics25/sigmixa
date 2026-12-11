/**
 * OpenStreetMap's standard tiles under a GNSS trajectory, by the OSM Foundation's tile usage policy
 * (https://operations.osmfoundation.org/policies/tiles/): this one tile URL, an application User-Agent with a contact,
 * the attribution always shown, HTTP caching honoured (7 days when the response says nothing), and only the tiles in
 * view requested, never ahead of the view or in bulk.
 */
export const OSM_TILE_URL_TEMPLATE = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
export const OSM_ATTRIBUTION = '© OpenStreetMap contributors';
export const OSM_COPYRIGHT_URL = 'https://www.openstreetmap.org/copyright';
export const OSM_CONTACT_URL = 'https://github.com/tronics25/sigmixa';
export const OSM_MAX_ZOOM = 19;
export const OSM_TILE_SIZE = 256;
/** Web Mercator stops short of the poles. */
const MAX_LATITUDE = 85.05112878;
/** When the response gives no lifetime, a tile is kept this long, as the policy asks. */
export const OSM_DEFAULT_TILE_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
/** Tiles fetched at the same time, all views together. */
export const OSM_MAX_CONCURRENT_REQUESTS = 2;
/** Most tiles one view asks for: a larger area is shown from a coarser zoom level instead. */
export const OSM_MAX_TILES_PER_VIEW = 48;

export interface OsmTile { readonly z: number; readonly x: number; readonly y: number }
export const osmTileKey = (tile: OsmTile): string => `${tile.z}/${tile.x}/${tile.y}`;
export function isOsmTile(value: unknown): value is OsmTile {
  if (!value || typeof value !== 'object') return false; const { z, x, y } = value as Record<string, unknown>;
  if (!Number.isInteger(z) || !Number.isInteger(x) || !Number.isInteger(y)) return false;
  const size = 2 ** (z as number); return (z as number) >= 0 && (z as number) <= OSM_MAX_ZOOM && (x as number) >= 0 && (x as number) < size && (y as number) >= 0 && (y as number) < size;
}
export function osmTileUrl(tile: OsmTile): string { return OSM_TILE_URL_TEMPLATE.replace('{z}', String(tile.z)).replace('{x}', String(tile.x)).replace('{y}', String(tile.y)); }
/** The application's own, stable User-Agent: name, version and where to reach its authors (no personal address). */
export function osmUserAgent(version: string): string { return `SigMixa/${version} (+${OSM_CONTACT_URL})`; }

/** Fractional tile column and row of a position at zoom `z`. */
export function longitudeToTileX(longitude: number, z: number): number { return (longitude + 180) / 360 * 2 ** z; }
export function latitudeToTileY(latitude: number, z: number): number {
  const phi = Math.max(-MAX_LATITUDE, Math.min(MAX_LATITUDE, latitude)) * Math.PI / 180;
  return (1 - Math.log(Math.tan(phi) + 1 / Math.cos(phi)) / Math.PI) / 2 * 2 ** z;
}
export function tileXToLongitude(x: number, z: number): number { return x / 2 ** z * 360 - 180; }
export function tileYToLatitude(y: number, z: number): number { return Math.atan(Math.sinh(Math.PI * (1 - 2 * y / 2 ** z))) * 180 / Math.PI; }

/** The zoom level whose tile pixels are closest to the screen's at this scale (pixels per metre, at this latitude). */
export function osmTileZoom(pixelsPerMeter: number, latitude: number): number {
  const metersPerTilePixelAtZero = 2 * Math.PI * 6_378_137 * Math.cos(Math.max(-MAX_LATITUDE, Math.min(MAX_LATITUDE, latitude)) * Math.PI / 180) / OSM_TILE_SIZE;
  const zoom = Math.round(Math.log2(metersPerTilePixelAtZero * pixelsPerMeter));
  return Number.isFinite(zoom) ? Math.max(0, Math.min(OSM_MAX_ZOOM, zoom)) : 0;
}

/**
 * The tiles covering an area (degrees) at zoom `z`, and no others: nothing around it is asked for ahead of time. An
 * area that would need more than `OSM_MAX_TILES_PER_VIEW` tiles is covered from a coarser zoom level.
 */
export function visibleOsmTiles(bounds: { readonly west: number; readonly east: number; readonly south: number; readonly north: number }, z: number): { readonly zoom: number; readonly tiles: readonly OsmTile[] } {
  if (![bounds.west, bounds.east, bounds.south, bounds.north].every(Number.isFinite) || bounds.west > bounds.east || bounds.south > bounds.north) return { zoom: z, tiles: [] };
  for (let zoom = Math.max(0, Math.min(OSM_MAX_ZOOM, Math.round(z))); ; zoom--) {
    const last = 2 ** zoom - 1; const clamp = (value: number) => Math.max(0, Math.min(last, Math.floor(value)));
    const left = clamp(longitudeToTileX(Math.max(-180, bounds.west), zoom)); const right = clamp(longitudeToTileX(Math.min(180, bounds.east), zoom) - 1e-9);
    const top = clamp(latitudeToTileY(bounds.north, zoom)); const bottom = clamp(latitudeToTileY(bounds.south, zoom) - 1e-9);
    const count = (right - left + 1) * (bottom - top + 1);
    if (count <= OSM_MAX_TILES_PER_VIEW || zoom === 0) {
      const tiles: OsmTile[] = []; for (let y = top; y <= bottom; y++) for (let x = left; x <= right; x++) tiles.push({ z: zoom, x, y });
      return { zoom, tiles };
    }
  }
}

/** What is kept of a fetched tile to reuse it: until when it is fresh, and what to revalidate it with afterwards. */
export interface OsmTileCacheEntry { readonly freshUntil: number; readonly etag?: string; readonly lastModified?: string }

/**
 * How long a response may be reused, from its headers: Cache-Control max-age first, then Expires, else 7 days.
 * `store` is false for no-store; no-cache keeps it, to be revalidated before each use.
 */
export function osmTileCacheEntry(headers: { readonly cacheControl?: string; readonly expires?: string; readonly date?: string; readonly etag?: string; readonly lastModified?: string }, now: number): OsmTileCacheEntry & { readonly store: boolean } {
  const directives = (headers.cacheControl ?? '').toLowerCase().split(',').map((part) => part.trim());
  const validators = { ...(headers.etag ? { etag: headers.etag } : {}), ...(headers.lastModified ? { lastModified: headers.lastModified } : {}) };
  if (directives.includes('no-store')) return { store: false, freshUntil: now, ...validators };
  if (directives.includes('no-cache')) return { store: true, freshUntil: now, ...validators };
  const maxAge = directives.map((part) => /^max-age=(\d+)$/.exec(part)?.[1]).find((value) => value !== undefined);
  if (maxAge !== undefined) return { store: true, freshUntil: now + Number(maxAge) * 1000, ...validators };
  const expires = headers.expires ? Date.parse(headers.expires) : NaN;
  if (Number.isFinite(expires)) { const date = headers.date ? Date.parse(headers.date) : NaN; return { store: true, freshUntil: now + Math.max(0, expires - (Number.isFinite(date) ? date : now)), ...validators }; }
  return { store: true, freshUntil: now + OSM_DEFAULT_TILE_LIFETIME_MS, ...validators };
}

/** The request headers: the User-Agent, and for a stale cached tile its validators. Never a header that asks to bypass caches. */
export function osmTileRequestHeaders(version: string, cached?: OsmTileCacheEntry): Record<string, string> {
  return { 'User-Agent': osmUserAgent(version), ...(cached?.etag ? { 'If-None-Match': cached.etag } : {}), ...(cached?.lastModified ? { 'If-Modified-Since': cached.lastModified } : {}) };
}

/**
 * The tiles waiting to be fetched. Each view says which tiles it shows now, which replaces what it asked for before, so
 * a tile that scrolled out of view before its turn is never fetched. A tile wanted by several views is fetched once.
 */
export class OsmTileQueue<Client> {
  private readonly wanted = new Map<Client, readonly OsmTile[]>();
  private readonly running = new Set<string>();
  constructor(private readonly concurrency = OSM_MAX_CONCURRENT_REQUESTS) {}
  /** `tiles` (in the order to fetch them) are all `client` shows; an empty list withdraws it. */
  want(client: Client, tiles: readonly OsmTile[]): void { if (tiles.length) this.wanted.set(client, [...tiles]); else this.wanted.delete(client); }
  /** The clients that want this tile now. */
  clientsOf(tile: OsmTile): Client[] { const key = osmTileKey(tile); return [...this.wanted].filter(([, tiles]) => tiles.some((item) => osmTileKey(item) === key)).map(([client]) => client); }
  /** The next tile to fetch, now marked as running; undefined while `concurrency` tiles are running or nothing is wanted. */
  next(): OsmTile | undefined {
    if (this.running.size >= this.concurrency) return undefined;
    for (const tiles of this.wanted.values()) for (const tile of tiles) { const key = osmTileKey(tile); if (!this.running.has(key)) { this.running.add(key); return tile; } }
    return undefined;
  }
  /** The tile is fetched (or failed): no client waits for it any longer. */
  done(tile: OsmTile): void {
    const key = osmTileKey(tile); this.running.delete(key);
    for (const [client, tiles] of this.wanted) { const rest = tiles.filter((item) => osmTileKey(item) !== key); if (rest.length) this.wanted.set(client, rest); else this.wanted.delete(client); }
  }
  get runningCount(): number { return this.running.size; }
}

/** What a view with a background map asks of the extension: the tiles it shows now (by its own client id), or leave to fetch at all. */
export type OsmMapRequest =
  | { readonly type: 'osmTiles'; readonly client: string; readonly tiles: readonly OsmTile[] }
  | { readonly type: 'osmConsentRequest'; readonly requestId: number };
/** A tile for one view (`data`: the PNG in base64, absent when it could not be had), or the answer about fetching at all. */
export type OsmMapReply =
  | { readonly type: 'osmTile'; readonly client: string; readonly tile: OsmTile; readonly data?: string }
  | { readonly type: 'osmConsent'; readonly requestId: number; readonly granted: boolean };

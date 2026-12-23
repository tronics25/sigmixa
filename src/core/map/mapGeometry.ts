import { OSM_MAX_TILES_PER_VIEW, OSM_MAX_ZOOM, latitudeToTileY, longitudeToTileX, tileXToLongitude, tileYToLatitude, type OsmTile } from './osmTiles';

/**
 * A plane drawn on the screen: `u`/`v` on the plane go to x = a·u + c·v + e, y = b·u + d·v + f (the order of the
 * Canvas `transform` arguments). An orthographic view of the ground is one, in 2D and in 3D alike.
 */
export interface Affine { readonly a: number; readonly b: number; readonly c: number; readonly d: number; readonly e: number; readonly f: number }
interface Point { readonly x: number; readonly y: number }

/** The plane that puts (0, 0) at `origin`, (`width`, 0) at `uEnd` and (0, `height`) at `vEnd`. */
export function affineFromPoints(origin: Point, uEnd: Point, vEnd: Point, width = 1, height = 1): Affine {
  return { a: (uEnd.x - origin.x) / width, b: (uEnd.y - origin.y) / width, c: (vEnd.x - origin.x) / height, d: (vEnd.y - origin.y) / height, e: origin.x, f: origin.y };
}
export function applyAffine(m: Affine, u: number, v: number): Point { return { x: m.a * u + m.c * v + m.e, y: m.b * u + m.d * v + m.f }; }
/** The way back from the screen to the plane; undefined when the plane is seen edge-on (it covers no area on screen). */
export function invertAffine(m: Affine): Affine | undefined {
  const det = m.a * m.d - m.b * m.c; const scale = Math.max(Math.abs(m.a), Math.abs(m.b), Math.abs(m.c), Math.abs(m.d));
  if (!(scale > 0) || !(Math.abs(det) > 1e-9 * scale * scale)) return undefined;
  return { a: m.d / det, b: -m.b / det, c: -m.c / det, d: m.a / det, e: (m.c * m.f - m.d * m.e) / det, f: (m.b * m.e - m.a * m.f) / det };
}

/** Whether two convex polygons overlap (separating axes). */
function overlaps(first: readonly Point[], second: readonly Point[]): boolean {
  for (const polygon of [first, second]) for (let index = 0; index < polygon.length; index++) {
    const from = polygon[index]; const to = polygon[(index + 1) % polygon.length]; const nx = to.y - from.y; const ny = from.x - to.x;
    if (!nx && !ny) continue;
    const range = (points: readonly Point[]) => { let minimum = Infinity; let maximum = -Infinity; for (const point of points) { const value = point.x * nx + point.y * ny; if (value < minimum) minimum = value; if (value > maximum) maximum = value; } return [minimum, maximum]; };
    const [a0, a1] = range(first); const [b0, b1] = range(second); if (a1 < b0 || b1 < a0) return false;
  }
  return true;
}

/** Tile indexes enumerated at one level before giving up on it for a coarser one. */
const MAX_CANDIDATES = 4096;

/**
 * The tiles of the ground in view, and no others: those whose outline on screen (by `toScreen`) overlaps `viewport`.
 * `corners` are the viewport's corners on the ground. Looked at from an angle, the ground in view can stretch far
 * away; when more than `OSM_MAX_TILES_PER_VIEW` tiles would be in view, a coarser zoom level covers it instead.
 */
export function osmTilesInView(corners: readonly { readonly latitude: number; readonly longitude: number }[], zoom: number, toScreen: (latitude: number, longitude: number) => Point, viewport: { readonly left: number; readonly top: number; readonly width: number; readonly height: number }): { readonly zoom: number; readonly tiles: readonly OsmTile[] } {
  if (!corners.length || !corners.every((corner) => Number.isFinite(corner.latitude) && Number.isFinite(corner.longitude))) return { zoom, tiles: [] };
  const west = Math.max(-180, Math.min(...corners.map((corner) => corner.longitude))); const east = Math.min(180, Math.max(...corners.map((corner) => corner.longitude)));
  const south = Math.min(...corners.map((corner) => corner.latitude)); const north = Math.max(...corners.map((corner) => corner.latitude));
  if (west > east || south > north) return { zoom, tiles: [] };
  const screen = [{ x: viewport.left, y: viewport.top }, { x: viewport.left + viewport.width, y: viewport.top }, { x: viewport.left + viewport.width, y: viewport.top + viewport.height }, { x: viewport.left, y: viewport.top + viewport.height }];
  for (let level = Math.max(0, Math.min(OSM_MAX_ZOOM, Math.round(zoom))); ; level--) {
    const last = 2 ** level - 1; const index = (value: number) => Math.max(0, Math.min(last, Math.floor(value)));
    const left = index(longitudeToTileX(west, level)); const right = index(longitudeToTileX(east, level) - 1e-9);
    const top = index(latitudeToTileY(north, level)); const bottom = index(latitudeToTileY(south, level) - 1e-9);
    if ((right - left + 1) * (bottom - top + 1) > MAX_CANDIDATES && level > 0) continue;
    const tiles: OsmTile[] = [];
    for (let y = top; y <= bottom; y++) for (let x = left; x <= right; x++) {
      const outline = [[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1]].map(([tx, ty]) => toScreen(tileYToLatitude(ty, level), tileXToLongitude(tx, level)));
      if (outline.every((point) => Number.isFinite(point.x) && Number.isFinite(point.y)) && overlaps(outline, screen)) tiles.push({ z: level, x, y });
    }
    if (tiles.length <= OSM_MAX_TILES_PER_VIEW || level === 0) return { zoom: level, tiles };
  }
}

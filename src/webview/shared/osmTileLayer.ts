import { OSM_ATTRIBUTION, OSM_COPYRIGHT_URL, osmTileKey, osmTileZoom, tileXToLongitude, tileYToLatitude, type OsmMapReply, type OsmMapRequest, type OsmTile } from '../../core/map/osmTiles';
import { affineFromPoints, applyAffine, invertAffine, osmTilesInView } from '../../core/map/mapGeometry';
import { geoToLocal, localToGeo, scaleBarLength, type GeoReference } from '../../core/trajectory/trajectoryGeo';
import type { ChartContext } from './svgCanvas';
import { t } from './i18n';

/**
 * Where a map goes on a canvas: the area it fills (the 2D plot, or in 3D the whole drawing), how positions on the ground
 * land on it and back. In 3D the ground is a plane seen at an angle; positions still go to the screen linearly.
 */
export interface MapFrame {
  readonly left: number; readonly top: number; readonly width: number; readonly height: number;
  toScreen(latitude: number, longitude: number): { readonly x: number; readonly y: number };
  fromScreen(x: number, y: number): { readonly latitude: number; readonly longitude: number };
  /** Canvas pixels per metre on the ground (the largest, across the screen, in 3D). */
  readonly pixelsPerMeter: number;
  /** The latitude the scale holds at (the middle of the data). */
  readonly latitude: number;
}

/** A tile that could not be had is asked for again after this long, not at every redraw. */
const RETRY_MS = 60_000;
const MAX_IMAGES = 600;

/**
 * The OpenStreetMap background of one trajectory view. It asks the extension for exactly the tiles the on-screen
 * drawing covers (nothing around it), draws those it has, and fills a tile still loading from a coarser one it has.
 * An exported image uses the tiles already loaded for the screen; it never fetches more.
 */
export class OsmTileLayer {
  private readonly images = new Map<string, ImageBitmap>();
  private readonly failed = new Map<string, number>();
  private readonly client = crypto.randomUUID();
  private wanted = '';
  private screenZoom?: number;

  constructor(private readonly post: (message: OsmMapRequest) => void, private readonly redraw: () => void) {}

  /** Takes a tile sent for this layer; false for any other message. */
  receive(message: { readonly type: string }): boolean {
    const reply = message as OsmMapReply; if (reply.type !== 'osmTile' || reply.client !== this.client) return false;
    const key = osmTileKey(reply.tile);
    if (!reply.data) { this.failed.set(key, Date.now()); return true; }
    const bytes = Uint8Array.from(atob(reply.data), (character) => character.charCodeAt(0));
    void createImageBitmap(new Blob([bytes], { type: 'image/png' })).then((image) => {
      this.failed.delete(key); this.images.set(key, image);
      while (this.images.size > MAX_IMAGES) { const oldest = this.images.keys().next().value as string; this.images.get(oldest)?.close(); this.images.delete(oldest); }
      this.redraw();
    }, () => this.failed.set(key, Date.now()));
    return true;
  }

  /** The map is off or the view is gone: tiles not yet fetched for it are no longer wanted. */
  stop(): void { if (this.wanted) this.post({ type: 'osmTiles', client: this.client, tiles: [] }); this.wanted = ''; }

  /** Draws the tiles under `frame`. `onScreen`: the drawing on screen, which asks for its missing tiles. */
  paint(context: ChartContext, frame: MapFrame, onScreen: boolean): void {
    const corners = [frame.fromScreen(frame.left, frame.top), frame.fromScreen(frame.left + frame.width, frame.top), frame.fromScreen(frame.left + frame.width, frame.top + frame.height), frame.fromScreen(frame.left, frame.top + frame.height)];
    const zoom = onScreen || this.screenZoom === undefined ? osmTileZoom(frame.pixelsPerMeter, frame.latitude) : this.screenZoom;
    const { zoom: used, tiles } = osmTilesInView(corners, zoom, (latitude, longitude) => frame.toScreen(latitude, longitude), frame);
    if (onScreen) {
      this.screenZoom = used; const now = Date.now();
      const missing = tiles.filter((tile) => { const key = osmTileKey(tile); const failedAt = this.failed.get(key); return !this.images.has(key) && (failedAt === undefined || now - failedAt > RETRY_MS); });
      const key = missing.map(osmTileKey).join(' ');
      if (key !== this.wanted) { this.wanted = key; this.post({ type: 'osmTiles', client: this.client, tiles: missing }); }
    }
    context.save(); context.beginPath(); context.rect(frame.left, frame.top, frame.width, frame.height); context.clip();
    for (const tile of tiles) this.paintTile(context, frame, tile);
    context.restore();
  }

  /**
   * One tile, or while it loads the part of the nearest coarser tile that covers it. Seen from straight above it is a
   * rectangle on whole pixels; at an angle it is laid on the ground by the plane's transform, a pixel larger so that
   * no seam shows between tiles.
   */
  private paintTile(context: ChartContext, frame: MapFrame, tile: OsmTile): void {
    const corner = (x: number, y: number) => frame.toScreen(tileYToLatitude(y, tile.z), tileXToLongitude(x, tile.z));
    const origin = corner(tile.x, tile.y); const right = corner(tile.x + 1, tile.y); const down = corner(tile.x, tile.y + 1);
    const plane = affineFromPoints(origin, right, down);
    const level = Math.abs(plane.b) < 1e-6 * Math.abs(plane.a) && Math.abs(plane.c) < 1e-6 * Math.abs(plane.d);
    for (let up = 0; up <= 4 && tile.z - up >= 0; up++) {
      const z = tile.z - up; const x = tile.x >> up; const y = tile.y >> up; const image = this.images.get(osmTileKey({ z, x, y })); if (!image) continue;
      const part = image.width / 2 ** up; const sx = (tile.x - (x << up)) * part; const sy = (tile.y - (y << up)) * part;
      if (level) {
        const far = corner(tile.x + 1, tile.y + 1);
        context.drawImage(image, sx, sy, part, part, Math.floor(Math.min(origin.x, far.x)), Math.floor(Math.min(origin.y, far.y)), Math.ceil(Math.abs(far.x - origin.x)) + 1, Math.ceil(Math.abs(far.y - origin.y)) + 1);
      } else {
        // One screen pixel, in the tile's own unit square along each edge.
        const overlapU = 1 / Math.max(1, Math.hypot(plane.a, plane.b)); const overlapV = 1 / Math.max(1, Math.hypot(plane.c, plane.d));
        context.save(); context.transform(plane.a, plane.b, plane.c, plane.d, plane.e, plane.f);
        context.drawImage(image, sx, sy, part, part, 0, 0, 1 + overlapU, 1 + overlapV); context.restore();
      }
      return;
    }
  }
}

/**
 * The ground of a 3D GNSS scene as a map frame: the plane at `floor` (the lowest altitude, in the scene's own units) under
 * the whole drawing `viewport`. `project` takes metres east/north of `geo` and a height to the canvas. Undefined when the
 * ground is seen (almost) edge-on, so that it would cover no area worth a map.
 */
/** A route drawn over the map gets a white edge this many pixels wide on each side, so it stands out from roads and water. */
export const MAP_LINE_EDGE = '#ffffff';
export const MAP_LINE_EDGE_WIDTH = 2;
export function groundMapFrame(project: (x: number, y: number, z: number) => { readonly x: number; readonly y: number }, floor: number, geo: GeoReference, viewport: { readonly left: number; readonly top: number; readonly width: number; readonly height: number }): MapFrame | undefined {
  const plane = affineFromPoints(project(0, 0, floor), project(1, 0, floor), project(0, 1, floor));
  // The most pixels a metre on the ground takes (across the screen), and the fewest (towards the horizon): their ratio is
  // the sine of the angle the ground is seen at.
  const sum = plane.a ** 2 + plane.b ** 2 + plane.c ** 2 + plane.d ** 2; const det = plane.a * plane.d - plane.b * plane.c;
  const across = Math.sqrt((sum + Math.sqrt(Math.max(0, sum * sum - 4 * det * det))) / 2);
  if (!(across > 0) || Math.abs(det) / across < .03 * across) return undefined;
  const back = invertAffine(plane); if (!back) return undefined;
  return { ...viewport, pixelsPerMeter: across, latitude: geo.latitude,
    toScreen: (latitude, longitude) => { const local = geoToLocal(latitude, longitude, geo); return applyAffine(plane, local.x, local.y); },
    fromScreen: (x, y) => { const local = applyAffine(back, x, y); return localToGeo(local.x, local.y, geo); } };
}

/** The attribution under a map on screen: a link to OpenStreetMap's copyright page, at the bottom right of the plot. */
export function osmAttributionLink(): HTMLAnchorElement {
  const link = document.createElement('a'); link.className = 'osm-attribution'; link.href = OSM_COPYRIGHT_URL; link.textContent = OSM_ATTRIBUTION;
  link.title = OSM_COPYRIGHT_URL; link.hidden = true;
  Object.assign(link.style, { position: 'absolute', font: '11px sans-serif', padding: '1px 5px', background: 'rgba(255,255,255,.8)', color: '#333', textDecoration: 'none', pointerEvents: 'auto', whiteSpace: 'nowrap' });
  return link;
}
/** Places the on-screen attribution link at the bottom right of the plot area (canvas pixels; the link's parent holds the canvas at 0,0). */
export function placeOsmAttribution(link: HTMLAnchorElement, plot: { readonly left: number; readonly top: number; readonly width: number; readonly height: number } | undefined, canvasWidth: number, canvasHeight: number): void {
  link.hidden = !plot; if (!plot) return;
  link.style.right = `${Math.max(0, canvasWidth - plot.left - plot.width)}px`; link.style.bottom = `${Math.max(0, canvasHeight - plot.top - plot.height)}px`;
}
/** Where the attribution lies at the bottom right corner (`right`, `bottom`), for labels to keep off it: the link on screen and the painted one take the same space. */
export function osmAttributionBox(context: ChartContext, right: number, bottom: number): { x: number; y: number; width: number; height: number } {
  context.save(); context.font = '11px sans-serif'; const width = context.measureText(OSM_ATTRIBUTION).width + 10; context.restore();
  return { x: right - width, y: bottom - 17, width, height: 17 };
}
/** The attribution painted into an exported image, at the bottom right of the plot area. */
export function paintOsmAttribution(context: ChartContext, right: number, bottom: number): void {
  context.save(); context.font = '11px sans-serif'; const width = context.measureText(OSM_ATTRIBUTION).width + 10;
  context.globalAlpha = .8; context.fillStyle = '#fff'; context.fillRect(right - width, bottom - 17, width, 17); context.globalAlpha = 1;
  context.fillStyle = '#333'; context.textAlign = 'left'; context.textBaseline = 'middle'; context.fillText(OSM_ATTRIBUTION, right - width + 5, bottom - 8.5); context.restore();
}

/** A GNSS plot's scale bar at the bottom left of the plot area: a round length in metres or kilometres. */
export function paintScaleBar(context: ChartContext, left: number, bottom: number, pixelsPerMeter: number, color: string, halo: string): void {
  const bar = scaleBarLength(pixelsPerMeter, 140); if (!bar) return;
  const x = left + 10; const y = bottom - 12;
  context.save(); context.lineJoin = 'round';
  const line = (width: number, stroke: string) => { context.strokeStyle = stroke; context.lineWidth = width; context.beginPath(); context.moveTo(x, y - 5); context.lineTo(x, y); context.lineTo(x + bar.pixels, y); context.lineTo(x + bar.pixels, y - 5); context.stroke(); };
  line(4, halo); line(1.5, color);
  context.font = '11px sans-serif'; context.textAlign = 'left'; context.textBaseline = 'bottom'; context.lineWidth = 3; context.strokeStyle = halo; context.strokeText(bar.label, x + 4, y - 3); context.fillStyle = color; context.fillText(bar.label, x + 4, y - 3);
  context.restore();
}

/** The background map's checkbox label (agreed wording). */
export const backgroundMapLabel = (): string => t('Background map (OpenStreetMap)', '背景地図（OpenStreetMap）');

let consentRequest = 0; const consentWaiting = new Map<number, (granted: boolean) => void>();
/** Asks the extension whether map tiles may be fetched (it shows the one-time dialog); resolves with the answer. */
export function requestMapConsent(post: (message: OsmMapRequest) => void): Promise<boolean> {
  const requestId = ++consentRequest; post({ type: 'osmConsentRequest', requestId });
  return new Promise((resolve) => consentWaiting.set(requestId, resolve));
}
/** Takes the extension's answer to `requestMapConsent`; false for any other message. */
export function receiveMapConsent(message: { readonly type: string }): boolean {
  const reply = message as OsmMapReply; if (reply.type !== 'osmConsent') return false;
  consentWaiting.get(reply.requestId)?.(reply.granted); consentWaiting.delete(reply.requestId); return true;
}

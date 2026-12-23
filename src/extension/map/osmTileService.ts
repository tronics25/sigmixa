import * as https from 'node:https';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { OsmTileQueue, isOsmTile, osmTileCacheEntry, osmTileRequestHeaders, osmTileUrl, type OsmMapReply, type OsmMapRequest, type OsmTile, type OsmTileCacheEntry } from '../../core/map/osmTiles';
import { OsmConsentGate } from '../../core/map/osmConsent';
import { t } from '../i18n';

/** A view that shows a background map, and how its tiles reach it (`data` is the PNG in base64; undefined when it failed). */
export interface OsmTileClient { deliver(tile: OsmTile, data: string | undefined): void }

/** A blocked or overloaded server is left alone this long before it is asked again. */
const BACKOFF_MS = 5 * 60 * 1000;
const TIMEOUT_MS = 15_000;

/**
 * Fetches OpenStreetMap tiles for the webviews, in the extension host so that every request carries SigMixa's own
 * User-Agent and the tiles are kept on disk as their HTTP headers allow. Only the tiles views show now are fetched.
 */
export class OsmTileService {
  private readonly queue = new OsmTileQueue<OsmTileClient>();
  private pausedUntil = 0;
  /** Each client's latest list wins, also when reading the disk cache for an earlier one finishes later. */
  private readonly generations = new Map<OsmTileClient, symbol>();

  private readonly gate: OsmConsentGate;
  constructor(private readonly storage: vscode.Uri, private readonly version: string, state: vscode.Memento) {
    this.gate = new OsmConsentGate(state, async () => {
      const download = t('Download', '取得する');
      const answer = await vscode.window.showWarningMessage(t('Map tiles for the visible area will be downloaded from OpenStreetMap (your approximate location is sent).', '表示範囲の地図を OpenStreetMap から取得します（おおよその位置が送信されます）'), { modal: true }, download);
      return answer === download;
    });
  }

  /**
   * Asks once, the first time a background map is turned on, whether tiles may be fetched; an answer of yes is remembered.
   */
  consent(): Promise<boolean> { return this.gate.request(); }

  /** `tiles` are all the tiles `client` shows now; tiles it asked for before and no longer shows are not fetched. */
  async want(client: OsmTileClient, tiles: readonly unknown[]): Promise<void> {
    const valid = tiles.filter(isOsmTile).slice(0, 256);
    const generation = Symbol();
    this.generations.set(client, generation);
    this.queue.want(client, []);
    const current = () => this.generations.get(client) === generation;
    // A map saved as on is not consent: nothing is read from the server until the user has agreed.
    if (!await this.gate.allowed() || !current()) return;
    const missing = await this.serveCached(client, valid, current);
    if (!current()) return;
    this.queue.want(client, missing); this.pump();
  }
  /** The view is gone: nothing more is fetched for it. */
  forget(client: OsmTileClient): void { this.generations.delete(client); this.queue.want(client, []); }

  private file(tile: OsmTile, extension: string): string { return path.join(this.storage.fsPath, 'osm-tiles', String(tile.z), String(tile.x), `${tile.y}.${extension}`); }
  private async readCache(tile: OsmTile): Promise<{ readonly data: Buffer; readonly entry: OsmTileCacheEntry } | undefined> {
    try { const [data, meta] = await Promise.all([fs.readFile(this.file(tile, 'png')), fs.readFile(this.file(tile, 'json'), 'utf8')]); return { data, entry: JSON.parse(meta) as OsmTileCacheEntry }; } catch { return undefined; }
  }
  /** Delivers the tiles that are fresh on disk; returns those to fetch (missing or to be revalidated). */
  private async serveCached(client: OsmTileClient, tiles: readonly OsmTile[], current: () => boolean): Promise<OsmTile[]> {
    const missing: OsmTile[] = []; const now = Date.now();
    for (const tile of tiles) {
      if (!current()) break;
      const cached = await this.readCache(tile);
      if (!current()) break;
      if (cached && cached.entry.freshUntil > now) client.deliver(tile, cached.data.toString('base64')); else missing.push(tile);
    }
    return missing;
  }

  private pump(): void {
    if (Date.now() < this.pausedUntil) return;
    for (let tile = this.queue.next(); tile; tile = this.queue.next()) void this.fetchTile(tile);
  }

  private async fetchTile(tile: OsmTile): Promise<void> {
    const cached = await this.readCache(tile); let data: Buffer | undefined = cached?.data;
    try {
      const response = await get(osmTileUrl(tile), osmTileRequestHeaders(this.version, cached?.entry));
      const header = (name: string) => { const value = response.headers[name]; return Array.isArray(value) ? value.join(', ') : value; };
      const entry = osmTileCacheEntry({ cacheControl: header('cache-control'), expires: header('expires'), date: header('date'), etag: header('etag') ?? cached?.entry.etag, lastModified: header('last-modified') ?? cached?.entry.lastModified }, Date.now());
      if (response.status === 200) data = response.body;
      if (response.status === 200 || (response.status === 304 && cached)) {
        if (entry.store && data) { await fs.mkdir(path.dirname(this.file(tile, 'png')), { recursive: true }); await fs.writeFile(this.file(tile, 'png'), data); const { store: _store, ...kept } = entry; await fs.writeFile(this.file(tile, 'json'), JSON.stringify(kept)); }
      } else {
        if (response.status === 403 || response.status === 429 || response.status >= 500) this.pausedUntil = Date.now() + BACKOFF_MS;
        if (response.status !== 304) data = cached?.data;
      }
    } catch { /* Offline or unreachable: a tile seen before is shown from disk; otherwise the view draws without it. */ }
    const clients = this.queue.clientsOf(tile); this.queue.done(tile);
    const encoded = data?.toString('base64'); for (const client of clients) client.deliver(tile, encoded);
    this.pump();
  }
}

function get(url: string, headers: Record<string, string>): Promise<{ readonly status: number; readonly headers: Record<string, string | string[] | undefined>; readonly body: Buffer }> {
  return new Promise((resolve, reject) => {
    const request = https.get(url, { headers, timeout: TIMEOUT_MS }, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks) }));
      response.on('error', reject);
    });
    request.on('timeout', () => request.destroy(new Error('timeout')));
    request.on('error', reject);
  });
}

/**
 * Answers one webview's background-map messages: its views are clients of the shared service by their ids. Returns
 * whether the message was one of these; `dispose` stops fetching for the webview's views.
 */
export function osmMapMessages(service: OsmTileService, send: (reply: OsmMapReply) => void): { handle(message: { readonly type: string }): boolean; dispose(): void } {
  const clients = new Map<string, OsmTileClient>();
  return {
    handle(message) {
      const request = message as OsmMapRequest;
      if (request.type === 'osmConsentRequest') { void service.consent().then((granted) => send({ type: 'osmConsent', requestId: request.requestId, granted })); return true; }
      if (request.type !== 'osmTiles' || typeof request.client !== 'string' || !Array.isArray(request.tiles)) return false;
      let client = clients.get(request.client);
      if (!client) { const id = request.client; client = { deliver: (tile, data) => send({ type: 'osmTile', client: id, tile, ...(data ? { data } : {}) }) }; clients.set(id, client); }
      void service.want(client, request.tiles); return true;
    },
    dispose() { for (const client of clients.values()) service.forget(client); clients.clear(); },
  };
}

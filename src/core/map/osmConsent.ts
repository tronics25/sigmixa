/** Remembered once the user agrees to fetch OpenStreetMap tiles; until then turning on a background map asks first. */
export const OSM_CONSENT_KEY = 'sigmixa.osmTilesConsent';

/** Where the agreement is kept (VS Code's global state). */
export interface OsmConsentStore { get(key: string): unknown; update(key: string, value: unknown): PromiseLike<void> | void }

/**
 * True when tiles may be fetched: agreed before, or agreed now in `ask` (the dialog), which is then remembered.
 * Cancelling remembers nothing, so the next time the map is turned on asks again.
 */
export async function requestOsmConsent(store: OsmConsentStore, ask: () => PromiseLike<boolean>): Promise<boolean> {
  if (store.get(OSM_CONSENT_KEY) === true) return true;
  const granted = await ask(); if (granted) await store.update(OSM_CONSENT_KEY, true);
  return granted;
}

/**
 * The one door to the tile server. The checkbox asks (`request`); a fetch goes out only when `allowed`. A view that opens
 * with the map already on (a saved setting, or a group someone else shared) asks before its first tile, once: after a
 * "no", nothing is fetched until the user turns the map on again.
 */
export class OsmConsentGate {
  private declined = false;
  private asking?: Promise<boolean>;
  constructor(private readonly store: OsmConsentStore, private readonly ask: () => PromiseLike<boolean>) {}
  /** The user turned the map on: asks unless agreed before. Several at once share one question. */
  request(): Promise<boolean> {
    this.asking ??= requestOsmConsent(this.store, this.ask).then((granted) => { this.declined = !granted; return granted; }).finally(() => { this.asking = undefined; });
    return this.asking;
  }
  /** Before any tile is fetched. */
  async allowed(): Promise<boolean> {
    if (this.store.get(OSM_CONSENT_KEY) === true) return true;
    return this.declined ? false : this.request();
  }
}

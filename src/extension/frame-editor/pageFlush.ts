import type * as vscode from 'vscode';

/** How long a page is waited for: a page that does not answer (it crashed) must not block what waits for it. */
const FLUSH_TIMEOUT = 2000;

/** Asks definition pages to send the edit they still hold: they send one only after a short pause in typing. */
export class PageFlush {
  private readonly waiting = new Map<vscode.WebviewPanel, Set<() => void>>();

  /** Resolves once the page has sent its edit, if it had one. Only a page that has loaded can answer. */
  ask(panel: vscode.WebviewPanel): Promise<void> {
    return new Promise((resolve) => {
      const waiting = this.waiting.get(panel) ?? new Set(); this.waiting.set(panel, waiting);
      const done = () => { clearTimeout(timer); waiting.delete(done); resolve(); };
      const timer = setTimeout(done, FLUSH_TIMEOUT); waiting.add(done);
      void panel.webview.postMessage({ type: 'flush' });
    });
  }

  /** The page answered, or was closed. */
  answered(panel: vscode.WebviewPanel): void { const waiting = this.waiting.get(panel); this.waiting.delete(panel); waiting?.forEach((done) => done()); }
}

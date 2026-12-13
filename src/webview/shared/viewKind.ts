import type { VisualizeViewDefinition } from '../../extension/editors/rawLogProtocol';
import { t } from './i18n';

export type ViewKind = VisualizeViewDefinition['kind'];

/** The kinds of view a graph card can be, with the icon that stands for each. */
export const VIEW_KINDS: Record<ViewKind, { readonly icon: string; label(): string }> = {
  graph: { icon: 'graph-line', label: () => t('Time series', '時系列') },
  trajectory: { icon: 'compass', label: () => t('Trajectory', '軌跡') },
  frameTiming: { icon: 'pulse', label: () => t('Frame timing', 'フレームタイミング') },
  frameInterval: { icon: 'graph-scatter', label: () => t('Receive interval', '受信間隔') },
  stateTimeline: { icon: 'layers', label: () => t('State timeline', '状態タイムライン') },
  distribution: { icon: 'graph', label: () => t('Distribution and statistics', '分布と統計') },
};

/** Each kind's icon has its own theme color, so cards can be told apart at a glance. Red is kept for errors. */
export const VIEW_KIND_STYLES = `
.view-kind-icon{flex:0 0 auto;font-size:var(--sm-font-heading,16px)}
.view-kind-icon[data-kind=graph]{color:var(--vscode-charts-blue,#3794ff)}
.view-kind-icon[data-kind=trajectory]{color:var(--vscode-charts-green,#89d185)}
.view-kind-icon[data-kind=frameTiming]{color:var(--vscode-charts-orange,#d18616)}
.view-kind-icon[data-kind=frameInterval]{color:var(--vscode-charts-yellow,#cca700)}
.view-kind-icon[data-kind=stateTimeline]{color:var(--vscode-charts-purple,#b180d7)}
.view-kind-icon[data-kind=distribution]{color:color-mix(in srgb,var(--vscode-charts-red,#f14c4c) 55%,var(--vscode-charts-purple,#b180d7))}
.view-empty-host{position:relative}
.view-empty-host:has(>.view-empty-state:not([hidden])){min-height:160px}
.view-empty-state{position:absolute;inset:0;z-index:4;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:var(--sm-space-sm,6px);padding:var(--sm-space-lg,12px);text-align:center;background:var(--vscode-editor-background);color:var(--vscode-descriptionForeground);font-size:var(--sm-font-small,12px)}
.view-empty-state[hidden]{display:none}
.view-empty-state>.view-kind-icon{font-size:28px;margin-bottom:var(--sm-space-2xs,2px)}
.view-empty-state>strong{color:var(--vscode-foreground);font-size:var(--sm-font-body,13px);font-weight:var(--sm-weight-semibold,600)}
`;

function kindIcon(kind: ViewKind): HTMLSpanElement {
  const icon = document.createElement('span'); icon.className = `codicon codicon-${VIEW_KINDS[kind].icon} view-kind-icon`;
  icon.dataset.kind = kind; icon.setAttribute('aria-hidden', 'true');
  return icon;
}

/**
 * Shows the kind's icon right before a card's title. The title moves between the header and the legend row, so the
 * icon follows it wherever the card puts it.
 */
export function attachKindIcon(card: HTMLElement, title: HTMLElement, kind: ViewKind): void {
  const icon = kindIcon(kind);
  const place = () => { if (title.isConnected && icon.nextSibling !== title) title.before(icon); else if (!title.isConnected) icon.remove(); };
  new MutationObserver(place).observe(card, { childList: true, subtree: true });
  place();
}

/** What an unconfigured card shows over its plotting area: the kind's icon and name, and how to set it up. */
export class ViewEmptyState {
  private readonly element: HTMLElement;
  private readonly message: HTMLSpanElement;
  constructor(plot: HTMLElement, kind: ViewKind, text: string) {
    plot.classList.add('view-empty-host');
    this.element = document.createElement('div'); this.element.className = 'view-empty-state'; this.element.hidden = true;
    const name = document.createElement('strong'); name.textContent = VIEW_KINDS[kind].label();
    this.message = document.createElement('span'); this.message.textContent = text;
    this.element.append(kindIcon(kind), name, this.message); plot.appendChild(this.element);
  }
  /** text replaces the setup words when they depend on the card's settings (a trajectory's coordinate mode). */
  update(configured: boolean, text?: string): void { this.element.hidden = configured; if (text !== undefined) this.message.textContent = text; }
}

/** How each kind of Visualize view asks to be set up when nothing is chosen yet (the same words its plot used). */
export function setupText(kind: ViewKind): string {
  switch (kind) {
    case 'trajectory': return t('Choose synchronized X and Y Signals.', '時刻が同期したXとYのシグナルを選択してください。');
    case 'frameInterval': return t('Select CAN IDs in Graph settings.', 'グラフ設定でCAN IDを選択してください。');
    default: return t('Select Signals in Graph settings.', 'グラフ設定でシグナルを選択してください。');
  }
}

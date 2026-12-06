export const EDITOR_TAB_STYLES = `.editor-tabs{flex:0 0 auto;display:flex;flex-wrap:wrap;gap:var(--sm-space-xs);padding:var(--sm-space-sm) var(--sm-space-lg) 0;border-bottom:1px solid var(--vscode-panel-border)}
.editor-tabs button{border:0;border-bottom:2px solid transparent;border-radius:0;background:transparent;padding:var(--sm-space-sm) var(--sm-space-md)}
.editor-tabs button[aria-selected=true]{border-bottom-color:var(--vscode-focusBorder);color:var(--vscode-foreground);font-weight:var(--sm-weight-semibold)}
.editor-tabs[hidden]{display:none}
`;

/** A single Tab stop. Arrow keys move between sections without leaving the tab strip. */
export function editorTabs(host: HTMLElement, items: readonly (readonly [string, string])[], initial: string, select: (id: string) => void) {
  host.classList.add('editor-tabs');
  host.setAttribute('role', 'tablist');
  const buttons = items.map(([id, name]) => {
    const button = document.createElement('button');
    button.type = 'button'; button.id = host.id + '-tab-' + id; button.textContent = name;
    button.setAttribute('role', 'tab');
    button.onclick = () => { activate(id); select(id); };
    host.append(button);
    return button;
  });
  function activate(id: string): void {
    items.forEach(([key], i) => {
      buttons[i].tabIndex = key === id ? 0 : -1;
      buttons[i].setAttribute('aria-selected', String(key === id));
    });
  }
  host.onkeydown = event => {
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (index < 0 || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const last = buttons.length - 1;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? last : (index + (event.key === 'ArrowLeft' ? last : 1)) % buttons.length;
    event.preventDefault();
    if (!buttons[next].disabled) { buttons[next].focus(); buttons[next].click(); }
  };
  activate(initial);
  return buttons;
}

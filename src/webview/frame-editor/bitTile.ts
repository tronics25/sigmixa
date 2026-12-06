export const BIT_TILE_STYLES = `.byte{border:1px solid var(--vscode-panel-border);border-radius:var(--sm-radius-legacy-3);padding:var(--sm-space-xs)}.byte-label{text-align:center;font:var(--sm-font-caption) var(--vscode-editor-font-family);color:var(--vscode-descriptionForeground)}.bits{display:grid;grid-template-columns:repeat(8,1fr);gap:1px;margin-top:var(--sm-space-xs)}.bit{height:15px;border:1px dashed var(--vscode-panel-border);font-size:var(--sm-font-legacy-8);text-align:center;overflow:hidden}.bit{display:flex;align-items:center;justify-content:center;height:var(--sm-control-height-compact);padding:0;min-width:0;border-radius:var(--sm-radius-sm);font:var(--sm-font-caption) var(--vscode-editor-font-family);color:var(--vscode-foreground);background:transparent;cursor:default}.bit.owned{background:color-mix(in srgb,var(--signal-color) 22%,var(--vscode-editor-background));border-color:color-mix(in srgb,var(--signal-color) 55%,var(--vscode-panel-border));cursor:inherit}`;

export function bitTile(byte: number, cell: (bit: number) => HTMLElement): HTMLElement {
  const box = document.createElement('div'); box.className = 'byte';
  const label = document.createElement('div'); label.className = 'byte-label'; label.textContent = `BYTE ${byte}`;
  const bits = document.createElement('div'); bits.className = 'bits';
  for (let bit = 7; bit >= 0; bit--) bits.append(cell(bit));
  box.append(label, bits);
  return box;
}

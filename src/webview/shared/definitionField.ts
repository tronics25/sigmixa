export function field(caption: string, control: HTMLElement): HTMLLabelElement {
  const label = document.createElement('label');
  label.className = 'field';
  const title = document.createElement('span');
  title.textContent = caption;
  label.append(title, control);
  return label;
}

export function headerFields(...controls: HTMLElement[]): HTMLDivElement {
  const row = document.createElement('div');
  row.className = 'header-fields';
  row.append(...controls);
  return row;
}

const closedSections = new Set<string>();

export function panelGroup(name: string, ...controls: HTMLElement[]): HTMLDetailsElement {
  const group = document.createElement('details');
  const title = document.createElement('summary');
  title.textContent = name;
  group.hidden = controls.length > 0 && controls.every(control => control.hidden);
  group.open = !closedSections.has(name);
  group.append(title, ...controls);
  group.ontoggle = () => { if (group.isConnected) { if (group.open) closedSections.delete(name); else closedSections.add(name); } };
  return group;
}

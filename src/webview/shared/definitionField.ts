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

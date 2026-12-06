import { iconButton } from './iconButton';
import { bindSidePanelResizer } from './sidePanelResizer';

/** A settings pane inside its owning editor. The owner supplies the contents and the focus target on close. */
export class EditorSidePanel {
  readonly closeButton: HTMLButtonElement;

  constructor(readonly element: HTMLElement, title: string, closeLabel: string, resizeLabel: string, onClose: () => void) {
    element.classList.add('editor-side-panel');
    element.setAttribute('aria-label', title);
    const heading = document.createElement('strong');
    heading.textContent = title;
    const header = document.createElement('header');
    this.closeButton = iconButton(document.createElement('button'), 'close', closeLabel);
    this.closeButton.type = 'button';
    this.closeButton.addEventListener('click', () => { this.close(); onClose(); });
    header.append(heading, this.closeButton);
    element.prepend(header);
    bindSidePanelResizer(element, 240, resizeLabel);
  }

  get isOpen(): boolean { return !this.element.hidden; }
  open(): void { this.element.hidden = false; }
  close(): void { this.element.hidden = true; }
}

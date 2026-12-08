import { glyphName } from './glyph';
export interface ViewContextAction {
  readonly label: string;
  readonly icon: string;
  readonly enabled?: boolean;
  readonly checked?: boolean;
  /** Shown in red with this explanation: the action goes past a limit (a Frame without free bits) and still runs. */
  readonly warning?: string;
  /** Its items, shown in a menu beside it (run is then not called). */
  readonly submenu?: () => readonly (ViewContextAction | null)[];
  readonly run: () => void;
}

/** Reuse the toolbar action and its current availability, including async changes. */
export function buttonContextAction(button: HTMLButtonElement, label?: string): ViewContextAction {
  return {
    label: label ?? button.getAttribute('aria-label') ?? button.title ?? button.textContent ?? '',
    icon: glyphName(button.querySelector('.codicon')) ?? 'circle-small',
    enabled: !button.disabled,
    ...(button.hasAttribute('aria-pressed') ? { checked: button.getAttribute('aria-pressed') === 'true' } : {}),
    run: () => { if (!button.disabled) button.click(); },
  };
}

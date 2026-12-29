import { glyphName } from './glyph';
export interface ViewContextAction {
  readonly label: string;
  readonly icon: string;
  readonly enabled?: boolean;
  /** 'mixed': true of only some of what the menu acts on. */
  readonly checked?: boolean | 'mixed';
  /** In a section of a menu: choosing it leaves the menu open, with the section shown as it is now. */
  readonly keepOpen?: boolean;
  /** In a section of a menu: choosing it turns the item into a text box. `submit` takes what was typed on Enter, or says why it cannot. */
  readonly input?: { readonly maxLength?: number; readonly submit: (text: string) => string | undefined };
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

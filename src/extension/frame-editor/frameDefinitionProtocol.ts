import type { Diagnostic } from '../../core/diagnostics/diagnostic';
import type { ManualFrameDefinition } from '../../core/manual/manualDefinition';

export type FrameEditorToExtension =
  | { readonly type: 'ready' }
  | { readonly type: 'save'; readonly revision: number; readonly frame: ManualFrameDefinition }
  /** The answer to `flush`, sent after the save it caused (if any). */
  | { readonly type: 'flushed' }
  | { readonly type: 'saveViewState'; readonly widths: Readonly<Record<string, number>> }
  /** A breadcrumb step: opens the Frame definitions page of that level ('' = the workspace). */
  | { readonly type: 'openList'; readonly level: string };

export type FrameEditorToWebview =
  | { readonly type: 'init'; readonly crumbs?: readonly { readonly label: string; readonly level?: string }[]; readonly listLevel?: string; readonly frame: ManualFrameDefinition; readonly widths?: Readonly<Record<string, number>> }
  | { readonly type: 'sortSignals' }
  /** Save an edit that is still waiting for a pause in typing now. */
  | { readonly type: 'flush' }
  | { readonly type: 'saveResult'; readonly revision: number; readonly saved: boolean; readonly diagnostics: readonly Diagnostic[]; readonly frame?: ManualFrameDefinition };

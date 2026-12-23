import type { FrameTags } from '../../core/frame/frameTags';

/** A Frame of the FRAME DEFINITIONS list, as it is shown. */
export interface FrameListRow extends FrameTags {
  readonly id: string;
  readonly idText: string;
  readonly name: string;
  /** Provided by a Plugin: it cannot be renamed or deleted. */
  readonly plugin?: boolean;
}

export type FrameListToExtension =
  | { readonly type: 'ready' }
  /** The Frames selected now, for commands run from elsewhere (the Command Palette). */
  | { readonly type: 'select'; readonly ids: readonly string[] }
  /** Without an id: Common Definitions. */
  | { readonly type: 'open'; readonly id?: string }
  | { readonly type: 'rename'; readonly id: string }
  | { readonly type: 'delete'; readonly ids: readonly string[] }
  /** Without an id: every Frame. */
  | { readonly type: 'export'; readonly id?: string }
  /** Puts a tag on these Frames, or takes it off. Answered by `frames` with this request as `handled`. */
  | { readonly type: 'tag'; readonly request: number; readonly ids: readonly string[]; readonly tag: string; readonly on: boolean };

export type FrameListToWebview =
  /** `knownTags`: every tag used in the workspace and its groups. `handled`: the last tag request these rows include. */
  | { readonly type: 'frames'; readonly rows: readonly FrameListRow[]; readonly knownTags: readonly string[]; readonly handled: number }
  /** A Frame just registered: shown and selected, whatever the search and filters were. */
  | { readonly type: 'reveal'; readonly id: string };

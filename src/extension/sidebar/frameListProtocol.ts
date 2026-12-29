import type { FrameTags } from '../../core/frame/frameTags';

/** A Frame of the FRAME DEFINITIONS list, as it is shown. */
export interface FrameListRow extends FrameTags {
  readonly id: string;
  readonly idText: string;
  readonly name: string;
  /** Its network's name, where there are several. */
  readonly network?: string;
  /** Provided by a Plugin: it cannot be renamed or deleted. */
  readonly plugin?: boolean;
}

/** A network in the menu of some Frames: how many of them are in it, and why they cannot all be moved there. */
export interface NetworkChoice {
  readonly id: string; readonly name: string; readonly having: number; readonly total: number;
  /** Frames that do not fit it (by PGN, by CAN FD), meet one it has, or share their Signals with a group's definition. */
  readonly pgn: number; readonly fd: number; readonly conflicts: number; readonly overridden: number;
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
  /** The networks these Frames can be moved to: answered by `networks` with this request. */
  | { readonly type: 'networkChoices'; readonly request: number; readonly ids: readonly string[] }
  | { readonly type: 'network'; readonly ids: readonly string[]; readonly networkId: string }
  /** Puts a tag on these Frames, or takes it off. Answered by `frames` with this request as `handled`. */
  | { readonly type: 'tag'; readonly request: number; readonly ids: readonly string[]; readonly tag: string; readonly on: boolean };

export type FrameListToWebview =
  /** `knownTags`: every tag used in the workspace and its groups. `handled`: the last tag request these rows include. */
  | { readonly type: 'frames'; readonly rows: readonly FrameListRow[]; readonly knownTags: readonly string[]; readonly handled: number }
  | { readonly type: 'networks'; readonly request: number; readonly choices: readonly NetworkChoice[] }
  /** A Frame just registered: shown and selected, whatever the search and filters were. */
  | { readonly type: 'reveal'; readonly id: string };

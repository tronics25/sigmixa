import type { ClipboardRequest, ClipboardText } from './definitionClipboard';
import type { DbcDatabase, DbcValueTable } from '../../core/dbc/database';
import type { Diagnostic } from '../../core/diagnostics/diagnostic';
import type { FrameSource, ManualFrameDefinition } from '../../core/manual/manualDefinition';
import type { ProjectNetwork } from '../../core/project/networks';
import type { DefinitionIdentityEdit } from '../../core/dbc/definitionIdentity';


/** A network as a Frame chooses it. */
export type FrameNetwork = Pick<ProjectNetwork, 'id' | 'name' | 'attributes'>;
export type PropertyCatalog = Pick<DbcDatabase, 'attributeDefinitions' | 'nodes'> & { readonly claims?: readonly SourceClaim[] };
/** The source addresses a Frame matched by PGN claims in its network, for its PGN and destination (`j1939MatchKey`). */
export interface SourceClaim { readonly frameId: string; readonly networkId: string; readonly key: number; readonly sources: readonly number[] }

export type FrameEditorToExtension =
  | { readonly type: 'ready' }
  | ClipboardRequest
  | { readonly type: 'save'; readonly revision: number; /** Of the last `init` or `identityRefused`. */ readonly loaded: number; readonly identityRevision: number; readonly frame: ManualFrameDefinition;
    /** The Frame's tags as this page last had them from the extension: tags changed in the list since are kept. */ readonly baseTags: readonly string[] }
  /** The answer to `flush`, sent after the save it caused (if any). */
  | { readonly type: 'flushed' }
  | { readonly type: 'saveViewState'; readonly widths: Readonly<Record<string, number>> }
  /** A breadcrumb step: opens the Frame definitions page of that level ('' = the workspace). */
  | { readonly type: 'openList'; readonly level: string };

export type FrameEditorToWebview =
  | ClipboardText
  | { readonly type: 'init'; readonly loaded: number; /** The Frame above that this one overrides. */ readonly override?: string; readonly networks?: readonly FrameNetwork[]; readonly identityRevision?: number; readonly catalog?: PropertyCatalog; readonly tables?: readonly DbcValueTable[]; readonly crumbs?: readonly { readonly label: string; readonly level?: string }[]; readonly listLevel?: string; /** Every tag in use, offered when one is typed. */ readonly knownTags?: readonly string[]; readonly frame: ManualFrameDefinition; readonly widths?: Readonly<Record<string, number>>; /** A Frame just registered: its ID field is focused and selected. */ readonly focusIdentity?: boolean }
  | { readonly type: 'valueTables'; readonly networks?: readonly FrameNetwork[]; readonly catalog?: PropertyCatalog; readonly tables?: readonly DbcValueTable[] }
  | { readonly type: 'sortSignals'; readonly networks?: readonly FrameNetwork[]; readonly catalog?: PropertyCatalog; readonly tables?: readonly DbcValueTable[] }
  /** The Frame's tags as saved now (also from the list), and every tag in use. */
  | { readonly type: 'tags'; readonly tags: readonly string[]; readonly knownTags: readonly string[] }
  /** The Frame's network as saved now, when it was changed elsewhere (undefined: the first one). */
  | { readonly type: 'network'; readonly networkId?: string }
  /** The Frame's CAN ID as saved now, when it followed a node's new source address. */
  | { readonly type: 'canId'; readonly from: number; readonly to: number; readonly destination?: { readonly from?: 0; readonly to?: 0 }; readonly sources?: { readonly from?: readonly FrameSource[]; readonly to?: readonly FrameSource[] } }
  /** The Frame above that this one overrides now, if any: the ID, the network and the name are fixed while there is one. */
  | { readonly type: 'override'; readonly name?: string }
  /** Definitions changed after a save was refused: what the page has may be fine now. */
  | { readonly type: 'checkAgain' }
  /** The Frame as saved now: as an override, its ID, network and name followed the Frame above. */
  | { readonly type: 'followed'; readonly frame: ManualFrameDefinition }
  /** The Frame above is not to be overridden: the ID goes back to that of the Frame as saved. */
  | { readonly type: 'identityRefused'; readonly loaded: number; readonly refused: ManualFrameDefinition; readonly frame: ManualFrameDefinition }
  /** Signals that got IDs of their own, as the Frame above they were shared with applies beside this one now. */
  | { readonly type: 'signalIds'; readonly ids: Readonly<Record<string, string>> }
  | { readonly type: 'focusSignal'; readonly id: string }
  | { readonly type: 'tableRenamed'; readonly from: string; readonly to: string }
  | { readonly type: 'tableDeleted'; readonly name: string; readonly values: Readonly<Record<string, string>> }
  | { readonly type: 'identityChanged'; readonly edit: DefinitionIdentityEdit; readonly identityRevision: number }
  /** Save an edit that is still waiting for a pause in typing now. */
  | { readonly type: 'flush' }
  | { readonly type: 'saveResult'; readonly revision: number; readonly identityRevision?: number; readonly saved: boolean; readonly diagnostics: readonly Diagnostic[]; readonly frame?: ManualFrameDefinition };

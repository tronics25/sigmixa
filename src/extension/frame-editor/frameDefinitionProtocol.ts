import type { ClipboardRequest, ClipboardText } from './definitionClipboard';
import type { DbcAttributeObjectType, DbcDatabase, DbcValueTable } from '../../core/dbc/database';
import type { Diagnostic } from '../../core/diagnostics/diagnostic';
import type { ManualFrameDefinition, ManualSignalDefinition } from '../../core/manual/manualDefinition';
import type { ProjectNetwork } from '../../core/project/networks';
import type { DefinitionIdentityEdit } from '../../core/dbc/definitionIdentity';
import type { DefineAttributeRequest, SaveAttributeDefinitionRequest } from './labelProtocol';


/** A network as a Frame chooses it. */
export type FrameNetwork = Pick<ProjectNetwork, 'id' | 'name' | 'attributes'>;
export type PropertyCatalog = Pick<DbcDatabase, 'attributeDefinitions' | 'nodes'>;

export type FrameEditorToExtension =
  | { readonly type: 'ready' }
  | ClipboardRequest
  | { readonly type: 'save'; readonly revision: number; readonly identityRevision: number; readonly frame: ManualFrameDefinition;
    /** The Frame's tags as this page last had them from the extension: tags changed in the list since are kept. */ readonly baseTags: readonly string[] }
  | { readonly type: 'saveViewState'; readonly widths: Readonly<Record<string, number>> }
  /** A breadcrumb step: opens the Frame definitions page of that level ('' = the workspace). */
  | { readonly type: 'openList'; readonly level: string }
  | DefineAttributeRequest
  | SaveAttributeDefinitionRequest;

export type FrameEditorToWebview =
  | ClipboardText
  | { readonly type: 'init'; readonly networks?: readonly FrameNetwork[]; readonly identityRevision?: number; readonly catalog?: PropertyCatalog; readonly tables?: readonly DbcValueTable[]; readonly crumbs?: readonly { readonly label: string; readonly level?: string }[]; readonly listLevel?: string; /** Every tag in use, offered when one is typed. */ readonly knownTags?: readonly string[]; readonly frame: ManualFrameDefinition; readonly widths?: Readonly<Record<string, number>>; /** A Frame just registered: its ID field is focused and selected. */ readonly focusIdentity?: boolean }
  | { readonly type: 'valueTables'; readonly networks?: readonly FrameNetwork[]; readonly catalog?: PropertyCatalog; readonly tables?: readonly DbcValueTable[] }
  | { readonly type: 'sortSignals'; readonly networks?: readonly FrameNetwork[]; readonly catalog?: PropertyCatalog; readonly tables?: readonly DbcValueTable[] }
  /** The Frame's tags as saved now (also from the list), and every tag in use. */
  | { readonly type: 'tags'; readonly tags: readonly string[]; readonly knownTags: readonly string[] }
  /** The Frame's network as saved now, when it was changed elsewhere (undefined: the first one). */
  | { readonly type: 'network'; readonly networkId?: string }
  /** The Frame's CAN ID as saved now, when it followed a node's new source address. */
  | { readonly type: 'canId'; readonly from: number; readonly to: number }
  | { readonly type: 'focusSignal'; readonly id: string }
  | { readonly type: 'tableRenamed'; readonly from: string; readonly to: string }
  | { readonly type: 'tableDeleted'; readonly name: string; readonly values: Readonly<Record<string, string>> }
  | { readonly type: 'identityChanged'; readonly edit: DefinitionIdentityEdit; readonly identityRevision: number }
  | { readonly type: 'appendSignal'; readonly signal: ManualSignalDefinition }
  /** The answer to defineAttribute: the new attribute's name, or the reason it was refused. */
  | { readonly type: 'attributeDefined'; readonly objectType: DbcAttributeObjectType; readonly name?: string; readonly error?: string; readonly catalog?: PropertyCatalog }
  | { readonly type: 'saveResult'; readonly revision: number; readonly identityRevision?: number; readonly saved: boolean; readonly diagnostics: readonly Diagnostic[]; readonly frame?: ManualFrameDefinition };

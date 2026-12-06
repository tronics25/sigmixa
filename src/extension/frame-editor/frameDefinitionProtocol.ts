import type { DbcAttributeObjectType, DbcDatabase, DbcValueTable } from '../../core/dbc/database';
import type { Diagnostic } from '../../core/diagnostics/diagnostic';
import type { ManualFrameDefinition, ManualSignalDefinition } from '../../core/manual/manualDefinition';
import type { DefinitionIdentityEdit } from '../../core/dbc/definitionIdentity';


export type PropertyCatalog = Pick<DbcDatabase, 'attributeDefinitions' | 'nodes'>;

export type FrameEditorToExtension =
  | { readonly type: 'ready' }
  | { readonly type: 'save'; readonly revision: number; readonly identityRevision: number; readonly frame: ManualFrameDefinition }
  | { readonly type: 'saveViewState'; readonly widths: Readonly<Record<string, number>> }
  /** A breadcrumb step: opens the Frame definitions page of that level ('' = the workspace). */
  | { readonly type: 'openList'; readonly level: string }
  /** Asks for a new attribute's name and type, then defines it for objectType. */
  | { readonly type: 'defineAttribute'; readonly objectType: DbcAttributeObjectType };

export type FrameEditorToWebview =
  | { readonly type: 'init'; readonly identityRevision?: number; readonly catalog?: PropertyCatalog; readonly tables?: readonly DbcValueTable[]; readonly crumbs?: readonly { readonly label: string; readonly level?: string }[]; readonly listLevel?: string; readonly frame: ManualFrameDefinition; readonly widths?: Readonly<Record<string, number>> }
  | { readonly type: 'valueTables'; readonly catalog?: PropertyCatalog; readonly tables?: readonly DbcValueTable[] }
  | { readonly type: 'sortSignals'; readonly catalog?: PropertyCatalog; readonly tables?: readonly DbcValueTable[] }
  | { readonly type: 'focusSignal'; readonly id: string }
  | { readonly type: 'tableRenamed'; readonly from: string; readonly to: string }
  | { readonly type: 'identityChanged'; readonly edit: DefinitionIdentityEdit; readonly identityRevision: number }
  | { readonly type: 'appendSignal'; readonly signal: ManualSignalDefinition }
  /** The answer to defineAttribute: the new attribute's name, or none when cancelled or refused. */
  | { readonly type: 'attributeDefined'; readonly objectType: DbcAttributeObjectType; readonly name?: string; readonly catalog?: PropertyCatalog }
  | { readonly type: 'saveResult'; readonly revision: number; readonly identityRevision?: number; readonly saved: boolean; readonly diagnostics: readonly Diagnostic[]; readonly frame?: ManualFrameDefinition };

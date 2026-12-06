import type { StandaloneEdit } from '../../core/dbc/standaloneEditing';
import type { AttributeDefinitionEdit } from '../../core/dbc/attributeDefinitionEdit';
import type { CommonMetadataEdit, NetworkFields } from '../../core/dbc/commonMetadata';
import type { DefinitionIdentity } from '../../core/dbc/definitionIdentity';
import type { DbcAttributeDefinition, DbcAttributeObjectType, DbcNode, DbcEnvironmentVariable, DbcValueTable } from '../../core/dbc/database';
import type { ManualSignalDefinition } from '../../core/manual/manualDefinition';

export type Labels = Readonly<Record<string, string>>;
export type LabelEdit = { readonly source: 'individual'; readonly values: Labels } | { readonly source: 'table'; readonly name: string };
export type LabelTarget = Pick<ManualSignalDefinition, 'id' | 'name' | 'signedness' | 'lengthBits' | 'valueLabels' | 'labelSource'>;
/** 'network' is the page for the whole DBC: its overview, network attributes and every attribute definition. */
export type CommonSection = 'tables' | 'network' | 'nodes' | 'environment' | 'independent';
export interface CommonListState { query?: string; tableQuery?: string; section?: CommonSection; key?: string }
export interface CommonFrame {
  readonly id: string;
  readonly name: string;
  readonly canId: string;
  readonly senders: readonly string[];
  readonly signals: readonly { readonly id: string; readonly name: string; readonly receivers: readonly string[] }[];
}
export interface ValueTableUse {
  readonly table: string;
  readonly label: string;
  readonly signalId: string;
  readonly frameId?: string;
  readonly groupId?: string;
}
export type LabelPage = { readonly type: 'common'; readonly tableUses?: readonly ValueTableUse[]; readonly listState?: CommonListState; readonly workspaceName?: string; readonly frames: readonly CommonFrame[]; readonly tables: readonly DbcValueTable[];
  readonly environmentVariables: readonly DbcEnvironmentVariable[]; readonly independentSignals: readonly ManualSignalDefinition[];
  readonly network: NetworkFields; readonly nodes: readonly DbcNode[]; readonly attributeDefinitions: readonly DbcAttributeDefinition[] };
export type CommonSaveResult = { readonly type: 'commonSaved'; readonly name: string; readonly ok: boolean; readonly error?: string; readonly page: LabelPage };
/** The answer to defineAttribute: the new attribute's name, or none when cancelled or refused. */
export type AttributeDefined = { readonly type: 'attributeDefined'; readonly objectType: DbcAttributeObjectType; readonly name?: string; readonly page: LabelPage };
export type CommonRowEdit = CommonMetadataEdit | Extract<StandaloneEdit, { type: 'saveEnvironment' }> | AttributeDefinitionEdit
  | { readonly type: 'deleteTable'; readonly name: string; readonly before: Labels }
  | { readonly type: 'saveTable'; readonly originalName?: string; readonly name: string; readonly before?: Labels; readonly values: Labels; readonly create?: boolean };
export type LabelMessage = { readonly type: 'ready' } | { readonly type: 'openWorkspace' } | CommonMetadataEdit | AttributeDefinitionEdit | StandaloneEdit
  | { readonly type: 'changeIdentity'; readonly target: DefinitionIdentity; readonly action: 'rename' | 'delete' }
  | { readonly type: 'openSection'; readonly section: 'independent' | 'list'; readonly listState?: CommonListState }
  | { readonly type: 'saveIndependentList'; readonly before: readonly ManualSignalDefinition[]; readonly values: readonly ManualSignalDefinition[] }
  | { readonly type: 'openTableUse'; readonly frameId: string; readonly signalId?: string; readonly groupId?: string }
  /** Asks for a new attribute's name and type, then defines it for objectType. */
  | { readonly type: 'defineAttribute'; readonly objectType: DbcAttributeObjectType }
  | { readonly type: 'copyIndependent'; readonly id: string }
  | Extract<CommonRowEdit, { type: 'saveTable' }>
  | { readonly type: 'saveCommonRows'; readonly edits: readonly CommonRowEdit[]; readonly selected: string };

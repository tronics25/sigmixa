import type { StandaloneEdit } from '../../core/dbc/standaloneEditing';
import type { AttributeDefinitionEdit } from '../../core/dbc/attributeDefinitionEdit';
import type { CommonMetadataEdit, NetworkFields } from '../../core/dbc/commonMetadata';
import type { DefinitionIdentity } from '../../core/dbc/definitionIdentity';
import type { DbcAttributeDefinition, DbcNode, DbcEnvironmentVariable, DbcValueTable } from '../../core/dbc/database';
import type { ManualSignalDefinition } from '../../core/manual/manualDefinition';

export type Labels = Readonly<Record<string, string>>;
export type LabelEdit = { readonly source: 'individual'; readonly values: Labels } | { readonly source: 'table'; readonly name: string };
export type LabelTarget = Pick<ManualSignalDefinition, 'id' | 'name' | 'signedness' | 'lengthBits' | 'valueLabels' | 'labelSource'>;
export type CommonSection = 'tables' | 'network' | 'nodes' | 'attributes' | 'environment' | 'independent';
export interface CommonListState { query?: string; tableQuery?: string; section?: CommonSection; key?: string }
export interface CommonFrame {
  readonly name: string;
  readonly canId: string;
  readonly format: string;
  readonly senders: readonly string[];
  readonly signals: readonly { readonly name: string; readonly receivers: readonly string[] }[];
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
export type CommonRowEdit = Extract<CommonMetadataEdit, { type: 'saveNode' }> | Extract<StandaloneEdit, { type: 'saveEnvironment' }> | AttributeDefinitionEdit
  | { readonly type: 'deleteTable'; readonly name: string; readonly before: Labels }
  | { readonly type: 'saveTable'; readonly originalName?: string; readonly name: string; readonly before?: Labels; readonly values: Labels; readonly create?: boolean };
export type LabelMessage = { readonly type: 'ready' } | { readonly type: 'openWorkspace' } | CommonMetadataEdit | AttributeDefinitionEdit | StandaloneEdit
  | { readonly type: 'changeIdentity'; readonly target: DefinitionIdentity; readonly action: 'rename' | 'delete' }
  | { readonly type: 'openSection'; readonly section: 'independent' | 'list'; readonly listState?: CommonListState }
  | { readonly type: 'saveIndependentList'; readonly before: readonly ManualSignalDefinition[]; readonly values: readonly ManualSignalDefinition[] }
  | { readonly type: 'openTableUse'; readonly frameId: string; readonly signalId: string; readonly groupId?: string }
  | { readonly type: 'copyIndependent'; readonly id: string }
  | Extract<CommonRowEdit, { type: 'saveTable' }>
  | { readonly type: 'saveCommonRows'; readonly edits: readonly CommonRowEdit[]; readonly selected: string };

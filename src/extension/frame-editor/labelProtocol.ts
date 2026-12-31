import type { ClipboardRequest } from './definitionClipboard';
import type { StandaloneEdit } from '../../core/dbc/standaloneEditing';
import type { AttributeDefinitionEdit } from '../../core/dbc/attributeDefinitionEdit';
import type { ProjectNetwork } from '../../core/project/networks';
import type { CommonMetadataEdit } from '../../core/dbc/commonMetadata';
import type { DefinitionIdentity } from '../../core/dbc/definitionIdentity';
import type { DbcAttributeDefinition, DbcNode, DbcEnvironmentVariable, DbcValueTable } from '../../core/dbc/database';
import type { ManualSignalDefinition } from '../../core/manual/manualDefinition';

export type Labels = Readonly<Record<string, string>>;
export type LabelEdit = { readonly source: 'individual'; readonly values: Labels } | { readonly source: 'table'; readonly name: string };
export type LabelTarget = Pick<ManualSignalDefinition, 'id' | 'name' | 'signedness' | 'lengthBits' | 'valueLabels' | 'labelSource'>;
/** A Signal that uses a value table; one without a Frame (an independent Signal of the DBC) is only named. */
export interface ValueTableUse {
  readonly table: string;
  readonly label: string;
  readonly signalId: string;
  readonly frameId?: string;
  readonly groupId?: string;
}
/** A Frame that refers to a node: as its transmitter or a receiver of one of its Signals. */
export interface NodeUse { readonly node: string; readonly label: string; readonly frameId: string; readonly groupId?: string }
/** A Frame of a network; pgn, fd: what the network's protocol and bus type have to allow for it. */
export interface NetworkUse { readonly network: string; readonly label: string; readonly frameId: string; readonly groupId?: string; readonly pgn?: boolean; readonly fd?: boolean }
export type LabelPage = { readonly type: 'common'; readonly tableUses?: readonly ValueTableUse[]; readonly nodeUses?: readonly NodeUse[];
  readonly workspaceName?: string; readonly tables: readonly DbcValueTable[];
  readonly environmentVariables: readonly DbcEnvironmentVariable[];
  readonly networks: readonly ProjectNetwork[]; readonly networkUses?: readonly NetworkUse[]; /** Nodes show their source address. */ readonly usesJ1939?: boolean; readonly nodes: readonly DbcNode[]; readonly attributeDefinitions: readonly DbcAttributeDefinition[] };
/** undone: an undo or redo changed the definitions (the page is drawn again). */
export type CommonSaveResult = { readonly type: 'commonSaved'; readonly name: string; readonly ok: boolean; readonly error?: string; readonly page: LabelPage; readonly undone?: boolean };
export type CommonRowEdit = CommonMetadataEdit | Extract<StandaloneEdit, { type: 'saveEnvironment' }> | AttributeDefinitionEdit
  /** The whole table of networks: two rows may swap their channels. */
  | { readonly type: 'saveNetworks'; readonly before: readonly ProjectNetwork[]; readonly value: readonly ProjectNetwork[] }
  /** unlink: the Signals using the table keep its labels as their own (asked first by the extension). */
  | { readonly type: 'deleteTable'; readonly name: string; readonly before: Labels; readonly unlink?: boolean }
  /** at: where a new table was inserted among the tables, when not after the last one. */
  | { readonly type: 'saveTable'; readonly originalName?: string; readonly name: string; readonly before?: Labels; readonly values: Labels; readonly create?: boolean; readonly at?: number };
export type LabelMessage = { readonly type: 'ready' } | /** The answer to `flush`: no edit waits to be saved, or it was refused. */ { readonly type: 'flushed' } | ClipboardRequest | { readonly type: 'openWorkspace' } | CommonMetadataEdit | AttributeDefinitionEdit | StandaloneEdit
  /** A rename carries the name typed in the table; a delete is confirmed by the extension. */
  | { readonly type: 'changeIdentity'; readonly target: DefinitionIdentity; readonly action: 'rename' | 'delete'; readonly replacement?: string }
  | { readonly type: 'openTableUse'; readonly frameId: string; readonly signalId?: string; readonly groupId?: string }
  | Extract<CommonRowEdit, { type: 'saveTable' }>
  /** join: the edits go on typing in the same text box, so they are one undo step with the save before. */
  | { readonly type: 'saveCommonRows'; readonly edits: readonly CommonRowEdit[]; readonly selected: string; readonly join?: boolean }
  /** ⌘Z / ⇧⌘Z on the page: the extension puts back the definitions before (or after) the last saved step. */
  | { readonly type: 'stepHistory'; readonly redo: boolean };

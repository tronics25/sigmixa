import { followNodeAddresses } from '../project/nodeSources';
import type { ManualFrameDefinition, ManualSignalDefinition } from '../manual/manualDefinition';
import type { SigMixaProject } from '../project/schema';
import { sameDefault } from './attributeDefinitionEdit';
import { isManagedAttribute, withAttribute, withNodeAttributes } from './attributeEditing';
import type { DbcAttributeDefinition, DbcAttributeObjectType, DbcAttributes, DbcNode, DbcNodeAttributes, DbcRelationObjectType } from './database';
import { NO_NODE } from './dbcText';

export type DefinitionIdentity =
  | { readonly kind: 'node'; readonly name: string }
  | { readonly kind: 'attribute'; readonly name: string; readonly scope: DbcAttributeObjectType };
export interface DefinitionIdentityEdit {
  readonly target: DefinitionIdentity;
  /** Undefined removes the definition and its assignments. */
  readonly replacement?: string;
}

interface References { links: number; assignments: number }
class IdentityReferences {
  readonly references: References = { links: 0, assignments: 0 };
  constructor(readonly edit: DefinitionIdentityEdit) {}

  node(name: string | undefined): string | undefined {
    if (this.edit.target.kind !== 'node' || name !== this.edit.target.name) return name;
    this.references.links++;
    return this.edit.replacement;
  }

  nodes(names: readonly string[]): readonly string[] {
    if (this.edit.target.kind !== 'node' || !names.includes(this.edit.target.name)) return names;
    return names.flatMap(name => this.node(name) ?? []);
  }

  attributes(attributes: DbcAttributes | undefined, type: DbcAttributeObjectType): DbcAttributes | undefined {
    const { target, replacement } = this.edit;
    if (target.kind !== 'attribute' || target.scope !== type || !attributes || !Object.hasOwn(attributes, target.name)) return attributes;
    this.references.assignments++;
    const next = withAttribute(attributes, target.name, undefined);
    return replacement === undefined ? next : withAttribute(next, replacement, attributes[target.name]);
  }

  relations(relations: DbcNodeAttributes | undefined, type: DbcRelationObjectType): DbcNodeAttributes | undefined {
    if (!relations) return relations;
    const { target, replacement } = this.edit;
    if (target.kind === 'node') {
      if (!Object.hasOwn(relations, target.name)) return relations;
      const previous = relations[target.name];
      this.references.assignments += Object.keys(previous).length;
      const next = withNodeAttributes(relations, target.name, undefined);
      return replacement === undefined ? next : withNodeAttributes(next, replacement, previous);
    }
    let next: DbcNodeAttributes | undefined = relations;
    for (const [node, attributes] of Object.entries(relations)) {
      const changed = this.attributes(attributes, type);
      if (changed !== attributes) next = withNodeAttributes(next, node, changed);
    }
    return next;
  }

  signal(signal: ManualSignalDefinition): ManualSignalDefinition {
    const receivers = this.nodes(signal.receivers ?? []);
    const attributes = this.attributes(signal.attributes, 'SG_');
    const nodeAttributes = this.relations(signal.nodeAttributes, 'BU_SG_REL_');
    if ((receivers === signal.receivers || (!signal.receivers && !receivers.length)) &&
        attributes === signal.attributes && nodeAttributes === signal.nodeAttributes) return signal;
    return { ...signal, receivers: receivers.length ? receivers : undefined, attributes, nodeAttributes };
  }

  frame(frame: ManualFrameDefinition): ManualFrameDefinition {
    const transmitter = this.node(frame.transmitter);
    const extra = this.nodes(frame.extraTransmitters ?? []);
    const attributes = this.attributes(frame.attributes, 'BO_');
    const nodeAttributes = this.relations(frame.nodeAttributes, 'BU_BO_REL_');
    const signals = frame.signals.map(signal => this.signal(signal));
    if (transmitter === frame.transmitter && (extra === frame.extraTransmitters || (!frame.extraTransmitters && !extra.length)) &&
        attributes === frame.attributes && nodeAttributes === frame.nodeAttributes &&
        signals.every((signal, index) => signal === frame.signals[index])) return frame;
    const promote = frame.transmitter !== undefined && transmitter === undefined;
    const additional = promote ? extra.slice(1) : extra;
    return { ...frame, transmitter: promote ? extra[0] : transmitter, extraTransmitters: additional.length ? additional : undefined,
      // Without its node an address stays: what the Frame is matched by does not change.
      ...(frame.sourceAddresses ? { sourceAddresses: frame.sourceAddresses.map((item) => { const node = this.node(item.node); return { address: item.address, ...(node === undefined ? {} : { node }) }; }) } : {}),
      attributes, nodeAttributes, signals };
  }
}

export function updateFrameIdentity(frame: ManualFrameDefinition, edit: DefinitionIdentityEdit): ManualFrameDefinition {
  return new IdentityReferences(edit).frame(frame);
}

function rewriteProject(project: SigMixaProject, edit: DefinitionIdentityEdit) {
  const changes = new IdentityReferences(edit);
  const database = project.database ?? {};
  return {
    references: changes.references,
    project: {
      ...project, frames: project.frames.map(frame => changes.frame(frame)),
      ...(project.networks ? { networks: project.networks.map(network => ({ ...network, attributes: changes.attributes(network.attributes, '') })) } : {}),
      analysisGroups: project.analysisGroups?.map(group => ({ ...group, frames: group.frames.map(frame => changes.frame(frame)) })),
      database: {
        ...database,
        nodes: database.nodes?.map(node => ({ ...node, attributes: changes.attributes(node.attributes, 'BU_') })),
        environmentVariables: database.environmentVariables?.map(variable => ({ ...variable,
          accessNodes: changes.nodes(variable.accessNodes),
          attributes: changes.attributes(variable.attributes, 'EV_'),
          nodeAttributes: changes.relations(variable.nodeAttributes, 'BU_EV_REL_'),
        })),
        independentSignals: database.independentSignals?.map(signal => changes.signal(signal)),
      },
    },
  };
}

/** Preserve opaque DBC records whenever their meaning cannot be updated safely. */
function hasOpaqueReference(project: SigMixaProject, target: DefinitionIdentity): boolean {
  const statements = (project.database?.unknownStatements ?? []).concat(
    project.frames.flatMap(frame => frame.unsupportedStatements ?? []),
    (project.analysisGroups ?? []).flatMap(group => group.frames.flatMap(frame => frame.unsupportedStatements ?? [])));
  if (target.kind === 'node') {
    return statements.some(statement => statement.replace(/"(?:[^"\\]|\\[\s\S])*"/g, '').match(/[A-Za-z_]\w*/g)?.some(word => word === target.name));
  }
  return statements.some(statement => /^\s*BA\w*_\s+(?:(?:BU_|BO_|SG_|EV_|BU_\w+_REL_)\s+)?"([^"]+)"/.exec(statement)?.[1] === target.name);
}

export function applyDefinitionIdentity(project: SigMixaProject, edit: DefinitionIdentityEdit):
  { project: SigMixaProject; definition: DbcNode | DbcAttributeDefinition; references: References } |
  { error: 'missing' | 'managed' | 'name' | 'default' | 'opaque' } {
  const { target, replacement } = edit;
  const database = project.database;
  const definition = target.kind === 'node' ? database?.nodes?.find(node => node.name === target.name)
    : database?.attributeDefinitions?.find(item => item.name === target.name && item.objectType === target.scope);
  if (!database || !definition) return { error: 'missing' } as const;
  if (target.kind === 'attribute' && isManagedAttribute(target.scope, target.name)) return { error: 'managed' } as const;
  if (replacement !== undefined) {
    if (replacement === target.name || !replacement.trim() || replacement.trim() !== replacement || /[\r\n]/.test(replacement) ||
        (target.kind === 'node' ? replacement === NO_NODE : /["\\]/.test(replacement) || isManagedAttribute(target.scope, replacement))) {
      return { error: 'name' } as const;
    }
    const used = target.kind === 'node' ? database.nodes?.some(node => node.name === replacement)
      : database.attributeDefinitions?.some(item => item.objectType === target.scope && item.name === replacement);
    if (used) return { error: 'name' } as const;
    const occupied = rewriteProject(project, { target: { ...target, name: replacement } }).references;
    if (occupied.links || occupied.assignments || hasOpaqueReference(project, { ...target, name: replacement })) return { error: 'name' } as const;
    if (target.kind === 'attribute') {
      const family = database.attributeDefinitions?.filter(item => sameDefault(item, { objectType: target.scope, name: replacement }));
      if (family?.some(item => 'objectType' in definition && item.default !== definition.default)) return { error: 'default' } as const;
    }
  }
  if (hasOpaqueReference(project, target)) return { error: 'opaque' } as const;
  const result = rewriteProject(project, edit);
  const updated = result.project.database;
  if (target.kind === 'node') {
    const next = { ...result.project, database: {
      ...updated, nodes: updated.nodes?.flatMap(node => node.name !== target.name ? [node] : replacement === undefined ? [] : [{ ...node, name: replacement }]),
    } };
    // A Frame of several nodes is matched by those left.
    return { ...result, project: replacement === undefined ? followNodeAddresses(project, next, true) : next, definition };
  }
  return { ...result, project: { ...result.project, database: {
    ...updated, attributeDefinitions: updated.attributeDefinitions?.flatMap(item => item.objectType !== target.scope || item.name !== target.name ? [item]
      : replacement === undefined ? [] : [{ ...item, name: replacement }]),
  } }, definition };
}

import { networkDatabase, networkOf, projectNetworks, freeNetworkName, type ProjectNetwork } from '../project/networks';
import type { SigMixaProject } from '../project/schema';
import type { ManualFrameDefinition } from '../manual/manualDefinition';
import type { DbcSourceEncoding } from './database';
import { exportDbc, frameNodes, frameTables, type DbcExportResult } from './dbcWrite';

export interface NetworkDbc { readonly network: ProjectNetwork; readonly fileName: string; readonly encoding: DbcSourceEncoding; readonly result: DbcExportResult }

/** One DBC per network. Nodes and value tables go to the networks whose Frames use them; those no Frame uses, to each. */
export function exportNetworkDbcs(project: SigMixaProject): NetworkDbc[] {
  const networks = projectNetworks(project); const names: { name: string }[] = [];
  const elsewhere = { nodes: new Set(project.frames.flatMap(frameNodes)), tables: new Set(project.frames.flatMap(frameTables)) };
  return networks.map((network) => {
    // A name that is no file name on some system is written with "-" in its place.
    const name = freeNetworkName(names, network.name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/[. ]+$/, '')); names.push({ name });
    const frames = project.frames.filter((frame) => networkOf(networks, frame).id === network.id);
    return { network, fileName: `${name}.dbc`, encoding: network.sourceEncoding ?? 'utf-8', result: exportDbc(frames, networkDatabase(project.database, network), networks.length > 1 ? { onlyIfUsed: elsewhere } : {}) };
  });
}
/** One Frame as a DBC, with the values of its network. */
export function exportFrameDbc(project: SigMixaProject, frame: ManualFrameDefinition): NetworkDbc {
  const network = networkOf(projectNetworks(project), frame);
  return { network, fileName: '', encoding: network.sourceEncoding ?? 'utf-8', result: exportDbc([frame], networkDatabase(project.database, network), { selection: true }) };
}

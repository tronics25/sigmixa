import { frameIdText } from '../frame/frameTags';
import { j1939MatchKey, j1939Sources, matchesByPgn, nodeAddresses, sourcesOverlap } from '../frame/j1939';
import type { ManualFrameDefinition } from '../manual/manualDefinition';
import { frameKey, groupChain, resolveGroupProject } from './analysisGroups';
import { followOverrides } from './overrideFollow';
import { networkOf, networksMeet, projectNetworks, type ProjectNetwork } from './networks';
import type { SigMixaProject } from './schema';

/** Two Frames of which a received frame could be either: the same CAN ID, or the same PGN from a source of both, on one channel. */
export interface FrameConflict {
  readonly kind: 'canId' | 'pgn';
  /** The group whose logs both apply to, or undefined for the workspace. */
  readonly place: string | undefined;
  readonly frames: readonly [ManualFrameDefinition, ManualFrameDefinition];
  readonly networks: readonly [ProjectNetwork, ProjectNetwork];
}

/**
 * The Frames that cannot be told apart, in the workspace and in every group as it is resolved (with the definitions and
 * channels above it). Frames of one network are compared within their own level only: a group's Frame takes the place of
 * the one above it.
 */
export function frameConflicts(project: SigMixaProject): FrameConflict[] {
  const found: FrameConflict[] = []; const addresses = nodeAddresses(project.database?.nodes);
  const isPlugin = (frame: ManualFrameDefinition) => frame.origin?.type === 'plugin';
  for (const place of [undefined, ...(project.analysisGroups ?? []).map((group) => group.id)]) {
    const chain = groupChain(project, place); const resolved = resolveGroupProject(project, place); const networks = projectNetworks(resolved);
    // A level's own duplicates are looked for in that level as it is written: resolving keeps only one of them.
    const own = place === undefined ? project.frames : chain[chain.length - 1]?.frames ?? [];
    const ownSet = new Set(own); const frames = [...own, ...resolved.frames.filter((frame) => !ownSet.has(frame))];
    const compare = (kind: FrameConflict['kind'], keyOf: (frame: ManualFrameDefinition) => string | undefined) => {
      const buckets = new Map<string, ManualFrameDefinition[]>();
      for (const frame of frames) { const key = keyOf(frame); if (key === undefined) continue; const bucket = buckets.get(key); if (bucket) bucket.push(frame); else buckets.set(key, [frame]); }
      for (const bucket of buckets.values()) for (let a = 0; a < bucket.length; a++) for (let b = a + 1; b < bucket.length; b++) {
        const pair = [bucket[a], bucket[b]] as const; const [one, other] = [networkOf(networks, pair[0]), networkOf(networks, pair[1])];
        const sameLevel = ownSet.has(pair[0]) && ownSet.has(pair[1]);
        // The channels of a group can bring together two Frames that both come from above it.
        const meets = isPlugin(pair[0]) || isPlugin(pair[1]) || one.id === other.id ? sameLevel : networksMeet(one, other);
        if (!meets || kind === 'pgn' && (frameKey(pair[0]) === frameKey(pair[1]) || !sourcesOverlap(j1939Sources(pair[0], addresses), j1939Sources(pair[1], addresses)))) continue;
        // One CAN ID for two Frames of a PGN: one for destination 00, the other for any.
        if (kind === 'canId' && pair.every(matchesByPgn) && j1939MatchKey(pair[0]) !== j1939MatchKey(pair[1])) continue;
        found.push({ kind, place, frames: pair, networks: [one, other] });
      }
    };
    compare('canId', (frame) => Number.isInteger(frame.canId) ? frameKey(frame) : undefined);
    compare('pgn', (frame) => matchesByPgn(frame) && Number.isInteger(frame.canId) ? `${j1939MatchKey(frame)}` : undefined);
  }
  return found;
}

/** What a conflict is told by in the project before and after a change. */
export const conflictKey = (conflict: FrameConflict) => JSON.stringify([conflict.kind, conflict.place, ...conflict.frames.map((frame) => frame.id).sort()]);
/** The conflicts a change makes, also through the overrides that follow it: those already there are left to be put right one by one. */
export function newFrameConflicts(before: SigMixaProject, after: SigMixaProject): FrameConflict[] {
  const next = frameConflicts(followOverrides(before, after)); if (!next.length) return next;
  const known = new Set(frameConflicts(before).map(conflictKey)); return next.filter((conflict) => !known.has(conflictKey(conflict)));
}

/** A Frame as a message names it: its CAN ID or PGN, and its name. */
export function conflictFrameText(frame: ManualFrameDefinition): string { return `${frameIdText(frame)} ${frame.name}`.trim(); }

import { followedText, withFollowedOf } from '../frame/frameIdentity';
import { j1939CanId, j1939Pgn, j1939Priority, j1939SourceAddress, matchesByPgn } from '../frame/j1939';
import type { ManualFrameDefinition } from '../manual/manualDefinition';
import { copyForOverride, groupChain, overriddenFrames, resolveGroupProject, updateGroup } from './analysisGroups';
import type { SigMixaProject } from './schema';

const unchanged = (one: ManualFrameDefinition, other: ManualFrameDefinition) => one === other || followedText(one) === followedText(other);

/**
 * What an override cannot change itself follows the Frame above when a change gives that one another ID, network or name:
 * it is of that Frame. Its Signals and everything else stay its own. Which Frame it overrides is told from the project
 * before the change, so nothing more is stored. From the top down, so an override of an override follows too.
 */
export function followOverrides(before: SigMixaProject, after: SigMixaProject): SigMixaProject {
  if (before === after || !after.analysisGroups?.some((group) => group.frames.length)) return after;
  let result = after; const depth = (id: string) => groupChain(after, id).length;
  /** For a level: the Frames that apply there and are another one's now, by what they were. */
  const known = new Map<string | undefined, Map<string, ManualFrameDefinition>>(); const changed = (parentId: string | undefined) => {
    let found = known.get(parentId); if (found) return found;
    known.set(parentId, found = new Map());
    const next = new Map(resolveGroupProject(result, parentId).frames.map((frame) => [frame.id, frame]));
    // One that a group in between hides by now is still followed: looked for where it is defined, from the nearest level up.
    const defined = [...groupChain(result, parentId).reverse().map((group) => group.frames), result.frames];
    for (const frame of resolveGroupProject(before, parentId).frames) {
      let now = next.get(frame.id); for (const frames of now ? [] : defined) if (now = frames.find((item) => item.id === frame.id)) break;
      if (now && !unchanged(frame, now)) found.set(frame.id, now);
    }
    return found;
  };
  for (const { id, parentId } of [...after.analysisGroups].sort((a, b) => depth(a.id) - depth(b.id))) {
    const earlier = before.analysisGroups?.find((group) => group.id === id); const own = result.analysisGroups!.find((group) => group.id === id)!.frames;
    if (!earlier?.frames.length || !own.length) continue;
    const moved = changed(parentId); if (!moved.size) continue;
    const find = overriddenFrames(before, earlier.parentId); const was = new Map(earlier.frames.map((frame) => [frame.id, frame]));
    const frames = own.map((frame) => {
      const old = was.get(frame.id); const above = old && find(old).find((item) => item.same)?.frame; const now = above && moved.get(above.id);
      return now ? followed(result, frame, above, now) : frame;
    });
    if (frames.some((frame, index) => frame !== own[index])) result = updateGroup(result, id, (group) => ({ ...group, frames }));
  }
  return result;
}

function followed(project: SigMixaProject, own: ManualFrameDefinition, above: ManualFrameDefinition, now: ManualFrameDefinition): ManualFrameDefinition {
  const next = withFollowedOf(own, copyForOverride(project, now, own.id), above);
  // A priority of its own says nothing about what it overrides: it stays.
  return next.canId !== own.canId && matchesByPgn(own) && matchesByPgn(next) && Number.isInteger(next.canId) ? { ...next, canId: j1939CanId(j1939Priority(own.canId), j1939Pgn(next.canId), j1939SourceAddress(next.canId), next.canId) } : next;
}

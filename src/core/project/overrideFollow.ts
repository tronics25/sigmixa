import { followedText, identityText, withFollowedOf } from '../frame/frameIdentity';
import { j1939CanId, j1939Pgn, j1939Priority, j1939SourceAddress, matchesByPgn } from '../frame/j1939';
import type { ManualFrameDefinition } from '../manual/manualDefinition';
import { copyForOverride, groupChain, overriddenFrames, resolveGroupProject, updateGroup } from './analysisGroups';
import type { SigMixaProject } from './schema';

const unchanged = (one: ManualFrameDefinition, other: ManualFrameDefinition) => one === other || followedText(one) === followedText(other);

/** A group's Frame that became an override because the one above got its ID: both as they were, for when that one goes back. */
interface Joined { readonly groupId: string; readonly frameId: string; readonly aboveId: string; readonly aboveWas: string; readonly own: ManualFrameDefinition }
const joinedOf = new WeakMap<SigMixaProject, readonly Joined[]>();
/** The same project again (read, or changed further): what is known for going back is kept. Not stored: pages can undo for as long only. */
export function keepJoined<T extends SigMixaProject>(from: SigMixaProject, to: T): T { const joined = joinedOf.get(from); if (joined?.length) joinedOf.set(to, joined); return to; }

/**
 * What an override cannot change itself is that of the Frame above. A Frame that becomes an override gets it at once, and
 * when a change gives the one above another ID, network or name the override follows. Its Signals and everything else stay
 * its own. Which Frame it overrides is told from the project before the change, so nothing more is stored. From the top
 * down, so an override of an override follows too.
 */
export function followOverrides(before: SigMixaProject, after: SigMixaProject): SigMixaProject {
  if (before === after || !after.analysisGroups?.some((group) => group.frames.length)) return after;
  let result = after; const earlierJoined = joinedOf.get(before); let joined = earlierJoined ?? []; const depth = (id: string) => groupChain(after, id).length;
  /** For a level: the Frames that applied there before, and those that are another one's now. */
  const known = new Map<string | undefined, { readonly was: ReadonlyMap<string, ManualFrameDefinition>; readonly moved: ReadonlyMap<string, ManualFrameDefinition> }>();
  const above = (parentId: string | undefined) => {
    let found = known.get(parentId); if (found) return found;
    const next = new Map(resolveGroupProject(result, parentId).frames.map((frame) => [frame.id, frame])); const was = new Map(resolveGroupProject(before, parentId).frames.map((frame) => [frame.id, frame])); const moved = new Map<string, ManualFrameDefinition>();
    // One that a group in between hides by now is still followed: looked for where it is defined, from the nearest level up.
    const defined = [...groupChain(result, parentId).reverse().map((group) => group.frames), result.frames];
    for (const frame of was.values()) {
      let now = next.get(frame.id); for (const frames of now ? [] : defined) if (now = frames.find((item) => item.id === frame.id)) break;
      if (now && !unchanged(frame, now)) moved.set(frame.id, now);
    }
    known.set(parentId, found = { was, moved }); return found;
  };
  for (const { id, parentId } of [...after.analysisGroups].sort((a, b) => depth(a.id) - depth(b.id))) {
    const own = result.analysisGroups!.find((group) => group.id === id)!.frames; if (!own.length) continue;
    const earlier = before.analysisGroups?.find((group) => group.id === id); const { was, moved } = above(parentId);
    const findBefore = overriddenFrames(before, earlier?.parentId); const findNow = overriddenFrames(result, parentId); const old = new Map(earlier?.frames.map((frame) => [frame.id, frame]));
    // Where one of the group's Frames overrides it already, another with that ID is a conflict, not an override.
    const overBefore = (item: ManualFrameDefinition) => { const mine = old.get(item.id); return mine && findBefore(mine).find((entry) => entry.same)?.frame; }; const claimed = new Set(own.flatMap((item) => overBefore(item)?.id ?? []));
    const frames = own.map((item) => {
      let frame = item; const mine = old.get(item.id); const over = overBefore(item); const now = over && moved.get(over.id);
      if (now) {
        const back = joined.find((entry) => entry.groupId === id && entry.frameId === item.id && entry.aboveId === over.id && entry.aboveWas === identityText(now));
        if (back) { joined = joined.filter((entry) => entry !== back); return withFollowedOf(item, back.own); }
        frame = taken(result, item, now, over);
      }
      const upper = findNow(frame).find((entry) => entry.same)?.frame; if (!upper || upper.id === over?.id || claimed.has(upper.id)) return frame;
      // It overrides this one since the change. When the one above came to it, both can go back.
      const earlierUpper = was.get(upper.id);
      if (mine && earlierUpper && moved.has(upper.id)) joined = [...joined.filter((entry) => entry.groupId !== id || entry.frameId !== item.id), { groupId: id, frameId: item.id, aboveId: upper.id, aboveWas: identityText(earlierUpper), own: mine }];
      return taken(result, frame, upper);
    });
    if (frames.some((frame, index) => frame !== own[index])) result = updateGroup(result, id, (group) => ({ ...group, frames }));
  }
  if (earlierJoined || joined.length) joinedOf.set(result, joined);
  return result;
}

/** What is the Frame's above, as `now` has it: all of it, or what differs from `before`. */
function taken(project: SigMixaProject, own: ManualFrameDefinition, now: ManualFrameDefinition, before?: ManualFrameDefinition): ManualFrameDefinition {
  const next = withFollowedOf(own, copyForOverride(project, now, own.id), before);
  // A priority of its own says nothing about what it overrides: it stays.
  return next.canId !== own.canId && matchesByPgn(own) && matchesByPgn(next) && Number.isInteger(next.canId) ? { ...next, canId: j1939CanId(j1939Priority(own.canId), j1939Pgn(next.canId), j1939SourceAddress(next.canId), next.canId) } : next;
}

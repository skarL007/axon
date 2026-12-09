/**
 * Hand-off between the realtime reaction events and the super reaction pills.
 *
 * A burst plays only for a super reaction added while the user is watching:
 * `chatStore.onReactionAdded` announces each `reaction_added` that carries
 * `burst`, and the pill for that message and emoji plays it. Reactions that
 * arrive with a message list (history, search, jump-to) are never announced,
 * so they never play.
 *
 * The announcement is kept briefly because the pill may not exist yet when it
 * is made: the first super reaction with an emoji, or an upgrade of a normal
 * one, creates the super pill in the render the store update causes. A
 * mounted pill hears the announcement through its subscription; a pill that
 * mounts afterwards takes it on mount. Whichever takes it first plays it, once.
 */

/** How long an announcement waits for its pill to mount. */
export const SUPER_REACTION_ANNOUNCE_TTL_MS = 1500;

const pending = new Map<string, number>();
const listeners = new Map<string, Set<() => void>>();

function keyOf(messageId: string, emoji: string): string {
  return `${messageId}\u0000${emoji}`;
}

function prune(now: number): void {
  for (const [key, at] of pending) {
    if (now - at > SUPER_REACTION_ANNOUNCE_TTL_MS) pending.delete(key);
  }
}

/** A super reaction with `emoji` was just added to `messageId` (realtime only). */
export function announceSuperReaction(messageId: string, emoji: string, now: number = Date.now()): void {
  prune(now);
  const key = keyOf(messageId, emoji);
  pending.set(key, now);
  const subscribed = listeners.get(key);
  if (!subscribed) return;
  for (const listener of [...subscribed]) listener();
}

/**
 * Takes the pending announcement for this pill, if one is fresh. Returns
 * true at most once per announcement.
 */
export function takeSuperReactionBurst(messageId: string, emoji: string, now: number = Date.now()): boolean {
  const key = keyOf(messageId, emoji);
  const at = pending.get(key);
  if (at === undefined) return false;
  pending.delete(key);
  return now - at <= SUPER_REACTION_ANNOUNCE_TTL_MS;
}

/** Calls `listener` on each announcement for this message and emoji; returns the unsubscribe. */
export function subscribeSuperReactionBursts(messageId: string, emoji: string, listener: () => void): () => void {
  const key = keyOf(messageId, emoji);
  let set = listeners.get(key);
  if (!set) {
    set = new Set();
    listeners.set(key, set);
  }
  set.add(listener);
  return () => {
    const current = listeners.get(key);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) listeners.delete(key);
  };
}

/** Test helper: forget every announcement and listener. */
export function resetSuperReactionBursts(): void {
  pending.clear();
  listeners.clear();
}

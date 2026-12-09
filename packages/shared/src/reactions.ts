import type { Reaction } from './types.js';
import { TokenBucketCooldown } from './cooldown.js';

/**
 * Super reactions: a reaction drawn as a distinct pill whose arrival plays an
 * animated burst for everyone watching the message.
 *
 * Storage keeps one row per user per emoji per message; the row's `burst`
 * flag says which kind it is. Adding a super reaction over your normal one
 * upgrades the row, adding a normal one over your super one changes nothing,
 * and removing removes whichever you have.
 */

/** Super reactions a user may add back to back. */
export const SUPER_REACTION_BURST = 20;
/** One more super reaction becomes available every this many ms (20 per 10 minutes sustained). */
export const SUPER_REACTION_REFILL_MS = 30_000;

/** Whether a reaction row is a super reaction. Rows from peers that predate the flag are normal. */
export function isSuperReaction(reaction: Pick<Reaction, 'burst'>): boolean {
  return reaction.burst === true;
}

/** The reactions shown as one pill: one emoji, one kind. */
export interface ReactionGroup {
  /** Stable key for the pill: the emoji plus its kind. */
  key: string;
  emoji: string;
  burst: boolean;
  reactions: Reaction[];
}

/** Key of the pill a reaction belongs to. Normal and super reactions of the same emoji are separate pills. */
export function reactionGroupKey(emoji: string, burst: boolean): string {
  return `${burst ? 'super' : 'normal'}\u0000${emoji}`;
}

/**
 * Groups a message's reactions into pills, in the order each pill's first
 * reaction appears in `reactions`. A super pill and a normal pill of the same
 * emoji are separate groups, as on Discord.
 */
export function groupReactions(reactions: readonly Reaction[]): ReactionGroup[] {
  const groups = new Map<string, ReactionGroup>();
  for (const reaction of reactions) {
    const burst = isSuperReaction(reaction);
    const key = reactionGroupKey(reaction.emoji, burst);
    const group = groups.get(key);
    if (group) group.reactions.push(reaction);
    else groups.set(key, { key, emoji: reaction.emoji, burst, reactions: [reaction] });
  }
  return [...groups.values()];
}

/**
 * Applies a `reaction_added` event to a message's reactions: the row replaces
 * any row of the same user and emoji (the upgrade from normal to super keeps
 * the row's id and position), otherwise it is appended.
 */
export function applyReactionAdded(reactions: readonly Reaction[], added: Reaction): Reaction[] {
  const index = reactions.findIndex((r) => r.id === added.id
    || (r.userId === added.userId && r.emoji === added.emoji));
  if (index === -1) return [...reactions, added];
  const next = [...reactions];
  next[index] = { ...added, user: added.user ?? reactions[index]?.user };
  return next;
}

/**
 * Per-user limit on super reactions, `SUPER_REACTION_BURST` back to back and
 * then one every `SUPER_REACTION_REFILL_MS`. Only an add that creates or
 * upgrades a super reaction spends from it.
 */
export class SuperReactionCooldown extends TokenBucketCooldown {
  constructor(
    burst: number = SUPER_REACTION_BURST,
    refillMs: number = SUPER_REACTION_REFILL_MS,
  ) {
    super(burst, refillMs);
  }
}

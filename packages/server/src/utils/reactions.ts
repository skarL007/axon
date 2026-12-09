import { and, eq } from 'drizzle-orm';
import { SuperReactionCooldown, type CooldownVerdict } from '@backspace/shared';
import { schema, type DBHandle } from '../db/index.js';
import { generateSnowflake } from './snowflake.js';

/**
 * Reaction writes shared by the WebSocket handlers and the federation relay.
 *
 * A user holds at most one row per emoji per message (unique index), and the
 * row's `burst` flag says whether it is a super reaction:
 * - no row: insert one of the requested kind;
 * - a normal row and a super request: upgrade the row in place (same id);
 * - anything else (a normal request over either kind, a super request over a
 *   super row): nothing changes.
 * Removing deletes whichever row the user has.
 */

/** What an add would do to the reactor's existing row, if any. */
export type ReactionAddPlan = 'insert' | 'upgrade' | 'unchanged';

export function planReactionAdd(existing: { burst: boolean } | undefined, burst: boolean): ReactionAddPlan {
  if (!existing) return 'insert';
  return burst && !existing.burst ? 'upgrade' : 'unchanged';
}

/** The row after an add, as clients and the relay describe it. */
export interface ReactionAddResult {
  outcome: ReactionAddPlan;
  id: string;
  createdAt: number;
  burst: boolean;
}

interface ReactionAddInput {
  messageId: string;
  userId: string;
  emoji: string;
  burst: boolean;
  /** Timestamp for a new row; an upgrade keeps the row's own. */
  createdAt: number;
}

/**
 * Called after the plan is known and before anything is written. Returning
 * false aborts the add (used for the super reaction rate limit, which only
 * an insert or upgrade of a super reaction spends from).
 */
export type ReactionAddGate = (plan: ReactionAddPlan, burst: boolean) => boolean;

function existingSpaceReaction(db: DBHandle, input: Pick<ReactionAddInput, 'messageId' | 'userId' | 'emoji'>) {
  return db.select({ id: schema.reactions.id, createdAt: schema.reactions.createdAt, burst: schema.reactions.burst })
    .from(schema.reactions)
    .where(and(
      eq(schema.reactions.messageId, input.messageId),
      eq(schema.reactions.userId, input.userId),
      eq(schema.reactions.emoji, input.emoji),
    ))
    .get();
}

function existingDmReaction(db: DBHandle, input: Pick<ReactionAddInput, 'messageId' | 'userId' | 'emoji'>) {
  return db.select({ id: schema.dmReactions.id, createdAt: schema.dmReactions.createdAt, burst: schema.dmReactions.burst })
    .from(schema.dmReactions)
    .where(and(
      eq(schema.dmReactions.dmMessageId, input.messageId),
      eq(schema.dmReactions.userId, input.userId),
      eq(schema.dmReactions.emoji, input.emoji),
    ))
    .get();
}

/**
 * Adds (or upgrades) a reaction on a space message. Returns null when the
 * gate refused the add; otherwise the outcome and the row as it now stands.
 * better-sqlite3 is synchronous, so read and write cannot interleave with
 * another handler.
 */
export function addSpaceReaction(db: DBHandle, input: ReactionAddInput, gate?: ReactionAddGate): ReactionAddResult | null {
  const existing = existingSpaceReaction(db, input);
  const plan = planReactionAdd(existing, input.burst);
  if (gate && !gate(plan, input.burst)) return null;
  if (plan === 'unchanged' && existing) {
    return { outcome: plan, id: existing.id, createdAt: existing.createdAt, burst: existing.burst };
  }
  if (plan === 'upgrade' && existing) {
    db.update(schema.reactions).set({ burst: true }).where(eq(schema.reactions.id, existing.id)).run();
    return { outcome: plan, id: existing.id, createdAt: existing.createdAt, burst: true };
  }
  const id = generateSnowflake();
  db.insert(schema.reactions).values({
    id,
    messageId: input.messageId,
    userId: input.userId,
    emoji: input.emoji,
    burst: input.burst,
    createdAt: input.createdAt,
  }).run();
  return { outcome: 'insert', id, createdAt: input.createdAt, burst: input.burst };
}

/** `addSpaceReaction` for a DM message (`messageId` is the local `dm_messages.id`). */
export function addDmReaction(db: DBHandle, input: ReactionAddInput, gate?: ReactionAddGate): ReactionAddResult | null {
  const existing = existingDmReaction(db, input);
  const plan = planReactionAdd(existing, input.burst);
  if (gate && !gate(plan, input.burst)) return null;
  if (plan === 'unchanged' && existing) {
    return { outcome: plan, id: existing.id, createdAt: existing.createdAt, burst: existing.burst };
  }
  if (plan === 'upgrade' && existing) {
    db.update(schema.dmReactions).set({ burst: true }).where(eq(schema.dmReactions.id, existing.id)).run();
    return { outcome: plan, id: existing.id, createdAt: existing.createdAt, burst: true };
  }
  const id = generateSnowflake();
  db.insert(schema.dmReactions).values({
    id,
    dmMessageId: input.messageId,
    userId: input.userId,
    emoji: input.emoji,
    burst: input.burst,
    createdAt: input.createdAt,
  }).run();
  return { outcome: 'insert', id, createdAt: input.createdAt, burst: input.burst };
}

/**
 * The instance-wide super reaction limit, keyed by the reactor's user id on
 * this instance. In memory like the soundboard cooldown: a restart refills
 * every bucket. Relayed reactions do not spend from it; the reactor's own
 * instance enforced its limit when they reacted.
 */
export const superReactionCooldown = new SuperReactionCooldown();

/**
 * Gate for a locally originated add: an insert or upgrade of a super
 * reaction spends one token; a refusal reports how long to wait.
 */
export function superReactionGate(userId: string, onRefused: (verdict: Extract<CooldownVerdict, { ok: false }>) => void): ReactionAddGate {
  return (plan, burst) => {
    if (!burst || plan === 'unchanged') return true;
    const verdict = superReactionCooldown.tryConsume(userId);
    if (verdict.ok) return true;
    onRefused(verdict);
    return false;
  };
}

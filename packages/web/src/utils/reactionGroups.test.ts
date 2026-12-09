import { describe, expect, it } from 'vitest';
import {
  applyReactionAdded,
  groupReactions,
  isSuperReaction,
  reactionGroupKey,
  SUPER_REACTION_BURST,
  SUPER_REACTION_REFILL_MS,
  SuperReactionCooldown,
  type Reaction,
} from '@backspace/shared';

// Shared super reaction helpers (packages/shared/src/reactions.ts): pills are
// grouped by emoji AND kind, reaction_added replaces the reactor's row, and
// the per-user limit is a token bucket.

function r(id: string, userId: string, emoji: string, burst?: boolean, createdAt = 1): Reaction {
  return { id, messageId: 'm', userId, emoji, createdAt, ...(burst === undefined ? {} : { burst }) };
}

describe('groupReactions', () => {
  it('puts normal and super reactions of the same emoji in separate pills, in first-seen order', () => {
    const groups = groupReactions([
      r('1', 'a', '🎉'),
      r('2', 'b', '🎉', true),
      r('3', 'c', '👍', false),
      r('4', 'd', '🎉', false),
      r('5', 'e', '🎉', true),
    ]);
    expect(groups.map(g => [g.emoji, g.burst, g.reactions.map(x => x.id)])).toEqual([
      ['🎉', false, ['1', '4']],
      ['🎉', true, ['2', '5']],
      ['👍', false, ['3']],
    ]);
    expect(new Set(groups.map(g => g.key)).size).toBe(3);
    expect(groups[1]!.key).toBe(reactionGroupKey('🎉', true));
  });

  it('treats a row without the flag (an older peer) as normal', () => {
    expect(isSuperReaction(r('1', 'a', '🎉'))).toBe(false);
    expect(groupReactions([r('1', 'a', '🎉'), r('2', 'b', '🎉', false)])).toHaveLength(1);
  });

  it('groups custom emoji tokens like Unicode emoji', () => {
    const groups = groupReactions([r('1', 'a', '<a:party:42>', true), r('2', 'b', '<a:party:42>')]);
    expect(groups.map(g => g.burst)).toEqual([true, false]);
  });
});

describe('applyReactionAdded', () => {
  it('appends a new reaction', () => {
    expect(applyReactionAdded([r('1', 'a', '🎉')], r('2', 'b', '🎉', true)).map(x => x.id)).toEqual(['1', '2']);
  });

  it('replaces the reactor\'s row on an upgrade, keeping its place and user', () => {
    const user = { id: 'a' } as Reaction['user'];
    const before = [{ ...r('1', 'a', '🎉', false), user }, r('2', 'b', '👍')];
    const after = applyReactionAdded(before, r('1', 'a', '🎉', true));
    expect(after.map(x => [x.id, x.burst])).toEqual([['1', true], ['2', undefined]]);
    expect(after[0]!.user).toBe(user);
  });
});

describe('SuperReactionCooldown', () => {
  it('allows the burst back to back, then one per refill interval', () => {
    const cooldown = new SuperReactionCooldown();
    for (let i = 0; i < SUPER_REACTION_BURST; i++) expect(cooldown.tryConsume('u', 0).ok).toBe(true);
    const refused = cooldown.tryConsume('u', 0);
    expect(refused).toEqual({ ok: false, retryAfterMs: SUPER_REACTION_REFILL_MS });
    expect(cooldown.tryConsume('other', 0).ok).toBe(true);
    expect(cooldown.tryConsume('u', SUPER_REACTION_REFILL_MS).ok).toBe(true);
  });
});

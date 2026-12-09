/**
 * Floating reactions over the cinema stage, carried on the LiveKit data
 * channel like the other ephemeral voice signals (`deafen`, `stream_watch`,
 * `stream_republish`; see docs/systems/sounds.md "Viewer tracking"). The
 * channel is room-scoped, so a reaction reaches everyone in the call (space
 * channel or DM call, local or federated host) and nobody else, and the server
 * never sees it.
 *
 * Wire format: `{ type: 'cinema_reaction', emoji }`. The emoji must be one of
 * `CINEMA_REACTIONS`; anything else is dropped, so a peer cannot put arbitrary
 * text over everyone's video. Clients that predate it ignore it: it matches
 * none of the other message types.
 */

export const CINEMA_REACTIONS = ['❤️', '😂', '😮', '😢', '👏', '🔥', '🍿', '🎉'] as const;
export type CinemaReactionEmoji = (typeof CINEMA_REACTIONS)[number];

export interface CinemaReactionPayload {
  type: 'cinema_reaction';
  emoji: CinemaReactionEmoji;
}

/** How long one reaction floats before it is removed (ms). */
export const CINEMA_REACTION_LIFETIME_MS = 3_200;
/** At most this many reactions are on screen at once; the oldest give way. */
export const CINEMA_REACTION_MAX_ON_SCREEN = 40;

export function isCinemaReactionEmoji(value: unknown): value is CinemaReactionEmoji {
  return typeof value === 'string' && (CINEMA_REACTIONS as readonly string[]).includes(value);
}

export function encodeCinemaReaction(emoji: CinemaReactionEmoji): Uint8Array<ArrayBuffer> {
  const payload: CinemaReactionPayload = { type: 'cinema_reaction', emoji };
  // Copied through Uint8Array.from so the buffer is provably a plain
  // ArrayBuffer, which LiveKit's publishData requires (streamWatchProtocol.ts).
  return Uint8Array.from(new TextEncoder().encode(JSON.stringify(payload)));
}

export function parseCinemaReaction(payload: Uint8Array): CinemaReactionPayload | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(payload));
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const value = parsed as Record<string, unknown>;
  if (value.type !== 'cinema_reaction' || !isCinemaReactionEmoji(value.emoji)) return null;
  return { type: 'cinema_reaction', emoji: value.emoji };
}

/**
 * A token bucket per sender: `burst` reactions at once, refilled at
 * `perSecond`. Used on both ends: the sender throttles its own button, and
 * every receiver drops what a modified client sends beyond the same budget.
 */
export class ReactionRateLimiter {
  private readonly buckets = new Map<string, { tokens: number; at: number }>();

  constructor(
    private readonly burst = 5,
    private readonly perSecond = 2,
    private readonly now: () => number = Date.now,
  ) {}

  allow(senderKey: string): boolean {
    const now = this.now();
    const bucket = this.buckets.get(senderKey) ?? { tokens: this.burst, at: now };
    const refilled = Math.min(this.burst, bucket.tokens + ((now - bucket.at) / 1_000) * this.perSecond);
    if (refilled < 1) {
      this.buckets.set(senderKey, { tokens: refilled, at: now });
      return false;
    }
    this.buckets.set(senderKey, { tokens: refilled - 1, at: now });
    return true;
  }

  forget(senderKey: string): void {
    this.buckets.delete(senderKey);
  }
}

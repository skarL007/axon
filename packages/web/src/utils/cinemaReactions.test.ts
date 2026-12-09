import { describe, it, expect } from 'vitest';
import {
  CINEMA_REACTIONS,
  ReactionRateLimiter,
  encodeCinemaReaction,
  parseCinemaReaction,
} from './cinemaReactions';
import { parseStreamWatch, isStreamRepublish } from './streamWatchProtocol';

const encode = (value: unknown) => Uint8Array.from(new TextEncoder().encode(JSON.stringify(value)));

describe('cinema reaction wire format', () => {
  it('round-trips every allowed emoji', () => {
    for (const emoji of CINEMA_REACTIONS) {
      expect(parseCinemaReaction(encodeCinemaReaction(emoji))).toEqual({ type: 'cinema_reaction', emoji });
    }
  });

  it('drops anything outside the allowlist, so a peer cannot float text over the video', () => {
    expect(parseCinemaReaction(encode({ type: 'cinema_reaction', emoji: 'hello' }))).toBeNull();
    expect(parseCinemaReaction(encode({ type: 'cinema_reaction', emoji: '<img src=x>' }))).toBeNull();
    expect(parseCinemaReaction(encode({ type: 'cinema_reaction' }))).toBeNull();
    expect(parseCinemaReaction(encode({ type: 'deafen', deafened: true }))).toBeNull();
    expect(parseCinemaReaction(Uint8Array.from([0xff, 0x00]))).toBeNull();
  });

  it('is not mistaken for the other data-channel messages', () => {
    const payload = encodeCinemaReaction('🍿');
    expect(parseStreamWatch(payload)).toBeNull();
    expect(isStreamRepublish(payload)).toBe(false);
  });
});

describe('ReactionRateLimiter', () => {
  it('allows a burst, then refills over time, per sender', () => {
    let now = 0;
    const limiter = new ReactionRateLimiter(3, 2, () => now);
    expect([1, 2, 3, 4].map(() => limiter.allow('a'))).toEqual([true, true, true, false]);
    expect(limiter.allow('b')).toBe(true);
    now += 500; // one token back at 2/s
    expect(limiter.allow('a')).toBe(true);
    expect(limiter.allow('a')).toBe(false);
    limiter.forget('a');
    expect(limiter.allow('a')).toBe(true);
  });
});

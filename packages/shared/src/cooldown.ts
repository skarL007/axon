export type CooldownVerdict = { ok: true } | { ok: false; retryAfterMs: number };

/**
 * Per-key token bucket: `burst` actions back to back, then one more every
 * `refillMs`. Kept in memory by whoever enforces it, so a restart forgets
 * every bucket (each starts full), which errs on the side of the user.
 *
 * Servers spend from it keyed by the acting user's id on that instance;
 * clients may run the same bucket to show a wait before a request would be
 * refused, and defer to the server's `retryAfterMs` when the two disagree.
 */
export class TokenBucketCooldown {
  private readonly buckets = new Map<string, { tokens: number; updatedAt: number }>();

  constructor(
    private readonly burst: number,
    private readonly refillMs: number,
  ) {}

  /** Spend one action for `key` at `now`, or say how long until one is available. */
  tryConsume(key: string, now: number = Date.now()): CooldownVerdict {
    const tokens = this.tokensAt(key, now);
    if (tokens >= 1) {
      this.buckets.set(key, { tokens: tokens - 1, updatedAt: now });
      this.prune(now);
      return { ok: true };
    }
    this.buckets.set(key, { tokens, updatedAt: now });
    return { ok: false, retryAfterMs: Math.ceil((1 - tokens) * this.refillMs) };
  }

  /** Milliseconds until `key` may act again without spending anything; 0 when it may act now. */
  waitMs(key: string, now: number = Date.now()): number {
    const tokens = this.tokensAt(key, now);
    return tokens >= 1 ? 0 : Math.ceil((1 - tokens) * this.refillMs);
  }

  /** Empty the bucket of `key` until `until` (the server said to wait that long). */
  holdUntil(key: string, until: number, now: number = Date.now()): void {
    const wait = Math.max(0, until - now);
    this.buckets.set(key, { tokens: Math.max(0, 1 - wait / this.refillMs), updatedAt: now });
  }

  reset(): void {
    this.buckets.clear();
  }

  private tokensAt(key: string, now: number): number {
    const bucket = this.buckets.get(key);
    if (!bucket) return this.burst;
    const elapsed = Math.max(0, now - bucket.updatedAt);
    return Math.min(this.burst, bucket.tokens + elapsed / this.refillMs);
  }

  /** Drop buckets that have refilled completely; they behave exactly like a missing one. */
  private prune(now: number): void {
    if (this.buckets.size < 1024) return;
    const fullAfter = this.burst * this.refillMs;
    for (const [key, bucket] of this.buckets) {
      if (now - bucket.updatedAt >= fullAfter) this.buckets.delete(key);
    }
  }
}

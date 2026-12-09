import { eq } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { getDb, schema } from '../../../db/index.js';
import { parseFederationHeaders, verifyPeerSignature } from '../../../utils/federationAuth.js';
import { isNonceDuplicate, isS2SPreAuthIpRateLimited } from '../rateLimits.js';

/** A `federation_peers` row, as returned by a `select().from(...).get()`. */
type FederationPeerRow = typeof schema.federationPeers.$inferSelect;

/**
 * A rate limiter for the auth preamble. `limited(key)` returns true once the key
 * (always `peer.origin` here) is at capacity. When `retryAfterSeconds` is set, a
 * `Retry-After` header carrying that value is added to the 429 response.
 */
export interface S2SRateLimiter {
  limited: (key: string) => boolean;
  retryAfterSeconds?: number;
}

export interface S2SAuthOptions {
  /** Run this limiter (keyed on `peer.origin`) AFTER HMAC signature verification. */
  rateLimiter?: S2SRateLimiter;
  /**
   * When a request omits a nonce AND the peer has never advertised nonce
   * support, emit the legacy `console.warn`. Endpoints that historically logged
   * this pass `true`; those that stayed silent pass `false`/omit.
   */
  logMissingNonce?: boolean;
  /**
   * Optional suffix for the missing-nonce warning, appended as ` [${logContext}]`.
   * Preserves the per-endpoint log tag (`/sync` logged a ` [sync]` suffix; the
   * `/identity` and `/relay` handlers logged no suffix).
   */
  logContext?: string;
}

/**
 * Result of {@link authenticateS2SPeer}. On `ok: false` a reply has ALREADY been
 * sent — the caller MUST `return` immediately without touching `reply` again.
 */
export type S2SAuthResult =
  | { ok: true; peer: FederationPeerRow; nonce: string | null }
  | { ok: false };

const UNIFORM_AUTH_ERROR = {
  error: 'Unauthorized federation request',
  statusCode: 401,
} as const;

/**
 * Shared inbound S2S-auth preamble for HMAC-signed federation endpoints.
 *
 * Runs, IN THIS EXACT ORDER, the hardened preamble shared by six endpoints:
 *   0. Pre-auth per-IP flood limiter → 429 (protects DB/CPU without letting an
 *      unauthenticated caller exhaust a legitimate peer's origin bucket).
 *   1. Parse federation headers — missing/malformed → 401.
 *   2. Resolve the peer by origin, require `status === 'active'`, AND verify
 *      the HMAC signature (honouring rotation grace) → uniform 401 on any
 *      failure (eliminates peer-existence/status oracle between 403 and 401).
 *   3. (optional) Rate-limit on `peer.origin` AFTER HMAC succeeds — 429 (+
 *      `Retry-After` when configured). Unauthenticated spoofed origins can never
 *      drain a legitimate peer's rate-limit quota.
 *   4. Nonce replay protection: present + duplicate → 409; absent while the peer
 *      advertises nonce support → 401; absent otherwise → pass (optionally warn).
 */
export function authenticateS2SPeer(
  request: FastifyRequest,
  reply: FastifyReply,
  opts: S2SAuthOptions = {},
): S2SAuthResult {
  // 0. Per-IP pre-auth rate limit (caps unauthenticated floods before DB/HMAC).
  if (isS2SPreAuthIpRateLimited(request.ip)) {
    reply.code(429);
    reply.header('Retry-After', '60');
    reply.send({ error: 'Rate limit exceeded', statusCode: 429 });
    return { ok: false };
  }

  const db = getDb();

  // 1. Parse and require federation headers.
  const fedHeaders = parseFederationHeaders(
    request.headers as Record<string, string | string[] | undefined>,
  );
  if (!fedHeaders) {
    reply.code(401).send(UNIFORM_AUTH_ERROR);
    return { ok: false };
  }

  // 2. Resolve the peer by origin and verify active status + HMAC signature.
  //    Return a uniform 401 for unknown peer, inactive peer, or bad signature so
  //    unauthenticated callers cannot enumerate peered origins or their status.
  const peer = db
    .select()
    .from(schema.federationPeers)
    .where(eq(schema.federationPeers.origin, fedHeaders.origin))
    .get();

  if (!peer || peer.status !== 'active') {
    reply.code(401).send(UNIFORM_AUTH_ERROR);
    return { ok: false };
  }

  const bodyString = JSON.stringify(request.body);
  if (!verifyPeerSignature(bodyString, fedHeaders.signature, fedHeaders.timestamp, fedHeaders.nonce, peer)) {
    reply.code(401).send(UNIFORM_AUTH_ERROR);
    return { ok: false };
  }

  // 3. Per-peer rate limit AFTER HMAC verification succeeds so spoofed
  //    X-Federation-Origin headers cannot DoS a legitimate peer's bucket.
  if (opts.rateLimiter && opts.rateLimiter.limited(peer.origin)) {
    reply.code(429);
    if (opts.rateLimiter.retryAfterSeconds !== undefined) {
      reply.header('Retry-After', String(opts.rateLimiter.retryAfterSeconds));
    }
    reply.send({ error: 'Rate limit exceeded', statusCode: 429 });
    return { ok: false };
  }

  // 4. Nonce-based replay protection.
  if (fedHeaders.nonce) {
    if (isNonceDuplicate(peer.origin, fedHeaders.nonce)) {
      reply.code(409).send({ error: 'Duplicate nonce — possible replay', statusCode: 409 });
      return { ok: false };
    }
  } else if (peer.nonceSupported) {
    // Peer previously proved nonce support but this request omits one — reject.
    reply.code(401).send({ error: 'Nonce required — peer previously supported nonces', statusCode: 401 });
    return { ok: false };
  } else if (opts.logMissingNonce) {
    const suffix = opts.logContext ? ` [${opts.logContext}]` : '';
    console.warn(`[federation] Peer ${peer.origin} does not support replay protection (no nonce)${suffix}`);
  }

  return { ok: true, peer, nonce: fedHeaders.nonce };
}

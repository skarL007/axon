import crypto from 'node:crypto';
import { getDb, schema } from '../../../db/index.js';
import { authenticate, requireAdmin } from '../../../utils/auth.js';
import { generateHmacSecret, parseFederationHeaders, verifyPeerSignature } from '../../../utils/federationAuth.js';
import { fetchPeerEpoch, getInstanceId, probePeerEpoch } from '../../../utils/federationEpoch.js';
import { onPeerActivated } from '../../../utils/federationPeerActivation.js';
import { markPeerReset } from '../../../utils/federationReset.js';
import { claimAdminHandshake, releaseAdminHandshake } from '../../../utils/federationPeering.js';
import { generateSnowflake } from '../../../utils/snowflake.js';
import { connectionManager } from '../../../ws/handler.js';
import { and, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { queueApprovalRequest } from './approvals.js';
import { resolveLocalOrigin, sanitizePeer, validateOrigin } from '../origin.js';
import { isAcceptRateLimited, isEnsureRateLimited } from '../rateLimits.js';
import { assertPeerOriginAllowed, federationFetch } from '../../../utils/federationFetch.js';
import { sendError } from '../../../utils/httpErrors.js';
import { PEER_ENSURE_REASONS, type PeerEnsureReason } from '@backspace/shared';

const HMAC_SECRET_RE = /^[0-9a-f]{64,}$/i;
const RESET_PROBE_COOLDOWN_MS = 60_000;
const lastResetProbeAt = new Map<string, number>();

export function _resetPeerProbeCooldownForTest(): void {
  lastResetProbeAt.clear();
}

function safeEqualStrings(a: string | null | undefined, b: string | null | undefined): boolean {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length === 0 || b.length === 0) {
    return false;
  }
  const bufA = Buffer.from(a, 'utf-8');
  const bufB = Buffer.from(b, 'utf-8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * The reason a `/peer/ensure` request states, or `null` when it states one a
 * client may not. A request with no reason comes from a client that predates
 * the field, and those only ever called the endpoint when opening a session
 * on a remote, so it reads as `instance_connect`.
 */
function parsePeerEnsureReason(raw: unknown): PeerEnsureReason | null {
  if (raw === undefined) return 'instance_connect';
  return PEER_ENSURE_REASONS.find((reason) => reason === raw) ?? null;
}

/**
 * The target the admin's approval queue shows for a reason a client stated.
 * Derived here and never read from the request, so the queue only shows what
 * this instance can vouch for.
 */
function peerEnsureTarget(reason: PeerEnsureReason, remoteOrigin: string): string {
  switch (reason) {
    case 'instance_connect':
      return remoteOrigin;
  }
}

export function registerPeerHandshakeRoutes(app: FastifyInstance): void {
  // ─── POST /api/federation/peer/initiate ────────────────────────────────────
  // Admin-only: start a peering handshake with a remote instance.
  app.post<{ Body: { remoteOrigin: string } }>(
    '/api/federation/peer/initiate',
    { preHandler: [authenticate, requireAdmin] },
    async (request, reply) => {
      const { remoteOrigin: rawOrigin } = request.body ?? {};
      if (!rawOrigin || typeof rawOrigin !== 'string') {
        return reply.code(400).send({ error: 'remoteOrigin is required', statusCode: 400 });
      }

      const remoteOrigin = validateOrigin(rawOrigin);
      if (!remoteOrigin) {
        return reply.code(400).send({ error: 'remoteOrigin must be a valid HTTPS URL (HTTP is only allowed for localhost)', statusCode: 400 });
      }

      const db = getDb();

      // Check if a peer already exists for this origin
      const existing = db
        .select()
        .from(schema.federationPeers)
        .where(eq(schema.federationPeers.origin, remoteOrigin))
        .get();

      // A `pending` row that local traffic created (`initiatedBy: 'auto'`) is
      // taken over rather than refused: nothing but the outbox worker's paced
      // retries stands behind it, and its queued entries must survive. The
      // takeover and the delete of a parked row below are applied only once
      // this request holds the origin's handshake claim.
      let takeoverRow: typeof existing | null = null;
      let parkedRowId: string | null = null;

      if (existing) {
        if (existing.status === 'active') {
          return reply.code(200).send({ peer: sanitizePeer(existing) });
        }
        if (existing.status === 'pending' && existing.initiatedBy !== 'auto') {
          return reply.code(409).send({
            error: 'A peering handshake with this instance is already in progress',
            statusCode: 409,
          });
        }
        if (existing.status === 'pending') {
          takeoverRow = existing;
        }
        if (existing.status === 'awaiting_approval') {
          return reply.code(409).send({
            error: "A peering handshake with this instance is awaiting the remote admin's approval",
            statusCode: 409,
          });
        }
        // Every remaining terminal/parked state is safe to clear and re-initiate
        // from — falling through here (rather than to the db.insert below) is what
        // keeps this route from violating UNIQUE(origin) and 500-ing.
        //  - revoked: local admin revoked; re-initiate cleanly.
        //  - rejected: a prior attempt was rejected; allow the local admin's
        //    authenticated retry (mirrors revoked).
        //  - needs_attention: this IS the one-click Re-peer step (resetPeer +
        //    initiate). Deleting the row here is equivalent to the documented
        //    reset: the reset-heal snapshot lives on users.federation_heal_pending
        //    (not the peer row) and the federation_reset_events journal is designed
        //    to survive peer-row deletion (design §4.2/§6.1), and onPeerActivated
        //    after the fresh handshake re-triggers the heal — so no recovery state
        //    is lost by removing the local needs_attention peer row here.
        if (
          existing.status === 'revoked' ||
          existing.status === 'rejected' ||
          existing.status === 'needs_attention'
        ) {
          parkedRowId = existing.id;
        }
      }

      let localOrigin: string;
      try {
        localOrigin = resolveLocalOrigin();
      } catch {
        return reply.code(500).send({
          error: 'Cannot determine local instance origin. Set the DOMAIN environment variable.',
          statusCode: 500,
        });
      }

      // Prevent self-peering
      if (localOrigin === remoteOrigin) {
        return reply.code(400).send({ error: 'Cannot peer with yourself', statusCode: 400 });
      }

      // One handshake per origin: an exchange already running (ensurePeered for
      // local traffic, or another admin request) settles the row itself, and a
      // second /peer/accept would race it on the remote. Everything from the
      // row read above to this claim is synchronous, so the row is still the
      // one the decisions above were made on.
      if (!claimAdminHandshake(remoteOrigin)) {
        return reply.code(409).send({
          error: 'A peering handshake with this instance is already in progress',
          statusCode: 409,
        });
      }

      try {
        if (parkedRowId) {
          db.delete(schema.federationPeers).where(eq(schema.federationPeers.id, parkedRowId)).run();
        }

        const now = Date.now();
        let peerId: string;
        let hmacSecret: string;

        // `initiatedBy: 'admin'` is what later lets the inbound /peer/accept gate
        // tell this row apart from one that local traffic created; this route is
        // admin-only, so it is the real thing.
        if (takeoverRow) {
          // Keep the row, its secret and its queued outbox entries. The secret may
          // already have reached the remote in an earlier auto attempt.
          peerId = takeoverRow.id;
          hmacSecret = takeoverRow.hmacSecret;
          db.update(schema.federationPeers)
            .set({ initiatedBy: 'admin' })
            .where(eq(schema.federationPeers.id, peerId))
            .run();
        } else {
          hmacSecret = generateHmacSecret();
          peerId = generateSnowflake();
          db.insert(schema.federationPeers).values({
            id: peerId,
            origin: remoteOrigin,
            hmacSecret,
            status: 'pending',
            initiatedBy: 'admin',
            createdAt: now,
          }).run();
        }

        // Undo this request's hold on the row when the handshake does not go
        // through. A row this request created is removed. A taken-over row goes
        // back to local traffic as it was, entries included, with this attempt
        // counted on the pacing the outbox worker retries it on.
        const releasePendingRow = (): void => {
          if (takeoverRow) {
            db.update(schema.federationPeers)
              .set({
                initiatedBy: 'auto',
                probeAttempts: sql`${schema.federationPeers.probeAttempts} + 1`,
                lastProbeAt: now,
              })
              .where(and(
                eq(schema.federationPeers.id, peerId),
                eq(schema.federationPeers.status, 'pending'),
              ))
              .run();
          } else {
            db.delete(schema.federationPeers).where(eq(schema.federationPeers.id, peerId)).run();
          }
        };

        // Initiate the server-to-server handshake
        try {
          // 'approved': remoteOrigin is the body of an admin-authenticated
          // request on this route, so a private peer address is allowed.
          const response = await federationFetch(remoteOrigin, '/api/federation/peer/accept', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              sourceOrigin: localOrigin,
              hmacSecret,
              instanceName: db
                .select({ name: schema.instanceSettings.instanceName })
                .from(schema.instanceSettings)
                .where(eq(schema.instanceSettings.id, 1))
                .get()?.name ?? undefined,
              instanceId: getInstanceId(),
            }),
            signal: AbortSignal.timeout(10_000),
          }, 'approved');

          if (response.status === 202) {
            // Remote instance queued our request for admin approval
            // (autoAcceptPeering is off on their side). Do NOT activate the
            // local peer — mirror the auto-peer flow in federationPeering.ts
            // by transitioning the pending record to awaiting_approval.
            // Capture the approval token they returned so the next inbound
            // /peer/accept (when their admin approves) can be verified. §3.7.
            let returnedToken: string | null = null;
            try {
              const body = (await response.json()) as { approvalToken?: string };
              if (typeof body?.approvalToken === 'string' && body.approvalToken.length > 0) {
                returnedToken = body.approvalToken;
              }
            } catch {
              // Non-JSON / empty body — legacy peer.
            }

            db.update(schema.federationPeers)
              .set({ status: 'awaiting_approval', approvalToken: returnedToken })
              .where(eq(schema.federationPeers.id, peerId))
              .run();
            connectionManager.sendToAdmins({ type: 'federation_peers_changed' as const });

            const peer = db
              .select()
              .from(schema.federationPeers)
              .where(eq(schema.federationPeers.id, peerId))
              .get();

            if (!peer) {
              return reply.code(500).send({ error: 'Failed to read peer after queuing', statusCode: 500 });
            }

            return reply.code(202).send({ peer: sanitizePeer(peer) });
          }

          if (!response.ok) {
            // Read the body exactly ONCE here — response.json()/text() consumes the
            // stream, so both the honest-409 branch and the generic branch below
            // share this single parse (no double-read of the same Response).
            const rawBody = await response.text().catch(() => '');
            let parsed: { error?: string; code?: string } = {};
            try { parsed = JSON.parse(rawBody) as { error?: string; code?: string }; } catch { /* non-JSON body */ }

            // Responder honestly refused: it already holds peering for us and will
            // not rekey (anti-hijack). Do NOT create a conflicting row — release the
            // pending row so our slot stays clean and the remote's own later Re-peer
            // can land on a fresh responder slot. Surface an actionable reason.
            if (response.status === 409 && parsed.code === 'PEER_EXISTS_RESET_REQUIRED') {
              releasePendingRow();
              return reply.code(409).send({
                error: 'The remote instance still holds stale peering for you. Ask its admin to reset (or Re-peer) their side, then try again.',
                code: 'PEER_EXISTS_RESET_REQUIRED',
                statusCode: 409,
              });
            }

            const errorMessage = parsed.error || `Remote instance rejected peering (HTTP ${response.status})`;
            releasePendingRow();
            return reply.code(502).send({ error: errorMessage, statusCode: 502 });
          }

          // Remote accepted — activate the peer. Parse the remote's instanceName
          // and instanceId (epoch) from the response body so the federation panel
          // renders a friendly label and we record the peer's authenticated
          // epoch baseline. Tolerate omission and non-JSON bodies.
          let remoteInstanceName: string | null = null;
          try {
            const body = (await response.json()) as { instanceName?: string | null };
            if (typeof body?.instanceName === 'string' && body.instanceName.length > 0) {
              remoteInstanceName = body.instanceName;
            }
          } catch {
            // Non-JSON body — leave null.
          }

          // The responder returned 200 → it claims it adopted our secret. PROVE it
          // with a signed round-trip before trusting the peering (catches BUG-1: a
          // responder that reported success without adopting, and any residual
          // desync). fetchPeerEpoch signs with the just-negotiated secret; a desync
          // → 401/403 → null. Park the peer in needs_attention instead of falsely
          // activating so the admin sees "re-peer incomplete", not a dead-active row.
          const verifiedEpoch = await fetchPeerEpoch({ origin: remoteOrigin, hmacSecret });
          if (!verifiedEpoch) {
            db.update(schema.federationPeers)
              .set({ status: 'needs_attention', needsAttentionReason: 'repeer_incomplete', lastSeenAt: Date.now() })
              .where(eq(schema.federationPeers.id, peerId))
              .run();
            connectionManager.sendToAdmins({ type: 'federation_peers_changed' as const });
            const parked = db.select().from(schema.federationPeers).where(eq(schema.federationPeers.id, peerId)).get();
            return reply.code(200).send({ peer: parked ? sanitizePeer(parked) : null, verified: false });
          }

          db.update(schema.federationPeers)
            // The baseline is trust-consequential (design §9 — a poisoned baseline can drive
            // a spurious heal), so store the epoch we cryptographically verified via the signed
            // /epoch round-trip, not the unverified handshake-response body. They are normally
            // identical; the verified one is authoritative if they ever differ.
            .set({ status: 'active', lastSeenAt: Date.now(), instanceName: remoteInstanceName, peerInstanceId: verifiedEpoch, needsAttentionReason: null, approvalToken: null })
            .where(eq(schema.federationPeers.id, peerId))
            .run();
          connectionManager.sendToAdmins({ type: 'federation_peers_changed' as const });
          onPeerActivated(peerId, 'initiate_accepted').catch(err =>
            console.error('[federation] onPeerActivated from /peer/initiate failed:', err)
          );

          const peer = db
            .select()
            .from(schema.federationPeers)
            .where(eq(schema.federationPeers.id, peerId))
            .get();

          if (!peer) {
            return reply.code(500).send({ error: 'Failed to read peer after activation', statusCode: 500 });
          }

          return reply.code(200).send({ peer: sanitizePeer(peer), verified: true });
        } catch (err: unknown) {
          releasePendingRow();

          const message = err instanceof Error ? err.message : 'Unknown error';
          if (err instanceof DOMException && err.name === 'TimeoutError') {
            return reply.code(504).send({
              error: 'Remote instance did not respond within 10 seconds',
              statusCode: 504,
            });
          }
          return reply.code(502).send({
            error: `Failed to reach remote instance: ${message}`,
            statusCode: 502,
          });
        }
      } finally {
        releaseAdminHandshake(remoteOrigin);
      }
    },
  );

  // ─── POST /api/federation/peer/accept ──────────────────────────────────────
  // Server-to-server: accept a peering request from a remote instance.
  // No JWT auth — this is first contact. Rate-limited by IP.
  app.post<{ Body: { sourceOrigin: string; challenge?: string; hmacSecret: string; instanceName?: string; instanceId?: string; approvalToken?: string } }>(
    '/api/federation/peer/accept',
    async (request, reply) => {
      const clientIp = request.ip;
      if (isAcceptRateLimited(clientIp)) {
        return reply.code(429).send({
          error: 'Too many peering requests — try again later',
          statusCode: 429,
        });
      }

      const { sourceOrigin: rawOrigin, hmacSecret, instanceName: reqInstanceName, instanceId: reqInstanceId, approvalToken: inboundToken } = request.body ?? {};

      if (!rawOrigin || typeof rawOrigin !== 'string') {
        return reply.code(400).send({ error: 'sourceOrigin is required', statusCode: 400 });
      }
      if (!hmacSecret || typeof hmacSecret !== 'string' || !HMAC_SECRET_RE.test(hmacSecret)) {
        return reply.code(400).send({
          error: 'hmacSecret must be a hex string of at least 64 characters',
          statusCode: 400,
        });
      }

      const sourceOrigin = validateOrigin(rawOrigin);
      if (!sourceOrigin) {
        return reply.code(400).send({ error: 'sourceOrigin must be a valid HTTPS URL (HTTP is only allowed for localhost)', statusCode: 400 });
      }

      if (sourceOrigin === resolveLocalOrigin()) {
        return reply.code(400).send({ error: 'Cannot peer with this instance itself', statusCode: 400 });
      }

      // SSRF gate: validate asserted sourceOrigin resolves to a public address
      // BEFORE accepting or queueing any approval record.
      try {
        await assertPeerOriginAllowed(sourceOrigin, 'asserted');
      } catch (err) {
        const message = err instanceof Error ? err.message : 'sourceOrigin is not allowed';
        return reply.code(400).send({ error: message, statusCode: 400 });
      }

      const db = getDb();

      const settings = db
        .select({
          instanceName: schema.instanceSettings.instanceName,
          autoAcceptPeering: schema.instanceSettings.autoAcceptPeering,
        })
        .from(schema.instanceSettings)
        .where(eq(schema.instanceSettings.id, 1))
        .get();

      const ourInstanceName = settings?.instanceName ?? null;
      const ourInstanceId = getInstanceId();
      // Fail closed when settings row is absent (default is manual approval = 0).
      const autoAccept = settings?.autoAcceptPeering ?? 0;

      // Look up any existing peer row first so already-settled relationships
      // (active, needs_attention, revoked, rejected) respond deterministically
      // regardless of autoAcceptPeering without queueing duplicate requests.
      const existing = db
        .select()
        .from(schema.federationPeers)
        .where(eq(schema.federationPeers.origin, sourceOrigin))
        .get();

      if (existing) {
        if (existing.status === 'active' || existing.status === 'needs_attention') {
          // Anti-hijack & Anti-DoS: NEVER overwrite hmacSecret and NEVER trust
          // an unauthenticated reqInstanceId directly to flip an active peer to
          // needs_attention. Only trigger markPeerReset after an authenticated
          // outbound S2S probe to existing.origin using our stored secret
          // confirms either an auth rejection (401/403 — wiped peer) or a
          // signed epoch change.
          if (
            existing.status === 'active' &&
            reqInstanceId &&
            existing.peerInstanceId &&
            reqInstanceId !== existing.peerInstanceId
          ) {
            const now = Date.now();
            const lastProbe = lastResetProbeAt.get(existing.id) ?? 0;
            if (now - lastProbe >= RESET_PROBE_COOLDOWN_MS) {
              lastResetProbeAt.set(existing.id, now);
              const probe = await probePeerEpoch({
                origin: existing.origin,
                hmacSecret: existing.hmacSecret,
              });
              if (probe.status === 'auth_rejected') {
                markPeerReset(existing.id, sourceOrigin, existing.peerInstanceId, reqInstanceId);
              } else if (probe.status === 'ok' && probe.instanceId !== existing.peerInstanceId) {
                markPeerReset(existing.id, sourceOrigin, existing.peerInstanceId, probe.instanceId);
              }
            }
          }

          return reply.code(409).send({
            accepted: false,
            code: 'PEER_EXISTS_RESET_REQUIRED',
            error: 'This instance already holds peering for you; its admin must reset that peering before a new handshake can be accepted.',
            instanceName: ourInstanceName,
            instanceId: ourInstanceId,
            statusCode: 409,
          });
        }

        if (existing.status === 'revoked') {
          return reply.code(403).send({
            error: 'Peering with this instance has been revoked',
            statusCode: 403,
          });
        }

        if (existing.status === 'rejected') {
          // Never allow an unauthenticated inbound request to override an admin's
          // explicit rejection back to active.
          return reply.code(403).send({
            error: 'Peering with this instance has been rejected',
            statusCode: 403,
          });
        }
      }

      // ── autoAcceptPeering gate ──────────────────────────────────────────
      // When auto-accept is disabled, only allow incoming accept requests
      // that correspond to a local admin-initiated pending/awaiting_approval peer.
      if (autoAccept === 0) {
        const localAdminPending =
          existing &&
          (existing.status === 'pending' || existing.status === 'awaiting_approval') &&
          existing.initiatedBy === 'admin';

        if (!localAdminPending) {
          return queueApprovalRequest(db, reply, sourceOrigin, hmacSecret, reqInstanceName ?? null);
        }
      }

      if (existing) {
        if (existing.status === 'awaiting_approval') {
          const tokenValid = safeEqualStrings(existing.approvalToken, inboundToken);

          if (tokenValid) {
            db.update(schema.federationPeers)
              .set({
                hmacSecret,
                instanceName: reqInstanceName ?? null,
                peerInstanceId: reqInstanceId ?? null,
                status: 'active',
                lastSeenAt: Date.now(),
                approvalToken: null,
              })
              .where(eq(schema.federationPeers.id, existing.id))
              .run();

            db.delete(schema.peerApprovalRequests)
              .where(eq(schema.peerApprovalRequests.origin, sourceOrigin))
              .run();

            for (const uid of connectionManager.getAllOnlineUserIds()) {
              connectionManager.sendToUser(uid, {
                type: 'federation_peer_active' as const,
                peerOrigin: sourceOrigin,
              });
            }
            connectionManager.sendToAdmins({ type: 'federation_peers_changed' as const });
            onPeerActivated(existing.id, 'accept_awaiting_approval').catch(err =>
              console.error('[federation] onPeerActivated from /peer/accept (awaiting_approval) failed:', err)
            );
            return reply.code(200).send({ accepted: true, instanceName: ourInstanceName, instanceId: ourInstanceId });
          }

          // Token absent or mismatched. Cannot prove mutual approval.
          if (autoAccept === 1) {
            const secretMatches = safeEqualStrings(existing.hmacSecret, hmacSecret);
            let verifiedEpoch: string | null = null;
            if (!secretMatches) {
              verifiedEpoch = await fetchPeerEpoch({ origin: sourceOrigin, hmacSecret });
              if (!verifiedEpoch) {
                return reply.code(409).send({
                  accepted: false,
                  code: 'PEER_PENDING_PROOF_REQUIRED',
                  error: 'Cannot overwrite awaiting_approval peer secret without mutual verification',
                  statusCode: 409,
                });
              }
            }

            db.update(schema.federationPeers)
              .set({
                hmacSecret: secretMatches ? existing.hmacSecret : hmacSecret,
                instanceName: reqInstanceName ?? null,
                peerInstanceId: verifiedEpoch ?? reqInstanceId ?? null,
                status: 'active',
                lastSeenAt: Date.now(),
                approvalToken: null,
              })
              .where(eq(schema.federationPeers.id, existing.id))
              .run();

            for (const uid of connectionManager.getAllOnlineUserIds()) {
              connectionManager.sendToUser(uid, {
                type: 'federation_peer_active' as const,
                peerOrigin: sourceOrigin,
              });
            }
            connectionManager.sendToAdmins({ type: 'federation_peers_changed' as const });
            onPeerActivated(existing.id, 'accept_awaiting_approval_fallback').catch(err =>
              console.error('[federation] onPeerActivated from /peer/accept (awaiting_approval fallback) failed:', err)
            );
            return reply.code(200).send({ accepted: true, instanceName: ourInstanceName, instanceId: ourInstanceId });
          }

          return queueApprovalRequest(db, reply, sourceOrigin, hmacSecret, reqInstanceName ?? null);
        }

        // Pending peer: NEVER blindly overwrite hmacSecret from an unauthenticated
        // inbound request. Require mutual proof: matching stored secret, matching
        // approvalToken, OR verified signed /api/federation/epoch callback proving
        // the real remote origin holds the proposed hmacSecret.
        const secretMatches = safeEqualStrings(existing.hmacSecret, hmacSecret);
        const tokenValid = safeEqualStrings(existing.approvalToken, inboundToken);
        let verifiedEpoch: string | null = null;

        if (!secretMatches && !tokenValid) {
          verifiedEpoch = await fetchPeerEpoch({ origin: sourceOrigin, hmacSecret });
          if (!verifiedEpoch) {
            return reply.code(409).send({
              accepted: false,
              code: 'PEER_PENDING_PROOF_REQUIRED',
              error: 'Cannot overwrite pending peer secret without mutual verification',
              statusCode: 409,
            });
          }
        }

        db.update(schema.federationPeers)
          .set({
            hmacSecret: secretMatches ? existing.hmacSecret : hmacSecret,
            instanceName: reqInstanceName ?? null,
            peerInstanceId: verifiedEpoch ?? reqInstanceId ?? null,
            status: 'active',
            approvalToken: null,
            lastSeenAt: Date.now(),
          })
          .where(eq(schema.federationPeers.id, existing.id))
          .run();

        connectionManager.sendToAdmins({ type: 'federation_peers_changed' as const });
        onPeerActivated(existing.id, 'accept_pending').catch(err =>
          console.error('[federation] onPeerActivated from /peer/accept (pending) failed:', err)
        );

        return reply.code(200).send({ accepted: true, instanceName: ourInstanceName, instanceId: ourInstanceId });
      }

      // New peer (autoAccept === 1): NEVER blindly trust an unauthenticated
      // inbound sourceOrigin. Verify origin reachability, shared-secret
      // possession, and signed epoch via /api/federation/epoch before saving
      // the peer as active — preventing origin squatting and S2S forgery.
      const verifiedEpoch = await fetchPeerEpoch({ origin: sourceOrigin, hmacSecret }, 'asserted');
      if (!verifiedEpoch) {
        return reply.code(403).send({
          accepted: false,
          code: 'PEER_VERIFICATION_FAILED',
          error: 'Could not verify sourceOrigin identity and shared secret via /api/federation/epoch',
          statusCode: 403,
        });
      }
      if (reqInstanceId && reqInstanceId !== verifiedEpoch) {
        return reply.code(403).send({
          accepted: false,
          code: 'PEER_VERIFICATION_FAILED',
          error: 'Claimed instanceId does not match verified peer epoch',
          statusCode: 403,
        });
      }

      // Re-check for a concurrent insert while the outbound epoch check ran.
      const racedPeer = db
        .select({ id: schema.federationPeers.id })
        .from(schema.federationPeers)
        .where(eq(schema.federationPeers.origin, sourceOrigin))
        .get();
      if (racedPeer) {
        return reply.code(409).send({
          accepted: false,
          code: 'PEER_EXISTS_RESET_REQUIRED',
          error: 'This instance already holds peering for you; its admin must reset that peering before a new handshake can be accepted.',
          instanceName: ourInstanceName,
          instanceId: ourInstanceId,
          statusCode: 409,
        });
      }

      // New peer — create and activate with verified epoch baseline
      const peerId = generateSnowflake();
      db.insert(schema.federationPeers).values({
        id: peerId,
        origin: sourceOrigin,
        hmacSecret,
        instanceName: reqInstanceName ?? null,
        peerInstanceId: verifiedEpoch,
        status: 'active',
        initiatedBy: 'remote',
        lastSeenAt: Date.now(),
        createdAt: Date.now(),
      }).run();

      connectionManager.sendToAdmins({ type: 'federation_peers_changed' as const });
      onPeerActivated(peerId, 'accept_new').catch(err =>
        console.error('[federation] onPeerActivated from /peer/accept (new) failed:', err)
      );

      return reply.code(200).send({ accepted: true, instanceName: ourInstanceName, instanceId: ourInstanceId });
    },
  );

  // ─── POST /api/federation/peer/ensure ──────────────────────────────────────
  // JWT-authenticated (any user): trigger auto-peering with a remote instance.
  // Rate-limited per user (3 requests per 15 minutes) when the call can start a
  // handshake; confirming a settled peering is not counted.
  app.post<{ Body: { remoteOrigin?: unknown; reason?: unknown } }>(
    '/api/federation/peer/ensure',
    { preHandler: [authenticate] },
    async (request, reply) => {
      const { remoteOrigin: rawOrigin, reason: rawReason } = request.body ?? {};
      if (!rawOrigin || typeof rawOrigin !== 'string') {
        return reply.code(400).send({ error: 'remoteOrigin is required', statusCode: 400 });
      }

      const remoteOrigin = validateOrigin(rawOrigin);
      if (!remoteOrigin) {
        return reply.code(400).send({
          error: 'remoteOrigin must be a valid HTTPS URL (HTTP is only allowed for localhost)',
          statusCode: 400,
        });
      }

      const reason = parsePeerEnsureReason(rawReason);
      if (!reason) {
        return sendError(reply, 400, 'validation_failed');
      }

      const { ensurePeered, settledPeeringResult } = await import('../../../utils/federationPeering.js');

      // The limit bounds handshakes a user can make this instance start. A
      // client asks on every session it opens, including one per connection
      // at app start, so confirming a peering that already exists (no network,
      // no writes) must not use up the allowance a new connection needs.
      if (!settledPeeringResult(remoteOrigin) && isEnsureRateLimited(request.userId)) {
        return reply.code(429).send({
          error: 'Too many peering requests — try again later',
          statusCode: 429,
        });
      }

      // The reason is what the local admin's approval queue and the user's
      // pending list show when the outbound gate fires. It is the caller's
      // stated reason, checked against PEER_ENSURE_REASONS; a new client
      // caller adds its reason there and its target to peerEnsureTarget.
      const result = await ensurePeered(remoteOrigin, {
        kind: 'user_action',
        userId: request.userId,
        reason,
        target: peerEnsureTarget(reason, remoteOrigin),
      });

      // NOTE: The internal EnsurePeeredResult status names differ from the client-facing
      // peeringStatus values. The mapping:
      //   'active'         → 'active'            (peer is live)
      //   'rejected'       → 'rejected'          (permanently blocked)
      //   'pending'        → 'awaiting_approval' (queued on remote, waiting for admin)
      //   'failed'         → 'pending'           (transient error, will retry automatically)
      //   'admin_required' → 'admin_required'    (local outbound gate fired — our admin must approve)
      // The internal 'pending' means "we got a 202 from the remote — admin hasn't acted yet",
      // while 'failed' means "network/timeout — the outbox worker will retry next tick".
      // The client sees 'awaiting_approval' (actionable info) vs 'pending' (transient, will resolve).
      switch (result.status) {
        case 'active':
          return reply.code(200).send({ peeringStatus: 'active', peerId: result.peerId });
        case 'rejected':
          return reply.code(200).send({ peeringStatus: 'rejected', error: result.error });
        case 'pending':
          return reply.code(200).send({ peeringStatus: 'awaiting_approval', error: result.error });
        case 'failed':
          return reply.code(200).send({ peeringStatus: 'pending', error: result.error });
        case 'admin_required':
          return reply.code(200).send({ peeringStatus: 'admin_required' });
        default:
          return reply.code(200).send({ peeringStatus: 'pending', error: 'Unknown peering result' });
      }
    },
  );

  // ─── POST /api/federation/peer/rotate ───────────────────────────────────────
  // Server-to-server: accept a secret rotation request from a peer instance.
  // Authenticated via HMAC-SHA256 signature (current secret), NOT JWT.
  // NON-ADOPTER of authenticateS2SPeer (deliberate): active-only like the helper
  // but runs NO nonce replay check (the rotation body is its own replay unit);
  // sharing the helper would add a nonce gate this endpoint never had.
  app.post<{ Body: { newSecret: string } }>(
    '/api/federation/peer/rotate',
    async (request, reply) => {
      const db = getDb();

      // 1. Verify HMAC signature
      const fedHeaders = parseFederationHeaders(request.headers as Record<string, string | string[] | undefined>);
      if (!fedHeaders) {
        return reply.code(401).send({ error: 'Missing or malformed federation headers', statusCode: 401 });
      }

      const peer = db
        .select()
        .from(schema.federationPeers)
        .where(eq(schema.federationPeers.origin, fedHeaders.origin))
        .get();

      if (!peer || peer.status !== 'active') {
        return reply.code(403).send({ error: 'Unknown or inactive peer', statusCode: 403 });
      }

      const bodyString = JSON.stringify(request.body);
      if (!verifyPeerSignature(bodyString, fedHeaders.signature, fedHeaders.timestamp, fedHeaders.nonce, peer)) {
        return reply.code(401).send({ error: 'Invalid signature', statusCode: 401 });
      }

      // 2. Validate request body
      const { newSecret } = request.body ?? {};
      if (!newSecret || typeof newSecret !== 'string' || newSecret.length !== 64 || !/^[0-9a-f]+$/.test(newSecret)) {
        return reply.code(400).send({ error: 'newSecret must be a 64-character hex string', statusCode: 400 });
      }

      // 3. Reject if rotation already in progress
      if (peer.pendingHmacSecret) {
        return reply.code(409).send({
          error: 'A secret rotation is already in progress — wait for it to complete',
          statusCode: 409,
        });
      }

      // 4. Store pending secret and activate grace period
      db.update(schema.federationPeers)
        .set({
          pendingHmacSecret: newSecret,
          secretRotationAt: Date.now(),
        })
        .where(eq(schema.federationPeers.id, peer.id))
        .run();

      console.log(`[federation] Secret rotation accepted from peer ${peer.origin}`);

      return reply.code(200).send({ accepted: true, gracePeriodMs: 900_000 });
    },
  );

  // ─── POST /api/federation/peer/denied ─────────────────────────────────────
  // Server-to-server: receive a denial notification from a remote instance.
  // Authenticated via HMAC-SHA256 signature (the secret we sent in our original
  // peer/accept request, which the remote stored in their approval queue).
  // NON-ADOPTER of authenticateS2SPeer (deliberate): gates on 'awaiting_approval'
  // (404 on no peer row, 409 on wrong status — not the helper's active-only 403),
  // verifies against a SYNTHETIC no-grace secret object, and runs no nonce check.
  // Entirely different control flow.
  app.post<{ Body: { origin: string; reason: 'denied_by_admin' | 'expired'; message?: string } }>(
    '/api/federation/peer/denied',
    async (request, reply) => {
      const db = getDb();

      // Verify HMAC signature
      const fedHeaders = parseFederationHeaders(request.headers as Record<string, string | string[] | undefined>);
      if (!fedHeaders) {
        return reply.code(401).send({ error: 'Missing or malformed federation headers', statusCode: 401 });
      }

      const { origin: senderOrigin, signature, timestamp, nonce } = fedHeaders;

      // Find the local peer for this origin
      const peer = db
        .select()
        .from(schema.federationPeers)
        .where(eq(schema.federationPeers.origin, senderOrigin))
        .get();

      if (!peer) {
        return reply.code(404).send({ error: 'No peer record for this origin', statusCode: 404 });
      }

      // Only accept denial for awaiting_approval peers
      if (peer.status !== 'awaiting_approval') {
        return reply.code(409).send({
          error: `Peer is in '${peer.status}' state, not awaiting_approval`,
          statusCode: 409,
        });
      }

      // Verify signature using our stored hmacSecret (the one we sent in the original request)
      const rawBody = JSON.stringify(request.body);
      const isValid = verifyPeerSignature(rawBody, signature, timestamp, nonce, {
        hmacSecret: peer.hmacSecret,
        pendingHmacSecret: null,
        secretRotationAt: null,
      });

      if (!isValid) {
        return reply.code(401).send({ error: 'Invalid HMAC signature', statusCode: 401 });
      }

      const { reason, message } = request.body;

      // Transition to rejected
      db.update(schema.federationPeers)
        .set({ status: 'rejected' })
        .where(eq(schema.federationPeers.id, peer.id))
        .run();

      connectionManager.sendToAdmins({ type: 'federation_peers_changed' as const });

      // Push federation_peer_rejected WS event to affected users
      const entries = db
        .select({
          contextId: schema.federationOutbox.contextId,
          contextType: schema.federationOutbox.contextType,
        })
        .from(schema.federationOutbox)
        .where(eq(schema.federationOutbox.peerId, peer.id))
        .all();

      const contextMap = new Map<string, string>();
      for (const entry of entries) {
        contextMap.set(entry.contextId, entry.contextType);
      }

      // Purge outbox entries
      db.delete(schema.federationOutbox)
        .where(eq(schema.federationOutbox.peerId, peer.id))
        .run();

      // Build and send WS event
      if (contextMap.size > 0) {
        const { pushPeerRejectedEvent } = await import('../../../utils/federationWorker.js');
        pushPeerRejectedEvent(
          senderOrigin,
          contextMap,
          message || (reason === 'expired'
            ? 'Request expired — no response from admin within 30 days'
            : 'Request denied by admin'),
        );
      }

      return reply.code(200).send({ acknowledged: true });
    },
  );

}

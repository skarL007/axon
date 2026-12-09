import dns from 'dns';
import { classifyAddress } from './ipClass.js';
import { config } from '../config.js';
import { isNativeFetchActive, pinnedHttpFetch, type ResolvedAddress } from './ssrf.js';

/**
 * How much this instance knows about where a peer origin came from.
 *
 * 'approved': the origin was read out of a `federation_peers` row, or it
 *   arrived in the body of an admin-authenticated request. Any address is
 *   allowed: peering across a LAN is a supported deployment shape and the
 *   two-instance test harness peers on loopback.
 * 'asserted': the origin was supplied by someone with no established peering
 *   relationship. A peering-request body, a friend handle a user typed, an
 *   expiry or denial callback to a request that was never accepted. It must
 *   resolve to a publicly routable address, otherwise the party that supplied
 *   it chooses which hosts this instance connects to.
 *
 * The two levels are not circular. A `federation_peers` row is only reachable
 * because the outbound path that created it was itself gated: either an admin
 * typed the origin, or the handshake ran under 'asserted'.
 */
export type OriginTrust = 'approved' | 'asserted';

/**
 * Validate a peer origin at the given trust level and, when address screening
 * runs (`trust === 'asserted'` and `!config.federation.allowPrivatePeers`),
 * return the first validated public IP so `federationFetch` can pin the socket
 * connection to it (eliminating DNS-rebinding TOCTOU).
 */
export async function resolvePeerOrigin(
  origin: string,
  trust: OriginTrust,
): Promise<ResolvedAddress | null> {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    throw new Error(`Invalid peer origin: ${origin}`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Invalid peer origin scheme: ${parsed.protocol}`);
  }

  // An origin is scheme + host + port and nothing more. A value carrying a
  // path, query or fragment is either a bug in whatever wrote it or an attempt
  // to address one specific endpoint, so refuse it before it is joined to a
  // federation path.
  if (parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '') {
    throw new Error('Invalid peer origin: must carry no path, query or fragment');
  }

  if (trust === 'approved') return null;
  if (config.federation.allowPrivatePeers) return null;

  // URL.hostname keeps the brackets around an IPv6 literal, and dns.lookup does
  // not accept them. Resolve ALL records (IPv4 + IPv6) so a dual-stack host
  // returning both a public and private address cannot slip past.
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '');

  let resolved: ResolvedAddress[];
  try {
    const raw = await dns.promises.lookup(hostname, { all: true, verbatim: true });
    const entries = (Array.isArray(raw) ? raw : [raw]) as Array<{ address?: string; family?: number } | null | undefined>;
    resolved = entries
      .filter((entry): entry is { address: string; family?: number } => typeof entry?.address === 'string' && entry.address.length > 0)
      .map((entry) => ({
        address: entry.address,
        family: (entry.family === 6 || entry.address.includes(':') ? 6 : 4) as 4 | 6,
      }));
  } catch {
    throw new Error(`Peer origin did not resolve: ${parsed.origin}`);
  }

  if (resolved.length === 0) {
    throw new Error(`Peer origin did not resolve: ${parsed.origin}`);
  }

  for (const entry of resolved) {
    if (classifyAddress(entry.address) !== 'public') {
      throw new Error(`Peer origin is not reachable on the public internet: ${parsed.origin}`);
    }
  }

  return resolved[0]!;
}

/**
 * Throw if this origin may not be fetched at the given trust level.
 *
 * Format checks run at both levels: a malformed origin, a non-http scheme, or
 * an origin carrying a path is a bug worth surfacing wherever it comes from.
 * Address classification runs only for 'asserted', and only while
 * FEDERATION_ALLOW_PRIVATE_PEERS is off.
 */
export async function assertPeerOriginAllowed(origin: string, trust: OriginTrust): Promise<void> {
  await resolvePeerOrigin(origin, trust);
}

/**
 * The single outbound path for a request addressed to a peer instance.
 *
 * Redirects are not followed. When `trust === 'asserted'` and public-address
 * screening applies, pins the resolved IP on the outbound connection to avoid
 * DNS-rebinding TOCTOU between validation and connect.
 */
export async function federationFetch(
  origin: string,
  path: string,
  init: RequestInit,
  trust: OriginTrust,
): Promise<Response> {
  const pinned = await resolvePeerOrigin(origin, trust);
  const target = new URL(path, origin).toString();
  if (pinned && isNativeFetchActive()) {
    return pinnedHttpFetch(target, { ...init, redirect: 'manual' }, pinned);
  }
  return fetch(target, { ...init, redirect: 'manual' });
}

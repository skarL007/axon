import { config } from '../config.js';

/**
 * Looks up the newest published Axon release.
 *
 * Three properties matter more than the feature itself:
 *
 *  1. **No background poller.** Nothing in the server calls this on a timer.
 *     It runs when a signed-in admin's client asks for the update status — on
 *     their sign-in, on a six-hourly refresh while their session lives, and on
 *     an explicit "Check again" — and only when the cache is cold.
 *  2. **Nothing identifying leaves the box.** The User-Agent is the bare word
 *     "Axon" (required by GitHub and accepted by static release feeds). No
 *     instance id, no domain, not even the running version.
 *  3. **Every failure is soft.** A timeout, a rate limit, a captive portal, or
 *     no outbound route at all yields `unknown` with a reason.
 *
 * Feed resolution:
 * - Defaults to Axon's GitHub Releases feed (`https://github.com/skarL007/axon/releases/latest/download/latest-server.json`),
 *   falling back to GitHub Releases API (`https://api.github.com/repos/skarL007/axon/releases/latest`)
 *   when the static manifest asset returns 404, configurable via
 *   `AXON_RELEASE_FEED_URL` (HTTPS required, or HTTP loopback for tests).
 * - Accepts BOTH Axon's `latest-server.json` (`schemaVersion: 1`, `version`,
 *   `releasedAt`, `downloadPageUrl`) AND GitHub Releases JSON
 *   (`tag_name`, `html_url`, `published_at`) so operators pointing at either
 *   source work seamlessly.
 */

export const DEFAULT_AXON_RELEASE_FEED_URL = 'https://github.com/skarL007/axon/releases/latest/download/latest-server.json';
export const GITHUB_RELEASES_API_URL = 'https://api.github.com/repos/skarL007/axon/releases/latest';
const DEFAULT_RELEASES_PAGE_URL = 'https://github.com/skarL007/axon/releases/latest';
const REQUEST_TIMEOUT_MS = 5_000;
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
/** Enough for a release payload; anything larger is not a release payload. */
const MAX_RESPONSE_BYTES = 512 * 1024;

export type ReleaseCheckState = 'up-to-date' | 'update-available' | 'unknown';
export type ReleaseCheckReason = 'disabled' | 'unreachable' | 'rate-limited' | 'unparseable';

export interface LatestRelease {
  version: string;
  url: string;
  publishedAt: string;
}

export interface ReleaseCheckResult {
  latest: LatestRelease | null;
  reason: ReleaseCheckReason | null;
  checkedAt: number;
}

interface CacheEntry {
  result: ReleaseCheckResult;
  expiresAt: number;
}

let cache: CacheEntry | null = null;
/** Coalesces concurrent panel opens into one outbound request. */
let inFlight: Promise<ReleaseCheckResult> | null = null;

/**
 * Resolves the configured release feed URL. Enforces `https:` except on
 * loopback (for local tests), falling back to Axon's official feed when unset
 * or invalid.
 */
export function resolveReleaseFeedUrl(envUrl = process.env.AXON_RELEASE_FEED_URL): string {
  if (typeof envUrl === 'string' && envUrl.trim() !== '') {
    try {
      const parsed = new URL(envUrl.trim());
      const loopback = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]';
      if (parsed.protocol === 'https:' || (parsed.protocol === 'http:' && loopback)) {
        return parsed.toString();
      }
    } catch {
      // Invalid override — fall back to Axon's default feed.
    }
  }
  return DEFAULT_AXON_RELEASE_FEED_URL;
}

/**
 * Parses either Axon's `latest-server.json` manifest or a GitHub release
 * payload. Returns null on malformed or pre-release data so the panel never
 * points an operator at an unsafe or invalid link.
 */
export function parseLatestRelease(payload: unknown, feedUrl = DEFAULT_AXON_RELEASE_FEED_URL): LatestRelease | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const raw = payload as Record<string, unknown>;

  // Axon `latest-server.json` format (schemaVersion === 1).
  if (raw.schemaVersion === 1) {
    const version = typeof raw.version === 'string' ? raw.version.trim() : '';
    if (!/^\d+\.\d+\.\d+$/.test(version)) return null;

    let feedOrigin = 'https://github.com';
    try {
      feedOrigin = new URL(feedUrl).origin;
    } catch {
      // keep default origin
    }
    const defaultUrl = feedOrigin === 'https://github.com'
      ? DEFAULT_RELEASES_PAGE_URL
      : `${feedOrigin}/download`;
    let url = defaultUrl;
    if (typeof raw.downloadPageUrl === 'string') {
      try {
        const candidate = new URL(raw.downloadPageUrl);
        if (candidate.origin === feedOrigin && (candidate.protocol === 'https:' || candidate.protocol === 'http:')) {
          url = candidate.toString();
        }
      } catch {
        // Ignore untrusted/malformed downloadPageUrl.
      }
    }
    return {
      version,
      url,
      publishedAt: typeof raw.releasedAt === 'string' ? raw.releasedAt : '',
    };
  }

  // GitHub Releases JSON format.
  if (raw.draft === true || raw.prerelease === true) return null;

  const tag = typeof raw.tag_name === 'string' ? raw.tag_name.trim() : '';
  const version = tag.replace(/^v/, '');
  if (!/^\d+\.\d+\.\d+/.test(version)) return null;

  return {
    version,
    url: typeof raw.html_url === 'string' && raw.html_url.startsWith('https://github.com/')
      ? raw.html_url
      : `https://github.com/skarL007/axon/releases/tag/${tag}`,
    publishedAt: typeof raw.published_at === 'string' ? raw.published_at : '',
  };
}

/**
 * Reads the leading `major.minor.patch` of a version string. A prerelease or
 * build suffix (`1.5.0-dev`, `1.4.0+abc`) is ignored, so a dev build compares
 * as the release it is heading for. Anything else, such as a fork's custom
 * label, returns null and the caller decides what ignorance means for it.
 */
export function parseVersion(value: string): [number, number, number] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(value.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/**
 * Compares two `major.minor.patch` versions.
 *
 * Returns null when either side does not parse, which the caller reports as
 * `unknown`. Answering "you are up to date" off an unparseable comparison would
 * be worse than admitting ignorance.
 */
export function compareVersions(a: string, b: string): number | null {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (left === null || right === null) return null;
  for (let i = 0; i < 3; i++) {
    const l = left[i] ?? 0;
    const r = right[i] ?? 0;
    if (l !== r) return l < r ? -1 : 1;
  }
  return 0;
}

/**
 * Derives the reported state from the running version and the lookup result.
 * Pure, so the comparison rules are testable without a network.
 */
export function deriveState(
  currentVersion: string,
  result: ReleaseCheckResult,
): ReleaseCheckState {
  if (result.latest === null) return 'unknown';
  const comparison = compareVersions(currentVersion, result.latest.version);
  if (comparison === null) return 'unknown';
  return comparison < 0 ? 'update-available' : 'up-to-date';
}

/**
 * Fetches the latest release, subject to the cache and the kill switch.
 *
 * `force` bypasses the cache for an explicit "Check again" click. It does not
 * bypass the kill switch, which no request from the UI can override.
 */
export async function getLatestRelease(force = false): Promise<ReleaseCheckResult> {
  if (!config.updates.checkEnabled) {
    return { latest: null, reason: 'disabled', checkedAt: Date.now() };
  }

  const now = Date.now();
  if (!force && cache !== null && cache.expiresAt > now) {
    return cache.result;
  }

  // A second admin opening the panel while a request is in flight waits for
  // that request rather than starting another.
  if (inFlight !== null) return inFlight;

  inFlight = performLookup()
    .then((result) => {
      // A failed lookup is cached for a tenth of the TTL. Long enough that a
      // panel refresh does not hammer a rate-limited endpoint, short enough
      // that a transient outage does not persist for six hours.
      const ttl = result.latest === null ? CACHE_TTL_MS / 10 : CACHE_TTL_MS;
      cache = { result, expiresAt: Date.now() + ttl };
      return result;
    })
    .finally(() => {
      inFlight = null;
    });

  return inFlight;
}

function isGitHubFeedUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && (parsed.hostname === 'github.com' || parsed.hostname === 'api.github.com');
  } catch {
    return false;
  }
}

function isAllowedGitHubRedirectUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === 'https:' &&
      (parsed.hostname === 'github.com' ||
        parsed.hostname === 'api.github.com' ||
        parsed.hostname.endsWith('.githubusercontent.com'))
    );
  } catch {
    return false;
  }
}

async function fetchReleaseResponse(url: string, signal: AbortSignal): Promise<Response | null> {
  const githubFeed = isGitHubFeedUrl(url);
  const response = await fetch(url, {
    signal,
    redirect: githubFeed ? 'follow' : 'error',
    headers: {
      Accept: 'application/json',
      // Identifies the software and nothing about which instance is asking.
      'User-Agent': 'Axon',
    },
  });
  if (githubFeed && response.url && !isAllowedGitHubRedirectUrl(response.url)) {
    return null;
  }
  return response;
}

async function performLookup(): Promise<ReleaseCheckResult> {
  const checkedAt = Date.now();
  const feedUrl = resolveReleaseFeedUrl();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    let activeFeedUrl = feedUrl;
    let response = await fetchReleaseResponse(activeFeedUrl, controller.signal);
    if (response === null) {
      return { latest: null, reason: 'unreachable', checkedAt };
    }

    if (response.status === 404 && feedUrl === DEFAULT_AXON_RELEASE_FEED_URL) {
      activeFeedUrl = GITHUB_RELEASES_API_URL;
      response = await fetchReleaseResponse(activeFeedUrl, controller.signal);
      if (response === null) {
        return { latest: null, reason: 'unreachable', checkedAt };
      }
    }

    if (response.status === 403 || response.status === 429) {
      return { latest: null, reason: 'rate-limited', checkedAt };
    }
    if (!response.ok) {
      return { latest: null, reason: 'unreachable', checkedAt };
    }

    const declaredLength = Number(response.headers.get('content-length') ?? '0');
    if (declaredLength > MAX_RESPONSE_BYTES) {
      return { latest: null, reason: 'unparseable', checkedAt };
    }

    const text = await response.text();
    if (text.length > MAX_RESPONSE_BYTES) {
      return { latest: null, reason: 'unparseable', checkedAt };
    }

    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      return { latest: null, reason: 'unparseable', checkedAt };
    }

    const latest = parseLatestRelease(payload, activeFeedUrl);
    if (latest === null) {
      return { latest: null, reason: 'unparseable', checkedAt };
    }
    return { latest, reason: null, checkedAt };
  } catch {
    // Timeout, DNS failure, TLS failure, no route. All the same to an operator:
    // we could not ask, so we do not know.
    return { latest: null, reason: 'unreachable', checkedAt };
  } finally {
    clearTimeout(timer);
  }
}

/** Test seam. Drops the cache and any in-flight coalescing. */
export function resetReleaseCacheForTest(): void {
  cache = null;
  inFlight = null;
}

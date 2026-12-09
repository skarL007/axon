/**
 * Strict URL validation helpers for user-supplied links, media, and embed
 * iframes. Rejects `javascript:`, `data:`, `vbscript:`, `file:`, and other
 * non-HTTP(S) schemes before they reach `href`, `src`, or `window.open`.
 */

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;

/**
 * Exact cross-origin `https:` embed origins and path prefixes matching
 * `packages/server/src/utils/csp.ts` (`EMBED_FRAME_ORIGINS`) and
 * `packages/server/src/utils/embedClassifier.ts`.
 */
const ALLOWED_EMBED_IFRAME_RULES: readonly { origin: string; pathPrefix: string }[] = [
  { origin: 'https://www.youtube-nocookie.com', pathPrefix: '/embed/' },
  { origin: 'https://player.vimeo.com', pathPrefix: '/video/' },
  { origin: 'https://open.spotify.com', pathPrefix: '/embed/' },
];

/**
 * Returns a safe URL string for `href`, `src`, or `window.open`, or `null` if
 * the input is malformed or uses a disallowed scheme.
 *
 * When `allowRelative` is true, root-relative same-origin paths (e.g.
 * `/api/uploads/...`, `/download`) are also permitted while protocol-relative
 * URLs (`//evil.example`) and backslash tricks (`/\evil.example`) are blocked.
 */
export function sanitizeHttpUrl(
  raw: string | null | undefined,
  options?: { allowRelative?: boolean },
): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || CONTROL_CHARS_RE.test(trimmed)) return null;

  if (options?.allowRelative && trimmed.startsWith('/')) {
    if (trimmed.startsWith('//') || trimmed.startsWith('/\\')) return null;
    try {
      const base = typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null'
        ? window.location.origin
        : 'https://axon.invalid';
      const resolved = new URL(trimmed, base);
      if (resolved.origin !== base) return null;
      return `${resolved.pathname}${resolved.search}${resolved.hash}`;
    } catch {
      return null;
    }
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.href;
  } catch {
    return null;
  }
}

/**
 * Validates an iframe `embedUrl` against the strict `https:` allowlist of
 * third-party embed providers (YouTube no-cookie, Vimeo, Spotify). Also
 * refuses credentials in the URL and refuses framing the current app origin so
 * `sandbox="allow-scripts allow-same-origin ..."` can never execute scripts on
 * Axon's own origin.
 */
export function sanitizeEmbedIframeUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || CONTROL_CHARS_RE.test(trimmed)) return null;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    if (typeof window !== 'undefined' && window.location?.origin && parsed.origin === window.location.origin) {
      return null;
    }
    const matched = ALLOWED_EMBED_IFRAME_RULES.some(
      (rule) => parsed.origin === rule.origin && parsed.pathname.startsWith(rule.pathPrefix),
    );
    return matched ? parsed.href : null;
  } catch {
    return null;
  }
}

/**
 * Opens an external (or explicitly allowed relative) URL in a new browsing
 * context with `noopener,noreferrer`. Silently refuses unsafe schemes.
 */
export function openSafeExternalUrl(
  raw: string | null | undefined,
  options?: { allowRelative?: boolean },
): boolean {
  const safeUrl = sanitizeHttpUrl(raw, options);
  if (!safeUrl) return false;
  window.open(safeUrl, '_blank', 'noopener,noreferrer');
  return true;
}

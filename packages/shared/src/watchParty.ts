// ─── Watch Party (cinema mode) ───────────────────────────────────────────────
//
// Shared by the server, which owns the session state per voice channel, and
// the web client, which plays the video locally and keeps its player in step
// with that state. See docs/systems/voice.md, "Cinema mode".

/** What a session plays. `youtube` urls are canonical watch urls. */
export type WatchPartySourceKind = 'youtube' | 'url';

export interface WatchPartySource {
  kind: WatchPartySourceKind;
  url: string;
  title?: string;
}

/** One entry in a watch party's synchronized playlist/queue. */
export interface WatchPartyQueueItem {
  id: string;
  source: WatchPartySource;
  /** The user id on the channel's hosting instance who added this item. */
  addedBy: string;
  /** Display name of the user who added this item (optional fallback when roster cache lacks them). */
  addedByName?: string;
  /** Starting offset in seconds when this item begins playing (e.g. from `?t=`). */
  startAtSec?: number;
}

/**
 * The authoritative state of one voice channel's watch party.
 *
 * `positionSec` is where playback stood at `updatedAt` (server epoch ms). While
 * `isPlaying` the live position advances from there at `playbackRate`; see
 * `liveWatchPartyPosition`. `startedBy` is the starter's user id **on the
 * instance that hosts the channel**: resolve it against that channel's roster,
 * never against a global id.
 *
 * `queue` and `currentIndex` carry the synchronized playlist. `source` always
 * mirrors `queue[currentIndex].source` so older clients without playlist UI
 * still play the active item cleanly.
 */
export interface WatchPartySession {
  sessionId: string;
  channelId: string;
  source: WatchPartySource;
  startedBy: string;
  isPlaying: boolean;
  positionSec: number;
  playbackRate: number;
  updatedAt: number;
  queue?: WatchPartyQueueItem[];
  currentIndex?: number;
}

/** What caused a `watch_party_state` event. `snapshot` answers a join or a sync request. */
export type WatchPartyAction =
  | 'start'
  | 'stop'
  | 'play'
  | 'pause'
  | 'seek'
  | 'rate'
  | 'queue_add'
  | 'queue_remove'
  | 'queue_reorder'
  | 'queue_clear'
  | 'next'
  | 'prev'
  | 'select'
  | 'snapshot';

/** Playback rates every supported player offers (the YouTube player's set). */
export const WATCH_PARTY_RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const;

export const WATCH_PARTY_MAX_URL_LENGTH = 2048;
export const WATCH_PARTY_MAX_TITLE_LENGTH = 200;
/** Hard cap on playlist items per voice channel session. */
export const WATCH_PARTY_MAX_QUEUE_ITEMS = 50;
/** Hard cap on URLs accepted in a single multi-link batch submission. */
export const WATCH_PARTY_MAX_BATCH_URLS = WATCH_PARTY_MAX_QUEUE_ITEMS;
/** Upper bound for any position on the wire: one week. Stops absurd values, not long videos. */
export const WATCH_PARTY_MAX_POSITION_SEC = 7 * 24 * 60 * 60;
/** A client further than this from the live position seeks back into step. */
export const WATCH_PARTY_DRIFT_THRESHOLD_SEC = 1.5;

const YOUTUBE_VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
/** Public YouTube playlist ids (PL..., OLAK5uy_..., RD..., UU..., FL...). Excludes short pseudo-lists like WL/LL. */
const YOUTUBE_PLAYLIST_ID = /^[A-Za-z0-9_-]{10,128}$/;
const YOUTUBE_HOSTS: ReadonlySet<string> = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
]);
const YOUTU_BE_HOSTS: ReadonlySet<string> = new Set([
  'youtu.be',
  'www.youtu.be',
  'm.youtu.be',
]);
const YOUTUBE_PATH_PREFIXES = ['/shorts/', '/embed/', '/live/', '/v/'] as const;

export function isWatchPartyRate(value: unknown): value is (typeof WATCH_PARTY_RATES)[number] {
  return typeof value === 'number' && (WATCH_PARTY_RATES as readonly number[]).includes(value);
}

/** A finite, non-negative position within the wire bound. */
export function isWatchPartyPosition(value: unknown): value is number {
  return typeof value === 'number'
    && Number.isFinite(value)
    && value >= 0
    && value <= WATCH_PARTY_MAX_POSITION_SEC;
}

/**
 * Parses a YouTube `t` / `start` value: `90`, `90.5`, `90s`, `1m30s`, `1m30`, `1h2m3s`.
 * Returns null for anything else.
 */
export function parseYouTubeStartTime(raw: string | null): number | null {
  if (!raw) return null;
  const value = raw.trim();
  if (/^\d+(?:\.\d+)?$/.test(value)) return Math.floor(Number(value));
  const full = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?$/i.exec(value);
  if (full && (full[1] || full[2] || full[3])) {
    const hours = Number(full[1] ?? 0);
    const minutes = Number(full[2] ?? 0);
    const seconds = Math.floor(Number(full[3] ?? 0));
    return hours * 3_600 + minutes * 60 + seconds;
  }
  const bareTrail = /^(?:(\d+)h)?(\d+)m(\d+(?:\.\d+)?)$/i.exec(value);
  if (bareTrail) {
    const hours = Number(bareTrail[1] ?? 0);
    const minutes = Number(bareTrail[2] ?? 0);
    const seconds = Math.floor(Number(bareTrail[3] ?? 0));
    return hours * 3_600 + minutes * 60 + seconds;
  }
  return null;
}

function normalizeHost(url: URL): string {
  return url.hostname.toLowerCase().replace(/\.$/, '');
}

function isYouTubeHost(host: string): boolean {
  return YOUTU_BE_HOSTS.has(host) || YOUTUBE_HOSTS.has(host);
}

/** Unwraps legacy `/attribution_link?u=%2Fwatch%3Fv%3D...` links onto `www.youtube.com`. */
function unwrapYouTubeUrl(url: URL): URL {
  const host = normalizeHost(url);
  if (!YOUTUBE_HOSTS.has(host)) return url;
  if (url.pathname === '/attribution_link' || url.pathname === '/attribution_link/') {
    const inner = url.searchParams.get('u');
    if (inner && inner.startsWith('/')) {
      try {
        return new URL(inner, 'https://www.youtube.com');
      } catch {
        return url;
      }
    }
  }
  return url;
}

/** Canonical watch URL for a validated 11-character YouTube video id. */
export function canonicalYouTubeWatchUrl(videoId: string): string {
  return `https://www.youtube.com/watch?v=${videoId}`;
}

/** The 11-character video id of a YouTube url, or null when the url is not a single YouTube video. */
export function youtubeVideoId(url: URL): string | null {
  const target = unwrapYouTubeUrl(url);
  const host = normalizeHost(target);
  let candidate: string | null = null;
  if (YOUTU_BE_HOSTS.has(host)) {
    candidate = target.pathname.slice(1).split('/')[0]?.trim() ?? null;
  } else if (YOUTUBE_HOSTS.has(host)) {
    if (target.pathname === '/watch' || target.pathname === '/watch/') {
      candidate = target.searchParams.get('v')?.trim() ?? null;
    } else {
      const prefix = YOUTUBE_PATH_PREFIXES.find((p) => target.pathname.startsWith(p));
      if (prefix) candidate = target.pathname.slice(prefix.length).split('/')[0]?.trim() ?? null;
    }
  }
  return candidate && YOUTUBE_VIDEO_ID.test(candidate) ? candidate : null;
}

/** The playlist id (`list=`) of a YouTube url when it names a public playlist or mix, else null. */
export function youtubePlaylistId(url: URL): string | null {
  const target = unwrapYouTubeUrl(url);
  if (!isYouTubeHost(normalizeHost(target))) return null;
  const candidate = target.searchParams.get('list')?.trim() ?? null;
  return candidate && YOUTUBE_PLAYLIST_ID.test(candidate) ? candidate : null;
}

function extractYouTubeStartTime(url: URL): number {
  const target = unwrapYouTubeUrl(url);
  let raw = target.searchParams.get('t') ?? target.searchParams.get('start');
  if (!raw && target.hash.length > 1) {
    const hashMatch = /^#(?:.*&)?(?:t|start)=([^&]+)/i.exec(target.hash);
    if (hashMatch?.[1]) {
      try {
        raw = decodeURIComponent(hashMatch[1]);
      } catch {
        raw = hashMatch[1];
      }
    }
  }
  const start = parseYouTubeStartTime(raw);
  return start !== null && start <= WATCH_PARTY_MAX_POSITION_SEC ? start : 0;
}

/** Parses a pasted URL, adding `https://` for scheme-less YouTube links (e.g. `youtu.be/...`). */
function parseWatchPartyRawUrl(raw: string): URL | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > WATCH_PARTY_MAX_URL_LENGTH) {
    return null;
  }
  let candidate = trimmed;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(candidate)) {
    const firstSlash = candidate.indexOf('/');
    const hostPart = (firstSlash === -1 ? candidate : candidate.slice(0, firstSlash)).toLowerCase().replace(/\.$/, '');
    if (firstSlash > 0 && isYouTubeHost(hostPart)) {
      candidate = `https://${candidate}`;
    } else {
      return null;
    }
  }
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username !== '' || url.password !== '') {
    return null;
  }
  return url;
}

/**
 * Streaming services that protect their video with DRM. Their pages cannot be
 * played outside their own site, and nothing here extracts, proxies or strips
 * protection from them: a link to one is refused with `protected_service` so
 * the UI can say why and point at what does work (each person opens the title
 * in their own account, or one person shares the tab with its sound).
 * A host matches when it is the domain or any subdomain of it.
 */
export const WATCH_PARTY_PROTECTED_DOMAINS: readonly string[] = [
  'netflix.com',
  'max.com',
  'hbomax.com',
  'disneyplus.com',
  'primevideo.com',
  'globoplay.globo.com',
  'tv.apple.com',
  'crunchyroll.com',
  'paramountplus.com',
  'hulu.com',
];

/**
 * `amazon.com`, `amazon.de`, `amazon.co.uk`, `www.amazon.com.br`: Prime Video
 * lives under `/gp/video`, `/video` and `/prime-video` there, optionally behind
 * a language prefix such as `/-/pt`. Known gap: a title page at `/dp/<asin>` is
 * the same address as a product page, so it is not refused by path and falls
 * through to the generic url source, where it simply fails to play.
 */
const AMAZON_HOST = /(^|\.)amazon\.(?:[a-z]{2,3}|co\.[a-z]{2}|com\.[a-z]{2})$/;
const AMAZON_VIDEO_PATH = /^(?:\/-\/[a-z]{2}(?:[-_][a-z]{2})?)?\/(?:gp\/video|video|prime-video)(?:\/|$)/i;

function matchesDomain(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

/** Whether `url` points at a DRM-protected streaming service (see `WATCH_PARTY_PROTECTED_DOMAINS`). */
export function isProtectedStreamingUrl(url: URL): boolean {
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (WATCH_PARTY_PROTECTED_DOMAINS.some((domain) => matchesDomain(host, domain))) return true;
  return AMAZON_HOST.test(host) && AMAZON_VIDEO_PATH.test(url.pathname);
}

export interface ClassifiedWatchPartyUrl {
  source: WatchPartySource;
  /** The `t=` / `start=` offset of a YouTube link, so a shared timestamp starts there. */
  startAtSec: number;
  /** Public YouTube playlist id (`list=`) when a YouTube video link also belongs to a playlist. */
  youtubePlaylistId?: string;
  /** Optional 1-based playlist position (`index=`) when present alongside `list=`. */
  youtubePlaylistIndex?: number;
}

export interface ClassifiedWatchPartyPlaylist {
  kind: 'youtube_playlist';
  playlistId: string;
  url: string;
  title?: string;
}

export type WatchPartyUrlRefusal = 'invalid_url' | 'unsupported_youtube_url' | 'protected_service';

export type ClassifiedWatchPartyInput =
  | { ok: true; kind: 'media'; value: ClassifiedWatchPartyUrl }
  | { ok: true; kind: 'youtube_playlist'; value: ClassifiedWatchPartyPlaylist }
  | { ok: false; reason: WatchPartyUrlRefusal };

/**
 * Validates a pasted watch party input: a single YouTube video (optionally with
 * an attached `list=` playlist), a pure YouTube playlist URL (`/playlist?list=`),
 * or a direct media URL.
 */
export function classifyWatchPartyInput(raw: string, title?: string): ClassifiedWatchPartyInput {
  const url = parseWatchPartyRawUrl(raw);
  if (!url) return { ok: false, reason: 'invalid_url' };

  const cleanTitle = normalizeWatchPartyTitle(title);
  const host = normalizeHost(url);
  if (isYouTubeHost(host)) {
    const id = youtubeVideoId(url);
    const playlistId = youtubePlaylistId(url);
    if (id) {
      const target = unwrapYouTubeUrl(url);
      const rawIndex = Number.parseInt(target.searchParams.get('index') ?? '', 10);
      const playlistIndex = Number.isInteger(rawIndex) && rawIndex >= 1 ? rawIndex : undefined;
      return {
        ok: true,
        kind: 'media',
        value: {
          source: { kind: 'youtube', url: canonicalYouTubeWatchUrl(id), ...(cleanTitle ? { title: cleanTitle } : {}) },
          startAtSec: extractYouTubeStartTime(url),
          ...(playlistId ? { youtubePlaylistId: playlistId } : {}),
          ...(playlistId && playlistIndex ? { youtubePlaylistIndex: playlistIndex } : {}),
        },
      };
    }
    if (playlistId) {
      return {
        ok: true,
        kind: 'youtube_playlist',
        value: {
          kind: 'youtube_playlist',
          playlistId,
          url: `https://www.youtube.com/playlist?list=${playlistId}`,
          ...(cleanTitle ? { title: cleanTitle } : {}),
        },
      };
    }
    return { ok: false, reason: 'unsupported_youtube_url' };
  }

  if (isProtectedStreamingUrl(url)) return { ok: false, reason: 'protected_service' };
  return {
    ok: true,
    kind: 'media',
    value: {
      source: { kind: 'url', url: url.href, ...(cleanTitle ? { title: cleanTitle } : {}) },
      startAtSec: 0,
    },
  };
}

/**
 * Validates a pasted single-media url and decides how it is played.
 *
 * Only `http:` and `https:` are accepted (plus scheme-less YouTube links), never
 * with embedded credentials. A YouTube video link is rewritten to the canonical
 * `https://www.youtube.com/watch?v=<id>` so every client loads the same thing.
 * Pure playlist links are accepted by `classifyWatchPartyInput` and refused here
 * for callers that expect one playable source.
 */
export function classifyWatchPartyUrl(
  raw: string,
  title?: string,
): { ok: true; value: ClassifiedWatchPartyUrl } | { ok: false; reason: WatchPartyUrlRefusal } {
  const result = classifyWatchPartyInput(raw, title);
  if (!result.ok) return result;
  if (result.kind === 'youtube_playlist') return { ok: false, reason: 'unsupported_youtube_url' };
  return { ok: true, value: result.value };
}

export type ParsedWatchPartyMultiLinkValid =
  | { ok: true; raw: string; kind: 'media'; value: ClassifiedWatchPartyUrl }
  | { ok: true; raw: string; kind: 'youtube_playlist'; value: ClassifiedWatchPartyPlaylist };

export interface ParsedWatchPartyMultiLinkInvalid {
  ok: false;
  raw: string;
  reason: WatchPartyUrlRefusal;
}

export type ParsedWatchPartyMultiLink =
  | ParsedWatchPartyMultiLinkValid
  | ParsedWatchPartyMultiLinkInvalid;

export interface WatchPartyMultiLinkParseResult {
  /** All extracted tokens in input order (both valid and invalid). */
  entries: ParsedWatchPartyMultiLink[];
  /** Valid classified links in input order. */
  valid: ParsedWatchPartyMultiLinkValid[];
  /** Rejected tokens in input order with their refusal reason. */
  invalid: ParsedWatchPartyMultiLinkInvalid[];
}

const URL_LIKE_TOKEN = /^(?:[a-zA-Z][a-zA-Z0-9+.-]*:\/\/|(?:(?:www|m|music)\.)?(?:youtube(?:-nocookie)?\.com|youtu\.be)\/)/i;

function stripTokenWrappers(token: string): string {
  let s = token.trim().replace(/[,;]+$/, '');
  while (s.length >= 2) {
    const first = s[0];
    const last = s[s.length - 1];
    if (
      (first === '<' && last === '>')
      || (first === '"' && last === '"')
      || (first === "'" && last === "'")
      || (first === '(' && last === ')')
      || (first === '[' && last === ']')
    ) {
      s = s.slice(1, -1).trim();
    } else {
      break;
    }
  }
  return s.replace(/[,;]+$/, '');
}

function splitConcatenatedHttpUrls(token: string): string[] {
  const parts: string[] = [];
  const re = /https?:\/\//gi;
  let lastStart = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(token)) !== null) {
    const idx = match.index;
    if (idx > lastStart) {
      const prevChar = token[idx - 1];
      // Preserve embedded query-parameter URLs (e.g. `?u=https://...`).
      if (prevChar !== '=' && prevChar !== '?' && prevChar !== '&') {
        parts.push(token.slice(lastStart, idx));
        lastStart = idx;
      }
    }
  }
  parts.push(token.slice(lastStart));
  return parts.filter((part) => part.length > 0);
}

/**
 * Extracts and classifies one or more watch-party links from pasted multi-line,
 * whitespace-separated, bulleted/numbered, or back-to-back URL text.
 * Preserves input order and reports invalid/protected links alongside valid ones.
 */
export function parseWatchPartyMultiLinks(text: string): WatchPartyMultiLinkParseResult {
  const entries: ParsedWatchPartyMultiLink[] = [];
  const valid: ParsedWatchPartyMultiLinkValid[] = [];
  const invalid: ParsedWatchPartyMultiLinkInvalid[] = [];

  if (typeof text !== 'string' || text.trim().length === 0) {
    return { entries, valid, invalid };
  }

  const pushClassified = (rawToken: string) => {
    const cleaned = stripTokenWrappers(rawToken);
    if (!cleaned) return;
    const classified = classifyWatchPartyInput(cleaned);
    if (classified.ok) {
      const entry: ParsedWatchPartyMultiLinkValid = classified.kind === 'media'
        ? { ok: true, raw: cleaned, kind: 'media', value: classified.value }
        : { ok: true, raw: cleaned, kind: 'youtube_playlist', value: classified.value };
      entries.push(entry);
      valid.push(entry);
    } else {
      const entry: ParsedWatchPartyMultiLinkInvalid = { ok: false, raw: cleaned, reason: classified.reason };
      entries.push(entry);
      invalid.push(entry);
    }
  };

  for (const rawLine of text.split(/\r?\n/)) {
    const strippedLine = rawLine.trim().replace(/^(?:[-*•–—]+|\d+[.)\]])\s+/, '').trim();
    if (!strippedLine) continue;

    const rawTokens = strippedLine
      .split(/\s+/)
      .map(stripTokenWrappers)
      .flatMap((chunk) => splitConcatenatedHttpUrls(chunk))
      .map(stripTokenWrappers)
      .filter((token) => token.length > 0);

    if (rawTokens.length === 0) continue;

    if (rawTokens.length === 1) {
      pushClassified(rawTokens[0]!);
      continue;
    }

    const hasUrlLikeToken = rawTokens.some((token) => URL_LIKE_TOKEN.test(token));
    if (!hasUrlLikeToken) {
      // Treat plain text like "not a link" as one invalid entry instead of N words.
      pushClassified(strippedLine);
      continue;
    }

    for (const token of rawTokens) {
      pushClassified(token);
    }
  }

  return { entries, valid, invalid };
}

/** Trims a title and drops it when empty; over-long titles are cut at the wire bound. */
export function normalizeWatchPartyTitle(title: unknown): string | undefined {
  if (typeof title !== 'string') return undefined;
  const trimmed = title.trim();
  if (trimmed.length === 0) return undefined;
  return trimmed.slice(0, WATCH_PARTY_MAX_TITLE_LENGTH);
}

/**
 * Returns the normalized playlist and active index of `session`. Older servers
 * that omit `queue` fall back to a virtual single-item queue so client UI never
 * has to branch on missing fields.
 */
export function getWatchPartyQueue(session: WatchPartySession): { items: WatchPartyQueueItem[]; currentIndex: number } {
  if (Array.isArray(session.queue) && session.queue.length > 0) {
    const rawIdx = typeof session.currentIndex === 'number' && Number.isInteger(session.currentIndex)
      ? session.currentIndex
      : 0;
    const currentIndex = Math.min(session.queue.length - 1, Math.max(0, rawIdx));
    return { items: session.queue, currentIndex };
  }
  return {
    items: [{ id: session.sessionId, source: session.source, addedBy: session.startedBy }],
    currentIndex: 0,
  };
}

/** The currently active playlist item of `session`. */
export function activeWatchPartyItem(session: WatchPartySession): WatchPartyQueueItem {
  const { items, currentIndex } = getWatchPartyQueue(session);
  return items[currentIndex]!;
}

/**
 * Stable identifier for the currently playing track instance. Changes whenever
 * a new session starts OR the playlist switches to a different item (even if
 * two consecutive entries point to the same canonical URL).
 */
export function activeWatchPartyTrackKey(session: WatchPartySession): string {
  if (Array.isArray(session.queue) && session.queue.length > 0) {
    return activeWatchPartyItem(session).id;
  }
  return `${session.sessionId}:${session.source.url}`;
}

/** Thumbnail URL for a YouTube watch party source, or null for non-YouTube sources. */
export function youtubeThumbnailUrl(source: WatchPartySource): string | null {
  if (source.kind !== 'youtube') return null;
  try {
    const id = youtubeVideoId(new URL(source.url));
    return id ? `https://i.ytimg.com/vi/${id}/mqdefault.jpg` : null;
  } catch {
    return null;
  }
}

/**
 * Where playback stands at `serverNowMs` (the server's clock): the stored
 * position while paused, and the stored position advanced by the elapsed time
 * times the rate while playing. A clock that reads earlier than `updatedAt`
 * (skew the client did not fully correct) never moves the position backwards.
 */
export function liveWatchPartyPosition(
  session: Pick<WatchPartySession, 'isPlaying' | 'positionSec' | 'playbackRate' | 'updatedAt'>,
  serverNowMs: number,
): number {
  if (!session.isPlaying) return session.positionSec;
  const elapsedSec = Math.max(0, serverNowMs - session.updatedAt) / 1_000;
  return session.positionSec + elapsedSec * session.playbackRate;
}

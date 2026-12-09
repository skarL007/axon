import {
  normalizeWatchPartyTitle,
  WATCH_PARTY_MAX_QUEUE_ITEMS,
} from '@backspace/shared/src/watchParty.js';
import { safeFetch } from './ssrf.js';

export interface ResolvedYouTubeTrack {
  videoId: string;
  title?: string;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

const YOUTUBE_VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const YOUTUBE_PLAYLIST_ID = /^[A-Za-z0-9_-]{10,128}$/;

const PLAYLIST_FETCH_TIMEOUT_MS = 4_500;
const OEMBED_FETCH_TIMEOUT_MS = 3_000;
const MAX_PLAYLIST_HTML_BYTES = 1_500_000;
const MAX_FEED_XML_BYTES = 256_000;
const MAX_OEMBED_BYTES = 32_768;

const YOUTUBE_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const YOUTUBE_HEADERS: Record<string, string> = {
  'User-Agent': YOUTUBE_USER_AGENT,
  'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
  Cookie: 'SOCS=CAI',
};

function decodeXmlEntities(raw: string): string {
  return raw.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (match, entity: string) => {
    switch (entity) {
      case 'amp': return '&';
      case 'lt': return '<';
      case 'gt': return '>';
      case 'quot': return '"';
      case 'apos': return "'";
      default: {
        const code = entity.startsWith('#x') || entity.startsWith('#X')
          ? Number.parseInt(entity.slice(2), 16)
          : Number.parseInt(entity.slice(1), 10);
        if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return match;
        try {
          return String.fromCodePoint(code);
        } catch {
          return match;
        }
      }
    }
  });
}

function extractText(node: unknown): string | undefined {
  if (!node || typeof node !== 'object') return undefined;
  const obj = node as Record<string, unknown>;
  if (typeof obj.simpleText === 'string') return normalizeWatchPartyTitle(obj.simpleText);
  if (Array.isArray(obj.runs)) {
    const joined = obj.runs
      .map((r) => (r && typeof r === 'object' && typeof (r as { text?: unknown }).text === 'string' ? (r as { text: string }).text : ''))
      .join('');
    return normalizeWatchPartyTitle(joined);
  }
  return undefined;
}

/**
 * Extracts a balanced top-level JSON object literal starting at `startIndex`
 * (`html[startIndex] === '{'`), respecting string escapes so braces inside
 * titles never terminate early.
 */
function extractJsonObject(source: string, startIndex: number): string | null {
  if (source[startIndex] !== '{') return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = startIndex; i < source.length; i++) {
    const ch = source[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) return source.slice(startIndex, i + 1);
    }
  }
  return null;
}

function extractYtInitialData(html: string): unknown {
  const markers = [
    'var ytInitialData = ',
    'window["ytInitialData"] = ',
    "window['ytInitialData'] = ",
    'ytInitialData = ',
  ];
  for (const marker of markers) {
    const idx = html.indexOf(marker);
    if (idx === -1) continue;
    const braceStart = html.indexOf('{', idx + marker.length);
    if (braceStart === -1 || braceStart - (idx + marker.length) > 16) continue;
    const raw = extractJsonObject(html, braceStart);
    if (!raw) continue;
    try {
      return JSON.parse(raw);
    } catch {
      continue;
    }
  }
  return null;
}

/**
 * Extracts ordered, playable video entries from YouTube playlist or watch-with-list HTML
 * (`playlistVideoRenderer` and `playlistPanelVideoRenderer` inside `ytInitialData`).
 */
export function parseYouTubePlaylistHtml(
  html: string,
  maxItems: number = WATCH_PARTY_MAX_QUEUE_ITEMS,
): ResolvedYouTubeTrack[] {
  const data = extractYtInitialData(html);
  if (!data || typeof data !== 'object') return [];

  const tracks: ResolvedYouTubeTrack[] = [];
  const seen = new Set<string>();
  const stack: unknown[] = [data];

  while (stack.length > 0 && tracks.length < maxItems) {
    const current = stack.pop();
    if (!current || typeof current !== 'object') continue;
    if (Array.isArray(current)) {
      for (let i = current.length - 1; i >= 0; i--) {
        stack.push(current[i]);
      }
      continue;
    }
    const obj = current as Record<string, unknown>;
    const renderer = (obj.playlistVideoRenderer ?? obj.playlistPanelVideoRenderer) as Record<string, unknown> | undefined;
    if (renderer && typeof renderer === 'object') {
      const videoId = typeof renderer.videoId === 'string' ? renderer.videoId.trim() : '';
      const playable = renderer.isPlayable !== false && renderer.unplayableText === undefined;
      if (playable && YOUTUBE_VIDEO_ID.test(videoId) && !seen.has(videoId)) {
        seen.add(videoId);
        const title = extractText(renderer.title);
        tracks.push(title ? { videoId, title } : { videoId });
      }
      continue;
    }
    const values = Object.values(obj);
    for (let i = values.length - 1; i >= 0; i--) {
      const val = values[i];
      if (val && typeof val === 'object') stack.push(val);
    }
  }

  return tracks;
}

/**
 * Extracts ordered video entries from YouTube's public Atom playlist feed
 * (`https://www.youtube.com/feeds/videos.xml?playlist_id=...`).
 */
export function parseYouTubeFeedXml(
  xml: string,
  maxItems: number = WATCH_PARTY_MAX_QUEUE_ITEMS,
): ResolvedYouTubeTrack[] {
  const tracks: ResolvedYouTubeTrack[] = [];
  const seen = new Set<string>();
  const entryPattern = /<entry>([\s\S]*?)<\/entry>/gi;
  let match: RegExpExecArray | null;
  while ((match = entryPattern.exec(xml)) !== null && tracks.length < maxItems) {
    const block = match[1] ?? '';
    const idMatch = /<yt:videoId>\s*([A-Za-z0-9_-]{11})\s*<\/yt:videoId>/i.exec(block);
    const videoId = idMatch?.[1];
    if (!videoId || seen.has(videoId)) continue;
    seen.add(videoId);
    const titleMatch = /<title>([\s\S]*?)<\/title>/i.exec(block);
    const title = titleMatch?.[1] ? normalizeWatchPartyTitle(decodeXmlEntities(titleMatch[1])) : undefined;
    tracks.push(title ? { videoId, title } : { videoId });
  }
  return tracks;
}

async function readTextBounded(
  url: string,
  maxBytes: number,
  timeoutMs: number,
  headers: Record<string, string>,
  fetchImpl: FetchLike,
): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      headers,
      signal: controller.signal,
    });
    if (!response.ok) {
      response.body?.cancel().catch(() => {});
      return null;
    }
    if (!response.body) {
      const text = await response.text();
      return text.length <= maxBytes ? text : text.slice(0, maxBytes);
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let out = '';
    let readBytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      readBytes += value.byteLength;
      out += decoder.decode(value, { stream: true });
      if (readBytes >= maxBytes) {
        reader.cancel().catch(() => {});
        break;
      }
    }
    out += decoder.decode();
    return out;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Resolves a public YouTube playlist (or Mix/Radio when `seedVideoId` is given)
 * into an ordered list of canonical video ids and titles. Never throws.
 */
export async function resolveYouTubePlaylist(
  playlistId: string,
  options: {
    seedVideoId?: string;
    maxItems?: number;
    fetchImpl?: FetchLike;
  } = {},
): Promise<ResolvedYouTubeTrack[]> {
  if (!YOUTUBE_PLAYLIST_ID.test(playlistId)) return [];
  const maxItems = Math.min(WATCH_PARTY_MAX_QUEUE_ITEMS, Math.max(1, options.maxItems ?? WATCH_PARTY_MAX_QUEUE_ITEMS));
  const fetchImpl = options.fetchImpl ?? safeFetch;
  const seedVideoId = options.seedVideoId && YOUTUBE_VIDEO_ID.test(options.seedVideoId)
    ? options.seedVideoId
    : undefined;

  if (seedVideoId) {
    const watchHtml = await readTextBounded(
      `https://www.youtube.com/watch?v=${encodeURIComponent(seedVideoId)}&list=${encodeURIComponent(playlistId)}`,
      MAX_PLAYLIST_HTML_BYTES,
      PLAYLIST_FETCH_TIMEOUT_MS,
      YOUTUBE_HEADERS,
      fetchImpl,
    );
    if (watchHtml) {
      const parsed = parseYouTubePlaylistHtml(watchHtml, maxItems);
      if (parsed.length > 1) return parsed;
    }
  }

  // Standard playlists (PL..., OLAK5uy_..., UU..., FL...) work on /playlist and /feeds/videos.xml.
  if (!playlistId.startsWith('RD')) {
    const playlistHtml = await readTextBounded(
      `https://www.youtube.com/playlist?list=${encodeURIComponent(playlistId)}`,
      MAX_PLAYLIST_HTML_BYTES,
      PLAYLIST_FETCH_TIMEOUT_MS,
      YOUTUBE_HEADERS,
      fetchImpl,
    );
    if (playlistHtml) {
      const parsed = parseYouTubePlaylistHtml(playlistHtml, maxItems);
      if (parsed.length > 0) return parsed;
    }

    const feedXml = await readTextBounded(
      `https://www.youtube.com/feeds/videos.xml?playlist_id=${encodeURIComponent(playlistId)}`,
      MAX_FEED_XML_BYTES,
      PLAYLIST_FETCH_TIMEOUT_MS,
      { 'User-Agent': YOUTUBE_USER_AGENT },
      fetchImpl,
    );
    if (feedXml) {
      const parsed = parseYouTubeFeedXml(feedXml, maxItems);
      if (parsed.length > 0) return parsed;
    }
  }

  return [];
}

/**
 * Fetches a YouTube video's title via YouTube's official oEmbed endpoint so
 * queued items show human-readable names before they play. Never throws.
 */
export async function resolveYouTubeVideoTitle(
  videoId: string,
  options: { fetchImpl?: FetchLike } = {},
): Promise<string | null> {
  if (!YOUTUBE_VIDEO_ID.test(videoId)) return null;
  const fetchImpl = options.fetchImpl ?? safeFetch;
  const url = `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}&format=json`;
  const raw = await readTextBounded(url, MAX_OEMBED_BYTES, OEMBED_FETCH_TIMEOUT_MS, { Accept: 'application/json' }, fetchImpl);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { title?: unknown };
    return normalizeWatchPartyTitle(parsed.title) ?? null;
  } catch {
    return null;
  }
}

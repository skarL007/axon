import type { WebSocket } from 'ws';
import { and, eq } from 'drizzle-orm';
import type {
  ServerEvent,
  WatchPartyAction,
  WatchPartyQueueItem,
  WatchPartySession,
  WatchPartySource,
} from '@backspace/shared';
import type { ErrorCode } from '@backspace/shared/src/errors.js';
import {
  canonicalYouTubeWatchUrl,
  classifyWatchPartyInput,
  getWatchPartyQueue,
  isWatchPartyPosition,
  isWatchPartyRate,
  liveWatchPartyPosition,
  normalizeWatchPartyTitle,
  WATCH_PARTY_MAX_BATCH_URLS,
  WATCH_PARTY_MAX_QUEUE_ITEMS,
  youtubeVideoId,
  type ClassifiedWatchPartyInput,
  type WatchPartyUrlRefusal,
} from '@backspace/shared/src/watchParty.js';
import { getDb, schema } from '../db/index.js';
import { connectionManager } from './handler.js';
import { getChannelSpaceId, hasPermission, PermissionBits } from '../utils/permissions.js';
import { generateSnowflake } from '../utils/snowflake.js';
import {
  resolveYouTubePlaylist,
  resolveYouTubeVideoTitle,
  type ResolvedYouTubeTrack,
} from '../utils/youtubePlaylist.js';

/**
 * Watch party (cinema mode): the server-authoritative playback and playlist
 * state of one space voice channel. Every participant plays the active video in
 * their own player; this module holds and broadcasts `{ isPlaying, positionSec,
 * playbackRate, updatedAt, queue, currentIndex }` so every player stays in step
 * and advances together along the playlist.
 *
 * State is in memory, keyed by channel id, and lives exactly as long as the
 * voice room is occupied: `registerWatchPartyHooks` clears it when the room
 * closes. See docs/systems/voice.md "Cinema mode" and websocket.md "Watch Party".
 */

export interface WatchPartyQueueInputItem {
  source: WatchPartySource;
  startAtSec?: number;
  addedByName?: string;
}

export interface WatchPartyStartOptions {
  autoPlay?: boolean;
  startIndex?: number;
  addedByName?: string;
}

export interface WatchPartyNextOptions {
  expectedItemId?: string;
  autoAdvance?: boolean;
}

/** Max preceding items preserved when importing a large YouTube playlist around an anchor video. */
const MAX_IMPORTED_BEFORE_ANCHOR = 10;
const MAX_RAW_BATCH_ARRAY_LENGTH = 200;
const TITLE_ENRICH_CONCURRENCY = 3;

function normalizeAddedByName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  return trimmed.slice(0, 64);
}

function toQueueItem(
  id: string,
  addedBy: string,
  input: WatchPartyQueueInputItem,
  defaultAddedByName?: string,
): WatchPartyQueueItem {
  const startAtSec = typeof input.startAtSec === 'number' && Number.isFinite(input.startAtSec) && input.startAtSec > 0
    ? input.startAtSec
    : undefined;
  const addedByName = normalizeAddedByName(input.addedByName ?? defaultAddedByName);
  return {
    id,
    source: input.source,
    addedBy,
    ...(addedByName ? { addedByName } : {}),
    ...(startAtSec !== undefined ? { startAtSec } : {}),
  };
}

/**
 * The session store. Pure apart from the injected clock and id source, so the
 * sync and playlist rules can be tested without sockets or a database. Sessions
 * are replaced, never mutated, so a caller holding one keeps a consistent value.
 */
export class WatchPartyRegistry {
  private readonly sessions = new Map<string, WatchPartySession>();

  constructor(
    private readonly now: () => number = Date.now,
    private readonly newId: () => string = generateSnowflake,
  ) {}

  get(channelId: string): WatchPartySession | null {
    return this.sessions.get(channelId) ?? null;
  }

  get size(): number {
    return this.sessions.size;
  }

  /** Starts (or replaces) the channel's session with a single video. */
  start(
    channelId: string,
    startedBy: string,
    source: WatchPartySource,
    startAtSec = 0,
    options?: { autoPlay?: boolean; addedByName?: string },
  ): WatchPartySession {
    const pos = Math.max(0, startAtSec);
    const item = toQueueItem(this.newId(), startedBy, { source, startAtSec: pos }, options?.addedByName);
    const session: WatchPartySession = {
      sessionId: this.newId(),
      channelId,
      source,
      startedBy,
      isPlaying: options?.autoPlay === true,
      positionSec: pos,
      playbackRate: 1,
      updatedAt: this.now(),
      queue: [item],
      currentIndex: 0,
    };
    this.sessions.set(channelId, session);
    return session;
  }

  /** Starts (or replaces) the channel's session with an ordered playlist. */
  startPlaylist(
    channelId: string,
    startedBy: string,
    inputs: readonly WatchPartyQueueInputItem[],
    options?: WatchPartyStartOptions,
  ): WatchPartySession | null {
    if (inputs.length === 0) return null;
    const rawStart = options?.startIndex ?? 0;
    const clampedStart = Math.min(inputs.length - 1, Math.max(0, rawStart));

    // If the playlist exceeds the cap, center a window around startIndex while
    // prioritizing upcoming items after it.
    let sliceStart = 0;
    if (inputs.length > WATCH_PARTY_MAX_QUEUE_ITEMS) {
      const keepBefore = Math.min(clampedStart, MAX_IMPORTED_BEFORE_ANCHOR);
      sliceStart = clampedStart - keepBefore;
      if (sliceStart + WATCH_PARTY_MAX_QUEUE_ITEMS > inputs.length) {
        sliceStart = Math.max(0, inputs.length - WATCH_PARTY_MAX_QUEUE_ITEMS);
      }
    }
    const bounded = inputs.slice(sliceStart, sliceStart + WATCH_PARTY_MAX_QUEUE_ITEMS);
    const currentIndex = Math.min(bounded.length - 1, Math.max(0, clampedStart - sliceStart));
    const queue = bounded.map((input) => toQueueItem(this.newId(), startedBy, input, options?.addedByName));
    const active = queue[currentIndex]!;
    const session: WatchPartySession = {
      sessionId: this.newId(),
      channelId,
      source: active.source,
      startedBy,
      isPlaying: options?.autoPlay === true,
      positionSec: Math.max(0, active.startAtSec ?? 0),
      playbackRate: 1,
      updatedAt: this.now(),
      queue,
      currentIndex,
    };
    this.sessions.set(channelId, session);
    return session;
  }

  stop(channelId: string): boolean {
    return this.sessions.delete(channelId);
  }

  /** Clears a channel's session without anyone acting: the room closed. */
  clear(channelId: string): void {
    this.sessions.delete(channelId);
  }

  /** Resumes at `positionSec`, or where playback stands now when absent. */
  play(channelId: string, positionSec?: number): WatchPartySession | null {
    return this.rebase(channelId, (current, now) => ({
      isPlaying: true,
      positionSec: positionSec ?? liveWatchPartyPosition(current, now),
    }));
  }

  /** Pauses at `positionSec`, or where playback stands now when absent. */
  pause(channelId: string, positionSec?: number): WatchPartySession | null {
    return this.rebase(channelId, (current, now) => ({
      isPlaying: false,
      positionSec: positionSec ?? liveWatchPartyPosition(current, now),
    }));
  }

  /** Moves to `positionSec`, keeping play/pause as it is. */
  seek(channelId: string, positionSec: number): WatchPartySession | null {
    return this.rebase(channelId, () => ({ positionSec }));
  }

  /**
   * Changes the rate. The position is first advanced at the old rate up to now,
   * so the time already played is not re-counted at the new one.
   */
  setRate(channelId: string, playbackRate: number): WatchPartySession | null {
    return this.rebase(channelId, (current, now) => ({
      positionSec: liveWatchPartyPosition(current, now),
      playbackRate,
    }));
  }

  /** Appends one or more videos to the running session's queue without disturbing playback. */
  addToQueue(
    channelId: string,
    addedBy: string,
    inputs: readonly WatchPartyQueueInputItem[],
    addedByName?: string,
  ):
    | { ok: true; session: WatchPartySession; addedItems: WatchPartyQueueItem[] }
    | { ok: false; reason: 'no_session' | 'queue_full' | 'empty' } {
    const current = this.sessions.get(channelId);
    if (!current) return { ok: false, reason: 'no_session' };
    if (inputs.length === 0) return { ok: false, reason: 'empty' };
    const { items, currentIndex } = getWatchPartyQueue(current);
    const remaining = WATCH_PARTY_MAX_QUEUE_ITEMS - items.length;
    if (remaining <= 0) return { ok: false, reason: 'queue_full' };
    const addedItems = inputs
      .slice(0, remaining)
      .map((input) => toQueueItem(this.newId(), addedBy, input, addedByName));
    const next: WatchPartySession = {
      ...current,
      queue: [...items, ...addedItems],
      currentIndex,
    };
    this.sessions.set(channelId, next);
    return { ok: true, session: next, addedItems };
  }

  /**
   * Merges a resolved YouTube playlist around an existing anchor item (from a
   * `watch?v=...&list=...` link) without interrupting playback. Prioritizes
   * upcoming items after the anchor within `WATCH_PARTY_MAX_QUEUE_ITEMS`.
   */
  mergePlaylistAroundItem(
    channelId: string,
    sessionId: string,
    anchorItemId: string,
    addedBy: string,
    resolved: readonly WatchPartyQueueInputItem[],
    options?: { includePreceding?: boolean; addedByName?: string },
  ): WatchPartySession | null {
    const current = this.sessions.get(channelId);
    if (!current || current.sessionId !== sessionId || resolved.length === 0) return null;

    const { items, currentIndex } = getWatchPartyQueue(current);
    const anchorIdx = items.findIndex((item) => item.id === anchorItemId);
    if (anchorIdx === -1) return null;
    const anchor = items[anchorIdx]!;

    const existingUrls = new Set(items.map((item) => item.source.url));
    const resolvedAnchorIdx = resolved.findIndex((entry) => entry.source.url === anchor.source.url);

    let updatedAnchor = anchor;
    let changed = false;
    if (resolvedAnchorIdx !== -1 && !anchor.source.title && resolved[resolvedAnchorIdx]?.source.title) {
      updatedAnchor = {
        ...anchor,
        source: { ...anchor.source, title: resolved[resolvedAnchorIdx]!.source.title },
      };
      changed = true;
    }

    const beforeCandidates = options?.includePreceding && resolvedAnchorIdx > 0
      ? resolved.slice(0, resolvedAnchorIdx).filter((entry) => !existingUrls.has(entry.source.url))
      : [];
    const afterCandidates = (resolvedAnchorIdx !== -1 ? resolved.slice(resolvedAnchorIdx + 1) : resolved)
      .filter((entry) => !existingUrls.has(entry.source.url));

    const availableSlots = Math.max(0, WATCH_PARTY_MAX_QUEUE_ITEMS - items.length);
    const afterSlice = afterCandidates.slice(0, availableSlots);
    const slotsLeft = availableSlots - afterSlice.length;
    const beforeCap = Math.min(slotsLeft, MAX_IMPORTED_BEFORE_ANCHOR);
    const beforeSlice = beforeCap > 0 ? beforeCandidates.slice(-beforeCap) : [];

    if (!changed && beforeSlice.length === 0 && afterSlice.length === 0) return null;

    const activeId = items[currentIndex]!.id;
    const resolvedAddedByName = options?.addedByName ?? anchor.addedByName;
    const beforeItems = beforeSlice.map((entry) => toQueueItem(this.newId(), addedBy, entry, resolvedAddedByName));
    const afterItems = afterSlice.map((entry) => toQueueItem(this.newId(), addedBy, entry, resolvedAddedByName));

    const nextQueue = [
      ...items.slice(0, anchorIdx),
      ...beforeItems,
      updatedAnchor,
      ...afterItems,
      ...items.slice(anchorIdx + 1),
    ];
    const foundActive = nextQueue.findIndex((item) => item.id === activeId);
    const nextCurrentIndex = foundActive === -1 ? 0 : foundActive;
    const active = nextQueue[nextCurrentIndex]!;
    const next: WatchPartySession = {
      ...current,
      source: active.source,
      queue: nextQueue,
      currentIndex: nextCurrentIndex,
    };
    this.sessions.set(channelId, next);
    return next;
  }

  /** Fills in a missing title on one queue item (e.g. from async oEmbed) without clobbering user titles. */
  updateItemTitle(channelId: string, sessionId: string, itemId: string, title: string): WatchPartySession | null {
    const cleanTitle = normalizeWatchPartyTitle(title);
    if (!cleanTitle) return null;
    const current = this.sessions.get(channelId);
    if (!current || current.sessionId !== sessionId) return null;

    const { items, currentIndex } = getWatchPartyQueue(current);
    const idx = items.findIndex((item) => item.id === itemId);
    if (idx === -1 || items[idx]!.source.title) return null;

    const updatedItem: WatchPartyQueueItem = {
      ...items[idx]!,
      source: { ...items[idx]!.source, title: cleanTitle },
    };
    const nextQueue = items.map((item, i) => (i === idx ? updatedItem : item));
    const next: WatchPartySession = {
      ...current,
      source: idx === currentIndex ? updatedItem.source : current.source,
      queue: nextQueue,
      currentIndex,
    };
    this.sessions.set(channelId, next);
    return next;
  }

  /** Removes one item from the queue. Removing the sole item ends the session. */
  removeFromQueue(
    channelId: string,
    itemId: string,
  ):
    | { status: 'no_session' }
    | { status: 'not_found' }
    | { status: 'stopped' }
    | { status: 'updated'; session: WatchPartySession } {
    const current = this.sessions.get(channelId);
    if (!current) return { status: 'no_session' };
    const { items, currentIndex } = getWatchPartyQueue(current);
    const idx = items.findIndex((item) => item.id === itemId);
    if (idx === -1) return { status: 'not_found' };

    if (items.length === 1) {
      this.sessions.delete(channelId);
      return { status: 'stopped' };
    }

    const nextQueue = items.filter((_, i) => i !== idx);
    if (idx === currentIndex) {
      const nextIndex = Math.min(idx, nextQueue.length - 1);
      const nextActive = nextQueue[nextIndex]!;
      const next: WatchPartySession = {
        ...current,
        source: nextActive.source,
        positionSec: Math.max(0, nextActive.startAtSec ?? 0),
        updatedAt: this.now(),
        queue: nextQueue,
        currentIndex: nextIndex,
      };
      this.sessions.set(channelId, next);
      return { status: 'updated', session: next };
    }

    const nextIndex = idx < currentIndex ? currentIndex - 1 : currentIndex;
    const next: WatchPartySession = {
      ...current,
      queue: nextQueue,
      currentIndex: nextIndex,
    };
    this.sessions.set(channelId, next);
    return { status: 'updated', session: next };
  }

  /** Moves `itemId` to `toIndex`, updating `currentIndex` to keep pointing at the playing item. */
  reorderQueue(
    channelId: string,
    itemId: string,
    toIndex: number,
  ):
    | { status: 'no_session' }
    | { status: 'invalid' }
    | { status: 'unchanged'; session: WatchPartySession }
    | { status: 'updated'; session: WatchPartySession } {
    const current = this.sessions.get(channelId);
    if (!current) return { status: 'no_session' };
    if (!Number.isInteger(toIndex)) return { status: 'invalid' };
    const { items, currentIndex } = getWatchPartyQueue(current);
    const fromIndex = items.findIndex((item) => item.id === itemId);
    if (fromIndex === -1) return { status: 'invalid' };

    const clampedTo = Math.min(items.length - 1, Math.max(0, toIndex));
    if (fromIndex === clampedTo) return { status: 'unchanged', session: current };

    const activeId = items[currentIndex]!.id;
    const nextQueue = [...items];
    const [moved] = nextQueue.splice(fromIndex, 1);
    nextQueue.splice(clampedTo, 0, moved!);
    const nextCurrentIndex = nextQueue.findIndex((item) => item.id === activeId);

    const next: WatchPartySession = {
      ...current,
      queue: nextQueue,
      currentIndex: nextCurrentIndex === -1 ? 0 : nextCurrentIndex,
    };
    this.sessions.set(channelId, next);
    return { status: 'updated', session: next };
  }

  /** Drops every item except the currently playing one without interrupting playback. */
  clearQueue(channelId: string): WatchPartySession | null {
    const current = this.sessions.get(channelId);
    if (!current) return null;
    const { items, currentIndex } = getWatchPartyQueue(current);
    const active = items[currentIndex]!;
    const next: WatchPartySession = {
      ...current,
      source: active.source,
      queue: [active],
      currentIndex: 0,
    };
    this.sessions.set(channelId, next);
    return next;
  }

  /**
   * Advances to the next item in the playlist.
   *
   * When `expectedItemId` is set (client auto-advance on video end), a stale
   * request whose id no longer matches the active item is ignored so multiple
   * participants reaching the end simultaneously never double-skip.
   */
  next(
    channelId: string,
    options?: WatchPartyNextOptions,
  ):
    | { status: 'no_session' }
    | { status: 'stale' }
    | { status: 'end' }
    | { status: 'advanced'; session: WatchPartySession } {
    const current = this.sessions.get(channelId);
    if (!current) return { status: 'no_session' };
    const { items, currentIndex } = getWatchPartyQueue(current);
    const active = items[currentIndex]!;
    if (options?.expectedItemId && active.id !== options.expectedItemId) {
      return { status: 'stale' };
    }
    if (options?.autoAdvance && !current.isPlaying) {
      return { status: 'stale' };
    }
    if (currentIndex + 1 >= items.length) {
      return { status: 'end' };
    }
    const nextIndex = currentIndex + 1;
    const nextItem = items[nextIndex]!;
    const next: WatchPartySession = {
      ...current,
      source: nextItem.source,
      isPlaying: true,
      positionSec: Math.max(0, nextItem.startAtSec ?? 0),
      updatedAt: this.now(),
      queue: items,
      currentIndex: nextIndex,
    };
    this.sessions.set(channelId, next);
    return { status: 'advanced', session: next };
  }

  /** Moves to the previous item in the playlist and starts playing it. */
  prev(
    channelId: string,
  ):
    | { status: 'no_session' }
    | { status: 'start' }
    | { status: 'moved'; session: WatchPartySession } {
    const current = this.sessions.get(channelId);
    if (!current) return { status: 'no_session' };
    const { items, currentIndex } = getWatchPartyQueue(current);
    if (currentIndex <= 0) return { status: 'start' };
    const prevIndex = currentIndex - 1;
    const prevItem = items[prevIndex]!;
    const next: WatchPartySession = {
      ...current,
      source: prevItem.source,
      isPlaying: true,
      positionSec: Math.max(0, prevItem.startAtSec ?? 0),
      updatedAt: this.now(),
      queue: items,
      currentIndex: prevIndex,
    };
    this.sessions.set(channelId, next);
    return { status: 'moved', session: next };
  }

  /** Jumps directly to `itemId` in the playlist and starts playing it. */
  select(
    channelId: string,
    itemId: string,
  ):
    | { status: 'no_session' }
    | { status: 'not_found' }
    | { status: 'selected'; session: WatchPartySession } {
    const current = this.sessions.get(channelId);
    if (!current) return { status: 'no_session' };
    const { items } = getWatchPartyQueue(current);
    const idx = items.findIndex((item) => item.id === itemId);
    if (idx === -1) return { status: 'not_found' };
    const selected = items[idx]!;
    const next: WatchPartySession = {
      ...current,
      source: selected.source,
      isPlaying: true,
      positionSec: Math.max(0, selected.startAtSec ?? 0),
      updatedAt: this.now(),
      queue: items,
      currentIndex: idx,
    };
    this.sessions.set(channelId, next);
    return { status: 'selected', session: next };
  }

  private rebase(
    channelId: string,
    change: (current: WatchPartySession, now: number) => Partial<Pick<WatchPartySession, 'isPlaying' | 'positionSec' | 'playbackRate'>>,
  ): WatchPartySession | null {
    const current = this.sessions.get(channelId);
    if (!current) return null;
    const now = this.now();
    const next: WatchPartySession = { ...current, ...change(current, now), updatedAt: now };
    this.sessions.set(channelId, next);
    return next;
  }
}

export const watchParties = new WatchPartyRegistry();

export interface WatchPartyResolvers {
  resolvePlaylist: (playlistId: string, seedVideoId?: string) => Promise<ResolvedYouTubeTrack[]>;
  resolveTitle: (videoId: string) => Promise<string | null>;
}

const defaultResolvers: WatchPartyResolvers = {
  resolvePlaylist: (playlistId, seedVideoId) => {
    if (process.env.NODE_ENV === 'test') return Promise.resolve([]);
    return resolveYouTubePlaylist(playlistId, { seedVideoId });
  },
  resolveTitle: (videoId) => {
    if (process.env.NODE_ENV === 'test') return Promise.resolve(null);
    return resolveYouTubeVideoTitle(videoId);
  },
};

let resolvers: WatchPartyResolvers = defaultResolvers;

/** Overrides the YouTube playlist/title fetchers (used in unit tests). */
export function setWatchPartyResolvers(next: Partial<WatchPartyResolvers>): void {
  resolvers = { ...defaultResolvers, ...next };
  playlistUserBuckets.clear();
  inFlightPlaylistResolves.clear();
}

export function resetWatchPartyResolvers(): void {
  resolvers = defaultResolvers;
  playlistUserBuckets.clear();
  inFlightPlaylistResolves.clear();
}

/**
 * Per-user token bucket for external YouTube playlist lookups. Allows short
 * bursts (3) then refills 1 lookup every 5s so a WS client cannot trigger
 * unbounded outbound HTTP fetches against YouTube.
 */
const PLAYLIST_RESOLVE_BURST = 3;
const PLAYLIST_RESOLVE_REFILL_MS = 5_000;
const MAX_PLAYLIST_USER_BUCKETS = 1_000;

interface PlaylistBucket {
  tokens: number;
  lastRefill: number;
}

const playlistUserBuckets = new Map<string, PlaylistBucket>();
const inFlightPlaylistResolves = new Map<string, Promise<ResolvedYouTubeTrack[]>>();

function consumePlaylistBudget(userId: string, now = Date.now()): boolean {
  let bucket = playlistUserBuckets.get(userId);
  if (!bucket) {
    if (playlistUserBuckets.size >= MAX_PLAYLIST_USER_BUCKETS) {
      const oldestKey = playlistUserBuckets.keys().next().value;
      if (oldestKey !== undefined) playlistUserBuckets.delete(oldestKey);
    }
    bucket = { tokens: PLAYLIST_RESOLVE_BURST, lastRefill: now };
    playlistUserBuckets.set(userId, bucket);
  } else {
    const elapsed = Math.max(0, now - bucket.lastRefill);
    bucket.tokens = Math.min(PLAYLIST_RESOLVE_BURST, bucket.tokens + elapsed / PLAYLIST_RESOLVE_REFILL_MS);
    bucket.lastRefill = now;
    // Refresh LRU order
    playlistUserBuckets.delete(userId);
    playlistUserBuckets.set(userId, bucket);
  }

  if (bucket.tokens >= 1) {
    bucket.tokens -= 1;
    return true;
  }
  return false;
}

function resolvePlaylistDeduplicated(
  playlistId: string,
  seedVideoId?: string,
): Promise<ResolvedYouTubeTrack[]> {
  const key = `${playlistId}:${seedVideoId ?? ''}`;
  const existing = inFlightPlaylistResolves.get(key);
  if (existing) return existing;

  const promise = resolvers.resolvePlaylist(playlistId, seedVideoId).finally(() => {
    inFlightPlaylistResolves.delete(key);
  });
  inFlightPlaylistResolves.set(key, promise);
  return promise;
}

/** Tracks per-channel start/stop mutations so stale async playlist starts never overwrite a newer session. */
const channelStartEpoch = new Map<string, number>();
const inFlightPlaylistStarts = new Map<string, number>();

function beginAsyncPlaylistStart(channelId: string): number {
  const next = (channelStartEpoch.get(channelId) ?? 0) + 1;
  channelStartEpoch.set(channelId, next);
  inFlightPlaylistStarts.set(channelId, (inFlightPlaylistStarts.get(channelId) ?? 0) + 1);
  return next;
}

function finishAsyncPlaylistStart(channelId: string): void {
  const remaining = (inFlightPlaylistStarts.get(channelId) ?? 1) - 1;
  if (remaining <= 0) {
    inFlightPlaylistStarts.delete(channelId);
    channelStartEpoch.delete(channelId);
  } else {
    inFlightPlaylistStarts.set(channelId, remaining);
  }
}

/**
 * Invalidates any in-flight async playlist start for `channelId`. When no
 * async start is pending for that channel, removes any stale entry instead of
 * allocating a permanent key (prevents unbounded growth over closed rooms).
 */
function invalidatePendingStart(channelId: string): void {
  if (inFlightPlaylistStarts.has(channelId)) {
    const next = (channelStartEpoch.get(channelId) ?? 0) + 1;
    channelStartEpoch.set(channelId, next);
  } else {
    channelStartEpoch.delete(channelId);
  }
}

/** Exposed for unit tests asserting zero epoch-map leak across closed rooms. */
export function getChannelStartEpochSize(): number {
  return channelStartEpoch.size;
}

function trackToQueueInput(track: ResolvedYouTubeTrack): WatchPartyQueueInputItem {
  return {
    source: {
      kind: 'youtube',
      url: canonicalYouTubeWatchUrl(track.videoId),
      ...(track.title ? { title: track.title } : {}),
    },
  };
}

/** The wire code the client explains for each way `classifyWatchPartyInput` refuses a link. */
const WATCH_PARTY_REFUSAL_CODES: Record<WatchPartyUrlRefusal, ErrorCode> = {
  invalid_url: 'watch_party_invalid_url',
  unsupported_youtube_url: 'watch_party_unsupported_youtube_url',
  protected_service: 'watch_party_protected_service',
};

const WATCH_PARTY_EVENT_TYPES: ReadonlySet<string> = new Set([
  'watch_party_start',
  'watch_party_stop',
  'watch_party_play',
  'watch_party_pause',
  'watch_party_seek',
  'watch_party_rate',
  'watch_party_queue_add',
  'watch_party_queue_remove',
  'watch_party_queue_reorder',
  'watch_party_queue_clear',
  'watch_party_next',
  'watch_party_prev',
  'watch_party_select',
  'watch_party_sync',
]);

export function isWatchPartyEventType(type: string): boolean {
  return WATCH_PARTY_EVENT_TYPES.has(type);
}

function stateEvent(
  channelId: string,
  session: WatchPartySession | null,
  action: WatchPartyAction,
  actorId?: string,
): ServerEvent {
  return {
    type: 'watch_party_state',
    channelId,
    session,
    action,
    serverNow: Date.now(),
    ...(actorId ? { actorId } : {}),
  };
}

function refuse(ws: WebSocket, channelId: string, code: ErrorCode): void {
  connectionManager.sendToWs(ws, { type: 'watch_party_error', channelId, code });
}

/**
 * Who may see and steer a channel's watch party: a user who is in that space
 * voice room right now and still holds CONNECT there, the same permission
 * `voice_join` checks. `userId` is this instance's row id for the socket's
 * user (a federated user's local replicated id), so the comparison is always
 * within one instance's id space.
 */
export function authorizeWatchParty(userId: string, channelId: string): ErrorCode | null {
  const spaceId = getChannelSpaceId(channelId);
  if (!spaceId) return 'channel_not_found';
  const current = connectionManager.getUserRoom(userId);
  if (!current || current.roomId !== channelId || current.room.roomType !== 'space') {
    return 'watch_party_not_in_channel';
  }
  if (!hasPermission(userId, spaceId, PermissionBits.CONNECT, channelId)) {
    return 'voice_connect_forbidden';
  }
  return null;
}

/** Sends one socket the channel's current state. Used on voice_join and sync. */
export function sendWatchPartySnapshot(ws: WebSocket, channelId: string): void {
  connectionManager.sendToWs(ws, stateEvent(channelId, watchParties.get(channelId), 'snapshot'));
}

function broadcast(channelId: string, session: WatchPartySession | null, action: WatchPartyAction, actorId?: string): void {
  connectionManager.sendToRoomParticipants(channelId, stateEvent(channelId, session, action, actorId));
}

function optionalPosition(value: unknown): { ok: true; value: number | undefined } | { ok: false } {
  if (value === undefined || value === null) return { ok: true, value: undefined };
  return isWatchPartyPosition(value) ? { ok: true, value } : { ok: false };
}

function extractVideoIdFromSource(source: WatchPartySource): string | null {
  if (source.kind !== 'youtube') return null;
  try {
    return youtubeVideoId(new URL(source.url));
  } catch {
    return null;
  }
}

/** Resolves a best-effort display name for the participant who added queue item(s). */
function resolveAdderDisplayName(
  userId: string,
  channelId: string,
  fallbackUsername?: string,
): string | undefined {
  try {
    const db = getDb();
    const spaceId = getChannelSpaceId(channelId);
    if (spaceId) {
      const member = db.select({ nickname: schema.spaceMembers.nickname })
        .from(schema.spaceMembers)
        .where(and(eq(schema.spaceMembers.spaceId, spaceId), eq(schema.spaceMembers.userId, userId)))
        .get();
      const nick = normalizeAddedByName(member?.nickname);
      if (nick) return nick;
    }
    const user = db.select({ displayName: schema.users.displayName, username: schema.users.username })
      .from(schema.users)
      .where(eq(schema.users.id, userId))
      .get();
    const display = normalizeAddedByName(user?.displayName) ?? normalizeAddedByName(user?.username);
    if (display) return display;
  } catch {
    // Fall back to socket username if DB lookup fails.
  }
  return normalizeAddedByName(fallbackUsername);
}

/** Extracts single `url` or batch `urls` from a start/queue_add client event. */
function extractWatchPartyUrls(
  event: Record<string, unknown>,
): { ok: true; urls: string[] } | { ok: false; code: ErrorCode } {
  if (event.urls !== undefined) {
    if (!Array.isArray(event.urls) || event.urls.length === 0) {
      return { ok: false, code: 'watch_party_invalid_url' };
    }
    if (event.urls.length > MAX_RAW_BATCH_ARRAY_LENGTH) {
      return { ok: false, code: 'watch_party_invalid_request' };
    }
    const urls: string[] = [];
    for (const entry of event.urls.slice(0, WATCH_PARTY_MAX_BATCH_URLS)) {
      if (typeof entry !== 'string' || entry.trim().length === 0) {
        return { ok: false, code: 'watch_party_invalid_url' };
      }
      urls.push(entry);
    }
    return { ok: true, urls };
  }
  if (typeof event.url !== 'string' || event.url.trim().length === 0) {
    return { ok: false, code: 'watch_party_invalid_url' };
  }
  return { ok: true, urls: [event.url] };
}

/** Asynchronously enriches a single YouTube item's title when none was provided. */
function enrichYouTubeTitleAsync(channelId: string, sessionId: string, item: WatchPartyQueueItem): void {
  if (item.source.title) return;
  const videoId = extractVideoIdFromSource(item.source);
  if (!videoId) return;
  void resolvers.resolveTitle(videoId)
    .then((resolvedTitle) => {
      if (!resolvedTitle) return;
      const updated = watchParties.updateItemTitle(channelId, sessionId, item.id, resolvedTitle);
      if (updated) broadcast(channelId, updated, 'snapshot');
    })
    .catch(() => {});
}

/** Asynchronously enriches missing YouTube titles across a batch of items with bounded concurrency. */
function enrichYouTubeTitlesAsync(
  channelId: string,
  sessionId: string,
  items: readonly WatchPartyQueueItem[],
): void {
  const candidates = items
    .map((item) => ({ item, videoId: item.source.title ? null : extractVideoIdFromSource(item.source) }))
    .filter((entry): entry is { item: WatchPartyQueueItem; videoId: string } => entry.videoId !== null);
  if (candidates.length === 0) return;
  if (candidates.length === 1) {
    enrichYouTubeTitleAsync(channelId, sessionId, candidates[0]!.item);
    return;
  }

  let cursor = 0;
  let updatedAny = false;
  const worker = async (): Promise<void> => {
    while (cursor < candidates.length) {
      const currentSession = watchParties.get(channelId);
      if (!currentSession || currentSession.sessionId !== sessionId) return;
      const entry = candidates[cursor++]!;
      try {
        const resolvedTitle = await resolvers.resolveTitle(entry.videoId);
        if (!resolvedTitle) continue;
        const updated = watchParties.updateItemTitle(channelId, sessionId, entry.item.id, resolvedTitle);
        if (updated) updatedAny = true;
      } catch {
        // Best-effort title lookup; never fail playback.
      }
    }
  };

  const workers = Array.from(
    { length: Math.min(TITLE_ENRICH_CONCURRENCY, candidates.length) },
    () => worker(),
  );
  void Promise.all(workers).then(() => {
    if (!updatedAny) return;
    const stillCurrent = watchParties.get(channelId);
    if (stillCurrent && stillCurrent.sessionId === sessionId) {
      broadcast(channelId, stillCurrent, 'snapshot');
    }
  });
}

/** Consumes one rate-limit token per distinct playlist lookup, stopping when the bucket empties. */
function takePlaylistBudget(userId: string, playlistIds: readonly string[]): string[] {
  const allowed: string[] = [];
  const seen = new Set<string>();
  for (const playlistId of playlistIds) {
    if (seen.has(playlistId)) continue;
    seen.add(playlistId);
    if (!consumePlaylistBudget(userId)) break;
    allowed.push(playlistId);
  }
  return allowed;
}

/** Resolves one or more budgeted YouTube playlist ids in order, deduplicating video URLs. */
async function resolveMultiplePlaylists(playlistIds: readonly string[]): Promise<WatchPartyQueueInputItem[]> {
  const seenUrls = new Set<string>();
  const collected: WatchPartyQueueInputItem[] = [];
  for (const playlistId of playlistIds) {
    if (collected.length >= WATCH_PARTY_MAX_QUEUE_ITEMS) break;
    try {
      const tracks = await resolvePlaylistDeduplicated(playlistId);
      for (const track of tracks) {
        if (collected.length >= WATCH_PARTY_MAX_QUEUE_ITEMS) break;
        const input = trackToQueueInput(track);
        if (seenUrls.has(input.source.url)) continue;
        seenUrls.add(input.source.url);
        collected.push(input);
      }
    } catch {
      // Skip individual unavailable playlists when resolving a multi-playlist batch.
    }
  }
  return collected;
}

/** Appends pure YouTube playlists included alongside media URLs in a batch without blocking playback. */
function appendPurePlaylistsAsync(
  channelId: string,
  sessionId: string,
  addedBy: string,
  addedByName: string | undefined,
  playlistIds: readonly string[],
): void {
  const allowedPlaylists = takePlaylistBudget(addedBy, playlistIds);
  if (allowedPlaylists.length === 0) return;
  void resolveMultiplePlaylists(allowedPlaylists)
    .then((tracks) => {
      if (tracks.length === 0) return;
      const current = watchParties.get(channelId);
      if (!current || current.sessionId !== sessionId) return;
      const existingUrls = new Set(getWatchPartyQueue(current).items.map((item) => item.source.url));
      const freshTracks = tracks.filter((track) => !existingUrls.has(track.source.url));
      if (freshTracks.length === 0) return;
      const added = watchParties.addToQueue(channelId, addedBy, freshTracks, addedByName);
      if (added.ok) broadcast(channelId, added.session, 'snapshot');
    })
    .catch(() => {});
}

/** Asynchronously imports a YouTube playlist around an anchor video (`watch?v=ID&list=...`). */
function enrichYouTubePlaylistAsync(
  channelId: string,
  sessionId: string,
  anchorItem: WatchPartyQueueItem,
  addedBy: string,
  playlistId: string,
  includePreceding: boolean,
  addedByName?: string,
): void {
  if (!consumePlaylistBudget(addedBy)) {
    enrichYouTubeTitleAsync(channelId, sessionId, anchorItem);
    return;
  }
  const seedVideoId = extractVideoIdFromSource(anchorItem.source) ?? undefined;
  void resolvePlaylistDeduplicated(playlistId, seedVideoId)
    .then((tracks) => {
      if (tracks.length === 0) {
        enrichYouTubeTitleAsync(channelId, sessionId, anchorItem);
        return;
      }
      const updated = watchParties.mergePlaylistAroundItem(
        channelId,
        sessionId,
        anchorItem.id,
        addedBy,
        tracks.map(trackToQueueInput),
        { includePreceding, addedByName },
      );
      if (updated) {
        broadcast(channelId, updated, 'snapshot');
      } else {
        enrichYouTubeTitleAsync(channelId, sessionId, anchorItem);
      }
    })
    .catch(() => {
      enrichYouTubeTitleAsync(channelId, sessionId, anchorItem);
    });
}

/** Entry point for every `watch_party_*` client event. */
export function handleWatchPartyEvent(
  event: Record<string, unknown>,
  userId: string,
  ws: WebSocket,
  username?: string,
): void {
  const type = event.type as string;
  const channelId = event.channelId;
  if (typeof channelId !== 'string' || channelId.length === 0) {
    connectionManager.sendToWs(ws, { type: 'error', message: 'channelId is required', code: 'watch_party_invalid_request' });
    return;
  }

  const refusal = authorizeWatchParty(userId, channelId);
  if (refusal) {
    // A sync is a background refresh, not a user action, and a non-participant
    // learns nothing about the channel from it — not even a refusal.
    if (type !== 'watch_party_sync') refuse(ws, channelId, refusal);
    return;
  }

  switch (type) {
    case 'watch_party_sync':
      sendWatchPartySnapshot(ws, channelId);
      return;

    case 'watch_party_start': {
      const extracted = extractWatchPartyUrls(event);
      if (!extracted.ok) {
        refuse(ws, channelId, extracted.code);
        return;
      }
      const autoPlay = event.autoPlay === true;
      const importPlaylist = event.importPlaylist !== false;
      const addedByName = resolveAdderDisplayName(userId, channelId, username);

      if (extracted.urls.length === 1) {
        const title = typeof event.title === 'string' ? event.title : undefined;
        const classified = classifyWatchPartyInput(extracted.urls[0]!, title);
        if (!classified.ok) {
          refuse(ws, channelId, WATCH_PARTY_REFUSAL_CODES[classified.reason]);
          return;
        }

        if (classified.kind === 'youtube_playlist') {
          if (!consumePlaylistBudget(userId)) {
            refuse(ws, channelId, 'rate_limited');
            return;
          }
          const epoch = beginAsyncPlaylistStart(channelId);
          void resolvePlaylistDeduplicated(classified.value.playlistId)
            .then((tracks) => {
              if (channelStartEpoch.get(channelId) !== epoch) return;
              const authNow = authorizeWatchParty(userId, channelId);
              if (authNow) {
                refuse(ws, channelId, authNow);
                return;
              }
              if (tracks.length === 0) {
                refuse(ws, channelId, 'watch_party_playlist_unavailable');
                return;
              }
              const session = watchParties.startPlaylist(
                channelId,
                userId,
                tracks.map(trackToQueueInput),
                { autoPlay, addedByName },
              );
              if (!session) {
                refuse(ws, channelId, 'watch_party_playlist_unavailable');
                return;
              }
              broadcast(channelId, session, 'start', userId);
            })
            .catch(() => {
              if (channelStartEpoch.get(channelId) !== epoch) return;
              refuse(ws, channelId, 'watch_party_playlist_unavailable');
            })
            .finally(() => {
              finishAsyncPlaylistStart(channelId);
            });
          return;
        }

        invalidatePendingStart(channelId);
        const session = watchParties.start(
          channelId,
          userId,
          classified.value.source,
          classified.value.startAtSec,
          { autoPlay, addedByName },
        );
        broadcast(channelId, session, 'start', userId);

        const anchor = session.queue?.[0];
        if (anchor) {
          if (classified.value.youtubePlaylistId && importPlaylist) {
            enrichYouTubePlaylistAsync(channelId, session.sessionId, anchor, userId, classified.value.youtubePlaylistId, true, addedByName);
          } else {
            enrichYouTubeTitleAsync(channelId, session.sessionId, anchor);
          }
        }
        return;
      }

      // Multi-link batch start: validate every URL, then start atomically on index 0.
      const classifiedBatch: ClassifiedWatchPartyInput[] = extracted.urls.map((rawUrl) => classifyWatchPartyInput(rawUrl));
      for (const entry of classifiedBatch) {
        if (!entry.ok) {
          refuse(ws, channelId, WATCH_PARTY_REFUSAL_CODES[entry.reason]);
          return;
        }
      }
      const mediaInputs: WatchPartyQueueInputItem[] = [];
      const playlistIds: string[] = [];
      for (const entry of classifiedBatch) {
        if (!entry.ok) continue;
        if (entry.kind === 'media') {
          mediaInputs.push({ source: entry.value.source, startAtSec: entry.value.startAtSec });
        } else {
          playlistIds.push(entry.value.playlistId);
        }
      }

      if (mediaInputs.length === 0) {
        const allowedPlaylists = takePlaylistBudget(userId, playlistIds);
        if (allowedPlaylists.length === 0) {
          refuse(ws, channelId, 'rate_limited');
          return;
        }
        const epoch = beginAsyncPlaylistStart(channelId);
        void resolveMultiplePlaylists(allowedPlaylists)
          .then((tracks) => {
            if (channelStartEpoch.get(channelId) !== epoch) return;
            const authNow = authorizeWatchParty(userId, channelId);
            if (authNow) {
              refuse(ws, channelId, authNow);
              return;
            }
            if (tracks.length === 0) {
              refuse(ws, channelId, 'watch_party_playlist_unavailable');
              return;
            }
            const session = watchParties.startPlaylist(channelId, userId, tracks, { autoPlay, addedByName });
            if (!session) {
              refuse(ws, channelId, 'watch_party_playlist_unavailable');
              return;
            }
            broadcast(channelId, session, 'start', userId);
          })
          .catch(() => {
            if (channelStartEpoch.get(channelId) !== epoch) return;
            refuse(ws, channelId, 'watch_party_playlist_unavailable');
          })
          .finally(() => {
            finishAsyncPlaylistStart(channelId);
          });
        return;
      }

      invalidatePendingStart(channelId);
      const session = watchParties.startPlaylist(channelId, userId, mediaInputs, { autoPlay, addedByName });
      if (!session) {
        refuse(ws, channelId, 'watch_party_invalid_url');
        return;
      }
      broadcast(channelId, session, 'start', userId);
      enrichYouTubeTitlesAsync(channelId, session.sessionId, session.queue ?? []);
      if (playlistIds.length > 0 && importPlaylist) {
        appendPurePlaylistsAsync(channelId, session.sessionId, userId, addedByName, playlistIds);
      }
      return;
    }

    case 'watch_party_stop': {
      invalidatePendingStart(channelId);
      if (!watchParties.stop(channelId)) {
        refuse(ws, channelId, 'watch_party_no_session');
        return;
      }
      broadcast(channelId, null, 'stop', userId);
      return;
    }

    case 'watch_party_play':
    case 'watch_party_pause': {
      const position = optionalPosition(event.positionSec);
      if (!position.ok) {
        refuse(ws, channelId, 'watch_party_invalid_request');
        return;
      }
      const session = type === 'watch_party_play'
        ? watchParties.play(channelId, position.value)
        : watchParties.pause(channelId, position.value);
      if (!session) {
        refuse(ws, channelId, 'watch_party_no_session');
        return;
      }
      broadcast(channelId, session, type === 'watch_party_play' ? 'play' : 'pause', userId);
      return;
    }

    case 'watch_party_seek': {
      if (!isWatchPartyPosition(event.positionSec)) {
        refuse(ws, channelId, 'watch_party_invalid_request');
        return;
      }
      const session = watchParties.seek(channelId, event.positionSec);
      if (!session) {
        refuse(ws, channelId, 'watch_party_no_session');
        return;
      }
      broadcast(channelId, session, 'seek', userId);
      return;
    }

    case 'watch_party_rate': {
      if (!isWatchPartyRate(event.playbackRate)) {
        refuse(ws, channelId, 'watch_party_invalid_request');
        return;
      }
      const session = watchParties.setRate(channelId, event.playbackRate);
      if (!session) {
        refuse(ws, channelId, 'watch_party_no_session');
        return;
      }
      broadcast(channelId, session, 'rate', userId);
      return;
    }

    case 'watch_party_queue_add': {
      const running = watchParties.get(channelId);
      if (!running) {
        refuse(ws, channelId, 'watch_party_no_session');
        return;
      }
      const extracted = extractWatchPartyUrls(event);
      if (!extracted.ok) {
        refuse(ws, channelId, extracted.code);
        return;
      }
      const importPlaylist = event.importPlaylist !== false;
      const addedByName = resolveAdderDisplayName(userId, channelId, username);

      if (extracted.urls.length === 1) {
        const title = typeof event.title === 'string' ? event.title : undefined;
        const classified = classifyWatchPartyInput(extracted.urls[0]!, title);
        if (!classified.ok) {
          refuse(ws, channelId, WATCH_PARTY_REFUSAL_CODES[classified.reason]);
          return;
        }

        if (classified.kind === 'youtube_playlist') {
          if (!consumePlaylistBudget(userId)) {
            refuse(ws, channelId, 'rate_limited');
            return;
          }
          const targetSessionId = running.sessionId;
          void resolvePlaylistDeduplicated(classified.value.playlistId)
            .then((tracks) => {
              const authNow = authorizeWatchParty(userId, channelId);
              if (authNow) {
                refuse(ws, channelId, authNow);
                return;
              }
              const current = watchParties.get(channelId);
              if (!current || current.sessionId !== targetSessionId) return;
              if (tracks.length === 0) {
                refuse(ws, channelId, 'watch_party_playlist_unavailable');
                return;
              }
              const added = watchParties.addToQueue(channelId, userId, tracks.map(trackToQueueInput), addedByName);
              if (!added.ok) {
                refuse(ws, channelId, added.reason === 'queue_full' ? 'watch_party_queue_full' : 'watch_party_no_session');
                return;
              }
              broadcast(channelId, added.session, 'queue_add', userId);
            })
            .catch(() => {
              refuse(ws, channelId, 'watch_party_playlist_unavailable');
            });
          return;
        }

        const added = watchParties.addToQueue(channelId, userId, [{
          source: classified.value.source,
          startAtSec: classified.value.startAtSec,
        }], addedByName);
        if (!added.ok) {
          refuse(ws, channelId, added.reason === 'queue_full' ? 'watch_party_queue_full' : 'watch_party_no_session');
          return;
        }
        broadcast(channelId, added.session, 'queue_add', userId);

        const addedItem = added.addedItems[0];
        if (addedItem) {
          if (classified.value.youtubePlaylistId && importPlaylist) {
            enrichYouTubePlaylistAsync(channelId, added.session.sessionId, addedItem, userId, classified.value.youtubePlaylistId, false, addedByName);
          } else {
            enrichYouTubeTitleAsync(channelId, added.session.sessionId, addedItem);
          }
        }
        return;
      }

      // Multi-link batch enqueue: validate every URL, then append atomically.
      const classifiedBatch: ClassifiedWatchPartyInput[] = extracted.urls.map((rawUrl) => classifyWatchPartyInput(rawUrl));
      for (const entry of classifiedBatch) {
        if (!entry.ok) {
          refuse(ws, channelId, WATCH_PARTY_REFUSAL_CODES[entry.reason]);
          return;
        }
      }
      const mediaInputs: WatchPartyQueueInputItem[] = [];
      const playlistIds: string[] = [];
      for (const entry of classifiedBatch) {
        if (!entry.ok) continue;
        if (entry.kind === 'media') {
          mediaInputs.push({ source: entry.value.source, startAtSec: entry.value.startAtSec });
        } else {
          playlistIds.push(entry.value.playlistId);
        }
      }

      if (mediaInputs.length === 0) {
        const allowedPlaylists = takePlaylistBudget(userId, playlistIds);
        if (allowedPlaylists.length === 0) {
          refuse(ws, channelId, 'rate_limited');
          return;
        }
        const targetSessionId = running.sessionId;
        void resolveMultiplePlaylists(allowedPlaylists)
          .then((tracks) => {
            const authNow = authorizeWatchParty(userId, channelId);
            if (authNow) {
              refuse(ws, channelId, authNow);
              return;
            }
            const current = watchParties.get(channelId);
            if (!current || current.sessionId !== targetSessionId) return;
            if (tracks.length === 0) {
              refuse(ws, channelId, 'watch_party_playlist_unavailable');
              return;
            }
            const added = watchParties.addToQueue(channelId, userId, tracks, addedByName);
            if (!added.ok) {
              refuse(ws, channelId, added.reason === 'queue_full' ? 'watch_party_queue_full' : 'watch_party_no_session');
              return;
            }
            broadcast(channelId, added.session, 'queue_add', userId);
          })
          .catch(() => {
            refuse(ws, channelId, 'watch_party_playlist_unavailable');
          });
        return;
      }

      const added = watchParties.addToQueue(channelId, userId, mediaInputs, addedByName);
      if (!added.ok) {
        refuse(ws, channelId, added.reason === 'queue_full' ? 'watch_party_queue_full' : 'watch_party_no_session');
        return;
      }
      broadcast(channelId, added.session, 'queue_add', userId);
      enrichYouTubeTitlesAsync(channelId, added.session.sessionId, added.addedItems);
      if (playlistIds.length > 0 && importPlaylist) {
        appendPurePlaylistsAsync(channelId, added.session.sessionId, userId, addedByName, playlistIds);
      }
      return;
    }

    case 'watch_party_queue_remove': {
      if (typeof event.itemId !== 'string' || event.itemId.length === 0) {
        refuse(ws, channelId, 'watch_party_invalid_request');
        return;
      }
      const result = watchParties.removeFromQueue(channelId, event.itemId);
      if (result.status === 'no_session') {
        refuse(ws, channelId, 'watch_party_no_session');
        return;
      }
      if (result.status === 'not_found') {
        refuse(ws, channelId, 'watch_party_invalid_request');
        return;
      }
      if (result.status === 'stopped') {
        invalidatePendingStart(channelId);
        broadcast(channelId, null, 'stop', userId);
        return;
      }
      broadcast(channelId, result.session, 'queue_remove', userId);
      return;
    }

    case 'watch_party_queue_reorder': {
      if (typeof event.itemId !== 'string' || event.itemId.length === 0 || typeof event.toIndex !== 'number' || !Number.isInteger(event.toIndex)) {
        refuse(ws, channelId, 'watch_party_invalid_request');
        return;
      }
      const result = watchParties.reorderQueue(channelId, event.itemId, event.toIndex);
      if (result.status === 'no_session') {
        refuse(ws, channelId, 'watch_party_no_session');
        return;
      }
      if (result.status === 'invalid') {
        refuse(ws, channelId, 'watch_party_invalid_request');
        return;
      }
      if (result.status === 'updated') {
        broadcast(channelId, result.session, 'queue_reorder', userId);
      }
      return;
    }

    case 'watch_party_queue_clear': {
      const session = watchParties.clearQueue(channelId);
      if (!session) {
        refuse(ws, channelId, 'watch_party_no_session');
        return;
      }
      broadcast(channelId, session, 'queue_clear', userId);
      return;
    }

    case 'watch_party_next': {
      const expectedItemId = typeof event.expectedItemId === 'string' && event.expectedItemId.length > 0
        ? event.expectedItemId
        : undefined;
      const autoAdvance = event.autoAdvance === true;
      const result = watchParties.next(channelId, { expectedItemId, autoAdvance });
      if (result.status === 'no_session') {
        if (!autoAdvance) refuse(ws, channelId, 'watch_party_no_session');
        return;
      }
      if (result.status === 'advanced') {
        // Automatic transitions omit actorId so nobody is blamed for natural playlist progression.
        broadcast(channelId, result.session, 'next', autoAdvance ? undefined : userId);
      }
      return;
    }

    case 'watch_party_prev': {
      const result = watchParties.prev(channelId);
      if (result.status === 'no_session') {
        refuse(ws, channelId, 'watch_party_no_session');
        return;
      }
      if (result.status === 'moved') {
        broadcast(channelId, result.session, 'prev', userId);
      }
      return;
    }

    case 'watch_party_select': {
      if (typeof event.itemId !== 'string' || event.itemId.length === 0) {
        refuse(ws, channelId, 'watch_party_invalid_request');
        return;
      }
      const result = watchParties.select(channelId, event.itemId);
      if (result.status === 'no_session') {
        refuse(ws, channelId, 'watch_party_no_session');
        return;
      }
      if (result.status === 'not_found') {
        refuse(ws, channelId, 'watch_party_invalid_request');
        return;
      }
      broadcast(channelId, result.session, 'select', userId);
      return;
    }

    default:
      connectionManager.sendToWs(ws, { type: 'error', message: `Unknown event type: ${type}` });
  }
}

/**
 * Ties session lifetime to room occupancy: when a space voice room closes
 * (its last participant left, it was destroyed, or the channel was deleted),
 * its watch party goes with it. Called once at server startup; returns the
 * unsubscribe so tests can register and release it.
 */
export function registerWatchPartyHooks(): () => void {
  return connectionManager.onSpaceRoomClosed((roomId) => {
    invalidatePendingStart(roomId);
    watchParties.clear(roomId);
  });
}

import { create } from 'zustand';
import type { SpaceEmoji } from '@backspace/shared';
import { getApiForOrigin } from '../utils/crossStoreResolvers';

/**
 * Client copy of the custom emoji this user may use: every emoji of every
 * space they belong to, on every instance they are connected to.
 *
 * An emoji lives on its space's own instance, so the list is kept per origin
 * (`''` for home). Each origin's list is fetched whole from
 * `GET /api/users/@me/emojis` when that origin's socket is ready (edits made
 * while it was down never arrived), and kept current by the
 * `space_emoji_created` / `_updated` / `_deleted` events the origin pushes to
 * its spaces. When the user joins a space its list is fetched; when they
 * leave one its emoji are dropped (`syncSpaces`). An origin the user
 * disconnects from is forgotten (`clearOrigin`); a socket that only drops and
 * reconnects keeps its list, so messages keep rendering in between.
 *
 * Lookups go by id, across all origins, because a token (`<:name:id>`) does
 * not say which instance its emoji came from.
 */

export type EmojiLoadStatus = 'loading' | 'loaded' | 'error';

export interface OriginEmojis {
  status: EmojiLoadStatus;
  /** Grouped by space, each space's emoji oldest first. */
  emojis: SpaceEmoji[];
  /** The spaces of this origin the list covers; a space outside it is fetched when it appears. */
  spaceIds: string[];
}

/** An emoji ready to draw, wherever it came from. */
export interface ResolvedCustomEmoji {
  id: string;
  name: string;
  animated: boolean;
  spaceId: string;
  origin: string;
  /** Absolute or home-relative URL of the image on its own instance. */
  url: string;
}

/** A space the user belongs to, as `syncSpaces` needs it. */
export interface EmojiSpaceRef {
  id: string;
  origin: string;
}

interface EmojiState {
  byOrigin: Record<string, OriginEmojis>;

  /** Fetch every emoji of every space of `origin`. `spaceIds` are the user's spaces there right now. */
  loadOrigin: (origin: string, spaceIds: readonly string[]) => Promise<void>;
  /** Fetch one space's emoji and replace that space's part of its origin's list. */
  loadSpace: (origin: string, spaceId: string) => Promise<SpaceEmoji[]>;
  upsertEmoji: (origin: string, emoji: SpaceEmoji) => void;
  removeEmoji: (origin: string, spaceId: string, emojiId: string) => void;
  /** Bring the covered spaces in line with the user's spaces: drop what they left, fetch what they joined. */
  syncSpaces: (spaces: readonly EmojiSpaceRef[]) => void;
  /** Forget an origin (the user disconnected from it). */
  clearOrigin: (origin: string) => void;
}

const originLoads = new Map<string, Promise<void>>();
const spaceLoads = new Map<string, Promise<SpaceEmoji[]>>();

function spaceLoadKey(origin: string, spaceId: string): string {
  return `${origin}\u0000${spaceId}`;
}

/** Emoji grouped by space in first-seen space order, each space oldest first. */
function sortEmojis(emojis: SpaceEmoji[]): SpaceEmoji[] {
  const spaceOrder = new Map<string, number>();
  for (const emoji of emojis) {
    if (!spaceOrder.has(emoji.spaceId)) spaceOrder.set(emoji.spaceId, spaceOrder.size);
  }
  return [...emojis].sort((a, b) =>
    (spaceOrder.get(a.spaceId) ?? 0) - (spaceOrder.get(b.spaceId) ?? 0)
    || a.createdAt - b.createdAt
    || a.id.localeCompare(b.id));
}

export const useEmojiStore = create<EmojiState>()((set, get) => ({
  byOrigin: {},

  loadOrigin: (origin, spaceIds) => {
    const pending = originLoads.get(origin);
    if (pending) return pending;
    const previous = get().byOrigin[origin];
    set((s) => ({
      byOrigin: {
        ...s.byOrigin,
        [origin]: { status: 'loading', emojis: previous?.emojis ?? [], spaceIds: [...spaceIds] },
      },
    }));
    const request = getApiForOrigin(origin).emojis.listMine()
      .then((emojis) => {
        set((s) => {
          const entry = s.byOrigin[origin];
          // Cleared while the request was in flight: the origin is gone.
          if (!entry) return {};
          const covered = new Set(entry.spaceIds);
          for (const emoji of emojis) covered.add(emoji.spaceId);
          return {
            byOrigin: {
              ...s.byOrigin,
              [origin]: { status: 'loaded', emojis: sortEmojis(emojis), spaceIds: [...covered] },
            },
          };
        });
      })
      .catch((err: unknown) => {
        set((s) => {
          const entry = s.byOrigin[origin];
          if (!entry) return {};
          return { byOrigin: { ...s.byOrigin, [origin]: { ...entry, status: 'error' } } };
        });
        console.warn(`[emoji] could not load custom emoji (${origin || 'home'}):`, err);
      })
      .finally(() => {
        originLoads.delete(origin);
      });
    originLoads.set(origin, request);
    return request;
  },

  loadSpace: (origin, spaceId) => {
    const key = spaceLoadKey(origin, spaceId);
    const pending = spaceLoads.get(key);
    if (pending) return pending;
    const request = getApiForOrigin(origin).emojis.list(spaceId)
      .then((emojis) => {
        set((s) => {
          const entry = s.byOrigin[origin] ?? { status: 'loaded' as const, emojis: [], spaceIds: [] };
          const others = entry.emojis.filter((e) => e.spaceId !== spaceId);
          const spaceIds = entry.spaceIds.includes(spaceId) ? entry.spaceIds : [...entry.spaceIds, spaceId];
          return { byOrigin: { ...s.byOrigin, [origin]: { ...entry, emojis: sortEmojis([...others, ...emojis]), spaceIds } } };
        });
        return emojis;
      })
      .finally(() => {
        spaceLoads.delete(key);
      });
    spaceLoads.set(key, request);
    return request;
  },

  upsertEmoji: (origin, emoji) => {
    set((s) => {
      const entry = s.byOrigin[origin];
      // An origin that was never loaded stays unloaded: its next load brings
      // the whole list, this emoji included.
      if (!entry) return {};
      const emojis = entry.emojis.some((e) => e.id === emoji.id)
        ? entry.emojis.map((e) => (e.id === emoji.id ? emoji : e))
        : [...entry.emojis, emoji];
      const spaceIds = entry.spaceIds.includes(emoji.spaceId) ? entry.spaceIds : [...entry.spaceIds, emoji.spaceId];
      return { byOrigin: { ...s.byOrigin, [origin]: { ...entry, emojis: sortEmojis(emojis), spaceIds } } };
    });
  },

  removeEmoji: (origin, spaceId, emojiId) => {
    set((s) => {
      const entry = s.byOrigin[origin];
      if (!entry) return {};
      const emojis = entry.emojis.filter((e) => !(e.id === emojiId && e.spaceId === spaceId));
      if (emojis.length === entry.emojis.length) return {};
      return { byOrigin: { ...s.byOrigin, [origin]: { ...entry, emojis } } };
    });
  },

  syncSpaces: (spaces) => {
    const current = new Map<string, Set<string>>();
    for (const space of spaces) {
      let ids = current.get(space.origin);
      if (!ids) { ids = new Set(); current.set(space.origin, ids); }
      ids.add(space.id);
    }
    const toFetch: Array<[string, string]> = [];
    const next: Record<string, OriginEmojis> = {};
    let changed = false;
    for (const [origin, entry] of Object.entries(get().byOrigin)) {
      const ids = current.get(origin) ?? new Set<string>();
      const kept = entry.spaceIds.filter((id) => ids.has(id));
      const added = [...ids].filter((id) => !entry.spaceIds.includes(id));
      if (kept.length === entry.spaceIds.length && added.length === 0) {
        next[origin] = entry;
        continue;
      }
      changed = true;
      const keptSet = new Set(kept);
      next[origin] = {
        ...entry,
        emojis: entry.emojis.filter((e) => keptSet.has(e.spaceId)),
        // A joined space counts as covered from now on, so it is fetched once.
        spaceIds: [...kept, ...added],
      };
      // While the whole origin is loading, that load already brings them.
      if (entry.status !== 'loading') for (const id of added) toFetch.push([origin, id]);
    }
    if (changed) set({ byOrigin: next });
    for (const [origin, spaceId] of toFetch) {
      get().loadSpace(origin, spaceId).catch((err: unknown) => {
        console.warn(`[emoji] could not load the custom emoji of space ${spaceId} (${origin || 'home'}):`, err);
      });
    }
  },

  clearOrigin: (origin) => {
    originLoads.delete(origin);
    set((s) => {
      if (!(origin in s.byOrigin)) return {};
      const byOrigin = { ...s.byOrigin };
      delete byOrigin[origin];
      return { byOrigin };
    });
  },
}));

// ─── Lookups ────────────────────────────────────────────────────────────────

interface EmojiIndex {
  byId: Map<string, ResolvedCustomEmoji>;
  byName: Map<string, ResolvedCustomEmoji[]>;
  all: ResolvedCustomEmoji[];
}

let indexSource: Record<string, OriginEmojis> | null = null;
let indexCache: EmojiIndex = { byId: new Map(), byName: new Map(), all: [] };

/** Absolute or home-relative URL of an emoji's image on its own instance. */
export function emojiImageUrl(origin: string, emoji: Pick<SpaceEmoji, 'filename'>): string {
  return getApiForOrigin(origin).uploads.url(emoji.filename);
}

/** The lookup tables for a `byOrigin` snapshot, rebuilt only when the snapshot changes. */
export function getEmojiIndex(byOrigin: Record<string, OriginEmojis> = useEmojiStore.getState().byOrigin): EmojiIndex {
  if (byOrigin === indexSource) return indexCache;
  const byId = new Map<string, ResolvedCustomEmoji>();
  const byName = new Map<string, ResolvedCustomEmoji[]>();
  const all: ResolvedCustomEmoji[] = [];
  // Home first, so an id two instances happened to issue resolves to home's.
  const origins = Object.keys(byOrigin).sort((a, b) => (a === '' ? -1 : b === '' ? 1 : a.localeCompare(b)));
  for (const origin of origins) {
    for (const emoji of byOrigin[origin]?.emojis ?? []) {
      const resolved: ResolvedCustomEmoji = {
        id: emoji.id,
        name: emoji.name,
        animated: emoji.animated,
        spaceId: emoji.spaceId,
        origin,
        url: emojiImageUrl(origin, emoji),
      };
      all.push(resolved);
      if (!byId.has(emoji.id)) byId.set(emoji.id, resolved);
      const named = byName.get(emoji.name);
      if (named) named.push(resolved);
      else byName.set(emoji.name, [resolved]);
    }
  }
  indexSource = byOrigin;
  indexCache = { byId, byName, all };
  return indexCache;
}

/** The emoji with this id on any connected instance, or null when this user does not have it. */
export function resolveCustomEmoji(id: string): ResolvedCustomEmoji | null {
  return getEmojiIndex().byId.get(id) ?? null;
}

/** The one emoji called exactly `name` (case-sensitive), or null when there is none or more than one. */
export function findCustomEmojiByName(name: string): ResolvedCustomEmoji | null {
  const named = getEmojiIndex().byName.get(name);
  return named && named.length === 1 ? named[0] ?? null : null;
}

/** React hook: the emoji with this id, re-rendering when the user's emoji change. */
export function useResolvedCustomEmoji(id: string): ResolvedCustomEmoji | null {
  return useEmojiStore((s) => getEmojiIndex(s.byOrigin).byId.get(id) ?? null);
}

/** Test hook: forget every list and in-flight load. */
export function resetEmojiStoreForTests(): void {
  originLoads.clear();
  spaceLoads.clear();
  indexSource = null;
  indexCache = { byId: new Map(), byName: new Map(), all: [] };
  useEmojiStore.setState({ byOrigin: {} });
}

import { create } from 'zustand';
import { SoundboardCooldown, type SoundboardSound } from '@backspace/shared';
import type { ErrorCode } from '@backspace/shared/src/errors';
import { getApiForOrigin } from '../utils/crossStoreResolvers';

/**
 * Client copy of each space's soundboard.
 *
 * Sounds live on the space's own instance, so every entry is keyed by that
 * instance's origin (`''` for home) together with the space id: two instances
 * issue their ids independently, and a request for a sound always goes to the
 * client of the origin it came from. The list is fetched on demand (opening
 * the soundboard, joining a voice channel, opening the settings panel) and kept
 * current by the `soundboard_sound_*` events that instance pushes to the space.
 */

export type SoundboardLoadStatus = 'loading' | 'loaded' | 'error';

export interface SpaceSoundboard {
  status: SoundboardLoadStatus;
  sounds: SoundboardSound[];
}

export interface SoundboardRefusal {
  soundId: string;
  code: ErrorCode;
  at: number;
}

interface SoundboardState {
  bySpace: Record<string, SpaceSoundboard>;
  /** Epoch ms until which this user's plays on each origin are cooling down; absent or past = free. */
  cooldownUntil: Record<string, number>;
  /** The last play the server refused, for the popover to explain. */
  lastRefusal: SoundboardRefusal | null;

  /** Fetch the space's sounds from its instance. Concurrent calls share one request; `force` refetches a loaded list. */
  load: (origin: string, spaceId: string, opts?: { force?: boolean }) => Promise<SoundboardSound[]>;
  upsertSound: (origin: string, sound: SoundboardSound) => void;
  removeSound: (origin: string, spaceId: string, soundId: string) => void;
  /** Forget every space of an origin (its connection went away). */
  clearOrigin: (origin: string) => void;
  /**
   * Spend one local play for `origin`. False when the local bucket is empty,
   * in which case the request is not sent and `cooldownUntil` says how long
   * to wait. The server checks again and has the last word.
   */
  takePlay: (origin: string) => boolean;
  /** The server refused a play; with `soundboard_cooldown` its wait replaces the local estimate. */
  recordRefusal: (origin: string, soundId: string, code: ErrorCode, retryAfterMs?: number) => void;
  clearRefusal: () => void;
}

export function soundboardKey(origin: string, spaceId: string): string {
  return `${origin}\u0000${spaceId}`;
}

/** Absolute or home-relative URL of a sound's file on its own instance. */
export function soundFileUrl(origin: string, sound: Pick<SoundboardSound, 'filename'>): string {
  return getApiForOrigin(origin).uploads.url(sound.filename);
}

const inflight = new Map<string, Promise<SoundboardSound[]>>();
const localCooldown = new SoundboardCooldown();

function sortSounds(sounds: SoundboardSound[]): SoundboardSound[] {
  return [...sounds].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}

export const useSoundboardStore = create<SoundboardState>()((set, get) => ({
  bySpace: {},
  cooldownUntil: {},
  lastRefusal: null,

  load: (origin, spaceId, opts = {}) => {
    const key = soundboardKey(origin, spaceId);
    const existing = get().bySpace[key];
    if (existing?.status === 'loaded' && !opts.force) return Promise.resolve(existing.sounds);
    const pending = inflight.get(key);
    if (pending) return pending;

    set((s) => ({ bySpace: { ...s.bySpace, [key]: { status: 'loading', sounds: existing?.sounds ?? [] } } }));
    const request = getApiForOrigin(origin).soundboard.list(spaceId)
      .then((sounds) => {
        const sorted = sortSounds(sounds);
        set((s) => ({ bySpace: { ...s.bySpace, [key]: { status: 'loaded', sounds: sorted } } }));
        return sorted;
      })
      .catch((err: unknown) => {
        set((s) => ({ bySpace: { ...s.bySpace, [key]: { status: 'error', sounds: existing?.sounds ?? [] } } }));
        throw err;
      })
      .finally(() => {
        inflight.delete(key);
      });
    inflight.set(key, request);
    return request;
  },

  upsertSound: (origin, sound) => {
    const key = soundboardKey(origin, sound.spaceId);
    set((s) => {
      const entry = s.bySpace[key];
      // A space whose list was never fetched stays unfetched: the next load
      // brings the whole list, this one sound included.
      if (!entry) return {};
      const sounds = entry.sounds.some((x) => x.id === sound.id)
        ? entry.sounds.map((x) => (x.id === sound.id ? sound : x))
        : [...entry.sounds, sound];
      return { bySpace: { ...s.bySpace, [key]: { ...entry, sounds: sortSounds(sounds) } } };
    });
  },

  removeSound: (origin, spaceId, soundId) => {
    const key = soundboardKey(origin, spaceId);
    set((s) => {
      const entry = s.bySpace[key];
      if (!entry) return {};
      return { bySpace: { ...s.bySpace, [key]: { ...entry, sounds: entry.sounds.filter((x) => x.id !== soundId) } } };
    });
  },

  clearOrigin: (origin) => {
    const prefix = `${origin}\u0000`;
    set((s) => {
      const bySpace: Record<string, SpaceSoundboard> = {};
      for (const [key, value] of Object.entries(s.bySpace)) {
        if (!key.startsWith(prefix)) bySpace[key] = value;
      }
      const cooldownUntil = { ...s.cooldownUntil };
      delete cooldownUntil[origin];
      return { bySpace, cooldownUntil };
    });
  },

  takePlay: (origin) => {
    const now = Date.now();
    const verdict = localCooldown.tryConsume(origin, now);
    if (verdict.ok) {
      const wait = localCooldown.waitMs(origin, now);
      set((s) => ({ cooldownUntil: { ...s.cooldownUntil, [origin]: wait > 0 ? now + wait : 0 }, lastRefusal: null }));
      return true;
    }
    set((s) => ({ cooldownUntil: { ...s.cooldownUntil, [origin]: now + verdict.retryAfterMs } }));
    return false;
  },

  recordRefusal: (origin, soundId, code, retryAfterMs) => {
    const now = Date.now();
    if (code === 'soundboard_cooldown' && retryAfterMs !== undefined) {
      const until = now + retryAfterMs;
      localCooldown.holdUntil(origin, until, now);
      set((s) => ({ cooldownUntil: { ...s.cooldownUntil, [origin]: until }, lastRefusal: { soundId, code, at: now } }));
      return;
    }
    set({ lastRefusal: { soundId, code, at: now } });
  },

  clearRefusal: () => set({ lastRefusal: null }),
}));

/** Test hook: forget local cooldowns and in-flight loads. */
export function resetSoundboardStoreForTests(): void {
  localCooldown.reset();
  inflight.clear();
  useSoundboardStore.setState({ bySpace: {}, cooldownUntil: {}, lastRefusal: null });
}

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SoundboardSound } from '@backspace/shared';

const listCalls: Array<{ origin: string; spaceId: string }> = [];
let listResult: () => Promise<SoundboardSound[]> = () => Promise.resolve([]);

vi.mock('../utils/crossStoreResolvers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/crossStoreResolvers')>();
  return {
    ...actual,
    getApiForOrigin: (origin: string) => ({
      soundboard: {
        list: (spaceId: string) => {
          listCalls.push({ origin, spaceId });
          return listResult();
        },
      },
      uploads: { url: (filename: string) => `${origin}/api/uploads/${filename}` },
    }),
  };
});

import { useSoundboardStore, soundboardKey, resetSoundboardStoreForTests } from './soundboardStore';

const REMOTE = 'https://remote.example';

function sound(id: string, spaceId: string, createdAt: number): SoundboardSound {
  return { id, spaceId, name: id, emoji: null, volume: 100, filename: `${id}.ogg`, mimetype: 'audio/ogg', size: 1, durationMs: 500, createdBy: null, createdAt, updatedAt: createdAt };
}

beforeEach(() => {
  listCalls.length = 0;
  listResult = () => Promise.resolve([]);
  resetSoundboardStoreForTests();
});

describe('soundboardStore lists', () => {
  it('keys a list by origin and space, so equal ids on two instances do not mix', async () => {
    listResult = () => Promise.resolve([sound('b', 'sp', 2), sound('a', 'sp', 1)]);
    await useSoundboardStore.getState().load(REMOTE, 'sp');
    const state = useSoundboardStore.getState();
    expect(state.bySpace[soundboardKey(REMOTE, 'sp')]?.sounds.map((s) => s.id)).toEqual(['a', 'b']);
    expect(state.bySpace[soundboardKey('', 'sp')]).toBeUndefined();
    expect(listCalls).toEqual([{ origin: REMOTE, spaceId: 'sp' }]);
  });

  it('shares one request between concurrent loads and skips a loaded list unless forced', async () => {
    await Promise.all([useSoundboardStore.getState().load('', 'sp'), useSoundboardStore.getState().load('', 'sp')]);
    await useSoundboardStore.getState().load('', 'sp');
    expect(listCalls).toHaveLength(1);
    await useSoundboardStore.getState().load('', 'sp', { force: true });
    expect(listCalls).toHaveLength(2);
  });

  it('records a failed load', async () => {
    listResult = () => Promise.reject(new Error('down'));
    await expect(useSoundboardStore.getState().load('', 'sp')).rejects.toThrow('down');
    expect(useSoundboardStore.getState().bySpace[soundboardKey('', 'sp')]?.status).toBe('error');
  });

  it('applies created, updated and deleted sounds to a loaded list only', async () => {
    const store = useSoundboardStore.getState();
    store.upsertSound('', sound('x', 'never-loaded', 1));
    expect(useSoundboardStore.getState().bySpace[soundboardKey('', 'never-loaded')]).toBeUndefined();

    await store.load('', 'sp');
    store.upsertSound('', sound('x', 'sp', 5));
    store.upsertSound('', sound('w', 'sp', 3));
    store.upsertSound('', { ...sound('x', 'sp', 5), name: 'renamed' });
    expect(useSoundboardStore.getState().bySpace[soundboardKey('', 'sp')]?.sounds.map((s) => s.name)).toEqual(['w', 'renamed']);
    store.removeSound('', 'sp', 'w');
    expect(useSoundboardStore.getState().bySpace[soundboardKey('', 'sp')]?.sounds.map((s) => s.id)).toEqual(['x']);
  });

  it('forgets an origin on reconnect', async () => {
    await useSoundboardStore.getState().load(REMOTE, 'sp');
    await useSoundboardStore.getState().load('', 'sp');
    useSoundboardStore.getState().clearOrigin(REMOTE);
    const state = useSoundboardStore.getState();
    expect(state.bySpace[soundboardKey(REMOTE, 'sp')]).toBeUndefined();
    expect(state.bySpace[soundboardKey('', 'sp')]).toBeDefined();
  });
});

describe('soundboardStore cooldown', () => {
  it('lets three plays through per origin, then reports the wait', () => {
    const store = useSoundboardStore.getState();
    expect([store.takePlay(''), store.takePlay(''), store.takePlay('')]).toEqual([true, true, true]);
    expect(store.takePlay('')).toBe(false);
    expect(useSoundboardStore.getState().cooldownUntil['']).toBeGreaterThan(Date.now());
    // Another instance keeps its own bucket, as the server does.
    expect(store.takePlay(REMOTE)).toBe(true);
  });

  it("adopts the server's wait when it refuses for cooldown", () => {
    const before = Date.now();
    useSoundboardStore.getState().recordRefusal('', 'snd', 'soundboard_cooldown', 1500);
    const state = useSoundboardStore.getState();
    expect(state.cooldownUntil['']).toBeGreaterThanOrEqual(before + 1500);
    expect(state.lastRefusal).toMatchObject({ soundId: 'snd', code: 'soundboard_cooldown' });
    expect(state.takePlay('')).toBe(false);
  });

  it('keeps other refusals for the popover to explain', () => {
    useSoundboardStore.getState().recordRefusal('', 'snd', 'soundboard_voice_restricted');
    expect(useSoundboardStore.getState().lastRefusal?.code).toBe('soundboard_voice_restricted');
    expect(useSoundboardStore.getState().cooldownUntil['']).toBeUndefined();
  });
});

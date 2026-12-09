import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SpaceEmoji } from '@backspace/shared';

const calls: string[] = [];
let mine: Record<string, () => Promise<SpaceEmoji[]>> = {};
let bySpace: Record<string, () => Promise<SpaceEmoji[]>> = {};

vi.mock('../utils/crossStoreResolvers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/crossStoreResolvers')>();
  return {
    ...actual,
    getApiForOrigin: (origin: string) => ({
      emojis: {
        listMine: () => {
          calls.push(`mine ${origin}`);
          return (mine[origin] ?? (() => Promise.resolve([])))();
        },
        list: (spaceId: string) => {
          calls.push(`space ${origin} ${spaceId}`);
          return (bySpace[`${origin}|${spaceId}`] ?? (() => Promise.resolve([])))();
        },
      },
      uploads: { url: (filename: string) => `${origin}/api/uploads/${filename}` },
    }),
  };
});

import {
  useEmojiStore,
  resetEmojiStoreForTests,
  resolveCustomEmoji,
  findCustomEmojiByName,
  getEmojiIndex,
} from './emojiStore';

const REMOTE = 'https://remote.example';

function emoji(id: string, spaceId: string, name: string, createdAt = Number(id)): SpaceEmoji {
  return { id, spaceId, name, animated: false, filename: `emoji-${id}.webp`, createdBy: null, createdAt, updatedAt: createdAt };
}

beforeEach(() => {
  calls.length = 0;
  mine = {};
  bySpace = {};
  resetEmojiStoreForTests();
});

describe('emojiStore loading', () => {
  it('loads each origin on its own and resolves ids across them with the right URL', async () => {
    mine[''] = () => Promise.resolve([emoji('2', 'home-sp', 'blob'), emoji('1', 'home-sp', 'wave')]);
    mine[REMOTE] = () => Promise.resolve([emoji('9', 'far-sp', 'far')]);
    await Promise.all([
      useEmojiStore.getState().loadOrigin('', ['home-sp']),
      useEmojiStore.getState().loadOrigin(REMOTE, ['far-sp']),
    ]);
    const state = useEmojiStore.getState();
    expect(state.byOrigin['']?.emojis.map((e) => e.id)).toEqual(['1', '2']);
    expect(state.byOrigin[REMOTE]?.status).toBe('loaded');
    expect(resolveCustomEmoji('9')).toMatchObject({ name: 'far', origin: REMOTE, url: `${REMOTE}/api/uploads/emoji-9.webp` });
    expect(resolveCustomEmoji('2')?.url).toBe('/api/uploads/emoji-2.webp');
    expect(resolveCustomEmoji('404')).toBeNull();
  });

  it('shares one request between concurrent loads of an origin', async () => {
    await Promise.all([useEmojiStore.getState().loadOrigin('', []), useEmojiStore.getState().loadOrigin('', [])]);
    expect(calls).toEqual(['mine ']);
  });

  it('keeps the previous list and marks the origin errored when a reload fails', async () => {
    mine[''] = () => Promise.resolve([emoji('1', 'sp', 'one')]);
    await useEmojiStore.getState().loadOrigin('', ['sp']);
    mine[''] = () => Promise.reject(new Error('down'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await useEmojiStore.getState().loadOrigin('', ['sp']);
    warn.mockRestore();
    expect(useEmojiStore.getState().byOrigin['']).toMatchObject({ status: 'error' });
    expect(resolveCustomEmoji('1')?.name).toBe('one');
  });

  it('drops a load that finishes after its origin was cleared', async () => {
    let finish: (list: SpaceEmoji[]) => void = () => {};
    mine[REMOTE] = () => new Promise((resolve) => { finish = resolve; });
    const load = useEmojiStore.getState().loadOrigin(REMOTE, ['sp']);
    useEmojiStore.getState().clearOrigin(REMOTE);
    finish([emoji('5', 'sp', 'late')]);
    await load;
    expect(useEmojiStore.getState().byOrigin[REMOTE]).toBeUndefined();
    expect(resolveCustomEmoji('5')).toBeNull();
  });
});

describe('emojiStore events', () => {
  beforeEach(async () => {
    mine[''] = () => Promise.resolve([emoji('1', 'sp', 'one')]);
    await useEmojiStore.getState().loadOrigin('', ['sp']);
  });

  it('adds, renames and removes emoji from the space events', () => {
    const store = useEmojiStore.getState();
    store.upsertEmoji('', emoji('2', 'sp', 'two'));
    store.upsertEmoji('', { ...emoji('1', 'sp', 'one'), name: 'uno' });
    expect(useEmojiStore.getState().byOrigin['']?.emojis.map((e) => e.name)).toEqual(['uno', 'two']);
    expect(resolveCustomEmoji('1')?.name).toBe('uno');
    store.removeEmoji('', 'sp', '2');
    expect(resolveCustomEmoji('2')).toBeNull();
  });

  it('ignores events for an origin that was never loaded', () => {
    useEmojiStore.getState().upsertEmoji(REMOTE, emoji('7', 'x', 'x7'));
    expect(useEmojiStore.getState().byOrigin[REMOTE]).toBeUndefined();
  });
});

describe('emojiStore syncSpaces', () => {
  it('fetches a joined space and drops a left one', async () => {
    mine[''] = () => Promise.resolve([emoji('1', 'old', 'old_one')]);
    await useEmojiStore.getState().loadOrigin('', ['old']);
    bySpace['|new'] = () => Promise.resolve([emoji('3', 'new', 'new_one')]);
    useEmojiStore.getState().syncSpaces([{ id: 'new', origin: '' }]);
    expect(resolveCustomEmoji('1')).toBeNull();
    await vi.waitFor(() => expect(resolveCustomEmoji('3')?.name).toBe('new_one'));
    expect(calls).toContain('space  new');
    // The joined space is covered now: another sync does not fetch it again.
    calls.length = 0;
    useEmojiStore.getState().syncSpaces([{ id: 'new', origin: '' }]);
    expect(calls).toEqual([]);
  });
});

describe('emoji lookups', () => {
  it('finds by name only when exactly one emoji has it', async () => {
    mine[''] = () => Promise.resolve([emoji('1', 'a', 'blob'), emoji('2', 'b', 'blob'), emoji('3', 'a', 'solo')]);
    await useEmojiStore.getState().loadOrigin('', ['a', 'b']);
    expect(findCustomEmojiByName('blob')).toBeNull();
    expect(findCustomEmojiByName('solo')?.id).toBe('3');
    expect(findCustomEmojiByName('Solo')).toBeNull();
  });

  it('rebuilds the index only when the lists change', async () => {
    const first = getEmojiIndex();
    expect(getEmojiIndex()).toBe(first);
    mine[''] = () => Promise.resolve([emoji('1', 'a', 'blob')]);
    await useEmojiStore.getState().loadOrigin('', ['a']);
    expect(getEmojiIndex()).not.toBe(first);
  });
});

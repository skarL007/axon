import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../utils/superReactionBursts', () => ({
  announceSuperReaction: vi.fn(),
}));

vi.mock('../hooks/useWebSocket', () => ({
  wsSend: vi.fn(),
  wsSendAll: vi.fn(),
}));

// Stub AudioManager to avoid AudioWorkletNode reference error in jsdom
vi.mock('../audio/AudioManager', () => ({
  AudioManager: {
    getInstance: vi.fn().mockReturnValue({
      setOutputDevice: vi.fn(),
      setVolume: vi.fn(),
    }),
  },
}));

// Stub instanceStore to avoid initialization ordering issues
vi.mock('./instanceStore', () => ({
  useInstanceStore: Object.assign(
    (selector: (s: unknown) => unknown) => selector({ instances: [], _autoConnectDone: true }),
    {
      getState: () => ({ instances: [], _autoConnectDone: true }),
      setState: vi.fn(),
      subscribe: vi.fn(),
    }
  ),
}));

// Stub authStore to avoid localStorage access during module init
vi.mock('./authStore', () => ({
  useAuthStore: Object.assign(
    (selector: (s: unknown) => unknown) => selector({ user: null, token: null }),
    {
      getState: () => ({ user: null, token: null }),
      setState: vi.fn(),
      subscribe: vi.fn(),
    }
  ),
}));

import { useChatStore } from './chatStore';
import { wsSend } from '../hooks/useWebSocket';
import { announceSuperReaction } from '../utils/superReactionBursts';
import type { MessageWithUser, Reaction } from '@backspace/shared';

function msg(id: string, reactions: Reaction[] = []): MessageWithUser {
  return {
    id,
    channelId: 'c',
    userId: 'u',
    content: 'hi',
    createdAt: 1,
    user: { id: 'u', username: 'u', displayName: null, avatar: null, homeInstance: null, homeUserId: null } as unknown as MessageWithUser['user'],
    attachments: [],
    embeds: [],
    reactions,
  };
}

function reaction(id: string, userId: string, burst?: boolean): Reaction {
  return { id, messageId: 'm1', userId, emoji: '🎉', createdAt: 1, ...(burst === undefined ? {} : { burst }) };
}

beforeEach(() => {
  vi.mocked(wsSend).mockClear();
  vi.mocked(announceSuperReaction).mockClear();
  useChatStore.setState({ messages: new Map([['c', [msg('m1')]]]) });
});

describe('chatStore super reactions', () => {
  it('sends burst: true for a super reaction', () => {
    useChatStore.getState().addReaction('m1', '🎉', true);
    expect(wsSend).toHaveBeenCalledWith({ type: 'reaction_add', messageId: 'm1', emoji: '🎉', burst: true }, expect.any(String));
  });

  it('leaves burst off a normal reaction, as older servers expect', () => {
    useChatStore.getState().addReaction('m1', '🎉');
    const sent = vi.mocked(wsSend).mock.calls[0]![0];
    expect(sent).toEqual({ type: 'reaction_add', messageId: 'm1', emoji: '🎉' });
    expect(sent).not.toHaveProperty('burst');
  });

  it('announces a realtime super reaction and replaces the upgraded row', () => {
    const store = useChatStore.getState();
    store.onReactionAdded('m1', reaction('r1', 'a', false));
    expect(announceSuperReaction).not.toHaveBeenCalled();
    store.onReactionAdded('m1', reaction('r1', 'a', true));
    expect(announceSuperReaction).toHaveBeenCalledWith('m1', '🎉');
    const reactions = useChatStore.getState().messages.get('c')![0]!.reactions;
    expect(reactions).toHaveLength(1);
    expect(reactions[0]!.burst).toBe(true);
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WatchPartyAction, WatchPartySession } from '@backspace/shared';
import { useWatchPartyStore, getWatchPartyClock } from './watchPartyStore';
import { useVoiceStore } from './voiceStore';
import { useSpaceStore } from './spaceStore';

vi.mock('../audio/AudioManager', () => ({
  AudioManager: { getInstance: () => ({}) },
}));

const REMOTE = 'https://remote.example';

function session(overrides: Partial<WatchPartySession> = {}): WatchPartySession {
  return {
    sessionId: 's1',
    channelId: 'vc-1',
    source: { kind: 'url', url: 'https://media.example/film.mp4' },
    startedBy: 'u-remote-7',
    isPlaying: false,
    positionSec: 0,
    playbackRate: 1,
    updatedAt: 10_000,
    ...overrides,
  };
}

function stateEvent(overrides: Partial<{ channelId: string; session: WatchPartySession | null; action: WatchPartyAction; serverNow: number; actorId: string }> = {}) {
  return {
    type: 'watch_party_state' as const,
    channelId: 'vc-1',
    session: session(),
    action: 'snapshot' as const,
    serverNow: 10_000,
    ...overrides,
  };
}

beforeEach(() => {
  useWatchPartyStore.getState().reset();
  // vc-1 is a channel homed on a remote instance; the client sits in it.
  useSpaceStore.setState({ channelOriginMap: new Map([['vc-1', REMOTE], ['vc-2', REMOTE]]) });
  useVoiceStore.setState({ currentVoiceChannelId: 'vc-1', activeDmCall: null });
  getWatchPartyClock(REMOTE).reset();
});

describe('watchPartyStore', () => {
  it('takes the state of the channel this client is in, from the instance that hosts it', () => {
    useWatchPartyStore.getState().applyStateEvent(REMOTE, stateEvent(), 9_000);
    expect(useWatchPartyStore.getState().current).toMatchObject({ origin: REMOTE, channelId: 'vc-1', session: { sessionId: 's1' } });
    // The serverNow stamp fed the clock estimate: server is 1 s ahead.
    expect(getWatchPartyClock(REMOTE).offsetMs).toBe(1_000);
  });

  it('ignores another channel, and the same channel id from another instance', () => {
    useWatchPartyStore.getState().applyStateEvent(REMOTE, stateEvent({ channelId: 'vc-2', session: session({ channelId: 'vc-2' }) }));
    useWatchPartyStore.getState().applyStateEvent('', stateEvent());
    expect(useWatchPartyStore.getState().current).toBeNull();
    expect(getWatchPartyClock('').hasSamples).toBe(false);
  });

  it('a pending start is answered by the start broadcast or by a refusal', () => {
    const store = useWatchPartyStore.getState();
    store.beginStart('vc-1', REMOTE);
    store.applyStateEvent(REMOTE, stateEvent({ action: 'start', actorId: 'u-remote-7' }));
    expect(useWatchPartyStore.getState().pendingStart).toBeNull();
    expect(useWatchPartyStore.getState().startError).toBeNull();

    store.beginStart('vc-1', REMOTE);
    const answered = store.applyErrorEvent(REMOTE, { type: 'watch_party_error', channelId: 'vc-1', code: 'watch_party_invalid_url' });
    expect(answered).toBe(true);
    expect(useWatchPartyStore.getState()).toMatchObject({ pendingStart: null, startError: 'watch_party_invalid_url' });

    // With nothing pending, an error is not the dialog's to show.
    expect(store.applyErrorEvent(REMOTE, { type: 'watch_party_error', channelId: 'vc-1', code: 'watch_party_no_session' })).toBe(false);
  });

  it('remembers who made the latest change, and a stop clears the session', () => {
    const store = useWatchPartyStore.getState();
    store.applyStateEvent(REMOTE, stateEvent({ action: 'pause', actorId: 'u-remote-9', session: session({ positionSec: 42 }) }), 50);
    expect(useWatchPartyStore.getState().lastAction).toEqual({ action: 'pause', actorId: 'u-remote-9', at: 50 });
    store.applyStateEvent(REMOTE, stateEvent({ action: 'stop', actorId: 'u-remote-9', session: null }));
    expect(useWatchPartyStore.getState().current).toBeNull();
  });

  it('applies a local change at once, on the server clock', () => {
    const store = useWatchPartyStore.getState();
    store.applyStateEvent(REMOTE, stateEvent(), Date.now());
    store.applyOptimistic({ isPlaying: true, positionSec: 12 });
    expect(useWatchPartyStore.getState().current?.session).toMatchObject({ isPlaying: true, positionSec: 12 });
  });

  it('leaving the channel drops its watch party', () => {
    useWatchPartyStore.getState().applyStateEvent(REMOTE, stateEvent());
    useVoiceStore.setState({ currentVoiceChannelId: 'vc-2' });
    expect(useWatchPartyStore.getState().current).toBeNull();
  });

  it('tracks pending queue additions, confirmations, errors and playlist actions', () => {
    const store = useWatchPartyStore.getState();
    store.applyStateEvent(REMOTE, stateEvent({ action: 'start', actorId: 'u-remote-7' }), 1_000);

    store.beginQueueAdd('vc-1', REMOTE);
    store.applyStateEvent(REMOTE, stateEvent({ action: 'queue_add', actorId: 'u-remote-9' }), 2_000);
    expect(useWatchPartyStore.getState()).toMatchObject({
      pendingQueueAdd: null,
      queueAddError: null,
      queueAddConfirmedAt: 2_000,
      lastAction: { action: 'queue_add', actorId: 'u-remote-9', at: 2_000 },
    });

    // Background snapshot for the same session keeps lastAction intact.
    store.applyStateEvent(REMOTE, stateEvent({ action: 'snapshot' }), 2_500);
    expect(useWatchPartyStore.getState().lastAction).toEqual({ action: 'queue_add', actorId: 'u-remote-9', at: 2_000 });

    // Error answering a pending queue_add is captured by the store.
    store.beginQueueAdd('vc-1', REMOTE);
    expect(store.applyErrorEvent(REMOTE, { type: 'watch_party_error', channelId: 'vc-1', code: 'watch_party_queue_full' })).toBe(true);
    expect(useWatchPartyStore.getState()).toMatchObject({
      pendingQueueAdd: null,
      queueAddError: 'watch_party_queue_full',
    });
  });
});

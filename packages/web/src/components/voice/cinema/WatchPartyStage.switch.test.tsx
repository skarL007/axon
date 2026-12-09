import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WatchPartySession } from '@backspace/shared';
import type { YouTubePlayer, YouTubePlayerOptions } from '../../../utils/youtubeIframeApi';
import { YouTubePlayerState } from '../../../utils/youtubeIframeApi';

const { mockSend, mockLoadApi, createdPlayers } = vi.hoisted(() => ({
  mockSend: vi.fn(),
  mockLoadApi: vi.fn(),
  createdPlayers: [] as Array<{
    options: YouTubePlayerOptions;
    destroyed: boolean;
    videoId: string;
    state: number;
    duration: number;
    currentTime: number;
    title: string;
    loadVideoById: ReturnType<typeof vi.fn>;
    cueVideoById: ReturnType<typeof vi.fn>;
    playVideo: ReturnType<typeof vi.fn>;
    pauseVideo: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
    emitReady: () => void;
    emitState: (state: number) => void;
    emitError: (code: number) => void;
  }>,
}));

vi.mock('../../../audio/AudioManager', () => ({
  AudioManager: { getInstance: () => ({}) },
}));

vi.mock('../../../hooks/useWebSocket', () => ({
  wsSend: mockSend,
}));

vi.mock('../../../utils/youtubeIframeApi', async () => {
  const actual = await vi.importActual<typeof import('../../../utils/youtubeIframeApi')>('../../../utils/youtubeIframeApi');
  return {
    ...actual,
    loadYouTubeIframeApi: mockLoadApi,
  };
});

import { WatchPartyStage } from './WatchPartyStage';
import { useVoiceStore } from '../../../stores/voiceStore';
import { useSpaceStore } from '../../../stores/spaceStore';
import { useWatchPartyStore } from '../../../stores/watchPartyStore';

function installFakeYouTubeApi() {
  createdPlayers.length = 0;
  mockLoadApi.mockResolvedValue({
    Player: class FakePlayer {
      constructor(_mount: HTMLElement, options: YouTubePlayerOptions) {
        const record = {
          options,
          destroyed: false,
          videoId: options.videoId,
          state: YouTubePlayerState.CUED as number,
          duration: 180,
          currentTime: 0,
          title: `Title ${options.videoId}`,
          loadVideoById: vi.fn((arg: { videoId: string; startSeconds?: number } | string) => {
            if (record.destroyed) throw new TypeError('Player destroyed');
            record.videoId = typeof arg === 'string' ? arg : arg.videoId;
            record.title = `Title ${record.videoId}`;
            record.currentTime = typeof arg === 'string' ? 0 : (arg.startSeconds ?? 0);
            record.state = YouTubePlayerState.PLAYING;
          }),
          cueVideoById: vi.fn((arg: { videoId: string; startSeconds?: number } | string) => {
            if (record.destroyed) throw new TypeError('Player destroyed');
            record.videoId = typeof arg === 'string' ? arg : arg.videoId;
            record.title = `Title ${record.videoId}`;
            record.currentTime = typeof arg === 'string' ? 0 : (arg.startSeconds ?? 0);
            record.state = YouTubePlayerState.CUED;
          }),
          playVideo: vi.fn(() => {
            if (record.destroyed) throw new TypeError('Player destroyed');
            record.state = YouTubePlayerState.PLAYING;
          }),
          pauseVideo: vi.fn(() => {
            if (record.destroyed) throw new TypeError('Player destroyed');
            record.state = YouTubePlayerState.PAUSED;
          }),
          destroy: vi.fn(() => {
            record.destroyed = true;
          }),
          emitReady: () => {
            options.events?.onReady?.({ target: apiPlayer });
          },
          emitState: (state: number) => {
            record.state = state;
            options.events?.onStateChange?.({ target: apiPlayer, data: state });
          },
          emitError: (code: number) => {
            options.events?.onError?.({ target: apiPlayer, data: code });
          },
        };

        const guard = () => {
          if (record.destroyed) throw new TypeError('YT.Player method called after destroy()');
        };

        const apiPlayer: YouTubePlayer = {
          playVideo: () => record.playVideo(),
          pauseVideo: () => record.pauseVideo(),
          seekTo: (sec) => { guard(); record.currentTime = sec; },
          loadVideoById: (arg) => record.loadVideoById(arg),
          cueVideoById: (arg) => record.cueVideoById(arg),
          getCurrentTime: () => { guard(); return record.currentTime; },
          getDuration: () => { guard(); return record.duration; },
          getPlayerState: () => { guard(); return record.state; },
          setPlaybackRate: () => { guard(); },
          getPlaybackRate: () => { guard(); return 1; },
          setVolume: () => { guard(); },
          getVolume: () => { guard(); return 100; },
          mute: () => { guard(); },
          unMute: () => { guard(); },
          isMuted: () => { guard(); return false; },
          destroy: () => record.destroy(),
          getVideoData: () => { guard(); return { video_id: record.videoId, title: record.title }; },
        };

        createdPlayers.push(record);
        return apiPlayer;
      }
    },
  });
}

function makeSession(overrides: Partial<WatchPartySession> = {}): WatchPartySession {
  const source = overrides.source ?? { kind: 'youtube', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', title: 'Video A' };
  return {
    sessionId: 'sess-1',
    channelId: 'vc-1',
    source,
    startedBy: 'u1',
    isPlaying: true,
    positionSec: 0,
    playbackRate: 1,
    updatedAt: Date.now(),
    queue: [{ id: 'item-1', source, addedBy: 'u1' }],
    currentIndex: 0,
    ...overrides,
  };
}

beforeEach(() => {
  mockSend.mockReset();
  installFakeYouTubeApi();
  useWatchPartyStore.getState().reset();
  useVoiceStore.setState({ currentVoiceChannelId: 'vc-1', activeDmCall: null, mediaDuck: 1 });
  useSpaceStore.setState({ channelOriginMap: new Map([['vc-1', '']]) });
});

describe('WatchPartyStage YouTube link switching and playlist progression', () => {
  it('switches from one YouTube link to another by reusing the live YT.Player without crashing', async () => {
    const s1 = makeSession();
    const { rerender } = render(<WatchPartyStage view={{ origin: '', channelId: 'vc-1', session: s1 }} />);

    await act(async () => {
      await Promise.resolve();
    });
    expect(createdPlayers).toHaveLength(1);
    act(() => {
      createdPlayers[0]!.emitReady();
      createdPlayers[0]!.emitState(YouTubePlayerState.PLAYING);
    });

    // Replace with a second YouTube link while the first is playing.
    const source2 = { kind: 'youtube' as const, url: 'https://www.youtube.com/watch?v=M7lc1UVf-VE', title: 'Video B' };
    const s2 = makeSession({
      sessionId: 'sess-2',
      source: source2,
      queue: [{ id: 'item-2', source: source2, addedBy: 'u1' }],
      currentIndex: 0,
    });

    rerender(<WatchPartyStage view={{ origin: '', channelId: 'vc-1', session: s2 }} />);

    // Reused the existing iframe via loadVideoById (no destroy, no second YT.Player!).
    expect(createdPlayers).toHaveLength(1);
    expect(createdPlayers[0]!.destroy).not.toHaveBeenCalled();
    expect(createdPlayers[0]!.loadVideoById).toHaveBeenCalledWith({ videoId: 'M7lc1UVf-VE', startSeconds: 0 });
  });

  it('never calls methods on a destroyed YT.Player when switching from YouTube to a direct video URL', async () => {
    const s1 = makeSession();
    const { rerender } = render(<WatchPartyStage view={{ origin: '', channelId: 'vc-1', session: s1 }} />);

    await act(async () => {
      await Promise.resolve();
    });
    act(() => {
      createdPlayers[0]!.emitReady();
    });

    // Switching to direct MP4 destroys the YT.Player synchronously in child cleanup.
    // Every method on FakePlayer throws after destroy(), so a same-commit tick() leak would crash this rerender.
    const mp4 = { kind: 'url' as const, url: 'https://media.example/film.mp4', title: 'Film' };
    const s2 = makeSession({
      sessionId: 'sess-2',
      source: mp4,
      queue: [{ id: 'item-2', source: mp4, addedBy: 'u1' }],
      currentIndex: 0,
    });

    expect(() => {
      rerender(<WatchPartyStage view={{ origin: '', channelId: 'vc-1', session: s2 }} />);
    }).not.toThrow();
    expect(createdPlayers[0]!.destroy).toHaveBeenCalledTimes(1);
  });

  it('auto-advances once with expectedItemId when a playlist video ends and allows opening the playlist panel', async () => {
    const first = { kind: 'youtube' as const, url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa', title: 'Track 1' };
    const second = { kind: 'youtube' as const, url: 'https://www.youtube.com/watch?v=bbbbbbbbbbb', title: 'Track 2' };
    const s = makeSession({
      source: first,
      queue: [
        { id: 'item-a', source: first, addedBy: 'u1' },
        { id: 'item-b', source: second, addedBy: 'u1' },
      ],
      currentIndex: 0,
    });

    render(<WatchPartyStage view={{ origin: '', channelId: 'vc-1', session: s }} />);
    await act(async () => {
      await Promise.resolve();
    });
    act(() => {
      createdPlayers[0]!.emitReady();
      createdPlayers[0]!.emitState(YouTubePlayerState.PLAYING);
    });

    // Video 1 reaches ENDED naturally -> auto-advance fires once with expectedItemId.
    act(() => {
      createdPlayers[0]!.emitState(YouTubePlayerState.ENDED);
      createdPlayers[0]!.emitState(YouTubePlayerState.ENDED);
    });
    const nextCalls = mockSend.mock.calls.filter(([evt]) => evt.type === 'watch_party_next');
    expect(nextCalls).toHaveLength(1);
    expect(nextCalls[0]![0]).toEqual({
      type: 'watch_party_next',
      channelId: 'vc-1',
      expectedItemId: 'item-a',
      autoAdvance: true,
    });

    // Opening the playlist panel displays both tracks, and pressing Escape inside closes it.
    fireEvent.click(screen.getByRole('button', { name: /open playlist|abrir fila/i }));
    expect(screen.getByText('Track 2')).toBeTruthy();
    const playlistRegion = screen.getByRole('region', { name: /playlist|fila de vídeos/i });
    fireEvent.keyDown(playlistRegion, { key: 'Escape' });
    expect(screen.queryByRole('region', { name: /playlist|fila de vídeos/i })).toBeNull();
  });

  it('displays who added the currently playing video and who added the up-next video in the stage overlay', async () => {
    const first = { kind: 'youtube' as const, url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa', title: 'Track One' };
    const second = { kind: 'youtube' as const, url: 'https://www.youtube.com/watch?v=bbbbbbbbbbb', title: 'Track Two' };
    const s = makeSession({
      source: first,
      startedBy: 'u-lucas',
      queue: [
        { id: 'item-a', source: first, addedBy: 'u-lucas', addedByName: 'Lucas' },
        { id: 'item-b', source: second, addedBy: 'u-alex', addedByName: 'Alex' },
      ],
      currentIndex: 0,
    });

    render(<WatchPartyStage view={{ origin: '', channelId: 'vc-1', session: s }} />);
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByText('Track One')).toBeTruthy();
    expect(screen.getByText('Lucas')).toBeTruthy();
    expect(screen.getByText('Up next: Track Two · by Alex')).toBeTruthy();
  });

  it('does not misattribute another participant track to the session starter when roster/name is missing', async () => {
    const first = { kind: 'youtube' as const, url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa', title: 'Other Pick' };
    useSpaceStore.setState({
      spaces: [{ id: 'sp-1', name: 'Global', ownerId: 'u-lucas', origin: '', isHome: true } as never],
      members: [{
        spaceId: 'sp-1',
        userId: 'u-lucas',
        nickname: null,
        joinedAt: 1,
        roles: [],
        user: {
          id: 'u-lucas',
          username: 'lucas',
          displayName: 'Lucas',
          avatar: null,
          banner: null,
          accentColor: null,
          avatarColor: 'sky',
          bio: null,
          status: 'online',
          customStatus: null,
          isAdmin: false,
          createdAt: 1,
          homeInstance: null,
          homeUserId: null,
          replicatedInstances: [],
        },
      }],
      channelToSpaceMap: new Map([['vc-1', 'sp-1']]),
      channelOriginMap: new Map([['vc-1', '']]),
      dmChannels: [],
      dmAlternatives: new Map(),
    });

    const s = makeSession({
      source: first,
      startedBy: 'u-lucas',
      queue: [
        { id: 'item-a', source: first, addedBy: 'u-unknown' },
      ],
      currentIndex: 0,
    });

    render(<WatchPartyStage view={{ origin: '', channelId: 'vc-1', session: s }} />);
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByText('Other Pick')).toBeTruthy();
    // Starter note may mention "Started by Lucas", but the active contributor pill must NOT show "Lucas".
    expect(screen.queryByText('Lucas')).toBeNull();
    expect(screen.getByText('Started by Lucas')).toBeTruthy();
  });
});

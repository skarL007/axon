import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { GlobalAudioRenderer } from './GlobalAudioRenderer';
import { useVoiceStore } from '../../stores/voiceStore';
import type { ParticipantInfo } from '../../hooks/useLiveKit';

const playerCalls = vi.hoisted(() => [] as Array<{ track: MediaStreamTrack | null; volume: number; muted: boolean; duck?: number }>);
const nativeMocks = vi.hoisted(() => ({
  captureId: null as number | null,
  localGainSupported: false,
  setLocalGain: vi.fn(),
}));

vi.mock('../../audio/AudioManager', () => ({
  AudioManager: { getInstance: () => ({ setInputVolume: vi.fn() }) },
}));

vi.mock('../../hooks/useAudioTrackPlayer', () => ({
  useAudioTrackPlayer: (opts: { track: MediaStreamTrack | null; volume: number; muted: boolean; duck?: number }) => {
    playerCalls.push(opts);
    return { current: null };
  },
}));

vi.mock('../../hooks/useLocalScreenSignal', () => ({
  useLocalScreenSignal: vi.fn(),
}));

vi.mock('../../utils/nativeSystemAudio', () => ({
  getNativeSystemAudioCaptureId: () => nativeMocks.captureId,
  nativeSystemAudioLocalGainSupported: () => nativeMocks.localGainSupported,
  setNativeSystemAudioLocalGain: (...args: unknown[]) => nativeMocks.setLocalGain(...args),
}));

function makeAudioTrack(id: string, suppressed = false): MediaStreamTrack {
  return {
    id,
    kind: 'audio',
    readyState: 'live',
    getSettings: () => ({ suppressLocalAudioPlayback: suppressed }),
  } as unknown as MediaStreamTrack;
}

function makeParticipant(overrides: Partial<ParticipantInfo>): ParticipantInfo {
  return {
    identity: 'u1@home',
    userId: 'u1',
    username: 'user',
    homeUserId: null,
    isMuted: false,
    isDeafened: false,
    isCameraOn: false,
    isScreenSharing: true,
    isLocal: false,
    audioTrack: null,
    videoTrack: null,
    screenTrack: null,
    screenAudioTrack: null,
    hasScreenAudioPublication: true,
    lkVideoTrack: null,
    lkScreenTrack: null,
    cachedUser: null,
    ...overrides,
  };
}

beforeEach(() => {
  playerCalls.length = 0;
  nativeMocks.captureId = null;
  nativeMocks.localGainSupported = false;
  nativeMocks.setLocalGain.mockReset();
  useVoiceStore.setState({
    ...useVoiceStore.getInitialState(),
    participants: [],
    watchingStreams: new Set(),
    streamVolumes: new Map(),
    streamMutes: new Map(),
    speakingParticipantIds: new Set(),
    outputVolume: 100,
    isDeafened: false,
    localStreamVolume: 100,
    localStreamMuted: false,
    localStreamAudioMode: 'none',
    localStreamDuckingActive: false,
    streamAttenuationEnabled: true,
    streamAttenuationStrength: 60,
    streamAttenuationOnSelf: true,
  });
});

afterEach(cleanup);

describe('GlobalAudioRenderer local & remote stream audio control', () => {
  it('monitors suppressed browser-tab audio locally for the sharer with perceptual volume and ducking', () => {
    const localTabTrack = makeAudioTrack('tab-audio-1', true);
    useVoiceStore.setState({
      participants: [
        makeParticipant({ identity: 'me@home', userId: 'me', isLocal: true, screenAudioTrack: localTabTrack }),
        makeParticipant({ identity: 'friend@home', userId: 'friend', isLocal: false }),
      ],
      localStreamVolume: 50,
      speakingParticipantIds: new Set(['friend@home']),
    });

    render(<GlobalAudioRenderer />);

    expect(useVoiceStore.getState().localStreamAudioMode).toBe('browser-tab');
    expect(useVoiceStore.getState().localStreamDuckingActive).toBe(true);
    const call = playerCalls.find((c) => c.track === localTabTrack);
    expect(call).toBeDefined();
    expect(call!.volume).toBeCloseTo(0.287, 2); // 50% perceptual taper
    expect(call!.duck).toBeCloseTo(0.1445, 2); // 60% strength -> -16.8 dB linear gain
    expect(call!.muted).toBe(false);
  });

  it('modulates Windows native loopback local gain for the sharer and restores 1 on unmount', () => {
    const nativeTrack = makeAudioTrack('native-audio-1', false);
    nativeMocks.captureId = 42;
    nativeMocks.localGainSupported = true;

    useVoiceStore.setState({
      participants: [
        makeParticipant({ identity: 'me@home', userId: 'me', isLocal: true, screenAudioTrack: nativeTrack }),
        makeParticipant({ identity: 'friend@home', userId: 'friend', isLocal: false }),
      ],
      localStreamVolume: 100,
      speakingParticipantIds: new Set(['friend@home']),
    });

    const { unmount } = render(<GlobalAudioRenderer />);

    expect(useVoiceStore.getState().localStreamAudioMode).toBe('desktop-native');
    expect(useVoiceStore.getState().localStreamDuckingActive).toBe(true);
    expect(nativeMocks.setLocalGain).toHaveBeenCalledWith(nativeTrack, expect.closeTo(0.1445, 2));

    unmount();
    expect(nativeMocks.setLocalGain).toHaveBeenLastCalledWith(nativeTrack, 1);
  });

  it('applies perceptual volume scaling and dB ducking to remote screen streams', () => {
    const remoteStreamTrack = makeAudioTrack('remote-stream-1', false);
    useVoiceStore.setState({
      participants: [
        makeParticipant({ identity: 'bob@home', userId: 'bob', isLocal: false, screenAudioTrack: remoteStreamTrack }),
      ],
      watchingStreams: new Set(['bob']),
      streamVolumes: new Map([['bob', 50]]),
      speakingParticipantIds: new Set(['bob@home']),
    });

    render(<GlobalAudioRenderer />);

    const call = playerCalls.find((c) => c.track === remoteStreamTrack);
    expect(call).toBeDefined();
    expect(call!.volume).toBeCloseTo(0.287, 2);
    expect(call!.duck).toBeCloseTo(0.1445, 2);
    expect(useVoiceStore.getState().mediaDuck).toBeCloseTo(0.448, 3); // perceptual player duck for YouTube Watch Party
  });
});

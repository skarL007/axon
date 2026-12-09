import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useLocalScreenSignal } from './useLocalScreenSignal';
import { useVoiceStore } from '../stores/voiceStore';
import { IDLE_SIGNAL, SIGNAL_SILENCE_MS } from '../utils/screenShareSignal';

const audio = vi.hoisted(() => ({
  level: 0,
  disconnectSource: vi.fn(),
  disconnectAnalyser: vi.fn(),
  createSource: vi.fn(),
}));

vi.mock('../audio/AudioManager', () => ({
  AudioManager: {
    getInstance: () => ({
      ensureContext: () => ({
        state: 'running',
        resume: vi.fn(),
        createMediaStreamSource: (...args: unknown[]) => {
          audio.createSource(...args);
          return { connect: vi.fn(), disconnect: audio.disconnectSource };
        },
        createAnalyser: () => ({
          fftSize: 0,
          connect: vi.fn(),
          disconnect: audio.disconnectAnalyser,
          getFloatTimeDomainData: (buffer: Float32Array) => buffer.fill(audio.level),
        }),
      }),
    }),
  },
}));

class FakeMediaStream {
  constructor(public tracks: unknown[]) {}
}

function liveTrack(): MediaStreamTrack {
  return { readyState: 'live' } as unknown as MediaStreamTrack;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  vi.stubGlobal('MediaStream', FakeMediaStream);
  audio.level = 0;
  audio.disconnectSource.mockClear();
  audio.disconnectAnalyser.mockClear();
  audio.createSource.mockClear();
  useVoiceStore.setState({ screenShareSignal: IDLE_SIGNAL });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('useLocalScreenSignal', () => {
  it('stays idle without a screen audio track and builds no audio nodes', () => {
    renderHook(() => useLocalScreenSignal(null, null));
    expect(useVoiceStore.getState().screenShareSignal).toEqual(IDLE_SIGNAL);
    expect(audio.createSource).not.toHaveBeenCalled();
  });

  it('reports signal once the track carries sound', () => {
    audio.level = 0.2;
    renderHook(() => useLocalScreenSignal(liveTrack(), 'browser'));
    vi.advanceTimersByTime(500);
    expect(useVoiceStore.getState().screenShareSignal).toEqual({ state: 'signal', silentSec: 0, surface: 'browser' });
  });

  it('reports silent, with the surface, after 8 s of nothing', () => {
    renderHook(() => useLocalScreenSignal(liveTrack(), 'monitor'));
    vi.advanceTimersByTime(SIGNAL_SILENCE_MS + 250);
    expect(useVoiceStore.getState().screenShareSignal).toMatchObject({ state: 'silent', surface: 'monitor' });
  });

  it('releases the nodes and the timer when the share ends', () => {
    const { unmount } = renderHook(() => useLocalScreenSignal(liveTrack(), 'monitor'));
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
    expect(audio.disconnectSource).toHaveBeenCalledTimes(1);
    expect(audio.disconnectAnalyser).toHaveBeenCalledTimes(1);
    expect(useVoiceStore.getState().screenShareSignal).toEqual(IDLE_SIGNAL);
  });
});

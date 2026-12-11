import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useVoiceStore } from '../stores/voiceStore';
import {
  captureScreenShareWithoutAudio,
  desktopAudioRoute,
  resetDesktopAudioRouteForTests,
  stageScreenCapture,
} from './screenShare';

const native = vi.hoisted(() => ({
  nativeSystemAudioSupported: vi.fn(() => true),
  captureNativeSystemAudio: vi.fn(),
}));
vi.mock('./nativeSystemAudio', () => native);
vi.mock('./hwOverdrive', () => ({ activate: vi.fn(), deactivate: vi.fn() }));
vi.mock('../audio/AudioManager', () => ({
  AudioManager: { getInstance: () => ({ setInputVolume: vi.fn() }) },
}));

type FakeTrack = { kind: 'video' | 'audio'; readyState: 'live'; contentHint: string; stop: ReturnType<typeof vi.fn> };

function makeTrack(kind: FakeTrack['kind']): FakeTrack {
  return { kind, readyState: 'live', contentHint: '', stop: vi.fn() };
}

function makeStream(video = makeTrack('video')) {
  const tracks: FakeTrack[] = [video];
  return {
    getTracks: () => tracks,
    getVideoTracks: () => tracks.filter((t) => t.kind === 'video'),
    getAudioTracks: () => tracks.filter((t) => t.kind === 'audio'),
    addTrack: (t: FakeTrack) => { tracks.push(t); },
  } as unknown as MediaStream;
}

let outputChannels = 8;
const preselectScreenSource = vi.fn().mockResolvedValue(undefined);

beforeEach(() => {
  vi.clearAllMocks();
  resetDesktopAudioRouteForTests();
  native.nativeSystemAudioSupported.mockReturnValue(true);
  outputChannels = 8;
  vi.stubGlobal('AudioContext', class {
    destination = { maxChannelCount: outputChannels };
    close() { return Promise.resolve(); }
  });
  Object.defineProperty(navigator, 'userAgentData', { configurable: true, value: { platform: 'Windows' } });
  (window as unknown as { backspace: Partial<BackspaceElectronAPI> }).backspace = {
    platform: 'win32',
    preselectScreenSource,
  };
  useVoiceStore.setState({
    ...useVoiceStore.getInitialState(),
    screenShareConfig: { ...useVoiceStore.getInitialState().screenShareConfig, shareAudio: true },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'userAgentData');
  Reflect.deleteProperty(window, 'backspace');
});

describe('desktop system-audio route', () => {
  it('prefers the native PID-isolated helper on both stereo and surround outputs when available', () => {
    expect(desktopAudioRoute(true)).toBe('native');
    outputChannels = 2;
    expect(desktopAudioRoute(true)).toBe('native');
    expect(desktopAudioRoute(false)).toBe('none');
  });

  it('keeps the loopback on builds without the native helper, whatever the output', () => {
    native.nativeSystemAudioSupported.mockReturnValue(false);
    expect(desktopAudioRoute(true)).toBe('loopback');
  });

  it('adds the native track to a picture-only capture and forwards sourceId', async () => {
    const audio = makeTrack('audio');
    native.captureNativeSystemAudio.mockResolvedValue(audio);
    const getDisplayMedia = vi.fn().mockResolvedValue(makeStream());
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia } });

    const stream = await stageScreenCapture({ nativeAudio: true, sourceId: 'window:7788:0' });

    expect(getDisplayMedia).toHaveBeenCalledTimes(1);
    expect(native.captureNativeSystemAudio).toHaveBeenCalledWith({ sourceId: 'window:7788:0' });
    expect(stream.getAudioTracks()).toEqual([audio]);
  });

  it('leaves the capture video-only when the native capture cannot start', async () => {
    native.captureNativeSystemAudio.mockRejectedValue(new DOMException('no device', 'NotReadableError'));
    const getDisplayMedia = vi.fn().mockResolvedValue(makeStream());
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia } });

    const stream = await stageScreenCapture({ nativeAudio: true, sourceId: 'screen:0:0' });

    expect(stream.getAudioTracks()).toEqual([]);
    expect(stream.getVideoTracks()).toHaveLength(1);
  });

  it('re-stages with native capture and falls back to loopback only when helper is absent', async () => {
    outputChannels = 2;
    expect(desktopAudioRoute(true)).toBe('native');
    const audio = makeTrack('audio');
    native.captureNativeSystemAudio.mockResolvedValue(audio);
    const getDisplayMedia = vi.fn().mockResolvedValue(makeStream());
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia } });

    const stream = await captureScreenShareWithoutAudio('screen:0:0', { nativeAudio: true });

    expect(preselectScreenSource).toHaveBeenCalledWith('screen:0:0', false);
    expect(native.captureNativeSystemAudio).toHaveBeenCalledWith({ sourceId: 'screen:0:0' });
    expect(stream.getAudioTracks()).toEqual([audio]);
    expect(desktopAudioRoute(true)).toBe('native');
  });

  it('replans picture-only without the native capture unless asked', async () => {
    const getDisplayMedia = vi.fn().mockResolvedValue(makeStream());
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia } });

    const stream = await captureScreenShareWithoutAudio('screen:0:0');

    expect(native.captureNativeSystemAudio).not.toHaveBeenCalled();
    expect(stream.getAudioTracks()).toEqual([]);
  });
});

describe('desktop surround outputs, screen and window', () => {
  it.each([6, 8])('goes native on a %i-channel output', (channels) => {
    outputChannels = channels;
    expect(desktopAudioRoute(true)).toBe('native');
  });

  it.each([
    ['a whole screen', 'screen:0:0', 6],
    ['a whole screen', 'screen:1:0', 8],
    ['a window', 'window:4242:0', 6],
    ['a window', 'window:4242:0', 8],
  ])('shares %s (%s) with the native downmix on a %i-channel output', async (_kind, sourceId, channels) => {
    outputChannels = channels;
    const audio = makeTrack('audio');
    native.captureNativeSystemAudio.mockResolvedValue(audio);
    const getDisplayMedia = vi.fn().mockResolvedValue(makeStream());
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia } });

    // The route is decided by the output, never by the kind of source: the
    // picture is requested without the loopback, the native track is added.
    expect(desktopAudioRoute(true)).toBe('native');
    await preselectScreenSource(sourceId, desktopAudioRoute(true) === 'loopback');
    const stream = await stageScreenCapture({ nativeAudio: true });

    expect(preselectScreenSource).toHaveBeenCalledWith(sourceId, false);
    expect(stream.getVideoTracks()).toHaveLength(1);
    expect(stream.getAudioTracks()).toEqual([audio]);
  });

  it('keeps the picture, with no sound, when the native capture fails on a window', async () => {
    outputChannels = 8;
    native.captureNativeSystemAudio.mockRejectedValue(new DOMException('helper missing', 'NotSupportedError'));
    const getDisplayMedia = vi.fn().mockResolvedValue(makeStream());
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia } });

    const stream = await captureScreenShareWithoutAudio('window:4242:0', { nativeAudio: true });

    expect(stream.getVideoTracks()).toHaveLength(1);
    expect(stream.getAudioTracks()).toEqual([]);
    // Only native-absent builds use Chromium loopback; native-capable builds stay on native.
    outputChannels = 2;
    expect(desktopAudioRoute(true)).toBe('native');
    native.nativeSystemAudioSupported.mockReturnValue(false);
    expect(desktopAudioRoute(true)).toBe('loopback');
  });
});

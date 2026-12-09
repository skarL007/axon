import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useVoiceStore } from '../stores/voiceStore';
import { stageScreenCapture } from './screenShare';

vi.mock('./hwOverdrive', () => ({ activate: vi.fn(), deactivate: vi.fn() }));
vi.mock('../audio/AudioManager', () => ({
  AudioManager: { getInstance: () => ({ setInputVolume: vi.fn() }) },
}));

function makeStream(): MediaStream {
  const video = { kind: 'video', readyState: 'live', contentHint: '', stop: vi.fn() };
  return { getTracks: () => [video], getVideoTracks: () => [video], getAudioTracks: () => [] } as unknown as MediaStream;
}

function stubDisplayMedia(supported: Record<string, boolean>) {
  const getDisplayMedia = vi.fn().mockResolvedValue(makeStream());
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getDisplayMedia, getSupportedConstraints: () => supported },
  });
  return getDisplayMedia;
}

beforeEach(() => {
  vi.clearAllMocks();
  useVoiceStore.setState({
    ...useVoiceStore.getInitialState(),
    screenShareConfig: { ...useVoiceStore.getInitialState().screenShareConfig, shareAudio: true },
  });
});

afterEach(() => {
  Reflect.deleteProperty(navigator, 'mediaDevices');
});

describe('tab-with-sound intent (a link a protected service refused)', () => {
  it('opens the picker on Tabs and asks for audio, even when the system loopback is expected to work', async () => {
    const getDisplayMedia = stubDisplayMedia({ suppressLocalAudioPlayback: true });

    await stageScreenCapture({ tabAudio: true });

    const constraints = getDisplayMedia.mock.calls[0]![0] as DisplayMediaStreamOptions;
    expect(constraints.audio).toBeTruthy();
    expect((constraints.video as MediaTrackConstraints).displaySurface).toBe('browser');
  });

  it('asks for no tab audio from a browser that cannot capture display audio', async () => {
    const getDisplayMedia = stubDisplayMedia({});

    await stageScreenCapture({ tabAudio: true });

    const constraints = getDisplayMedia.mock.calls[0]![0] as DisplayMediaStreamOptions;
    expect(constraints.audio).toBeFalsy();
    expect((constraints.video as MediaTrackConstraints).displaySurface).toBeUndefined();
  });
});

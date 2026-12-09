import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AudioPresets, BackupCodecPolicy, Track } from 'livekit-client';
import { useVoiceStore } from '../stores/voiceStore';
import { useUIStore } from '../stores/uiStore';
import i18n from '../i18n';
import {
  buildScreenShareOptions,
  capturedSystemAudio,
  planBrowserCapture,
  refreshSystemAudioVerdict,
  refusedLoopbackChoice,
  getPublishedScreenShareCodec,
  publishScreenShare,
  stageScreenCapture,
  stopScreenShare,
} from './screenShare';
import { browserCanCaptureDisplayAudio, windowsDefaultOutputChannels } from './systemAudioLoopback';

const sdp = vi.hoisted(() => ({ activate: vi.fn(), deactivate: vi.fn() }));
const internals = vi.hoisted(() => ({ getPublisherPC: vi.fn(), getMediaStreamTrack: vi.fn() }));
vi.mock('./hwOverdrive', () => sdp);
vi.mock('../audio/AudioManager', () => ({
  AudioManager: { getInstance: () => ({ setInputVolume: vi.fn() }) },
}));
vi.mock('./streamHostLimits', () => ({
  getStreamHostLimits: () => ({
    minBitrateKbps: 500,
    maxBitrateKbps: 20_000,
    allowCustomBitrate: true,
    bitrateMatrixOverrides: null,
    allowedResolutions: [540, 720, 1080, 1440, 2160, 'native'],
    allowedFramerates: [30, 45, 60, 75, 90, 120],
  }),
}));
vi.mock('./livekitInternals', () => internals);

type FakeTrack = {
  kind: 'video' | 'audio';
  readyState: 'live';
  contentHint: string;
  stop: ReturnType<typeof vi.fn>;
};

function makeTrack(kind: FakeTrack['kind']): FakeTrack {
  return { kind, readyState: 'live', contentHint: '', stop: vi.fn() };
}

function makeVideoTrack(id = 'screen-video') {
  return {
    ...makeTrack('video'),
    id,
    applyConstraints: vi.fn().mockResolvedValue(undefined),
    getSettings: vi.fn(() => ({ width: 2560, height: 1440 })),
  };
}

function makeStream(video = makeTrack('video'), audio?: FakeTrack) {
  const tracks = [video, ...(audio ? [audio] : [])];
  return {
    getTracks: () => tracks,
    getVideoTracks: () => [video],
    getAudioTracks: () => audio ? [audio] : [],
  } as unknown as MediaStream;
}

function fakeRoom() {
  return {
    localParticipant: {
      publishTrack: vi.fn().mockResolvedValue({}),
      unpublishTrack: vi.fn().mockResolvedValue(undefined),
      getTrackPublication: vi.fn(),
      getTrackPublications: vi.fn(() => []),
    },
  } as any;
}

function attachPublishedSender(
  room: ReturnType<typeof fakeRoom>,
  video: ReturnType<typeof makeVideoTrack>,
  reports: Array<[string, Record<string, unknown>]>,
) {
  const publicationTrack = { mediaStreamTrack: video };
  const publication = { source: Track.Source.ScreenShare, track: publicationTrack };
  room.localParticipant.getTrackPublications.mockReturnValue([publication]);
  const sender = {
    track: { id: video.id },
    getParameters: vi.fn(() => ({ encodings: [{ active: true }] })),
    setParameters: vi.fn().mockResolvedValue(undefined),
    getStats: vi.fn().mockResolvedValue(new Map(reports)),
  };
  internals.getPublisherPC.mockReturnValue({ getSenders: vi.fn(() => [sender]) });
  internals.getMediaStreamTrack.mockImplementation((track) => track.mediaStreamTrack);
  return sender;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  internals.getPublisherPC.mockReturnValue(null);
  internals.getMediaStreamTrack.mockReturnValue(null);
  localStorage.clear();
  useVoiceStore.setState({
    ...useVoiceStore.getInitialState(),
    screenShareConfig: {
      height: 1440,
      fps: 60,
      mode: 'gaming',
      customBitrateKbps: 18_000,
      shareAudio: true,
      codec: 'vp9',
    },
  });
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe('screen-share media options', () => {
  it('publishes VP9 directly without enabling the H.264 SDP hook', async () => {
    const room = fakeRoom();
    const video = makeVideoTrack();
    attachPublishedSender(room, video, [
      ['codec-vp9', { id: 'codec-vp9', type: 'codec', mimeType: 'video/VP9' }],
      ['outbound-vp9', {
        id: 'outbound-vp9', type: 'outbound-rtp', kind: 'video', codecId: 'codec-vp9', bytesSent: 100,
      }],
    ]);

    await publishScreenShare(room, makeStream(video));
    await vi.advanceTimersByTimeAsync(0);

    expect(room.localParticipant.publishTrack).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ source: Track.Source.ScreenShare, videoCodec: 'vp9' }),
    );
    expect(getPublishedScreenShareCodec()).toBe('vp9');
    expect(sdp.activate).not.toHaveBeenCalled();
    expect(sdp.deactivate).not.toHaveBeenCalled();
  });

  it('uses the persisted codec on the first publication and keeps it after stop', async () => {
    const room = fakeRoom();
    const video = makeVideoTrack();
    attachPublishedSender(room, video, [
      ['codec-h264', { id: 'codec-h264', type: 'codec', mimeType: 'video/H264' }],
      ['outbound-h264', {
        id: 'outbound-h264', type: 'outbound-rtp', kind: 'video', codecId: 'codec-h264',
        bytesSent: 100, encoderImplementation: 'VideoToolbox',
      }],
    ]);
    useVoiceStore.getState().setScreenShareConfig({ codec: 'h264' });

    await publishScreenShare(room, makeStream(video));
    await vi.advanceTimersByTimeAsync(0);
    expect(room.localParticipant.publishTrack).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ videoCodec: 'h264' }),
    );
    expect(getPublishedScreenShareCodec()).toBe('h264');
    expect(sdp.activate).toHaveBeenCalledOnce();
    expect(sdp.deactivate).toHaveBeenCalledOnce();

    await stopScreenShare(room);
    expect(getPublishedScreenShareCodec()).toBeNull();
    expect(useVoiceStore.getState().screenShareConfig.codec).toBe('h264');
    const persisted = JSON.parse(localStorage.getItem('backspace-voice-settings') ?? '{}');
    expect(persisted.state.screenShareConfig.codec).toBe('h264');
  });

  it('requests unprocessed stereo capture and publishes stereo music audio', async () => {
    const video = makeTrack('video');
    const audio = makeTrack('audio');
    const stream = makeStream(video, audio);
    const getDisplayMedia = vi.fn().mockResolvedValue(stream);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getDisplayMedia },
    });

    await stageScreenCapture();
    expect(getDisplayMedia).toHaveBeenCalledWith(expect.objectContaining({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 2,
      },
      systemAudio: 'include',
    }));

    const room = fakeRoom();
    await publishScreenShare(room, stream);
    expect(room.localParticipant.publishTrack).toHaveBeenCalledWith(
      audio,
      expect.objectContaining({
        source: Track.Source.ScreenShareAudio,
        audioPreset: AudioPresets.musicHighQualityStereo,
        dtx: false,
        red: false,
        forceStereo: true,
      }),
    );
  });

  it('keeps the measured Gaming/Text adaptation and dynacast-managed VP8 backup without the ignored minBitrate member', () => {
    const base = useVoiceStore.getState().screenShareConfig;
    const gaming = buildScreenShareOptions({ ...base, mode: 'gaming' });
    const text = buildScreenShareOptions({ ...base, mode: 'text' });

    expect(gaming.contentHint).toBe('motion');
    expect(gaming.overdrive.degradationPreference).toBe('balanced');
    expect(text.contentHint).toBe('detail');
    expect(text.overdrive.degradationPreference).toBe('maintain-resolution');
    expect(gaming.publish.backupCodecPolicy).toBe(BackupCodecPolicy.SIMULCAST);
    expect(gaming.overdrive).not.toHaveProperty('minBitrate');
  });

  it('retries until the screen-share sender is ready and reasserts the ceiling at five seconds', async () => {
    const video = makeVideoTrack();
    const publicationTrack = { mediaStreamTrack: video };
    const publication = { source: Track.Source.ScreenShare, track: publicationTrack };
    const room = fakeRoom();
    room.localParticipant.getTrackPublications.mockReturnValue([publication]);

    const sender = {
      track: { id: video.id },
      getParameters: vi.fn(() => ({ encodings: [{ active: true }] })),
      setParameters: vi.fn().mockResolvedValue(undefined),
    };
    const peerConnection = { getSenders: vi.fn((): typeof sender[] => []) };
    internals.getPublisherPC.mockReturnValue(peerConnection);
    internals.getMediaStreamTrack.mockImplementation((track) => track.mediaStreamTrack);

    await publishScreenShare(room, makeStream(video));
    await vi.advanceTimersByTimeAsync(0);
    expect(sender.setParameters).not.toHaveBeenCalled();

    peerConnection.getSenders.mockReturnValue([sender]);
    await vi.advanceTimersByTimeAsync(250);
    expect(sender.setParameters).toHaveBeenCalledOnce();
    expect(video.applyConstraints).toHaveBeenCalledOnce();
    expect(sender.setParameters).toHaveBeenLastCalledWith(expect.objectContaining({
      encodings: [expect.objectContaining({ maxBitrate: 18_000_000, maxFramerate: 60 })],
      degradationPreference: 'balanced',
    }));

    await vi.advanceTimersByTimeAsync(4750);
    expect(sender.setParameters).toHaveBeenCalledTimes(2);
    expect(video.applyConstraints).toHaveBeenCalledOnce();
  });

  it('retries an empty placeholder encoding and continues when capture constraints fail', async () => {
    const video = makeVideoTrack();
    video.applyConstraints.mockRejectedValue(new DOMException('unsupported', 'OverconstrainedError'));
    const publicationTrack = { mediaStreamTrack: video };
    const publication = { source: Track.Source.ScreenShare, track: publicationTrack };
    const room = fakeRoom();
    room.localParticipant.getTrackPublications.mockReturnValue([publication]);
    let encodings: RTCRtpEncodingParameters[] = [{}];
    const sender = {
      track: { id: video.id },
      getParameters: vi.fn(() => ({ encodings })),
      setParameters: vi.fn().mockResolvedValue(undefined),
      getStats: vi.fn().mockResolvedValue(new Map()),
    };
    internals.getPublisherPC.mockReturnValue({ getSenders: vi.fn(() => [sender]) });
    internals.getMediaStreamTrack.mockImplementation((track) => track.mediaStreamTrack);
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    await publishScreenShare(room, makeStream(video));
    await vi.advanceTimersByTimeAsync(0);
    expect(sender.setParameters).not.toHaveBeenCalled();

    encodings = [{ active: true }];
    await vi.advanceTimersByTimeAsync(250);
    expect(sender.setParameters).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(4750);
    expect(sender.setParameters).toHaveBeenCalledTimes(2);
    expect(video.applyConstraints).toHaveBeenCalledOnce();
  });

  it('retries negotiated-codec inspection until the sender appears', async () => {
    const video = makeVideoTrack();
    const publicationTrack = { mediaStreamTrack: video };
    const publication = { source: Track.Source.ScreenShare, track: publicationTrack };
    const room = fakeRoom();
    room.localParticipant.getTrackPublications.mockReturnValue([publication]);
    const sender = {
      track: { id: video.id },
      getParameters: vi.fn(() => ({ encodings: [{ active: true }] })),
      setParameters: vi.fn().mockResolvedValue(undefined),
      getStats: vi.fn().mockResolvedValue(new Map([
        ['codec-vp9', { id: 'codec-vp9', type: 'codec', mimeType: 'video/VP9' }],
        ['outbound-vp9', {
          id: 'outbound-vp9', type: 'outbound-rtp', kind: 'video', codecId: 'codec-vp9', bytesSent: 100,
        }],
      ])),
    };
    const peerConnection = { getSenders: vi.fn((): typeof sender[] => []) };
    internals.getPublisherPC.mockReturnValue(peerConnection);
    internals.getMediaStreamTrack.mockImplementation((track) => track.mediaStreamTrack);

    await publishScreenShare(room, makeStream(video));
    await vi.advanceTimersByTimeAsync(0);
    expect(getPublishedScreenShareCodec()).toBeNull();

    peerConnection.getSenders.mockReturnValue([sender]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(getPublishedScreenShareCodec()).toBe('vp9');
  });

  it('warns with localized copy when H264 falls back to OpenH264 software encoding', async () => {
    useVoiceStore.getState().setScreenShareConfig({ codec: 'h264' });
    const video = makeVideoTrack();
    const room = fakeRoom();
    attachPublishedSender(room, video, [
      ['codec-h264', { id: 'codec-h264', type: 'codec', mimeType: 'video/H264' }],
      ['codec-vp8', { id: 'codec-vp8', type: 'codec', mimeType: 'video/VP8' }],
      ['outbound-h264', {
        id: 'outbound-h264', type: 'outbound-rtp', kind: 'video', codecId: 'codec-h264',
        bytesSent: 100, encoderImplementation: 'OpenH264',
      }],
      ['outbound-vp8', {
        id: 'outbound-vp8', type: 'outbound-rtp', kind: 'video', codecId: 'codec-vp8',
        bytesSent: 0, encoderImplementation: 'libvpx',
      }],
    ]);
    const addToast = vi.spyOn(useUIStore.getState(), 'addToast');

    await publishScreenShare(room, makeStream(video));
    await vi.advanceTimersByTimeAsync(0);

    expect(getPublishedScreenShareCodec()).toBe('h264');
    expect(addToast).toHaveBeenCalledWith(
      i18n.t('voice:streamSettings.softwareH264Fallback'),
      'warning',
      8000,
    );
  });

  it('migrates older saved settings to VP9 once and persists subsequent choices', async () => {
    localStorage.setItem('backspace-voice-settings', JSON.stringify({
      version: 13,
      state: {
        screenShareConfig: {
          height: 1080,
          fps: 30,
          mode: 'text',
          customBitrateKbps: null,
          shareAudio: false,
        },
      },
    }));

    await useVoiceStore.persist.rehydrate();
    expect(useVoiceStore.getState().screenShareConfig.codec).toBe('vp9');

    useVoiceStore.getState().setScreenShareConfig({ codec: 'h264' });
    await useVoiceStore.persist.rehydrate();
    expect(useVoiceStore.getState().screenShareConfig.codec).toBe('h264');
  });

  it('gives the audio back to a browser whose old fallback switched it off on a refused loopback', async () => {
    localStorage.setItem('backspace-voice-settings', JSON.stringify({
      version: 15,
      state: {
        screenShareConfig: {
          height: 1080, fps: 30, mode: 'text', customBitrateKbps: null, shareAudio: false, codec: 'vp9',
        },
        screenShareAudioUnavailable: true,
      },
    }));

    await useVoiceStore.persist.rehydrate();
    expect(useVoiceStore.getState().screenShareConfig.shareAudio).toBe(true);
    expect(useVoiceStore.getState().screenShareAudioUnavailable).toBe(true);
  });

  it('drops audio with one video-only retry when the audio request fails', async () => {
    const video = makeTrack('video');
    const videoStream = makeStream(video);
    const addToast = vi.spyOn(useUIStore.getState(), 'addToast');
    const getDisplayMedia = vi.fn()
      .mockRejectedValueOnce(new TypeError('audio constraint dictionary is not supported'))
      .mockResolvedValueOnce(videoStream);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getDisplayMedia },
    });

    const result = await stageScreenCapture();
    expect(result).toBe(videoStream);
    // Exactly two prompts: the audio attempt, then one video-only retry. The
    // old chain re-asked for audio and reopened the picker up to three times —
    // users saw the selection screen "loop".
    expect(getDisplayMedia).toHaveBeenCalledTimes(2);
    expect(getDisplayMedia).toHaveBeenLastCalledWith(expect.objectContaining({
      audio: false,
    }));
    expect(addToast).toHaveBeenCalledWith(
      i18n.t('voice:screenPicker.audioLoopbackFailed'),
      'warning',
      9000,
    );
    // The toggle matches what will be published: no sound.
    expect(useVoiceStore.getState().screenShareConfig.shareAudio).toBe(false);
  });

  it('retries a refused loopback (NotReadableError) on tabs with their audio, never System Audio again', async () => {
    const tabStream = makeStream(makeTrack('video'), makeTrack('audio'));
    const getDisplayMedia = vi.fn()
      .mockRejectedValueOnce(new DOMException('Could not start audio source', 'NotReadableError'))
      .mockResolvedValueOnce(tabStream);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getDisplayMedia },
    });

    const result = await stageScreenCapture();
    expect(result).toBe(tabStream);
    expect(getDisplayMedia).toHaveBeenCalledTimes(2);
    expect(getDisplayMedia.mock.calls[1][0]).toMatchObject({
      audio: expect.objectContaining({ channelCount: 2, echoCancellation: false }),
      systemAudio: 'exclude',
      video: expect.objectContaining({ displaySurface: 'browser' }),
    });
    // Only the loopback failed: the sound stays on, and the refusal is remembered.
    expect(useVoiceStore.getState().screenShareConfig.shareAudio).toBe(true);
    expect(useVoiceStore.getState().screenShareAudioUnavailable).toBe(true);
  });

  it('opens straight on tabs with their audio once this browser refused the loopback', async () => {
    useVoiceStore.getState().setScreenShareAudioUnavailable(true);
    const getDisplayMedia = vi.fn().mockResolvedValue(makeStream(makeTrack('video')));
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getDisplayMedia },
    });

    await stageScreenCapture();

    expect(getDisplayMedia).toHaveBeenCalledTimes(1);
    expect(getDisplayMedia.mock.calls[0][0]).toMatchObject({
      audio: expect.objectContaining({ channelCount: 2, echoCancellation: false }),
      systemAudio: 'exclude',
      video: expect.objectContaining({ displaySurface: 'browser' }),
    });
  });

  describe('reading the Windows default output before the picker opens', () => {
    let outputChannels = 8;
    beforeEach(() => {
      outputChannels = 8;
      vi.stubGlobal('AudioContext', class {
        destination = { maxChannelCount: outputChannels };
        close() { return Promise.resolve(); }
      });
      Object.defineProperty(navigator, 'userAgentData', { configurable: true, value: { platform: 'Windows' } });
    });
    afterEach(() => {
      vi.unstubAllGlobals();
      Reflect.deleteProperty(navigator, 'userAgentData');
    });

    function installPicker() {
      const getDisplayMedia = vi.fn().mockResolvedValue(makeStream(makeTrack('video')));
      Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia } });
      return getDisplayMedia;
    }

    it('opens straight on tabs with a surround output, without a failing System Audio picker first', async () => {
      const getDisplayMedia = installPicker();

      await stageScreenCapture();

      expect(getDisplayMedia).toHaveBeenCalledTimes(1);
      expect(getDisplayMedia.mock.calls[0][0]).toMatchObject({
        systemAudio: 'exclude',
        video: expect.objectContaining({ displaySurface: 'browser' }),
      });
      expect(useVoiceStore.getState().screenShareAudioUnavailable).toBe(true);
      expect(useVoiceStore.getState().screenShareAudioOutputChannels).toBe(8);
      expect(useVoiceStore.getState().screenShareConfig.shareAudio).toBe(true);
    });

    it('asks for System Audio again once the output is switched to stereo', async () => {
      useVoiceStore.getState().setScreenShareAudioVerdict(true, 8);
      outputChannels = 2;
      const getDisplayMedia = installPicker();

      await stageScreenCapture();

      expect(getDisplayMedia.mock.calls[0][0]).toMatchObject({ systemAudio: 'include' });
      expect(getDisplayMedia.mock.calls[0][0].video).not.toHaveProperty('displaySurface');
      expect(useVoiceStore.getState().screenShareAudioUnavailable).toBe(false);
    });

    it('keeps a refusal seen on an unchanged stereo output, and honours "try again" on an unchanged surround one', async () => {
      outputChannels = 2;
      useVoiceStore.getState().setScreenShareAudioVerdict(true, 2);
      const getDisplayMedia = installPicker();
      await stageScreenCapture();
      expect(getDisplayMedia.mock.calls[0][0]).toMatchObject({ systemAudio: 'exclude' });

      outputChannels = 8;
      useVoiceStore.getState().setScreenShareAudioVerdict(false, 8);
      await stageScreenCapture();
      expect(getDisplayMedia.mock.calls[1][0]).toMatchObject({ systemAudio: 'include' });
    });

    it('records the output a refused loopback was seen on', async () => {
      outputChannels = 2;
      const getDisplayMedia = vi.fn()
        .mockRejectedValueOnce(new DOMException('Could not start audio source', 'NotReadableError'))
        .mockResolvedValueOnce(makeStream(makeTrack('video')));
      Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia } });

      await stageScreenCapture();

      expect(getDisplayMedia).toHaveBeenCalledTimes(2);
      expect(useVoiceStore.getState().screenShareAudioUnavailable).toBe(true);
      expect(useVoiceStore.getState().screenShareAudioOutputChannels).toBe(2);
    });

    it('reads nothing off Windows', () => {
      Object.defineProperty(navigator, 'userAgentData', { configurable: true, value: { platform: 'macOS' } });
      expect(windowsDefaultOutputChannels()).toBeNull();
      expect(refreshSystemAudioVerdict()).toBe(false);
    });

    describe('the user chooses what to share while the loopback is refused', () => {
      it('stereo output: System Audio, and the picker is not steered to tabs', async () => {
        outputChannels = 2;
        const getDisplayMedia = installPicker();

        await stageScreenCapture();

        expect(getDisplayMedia.mock.calls[0][0]).toMatchObject({ systemAudio: 'include' });
        expect(getDisplayMedia.mock.calls[0][0].audio).toEqual(expect.objectContaining({ channelCount: 2 }));
        expect(getDisplayMedia.mock.calls[0][0].video).not.toHaveProperty('displaySurface');
      });

      it('surround output, "entire screen or window": no audio asked and no preference for tabs', async () => {
        useVoiceStore.getState().setScreenShareConfig({ refusedLoopbackChoice: 'screen' });
        const getDisplayMedia = installPicker();

        await stageScreenCapture();

        expect(getDisplayMedia).toHaveBeenCalledTimes(1);
        const request = getDisplayMedia.mock.calls[0][0];
        expect(request.audio).toBe(false);
        expect(request.video).not.toHaveProperty('displaySurface');
        // The preference stays on, so a stereo output brings the sound back by itself.
        expect(useVoiceStore.getState().screenShareConfig.shareAudio).toBe(true);
        expect(useVoiceStore.getState().screenShareAudioUnavailable).toBe(true);
      });

      it('surround output, "one tab": the tab audio and the picker on Tabs', async () => {
        useVoiceStore.getState().setScreenShareConfig({ refusedLoopbackChoice: 'tab' });
        const getDisplayMedia = installPicker();

        await stageScreenCapture();

        expect(getDisplayMedia).toHaveBeenCalledTimes(1);
        expect(getDisplayMedia.mock.calls[0][0]).toMatchObject({
          audio: expect.objectContaining({ channelCount: 2 }),
          systemAudio: 'exclude',
          video: expect.objectContaining({ displaySurface: 'browser' }),
        });
      });

      it('a loopback refused at run time follows the choice: no tab steering after "entire screen or window"', async () => {
        outputChannels = 2;
        useVoiceStore.getState().setScreenShareConfig({ refusedLoopbackChoice: 'screen' });
        const getDisplayMedia = vi.fn()
          .mockRejectedValueOnce(new DOMException('Could not start audio source', 'NotReadableError'))
          .mockResolvedValueOnce(makeStream(makeTrack('video')));
        Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia } });

        await stageScreenCapture();

        expect(getDisplayMedia).toHaveBeenCalledTimes(2);
        expect(getDisplayMedia.mock.calls[1][0].audio).toBe(false);
        expect(getDisplayMedia.mock.calls[1][0].video).not.toHaveProperty('displaySurface');
        expect(useVoiceStore.getState().screenShareConfig.shareAudio).toBe(true);
        expect(useVoiceStore.getState().screenShareAudioUnavailable).toBe(true);
      });

      it('remembers the choice across reloads', async () => {
        useVoiceStore.getState().setScreenShareConfig({ refusedLoopbackChoice: 'screen' });
        await useVoiceStore.persist.rehydrate();
        expect(refusedLoopbackChoice(useVoiceStore.getState().screenShareConfig)).toBe('screen');

        useVoiceStore.getState().setScreenShareConfig({ refusedLoopbackChoice: 'tab' });
        await useVoiceStore.persist.rehydrate();
        expect(refusedLoopbackChoice(useVoiceStore.getState().screenShareConfig)).toBe('tab');
      });

      it('ignores an invalid persisted choice and uses the default', async () => {
        localStorage.setItem('backspace-voice-settings', JSON.stringify({
          version: 17,
          state: { screenShareConfig: { height: 1080, fps: 30, mode: 'text', customBitrateKbps: null, shareAudio: true, codec: 'vp9', refusedLoopbackChoice: 'bogus' } },
        }));
        await useVoiceStore.persist.rehydrate();
        expect(refusedLoopbackChoice(useVoiceStore.getState().screenShareConfig)).toBe('tab');
      });

      it('tab choice and a loopback refused at run time on a stereo output: second picker on Tabs with audio', async () => {
        outputChannels = 2;
        useVoiceStore.getState().setScreenShareConfig({ refusedLoopbackChoice: 'tab' });
        const getDisplayMedia = vi.fn()
          .mockRejectedValueOnce(new DOMException('Could not start audio source', 'NotReadableError'))
          .mockResolvedValueOnce(makeStream(makeTrack('video')));
        Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia } });

        await stageScreenCapture();

        expect(getDisplayMedia.mock.calls[0][0].video).not.toHaveProperty('displaySurface');
        expect(getDisplayMedia.mock.calls[1][0]).toMatchObject({
          systemAudio: 'exclude',
          video: expect.objectContaining({ displaySurface: 'browser' }),
        });
      });

      it('after the tab attempt fails too, the last picker is open to every surface', async () => {
        useVoiceStore.getState().setScreenShareConfig({ refusedLoopbackChoice: 'tab' });
        const getDisplayMedia = vi.fn()
          .mockRejectedValueOnce(new DOMException('Could not start audio source', 'NotReadableError'))
          .mockResolvedValueOnce(makeStream(makeTrack('video')));
        Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia } });

        await stageScreenCapture();

        expect(getDisplayMedia).toHaveBeenCalledTimes(2);
        expect(getDisplayMedia.mock.calls[0][0].video).toHaveProperty('displaySurface', 'browser');
        expect(getDisplayMedia.mock.calls[1][0].audio).toBe(false);
        expect(getDisplayMedia.mock.calls[1][0].video).not.toHaveProperty('displaySurface');
      });

      it('the desktop app ignores a saved choice: it still asks for the audio the main process answers', async () => {
        Object.defineProperty(window, 'backspace', { configurable: true, value: { platform: 'win32' } });
        try {
          useVoiceStore.getState().setScreenShareConfig({ refusedLoopbackChoice: 'screen' });
          const getDisplayMedia = installPicker();

          await stageScreenCapture();

          const request = getDisplayMedia.mock.calls[0][0];
          expect(request.audio).toEqual(expect.objectContaining({ channelCount: 2 }));
          expect(request).toMatchObject({ systemAudio: 'include' });
          expect(request.video).not.toHaveProperty('displaySurface');
        } finally {
          Reflect.deleteProperty(window, 'backspace');
        }
      });

      it('defaults to the tab behaviour for a config saved before the choice existed', () => {
        expect(useVoiceStore.getState().screenShareConfig.refusedLoopbackChoice).toBeUndefined();
        expect(refusedLoopbackChoice(useVoiceStore.getState().screenShareConfig)).toBe('tab');
      });
    });
  });

  describe('planBrowserCapture', () => {
    it.each([
      // shareAudio, loopbackRefused, choice, audioCapable -> scope, displaySurface
      [true, false, 'tab', true, 'system', undefined],
      [true, false, 'screen', true, 'system', undefined],
      [true, true, 'screen', true, 'none', undefined],
      [true, true, 'tab', true, 'tab', 'browser'],
      [false, true, 'tab', true, 'none', undefined],
      [true, false, 'tab', false, 'none', undefined],
    ] as const)('shareAudio=%s refused=%s choice=%s capable=%s -> %s / %s', (share, refused, choice, capable, scope, surface) => {
      expect(planBrowserCapture(share, refused, choice, capable)).toEqual({ scope, displaySurface: surface });
    });
  });

  describe('detecting display audio support from capability', () => {
    function setSupported(supported: Record<string, boolean> | null) {
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: supported === null ? {} : { getSupportedConstraints: () => supported },
      });
    }

    it('is true where the Screen Capture audio constraints are listed', () => {
      // Chromium lists both.
      setSupported({ suppressLocalAudioPlayback: true, displaySurface: true });
      expect(browserCanCaptureDisplayAudio()).toBe(true);
    });

    it('is false for Safari, which lists displaySurface but captures no screen audio', () => {
      setSupported({ width: true, displaySurface: true });
      expect(browserCanCaptureDisplayAudio()).toBe(false);
    });

    it('is false for Firefox, which lists neither', () => {
      setSupported({ width: true, height: true });
      expect(browserCanCaptureDisplayAudio()).toBe(false);
    });

    it('is true when the browser cannot be asked, so a working control is never disabled', () => {
      setSupported(null);
      expect(browserCanCaptureDisplayAudio()).toBe(true);
    });

    it('asks for no audio at all from a browser that cannot capture it', async () => {
      const getDisplayMedia = vi.fn().mockResolvedValue(makeStream(makeTrack('video')));
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: { getDisplayMedia, getSupportedConstraints: () => ({ width: true }) },
      });

      await stageScreenCapture();

      expect(getDisplayMedia.mock.calls[0][0].audio).toBe(false);
      expect(getDisplayMedia.mock.calls[0][0].video).not.toHaveProperty('displaySurface');
    });
  });

  it('falls back to video only when the tab audio fails too, and stops there', async () => {
    const videoStream = makeStream(makeTrack('video'));
    const getDisplayMedia = vi.fn()
      .mockRejectedValueOnce(new DOMException('Could not start audio source', 'NotReadableError'))
      .mockRejectedValueOnce(new DOMException('Could not start audio source', 'NotReadableError'))
      .mockResolvedValueOnce(videoStream);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getDisplayMedia },
    });

    const result = await stageScreenCapture();
    expect(result).toBe(videoStream);
    expect(getDisplayMedia).toHaveBeenCalledTimes(3);
    expect(getDisplayMedia.mock.calls[2][0]).toMatchObject({ audio: false, systemAudio: 'exclude' });
    expect(useVoiceStore.getState().screenShareConfig.shareAudio).toBe(false);

    // A video-only failure is final: no fourth picker.
    getDisplayMedia.mockReset().mockRejectedValue(new DOMException('Could not start video source', 'NotReadableError'));
    await expect(stageScreenCapture()).rejects.toThrow();
    expect(getDisplayMedia).toHaveBeenCalledTimes(1);
  });

  it('tells a tab capture apart from system audio', () => {
    const tabVideo = { ...makeTrack('video'), getSettings: () => ({ displaySurface: 'browser' }) };
    const screenVideo = { ...makeTrack('video'), getSettings: () => ({ displaySurface: 'monitor' }) };
    expect(capturedSystemAudio(makeStream(tabVideo as never, makeTrack('audio')))).toBe(false);
    expect(capturedSystemAudio(makeStream(screenVideo as never, makeTrack('audio')))).toBe(true);
    expect(capturedSystemAudio(makeStream(screenVideo as never))).toBe(false);
  });

  it('names the 7.1 output device and the stereo/tab way out when the loopback cannot start (NotReadableError)', async () => {
    const addToast = vi.spyOn(useUIStore.getState(), 'addToast');
    const getDisplayMedia = vi.fn()
      .mockRejectedValueOnce(new DOMException('Could not start audio source', 'NotReadableError'))
      .mockResolvedValueOnce(makeStream(makeTrack('video')));
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getDisplayMedia },
    });

    await stageScreenCapture();

    const message = addToast.mock.calls.map((c) => c[0]).find((m) => m === i18n.t('voice:screenPicker.audioLoopbackNotReadable'));
    expect(message).toBe(i18n.t('voice:screenPicker.audioLoopbackNotReadable'));
    expect(message).toMatch(/stereo/i);
    expect(message).toMatch(/tab/i);
    // Not a diagnosis it cannot make for other failures: a TypeError keeps the generic text.
  });

  it('keeps the generic loopback text for failures that are not NotReadableError', async () => {
    const addToast = vi.spyOn(useUIStore.getState(), 'addToast');
    const getDisplayMedia = vi.fn()
      .mockRejectedValueOnce(new TypeError('audio constraint dictionary is not supported'))
      .mockResolvedValueOnce(makeStream(makeTrack('video')));
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getDisplayMedia },
    });

    await stageScreenCapture();

    const texts = addToast.mock.calls.map((c) => c[0]);
    expect(texts).toContain(i18n.t('voice:screenPicker.audioLoopbackFailed'));
    expect(texts).not.toContain(i18n.t('voice:screenPicker.audioLoopbackNotReadable'));
  });

  it('does not ask for audio when the user opted out, even if the platform would fail it', async () => {
    useVoiceStore.getState().setScreenShareConfig({ shareAudio: false });
    const getDisplayMedia = vi.fn().mockResolvedValue(makeStream(makeTrack('video')));
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getDisplayMedia },
    });

    await stageScreenCapture();

    expect(getDisplayMedia).toHaveBeenCalledTimes(1);
    expect(getDisplayMedia.mock.calls[0][0]).toMatchObject({ audio: false, systemAudio: 'exclude' });
  });

  it('does not retry when the failure is not about the audio (user gesture)', async () => {
    const getDisplayMedia = vi.fn()
      .mockRejectedValueOnce(new DOMException('must be handling a user gesture', 'NotAllowedError'))
      .mockResolvedValueOnce(makeStream(makeTrack('video')));
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getDisplayMedia },
    });

    await expect(stageScreenCapture()).rejects.toThrow();
    expect(getDisplayMedia).toHaveBeenCalledTimes(1);
    // The toggle stays as the user set it: nothing was proven impossible.
    expect(useVoiceStore.getState().screenShareConfig.shareAudio).toBe(true);
  });

  it('propagates a picker cancellation without retrying', async () => {
    const getDisplayMedia = vi.fn()
      .mockRejectedValueOnce(new DOMException('Cancelled', 'AbortError'))
      .mockResolvedValueOnce(makeStream(makeTrack('video')));
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getDisplayMedia },
    });

    await expect(stageScreenCapture()).rejects.toThrow();
    expect(getDisplayMedia).toHaveBeenCalledTimes(1);
    expect(useVoiceStore.getState().screenShareConfig.shareAudio).toBe(true);
  });

  it('preserves video publication when audio track publication fails', async () => {
    const room = fakeRoom();
    const video = makeVideoTrack();
    const audio = makeTrack('audio');
    attachPublishedSender(room, video, [
      ['codec-vp9', { id: 'codec-vp9', type: 'codec', mimeType: 'video/VP9' }],
      ['outbound-vp9', {
        id: 'outbound-vp9', type: 'outbound-rtp', kind: 'video', codecId: 'codec-vp9', bytesSent: 100,
      }],
    ]);

    // Make audio publication fail while video succeeds
    room.localParticipant.publishTrack.mockImplementation(async (_track: unknown, opts: { source: string }) => {
      if (opts.source === Track.Source.ScreenShareAudio) {
        throw new Error('Audio track publish failed');
      }
      return {};
    });
    const addToast = vi.spyOn(useUIStore.getState(), 'addToast');

    const ok = await publishScreenShare(room, makeStream(video, audio));
    expect(ok).toBe(true);
    expect(useVoiceStore.getState().isScreenSharing).toBe(true);
    expect(useVoiceStore.getState().screenShareAudio).not.toBe('published');
    expect(addToast).toHaveBeenCalledWith(
      i18n.t('voice:streamSettings.systemAudioStartFailed'),
      'warning',
      8000,
    );
  });
});

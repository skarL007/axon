import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  captureNativeSystemAudio,
  getNativeSystemAudioCaptureId,
  nativeSystemAudioSupported,
  setNativeSystemAudioLocalGain,
} from './nativeSystemAudio';

vi.mock('../audio/nativeSystemAudioWorklet.js?url&no-inline', () => ({ default: '/assets/native-system-audio.js' }));

type DataListener = (id: number, pcm: Uint8Array) => void;
type EndedListener = (id: number, info: { code: number | null; detail: string | null }) => void;

class FakeTrack extends EventTarget {
  readyState: 'live' | 'ended' = 'live';
  contentHint = '';
  stop = vi.fn(() => { this.readyState = 'ended'; });
}

let posted: ArrayBuffer[];
let closed: number;
let track: FakeTrack;
let dataListeners: DataListener[];
let endedListeners: EndedListener[];
let api: {
  supportsNativeSystemAudio: boolean;
  startNativeSystemAudio: ReturnType<typeof vi.fn>;
  stopNativeSystemAudio: ReturnType<typeof vi.fn>;
  setNativeSystemAudioLocalGain: ReturnType<typeof vi.fn>;
  onNativeSystemAudioData: ReturnType<typeof vi.fn>;
  onNativeSystemAudioEnded: ReturnType<typeof vi.fn>;
};

beforeEach(() => {
  posted = [];
  closed = 0;
  track = new FakeTrack();
  dataListeners = [];
  endedListeners = [];
  vi.stubGlobal('AudioWorkletNode', class {
    port = { postMessage: (buffer: ArrayBuffer) => { posted.push(buffer); } };
    connect = vi.fn();
  });
  vi.stubGlobal('AudioContext', class {
    sampleRate = 48_000;
    state = 'running';
    audioWorklet = { addModule: vi.fn().mockResolvedValue(undefined) };
    createMediaStreamDestination() {
      return { channelCount: 0, stream: { getAudioTracks: () => [track] } };
    }
    resume() { return Promise.resolve(); }
    close() { closed++; return Promise.resolve(); }
  });
  api = {
    supportsNativeSystemAudio: true,
    startNativeSystemAudio: vi.fn().mockResolvedValue({ ok: true, id: 7, sampleRate: 48_000, channels: 2, mixChannels: 8 }),
    stopNativeSystemAudio: vi.fn(),
    setNativeSystemAudioLocalGain: vi.fn(),
    onNativeSystemAudioData: vi.fn((cb: DataListener) => {
      dataListeners.push(cb);
      return () => { dataListeners = dataListeners.filter((l) => l !== cb); };
    }),
    onNativeSystemAudioEnded: vi.fn((cb: EndedListener) => {
      endedListeners.push(cb);
      return () => { endedListeners = endedListeners.filter((l) => l !== cb); };
    }),
  };
  (window as unknown as { backspace: unknown }).backspace = api;
});

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(window, 'backspace');
});

describe('native system audio', () => {
  it('is only offered by a desktop build that exposes the capture', () => {
    expect(nativeSystemAudioSupported()).toBe(true);
    api.supportsNativeSystemAudio = false;
    expect(nativeSystemAudioSupported()).toBe(false);
    Reflect.deleteProperty(window, 'backspace');
    expect(nativeSystemAudioSupported()).toBe(false);
  });

  it('feeds its own capture to the worklet and ignores other captures', async () => {
    const result = await captureNativeSystemAudio();
    expect(result).toBe(track);
    expect(track.contentHint).toBe('music');

    const pcm = new Uint8Array(new Float32Array([0.5, -0.5]).buffer);
    dataListeners.forEach((l) => l(7, pcm));
    dataListeners.forEach((l) => l(8, pcm));

    expect(posted).toHaveLength(1);
    expect(Array.from(new Float32Array(posted[0]!))).toEqual([0.5, -0.5]);
  });

  it('stops the helper when the track is stopped', async () => {
    const result = await captureNativeSystemAudio();
    result.stop();
    expect(api.stopNativeSystemAudio).toHaveBeenCalledWith(7);
    expect(closed).toBe(1);
    expect(dataListeners).toHaveLength(0);
    result.stop();
    expect(api.stopNativeSystemAudio).toHaveBeenCalledTimes(1);
  });

  it('ends the track when the helper exits on its own', async () => {
    const result = await captureNativeSystemAudio();
    const onEnded = vi.fn();
    result.addEventListener('ended', onEnded);

    endedListeners.forEach((l) => l(7, { code: 4, detail: 'error GetNextPacketSize hr=0x88890004' }));

    expect(onEnded).toHaveBeenCalledTimes(1);
    expect(result.readyState).toBe('ended');
    expect(api.stopNativeSystemAudio).not.toHaveBeenCalled();
    expect(closed).toBe(1);
  });

  it('rejects like a loopback that would not start, and releases everything', async () => {
    api.startNativeSystemAudio.mockResolvedValue({ ok: false, reason: 'failed', detail: 'error Initialize hr=0x88890008' });

    await expect(captureNativeSystemAudio()).rejects.toMatchObject({ name: 'NotReadableError' });
    expect(closed).toBe(1);
    expect(dataListeners).toHaveLength(0);
  });

  it('tracks capture id for local gain modulation and restores gain to 1 on stop', async () => {
    const result = await captureNativeSystemAudio();
    expect(getNativeSystemAudioCaptureId(result)).toBe(7);
    expect(setNativeSystemAudioLocalGain(result, 0.2)).toBe(true);
    expect(api.setNativeSystemAudioLocalGain).toHaveBeenCalledWith(7, 0.2);

    result.stop();
    expect(api.setNativeSystemAudioLocalGain).toHaveBeenLastCalledWith(7, 1);
    expect(getNativeSystemAudioCaptureId(result)).toBeNull();
    expect(setNativeSystemAudioLocalGain(result, 0.5)).toBe(false);
  });
});

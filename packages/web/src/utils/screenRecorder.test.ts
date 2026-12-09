import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HARD_LIMIT_BYTES,
  MemorySink,
  OPFS_KEEP_MS,
  QUALITY_PRESETS,
  RECORDING_QUALITIES,
  RecorderError,
  ScreenRecorder,
  SOFT_LIMIT_BYTES,
  buildDisplayConstraints,
  buildRecordingFileName,
  cleanStaleRecordings,
  estimateBytesPerMinute,
  mixAudioTracks,
  pickRecordingFormat,
} from './screenRecorder';

describe('quality presets', () => {
  it('rise in resolution and bitrate, and the default stays light', () => {
    const [low, medium, high] = RECORDING_QUALITIES.map((q) => QUALITY_PRESETS[q]);
    expect(low!.height).toBeLessThan(medium!.height);
    expect(medium!.height).toBeLessThan(high!.height);
    expect(low!.videoBps).toBeLessThan(medium!.videoBps);
    expect(medium!.videoBps).toBeLessThan(high!.videoBps);
    // 720p30 at 2.5 Mbps: the default must stay well under 30 MB a minute.
    expect(estimateBytesPerMinute('medium', true)).toBeLessThan(30 * 1024 * 1024);
  });

  it('estimates bytes per minute from the bitrate, audio included only when asked', () => {
    expect(estimateBytesPerMinute('low', false)).toBe(Math.round((800_000 * 60) / 8));
    expect(estimateBytesPerMinute('low', true)).toBe(Math.round(((800_000 + 64_000) * 60) / 8));
  });

  it('keeps the hard limit above the soft one', () => {
    expect(HARD_LIMIT_BYTES).toBeGreaterThan(SOFT_LIMIT_BYTES);
  });
});

describe('buildDisplayConstraints', () => {
  it('asks for the preset height and frame rate and caps both', () => {
    const c = buildDisplayConstraints('high', false);
    expect(c.video).toMatchObject({ height: { ideal: 1080, max: 1080 }, frameRate: { ideal: 30, max: 30 } });
    expect(c.audio).toBe(false);
  });

  it('asks for raw system audio when on', () => {
    const c = buildDisplayConstraints('low', true);
    expect(c.audio).toMatchObject({ echoCancellation: false, noiseSuppression: false, autoGainControl: false });
  });
});

describe('pickRecordingFormat', () => {
  it('prefers MP4 (H.264) when the browser records it', () => {
    const f = pickRecordingFormat(() => true, true);
    expect(f?.extension).toBe('mp4');
  });

  it('falls back to WebM VP8 before VP9', () => {
    const f = pickRecordingFormat((m) => m.startsWith('video/webm'), true);
    expect(f).toEqual({ mimeType: 'video/webm;codecs=vp8,opus', extension: 'webm' });
  });

  it('drops the audio codec for a take without audio', () => {
    const f = pickRecordingFormat((m) => m === 'video/webm;codecs=vp8', false);
    expect(f?.mimeType).toBe('video/webm;codecs=vp8');
  });

  it('returns null when nothing is supported', () => {
    expect(pickRecordingFormat(() => false, true)).toBeNull();
  });
});

describe('buildRecordingFileName', () => {
  it('uses the local date and time and the extension', () => {
    expect(buildRecordingFileName(new Date(2026, 10, 3, 9, 5, 7), 'webm')).toBe('Axon-2026-11-03_09-05-07.webm');
  });
});

describe('MemorySink', () => {
  it('counts bytes and assembles the take with its type', async () => {
    const sink = new MemorySink();
    await sink.write(new Blob(['abc']));
    await sink.write(new Blob(['de']));
    expect(sink.bytes).toBe(5);
    const blob = await sink.finish('video/webm');
    expect(blob.size).toBe(5);
    expect(blob.type).toBe('video/webm');
  });

  it('drops everything on discard', async () => {
    const sink = new MemorySink();
    await sink.write(new Blob(['abc']));
    await sink.discard();
    expect(sink.bytes).toBe(0);
  });
});

// --- Engine, against fakes -------------------------------------------------

class FakeTrack extends EventTarget {
  readyState: 'live' | 'ended' = 'live';
  stopped = false;
  constructor(public kind: 'video' | 'audio') {
    super();
  }
  stop() {
    this.stopped = true;
    this.readyState = 'ended';
  }
  clone() {
    return new FakeTrack(this.kind);
  }
  end() {
    this.readyState = 'ended';
    this.dispatchEvent(new Event('ended'));
  }
}

class FakeStream {
  constructor(public tracks: FakeTrack[] = []) {}
  getTracks() {
    return this.tracks;
  }
  getVideoTracks() {
    return this.tracks.filter((t) => t.kind === 'video');
  }
  getAudioTracks() {
    return this.tracks.filter((t) => t.kind === 'audio');
  }
}

let lastRecorder: FakeRecorder | null = null;
const recorderRef = (r: FakeRecorder): FakeRecorder => r;
class FakeRecorder {
  static isTypeSupported = (mime: string) => mime.startsWith('video/webm');
  state: 'inactive' | 'recording' = 'inactive';
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onerror: (() => void) | null = null;
  private listeners: Array<() => void> = [];
  constructor(public stream: FakeStream, public options: Record<string, unknown>) {
    lastRecorder = recorderRef(this);
  }
  start(timeslice: number) {
    this.state = 'recording';
    this.options.timeslice = timeslice;
  }
  emit(size: number) {
    this.ondataavailable?.({ data: new Blob([new Uint8Array(size)]) });
  }
  addEventListener(_: string, fn: () => void) {
    this.listeners.push(fn);
  }
  stop() {
    this.state = 'inactive';
    this.emit(10);
    for (const fn of this.listeners) fn();
  }
}

const getDisplayMedia = vi.fn();
const getUserMedia = vi.fn();

beforeEach(() => {
  lastRecorder = null;
  getDisplayMedia.mockReset();
  getUserMedia.mockReset();
  vi.stubGlobal('MediaStream', FakeStream);
  vi.stubGlobal('MediaRecorder', FakeRecorder);
  Object.defineProperty(navigator, 'mediaDevices', {
    value: { getDisplayMedia, getUserMedia },
    configurable: true,
    writable: true,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function makeCallbacks() {
  return { onProgress: vi.fn(), onEnded: vi.fn() };
}

const noAudio = { systemAudio: false, microphone: false } as const;

describe('ScreenRecorder', () => {
  it('records the picked screen at the preset bitrate, in one-second chunks', async () => {
    const video = new FakeTrack('video');
    getDisplayMedia.mockResolvedValue(new FakeStream([video]));
    const cb = makeCallbacks();
    const rec = new ScreenRecorder(cb);
    const info = await rec.start({ source: 'screen', quality: 'high', ...noAudio });

    expect(info.format.extension).toBe('webm');
    expect(info.missingSystemAudio).toBe(false);
    expect(lastRecorder!.options).toMatchObject({ videoBitsPerSecond: 6_000_000, timeslice: 1000 });
    expect(lastRecorder!.options.audioBitsPerSecond).toBeUndefined();

    lastRecorder!.emit(100);
    await Promise.resolve();
    await Promise.resolve();
    expect(cb.onProgress).toHaveBeenCalledWith(100);

    const result = await rec.stop();
    expect(result.bytes).toBe(110);
    expect(result.fileName).toMatch(/^Axon-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.webm$/);
    expect(video.stopped).toBe(true);
  });

  it('records with the system audio track and the audio bitrate', async () => {
    const video = new FakeTrack('video');
    const audio = new FakeTrack('audio');
    getDisplayMedia.mockResolvedValue(new FakeStream([video, audio]));
    const rec = new ScreenRecorder(makeCallbacks());
    const info = await rec.start({ source: 'screen', quality: 'medium', systemAudio: true, microphone: false });

    expect(info.missingSystemAudio).toBe(false);
    expect(lastRecorder!.options.audioBitsPerSecond).toBe(96_000);
    expect(lastRecorder!.stream.getAudioTracks()).toHaveLength(1);
    await rec.stop();
  });

  it('reports system audio that did not arrive and still records the picture', async () => {
    getDisplayMedia.mockResolvedValue(new FakeStream([new FakeTrack('video')]));
    const rec = new ScreenRecorder(makeCallbacks());
    const info = await rec.start({ source: 'screen', quality: 'medium', systemAudio: true, microphone: false });
    expect(info.missingSystemAudio).toBe(true);
    expect(lastRecorder!.stream.getAudioTracks()).toHaveLength(0);
    await rec.stop();
  });

  it('keeps recording without the microphone when it is denied', async () => {
    getDisplayMedia.mockResolvedValue(new FakeStream([new FakeTrack('video')]));
    getUserMedia.mockRejectedValue(new DOMException('no', 'NotAllowedError'));
    const rec = new ScreenRecorder(makeCallbacks());
    const info = await rec.start({ source: 'screen', quality: 'low', systemAudio: false, microphone: true });
    expect(info.missingMicrophone).toBe(true);
    await rec.stop();
  });

  it('uses only the microphone when that is the only audio', async () => {
    getDisplayMedia.mockResolvedValue(new FakeStream([new FakeTrack('video')]));
    getUserMedia.mockResolvedValue(new FakeStream([new FakeTrack('audio')]));
    const rec = new ScreenRecorder(makeCallbacks());
    const info = await rec.start({ source: 'screen', quality: 'low', systemAudio: false, microphone: true, micDeviceId: 'abc' });
    expect(info.missingMicrophone).toBe(false);
    expect(getUserMedia).toHaveBeenCalledWith({ audio: expect.objectContaining({ deviceId: { ideal: 'abc' } }) });
    expect(lastRecorder!.stream.getAudioTracks()).toHaveLength(1);
    await rec.stop();
  });

  it('wraps a refused picker as a "denied" error', async () => {
    getDisplayMedia.mockRejectedValue(new DOMException('no', 'NotAllowedError'));
    const rec = new ScreenRecorder(makeCallbacks());
    await expect(rec.start({ source: 'screen', quality: 'low', ...noAudio })).rejects.toMatchObject({ code: 'denied' });
  });

  it('fails with "no-format" and stops the capture when no container is supported', async () => {
    const video = new FakeTrack('video');
    getDisplayMedia.mockResolvedValue(new FakeStream([video]));
    vi.stubGlobal('MediaRecorder', class extends FakeRecorder {
      static override isTypeSupported = () => false;
    });
    const rec = new ScreenRecorder(makeCallbacks());
    await expect(rec.start({ source: 'screen', quality: 'low', ...noAudio })).rejects.toBeInstanceOf(RecorderError);
    expect(video.stopped).toBe(true);
  });

  it('fails with "unsupported" without MediaRecorder', async () => {
    vi.stubGlobal('MediaRecorder', undefined);
    const rec = new ScreenRecorder(makeCallbacks());
    await expect(rec.start({ source: 'screen', quality: 'low', ...noAudio })).rejects.toMatchObject({ code: 'unsupported' });
  });

  it('records a live share through clones, leaving the share tracks alone', async () => {
    const shareVideo = new FakeTrack('video');
    const shareAudio = new FakeTrack('audio');
    const rec = new ScreenRecorder(makeCallbacks());
    const info = await rec.start({
      source: 'share',
      quality: 'medium',
      systemAudio: true,
      microphone: false,
      shareTracks: { video: shareVideo as unknown as MediaStreamTrack, audio: shareAudio as unknown as MediaStreamTrack },
    });
    expect(info.missingSystemAudio).toBe(false);
    expect(getDisplayMedia).not.toHaveBeenCalled();
    await rec.stop();
    expect(shareVideo.stopped).toBe(false);
    expect(shareAudio.stopped).toBe(false);
  });

  it('tells the owner when the capture ends by itself', async () => {
    const video = new FakeTrack('video');
    getDisplayMedia.mockResolvedValue(new FakeStream([video]));
    const cb = makeCallbacks();
    const rec = new ScreenRecorder(cb);
    await rec.start({ source: 'screen', quality: 'low', ...noAudio });
    video.end();
    expect(cb.onEnded).toHaveBeenCalledWith('capture-ended');
    await rec.stop();
  });

  it('does not report an ended capture after stop was asked for', async () => {
    const video = new FakeTrack('video');
    getDisplayMedia.mockResolvedValue(new FakeStream([video]));
    const cb = makeCallbacks();
    const rec = new ScreenRecorder(cb);
    await rec.start({ source: 'screen', quality: 'low', ...noAudio });
    const done = rec.stop();
    video.end();
    await done;
    expect(cb.onEnded).not.toHaveBeenCalled();
  });

  it('ends a share take when the app stops the share (track.stop fires no "ended")', async () => {
    const shareVideo = new FakeTrack('video');
    const cb = makeCallbacks();
    const rec = new ScreenRecorder(cb);
    await rec.start({
      source: 'share',
      quality: 'low',
      ...noAudio,
      shareTracks: { video: shareVideo as unknown as MediaStreamTrack, audio: null },
    });
    const clone = (lastRecorder!.stream.getVideoTracks()[0] as FakeTrack);
    shareVideo.stop();
    expect(cb.onEnded).not.toHaveBeenCalled();
    lastRecorder!.emit(50);
    lastRecorder!.emit(50);
    expect(cb.onEnded).toHaveBeenCalledTimes(1);
    expect(cb.onEnded).toHaveBeenCalledWith('capture-ended');
    await rec.stop();
    expect(clone.stopped).toBe(true);
  });

  it('refuses to start when the capture ended during the microphone prompt', async () => {
    const video = new FakeTrack('video');
    const mic = new FakeTrack('audio');
    getDisplayMedia.mockResolvedValue(new FakeStream([video]));
    getUserMedia.mockImplementation(async () => {
      video.end();
      return new FakeStream([mic]);
    });
    const rec = new ScreenRecorder(makeCallbacks());
    await expect(rec.start({ source: 'screen', quality: 'low', systemAudio: false, microphone: true }))
      .rejects.toMatchObject({ code: 'no-video' });
    expect(lastRecorder!.state).toBe('inactive');
    expect(mic.stopped).toBe(true);
  });

  it('stop is idempotent', async () => {
    getDisplayMedia.mockResolvedValue(new FakeStream([new FakeTrack('video')]));
    const rec = new ScreenRecorder(makeCallbacks());
    await rec.start({ source: 'screen', quality: 'low', ...noAudio });
    expect(rec.stop()).toBe(rec.stop());
    await rec.stop();
  });
});

// --- Origin-private file system, against fakes -----------------------------

interface FakeFile {
  data: Blob[];
  lastModified: number;
}

function installFakeOpfs(fail: { write?: boolean; close?: boolean } = {}) {
  const files = new Map<string, FakeFile>();
  const held = new Set<string>();
  const dir = {
    async getDirectoryHandle() {
      return dir;
    },
    async getFileHandle(name: string) {
      if (!files.has(name)) files.set(name, { data: [], lastModified: Date.now() });
      return {
        name,
        async getFile() {
          const f = files.get(name);
          if (!f) throw new DOMException('gone', 'NotFoundError');
          return new File(f.data, name, { lastModified: f.lastModified });
        },
        async createWritable() {
          return {
            async write(chunk: Blob) {
              if (fail.write) throw new DOMException('full', 'QuotaExceededError');
              files.get(name)?.data.push(chunk);
            },
            async close() {
              if (fail.close) throw new DOMException('full', 'QuotaExceededError');
            },
            async abort() {},
          };
        },
      };
    },
    async removeEntry(name: string) {
      if (!files.delete(name)) throw new DOMException('gone', 'NotFoundError');
    },
    async *entries() {
      for (const name of [...files.keys()]) yield [name, await dir.getFileHandle(name)] as const;
    },
  };
  const locks = {
    async request(name: string, callback: () => Promise<void>) {
      held.add(name);
      await callback();
      held.delete(name);
    },
    async query() {
      return { held: [...held].map((name) => ({ name })) };
    },
  };
  Object.defineProperty(navigator, 'storage', { value: { getDirectory: async () => dir }, configurable: true, writable: true });
  Object.defineProperty(navigator, 'locks', { value: locks, configurable: true, writable: true });
  return { files, held };
}

describe('ScreenRecorder on disk', () => {
  afterEach(() => {
    Object.defineProperty(navigator, 'storage', { value: undefined, configurable: true, writable: true });
    Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true, writable: true });
  });

  it('writes the take to a locked file and releases the lock when saved', async () => {
    const opfs = installFakeOpfs();
    getDisplayMedia.mockResolvedValue(new FakeStream([new FakeTrack('video')]));
    const rec = new ScreenRecorder(makeCallbacks());
    const info = await rec.start({ source: 'screen', quality: 'low', ...noAudio });
    expect(info.sink).toBe('opfs');
    await vi.waitFor(() => expect(opfs.held.size).toBe(1));
    lastRecorder!.emit(100);
    const result = await rec.stop();
    expect(result.bytes).toBe(110);
    expect(result.opfsName && opfs.files.has(result.opfsName)).toBe(true);
    await vi.waitFor(() => expect(opfs.held.size).toBe(0));
  });

  it('stops capture and microphone and drops the file when saving fails', async () => {
    const opfs = installFakeOpfs({ close: true });
    const video = new FakeTrack('video');
    const mic = new FakeTrack('audio');
    getDisplayMedia.mockResolvedValue(new FakeStream([video]));
    getUserMedia.mockResolvedValue(new FakeStream([mic]));
    const rec = new ScreenRecorder(makeCallbacks());
    await rec.start({ source: 'screen', quality: 'low', systemAudio: false, microphone: true });
    lastRecorder!.emit(100);
    await expect(rec.stop()).rejects.toBeInstanceOf(DOMException);
    expect(video.stopped).toBe(true);
    expect(mic.stopped).toBe(true);
    expect(opfs.files.size).toBe(0);
    await vi.waitFor(() => expect(opfs.held.size).toBe(0));
  });

  it('ends the take at the first failed write instead of at the stop', async () => {
    const opfs = installFakeOpfs({ write: true });
    const video = new FakeTrack('video');
    getDisplayMedia.mockResolvedValue(new FakeStream([video]));
    const cb = makeCallbacks();
    const rec = new ScreenRecorder(cb);
    await rec.start({ source: 'screen', quality: 'low', ...noAudio });
    lastRecorder!.emit(100);
    lastRecorder!.emit(100);
    await vi.waitFor(() => expect(cb.onEnded).toHaveBeenCalledWith('error'));
    expect(cb.onEnded).toHaveBeenCalledTimes(1);
    expect(cb.onProgress).not.toHaveBeenCalled();
    await expect(rec.stop()).rejects.toBeInstanceOf(DOMException);
    expect(video.stopped).toBe(true);
    expect(opfs.files.size).toBe(0);
  });
});

describe('cleanStaleRecordings', () => {
  afterEach(() => {
    Object.defineProperty(navigator, 'storage', { value: undefined, configurable: true, writable: true });
    Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true, writable: true });
  });

  it('removes old takes nobody is writing, and keeps fresh or locked ones', async () => {
    const opfs = installFakeOpfs();
    const old = Date.now() - OPFS_KEEP_MS - 1000;
    opfs.files.set('rec-old.webm', { data: [], lastModified: old });
    opfs.files.set('rec-writing.webm', { data: [], lastModified: old });
    opfs.files.set('rec-writing.webm.crswap', { data: [], lastModified: old });
    opfs.files.set('rec-fresh.webm', { data: [], lastModified: Date.now() });
    opfs.held.add('axon-recording:rec-writing.webm');
    await cleanStaleRecordings();
    expect([...opfs.files.keys()].sort()).toEqual(['rec-fresh.webm', 'rec-writing.webm', 'rec-writing.webm.crswap']);
  });
});

describe('mixAudioTracks', () => {
  it('returns no track for no sources and the track itself for one', () => {
    expect(mixAudioTracks([]).track).toBeNull();
    const only = new FakeTrack('audio') as unknown as MediaStreamTrack;
    expect(mixAudioTracks([only]).track).toBe(only);
  });
});

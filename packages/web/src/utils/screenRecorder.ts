/**
 * Screen recorder engine: getDisplayMedia (or the live share) → MediaRecorder →
 * a chunk sink. Everything runs in the client; nothing is sent to the server
 * or to LiveKit.
 *
 * Memory model. The recorder emits a chunk every second. A chunk goes straight
 * to a sink, never into a JS array of the whole take:
 *   - OpfsSink: appends to a file in the origin-private file system, so the
 *     take lives on disk and RAM stays flat however long it runs (Chromium,
 *     Safari).
 *   - MemorySink: keeps the chunks as Blob parts (the browser's blob store
 *     pages large blobs to disk). Fallback where OPFS writes are missing.
 * The bitrate is capped by the quality preset, and the controller stops the
 * take at HARD_LIMIT_BYTES.
 */

export type RecordingQuality = 'low' | 'medium' | 'high';
export type RecordingSource = 'screen' | 'share';

export interface QualityPreset {
  /** Capture height; the width follows the source's aspect ratio. */
  height: number;
  fps: number;
  videoBps: number;
  audioBps: number;
}

export const DEFAULT_RECORDING_QUALITY: RecordingQuality = 'medium';

/** Light by default: 720p30 at 2.5 Mbps is ~19 MB per minute. */
export const QUALITY_PRESETS: Record<RecordingQuality, QualityPreset> = {
  low: { height: 480, fps: 15, videoBps: 800_000, audioBps: 64_000 },
  medium: { height: 720, fps: 30, videoBps: 2_500_000, audioBps: 96_000 },
  high: { height: 1080, fps: 30, videoBps: 6_000_000, audioBps: 128_000 },
};

export const RECORDING_QUALITIES: readonly RecordingQuality[] = ['low', 'medium', 'high'];

/** Past this size the user gets one warning toast. */
export const SOFT_LIMIT_BYTES = 1024 * 1024 * 1024;
/** Past this size the take is stopped and saved. */
export const HARD_LIMIT_BYTES = 2 * 1024 * 1024 * 1024;

const CHUNK_MS = 1000;

/** Approximate size of one minute of a take, for the "~19 MB/min" hint. */
export function estimateBytesPerMinute(quality: RecordingQuality, withAudio: boolean): number {
  const preset = QUALITY_PRESETS[quality];
  const bps = preset.videoBps + (withAudio ? preset.audioBps : 0);
  return Math.round((bps * 60) / 8);
}

export interface RecordingFormat {
  mimeType: string;
  extension: 'mp4' | 'webm';
}

/**
 * The first container the browser can record, lightest encoder first: H.264
 * in MP4 is hardware accelerated and plays everywhere, VP8 is the cheapest
 * software encoder, VP9 compresses better but costs more CPU.
 */
export function pickRecordingFormat(
  isTypeSupported: (mime: string) => boolean,
  withAudio: boolean,
): RecordingFormat | null {
  const candidates: RecordingFormat[] = [
    { mimeType: withAudio ? 'video/mp4;codecs=avc1,mp4a.40.2' : 'video/mp4;codecs=avc1', extension: 'mp4' },
    { mimeType: withAudio ? 'video/mp4;codecs=avc1,opus' : 'video/mp4;codecs=avc1', extension: 'mp4' },
    { mimeType: withAudio ? 'video/webm;codecs=vp8,opus' : 'video/webm;codecs=vp8', extension: 'webm' },
    { mimeType: withAudio ? 'video/webm;codecs=vp9,opus' : 'video/webm;codecs=vp9', extension: 'webm' },
    { mimeType: 'video/webm', extension: 'webm' },
  ];
  for (const candidate of candidates) {
    if (isTypeSupported(candidate.mimeType)) return candidate;
  }
  return null;
}

export interface RecordingSupport {
  /** MediaRecorder exists, so a take can be encoded at all. */
  recorder: boolean;
  /** getDisplayMedia exists, so the user can pick a screen, window or tab. */
  picker: boolean;
}

export function getRecordingSupport(): RecordingSupport {
  const recorder = typeof MediaRecorder !== 'undefined';
  const picker = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getDisplayMedia;
  return { recorder, picker };
}

/** `Axon-2026-11-10_14-05-09.mp4`, local time. */
export function buildRecordingFileName(now: Date, extension: string): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
  return `Axon-${date}_${time}.${extension}`;
}

export function buildDisplayConstraints(quality: RecordingQuality, systemAudio: boolean): DisplayMediaStreamOptions {
  const preset = QUALITY_PRESETS[quality];
  return {
    video: {
      height: { ideal: preset.height, max: preset.height },
      frameRate: { ideal: preset.fps, max: preset.fps },
    },
    // Raw loopback: the call's own processing (echo cancellation, gain) would
    // pump the music of a shared video.
    audio: systemAudio
      ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
      : false,
  };
}

// ---------------------------------------------------------------------------
// Sinks
// ---------------------------------------------------------------------------

export interface ChunkSink {
  readonly kind: 'opfs' | 'memory';
  /** Bytes accepted so far. */
  readonly bytes: number;
  /** A write already failed: the take cannot be saved any more. */
  readonly failed: boolean;
  write(chunk: Blob): Promise<void>;
  /** Flushes and returns the whole take as one Blob (a File when on disk). */
  finish(mimeType: string): Promise<Blob>;
  /** Drops whatever was written. */
  discard(): Promise<void>;
}

export class MemorySink implements ChunkSink {
  readonly kind = 'memory' as const;
  private chunks: Blob[] = [];
  bytes = 0;
  readonly failed = false;

  async write(chunk: Blob): Promise<void> {
    this.chunks.push(chunk);
    this.bytes += chunk.size;
  }

  async finish(mimeType: string): Promise<Blob> {
    const blob = new Blob(this.chunks, { type: mimeType });
    this.chunks = [];
    return blob;
  }

  async discard(): Promise<void> {
    this.chunks = [];
    this.bytes = 0;
  }
}

const OPFS_DIR = 'axon-recordings';
/** A finished take is kept on disk this long so "download again" works. */
export const OPFS_KEEP_MS = 10 * 60 * 1000;

interface OpfsWritable {
  write(data: Blob): Promise<void>;
  close(): Promise<void>;
  abort?(): Promise<void>;
}
interface OpfsFileHandle {
  name: string;
  getFile(): Promise<File>;
  createWritable?(): Promise<OpfsWritable>;
}
interface OpfsDirHandle {
  getFileHandle(name: string, options?: { create?: boolean }): Promise<OpfsFileHandle>;
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<OpfsDirHandle>;
  removeEntry(name: string): Promise<void>;
  entries?(): AsyncIterableIterator<[string, OpfsFileHandle | OpfsDirHandle]>;
}

async function opfsDir(): Promise<OpfsDirHandle | null> {
  try {
    const getDirectory = (navigator.storage as unknown as { getDirectory?: () => Promise<OpfsDirHandle> } | undefined)?.getDirectory;
    if (!getDirectory) return null;
    const root = await getDirectory.call(navigator.storage);
    return await root.getDirectoryHandle(OPFS_DIR, { create: true });
  } catch {
    return null;
  }
}

/**
 * Every take being written holds a Web Lock named after its file, for as long
 * as its writable is open. While the writable is open the file's lastModified
 * does not move (the browser writes to a swap file), so age alone cannot tell
 * a take in progress in another tab from one a closed tab left behind.
 */
const LOCK_PREFIX = 'axon-recording:';

interface LockManagerLike {
  request(name: string, callback: () => Promise<void>): Promise<void>;
  query(): Promise<{ held?: Array<{ name?: string }> }>;
}

function lockManager(): LockManagerLike | null {
  return (navigator as unknown as { locks?: LockManagerLike }).locks ?? null;
}

/** Holds the lock for `fileName` until the returned function is called. */
function holdRecordingLock(fileName: string): () => void {
  const locks = lockManager();
  if (!locks) return () => undefined;
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  void locks.request(LOCK_PREFIX + fileName, () => held).catch(() => undefined);
  return release;
}

async function lockedRecordingNames(): Promise<Set<string>> {
  const locks = lockManager();
  if (!locks) return new Set();
  try {
    const snapshot = await locks.query();
    const names = (snapshot.held ?? [])
      .map((lock) => lock.name ?? '')
      .filter((name) => name.startsWith(LOCK_PREFIX))
      .map((name) => name.slice(LOCK_PREFIX.length));
    return new Set(names);
  } catch {
    return new Set();
  }
}

/**
 * Removes takes older than `olderThanMs` that no tab is writing: a closed or
 * crashed tab leaves its file behind. Runs when the app loads and before each
 * take.
 */
export async function cleanStaleRecordings(olderThanMs: number = OPFS_KEEP_MS): Promise<void> {
  const dir = await opfsDir();
  if (!dir?.entries) return;
  try {
    const cutoff = Date.now() - olderThanMs;
    const inUse = await lockedRecordingNames();
    for await (const [name, handle] of dir.entries()) {
      // Chrome lists an open writable's swap file as `<name>.crswap`.
      if (inUse.has(name.replace(/\.crswap$/, ''))) continue;
      try {
        const file = await (handle as OpfsFileHandle).getFile?.();
        if (file && file.lastModified < cutoff) await dir.removeEntry(name);
      } catch {
        // One unreadable or busy entry must not stop the rest.
      }
    }
  } catch {
    // Housekeeping only; a failure here must never block a recording.
  }
}

export async function removeRecordingFile(name: string): Promise<void> {
  const dir = await opfsDir();
  await dir?.removeEntry(name).catch(() => undefined);
}

export class OpfsSink implements ChunkSink {
  readonly kind = 'opfs' as const;
  bytes = 0;
  private queue: Promise<void> = Promise.resolve();
  private failure: unknown = null;

  private constructor(
    private readonly handle: OpfsFileHandle,
    private readonly writable: OpfsWritable,
    private readonly dir: OpfsDirHandle,
    private readonly releaseLock: () => void,
  ) {}

  /** Null when this browser cannot stream to the origin-private file system. */
  static async create(extension: string): Promise<OpfsSink | null> {
    const dir = await opfsDir();
    if (!dir) return null;
    const name = `rec-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${extension}`;
    // Taken before the file exists, so another tab's cleanup never sees it unlocked.
    const releaseLock = holdRecordingLock(name);
    try {
      const handle = await dir.getFileHandle(name, { create: true });
      if (!handle.createWritable) {
        releaseLock();
        await dir.removeEntry(name).catch(() => undefined);
        return null;
      }
      const writable = await handle.createWritable();
      return new OpfsSink(handle, writable, dir, releaseLock);
    } catch {
      releaseLock();
      await dir.removeEntry(name).catch(() => undefined);
      return null;
    }
  }

  get fileName(): string {
    return this.handle.name;
  }

  get failed(): boolean {
    return this.failure !== null;
  }

  write(chunk: Blob): Promise<void> {
    if (this.failure !== null) return this.queue;
    this.bytes += chunk.size;
    // Writes are queued in arrival order; one failed write fails the take.
    this.queue = this.queue.then(() => this.writable.write(chunk)).catch((err: unknown) => {
      this.failure = err ?? new Error('write failed');
    });
    return this.queue;
  }

  async finish(): Promise<Blob> {
    await this.queue;
    if (this.failure !== null) {
      await this.discard();
      throw this.failure;
    }
    try {
      await this.writable.close();
      return await this.handle.getFile();
    } catch (err) {
      await this.discard();
      throw err;
    } finally {
      this.releaseLock();
    }
  }

  async discard(): Promise<void> {
    await this.queue;
    await this.writable.abort?.().catch(() => undefined);
    await this.dir.removeEntry(this.handle.name).catch(() => undefined);
    this.releaseLock();
  }
}

async function createSink(extension: string): Promise<ChunkSink> {
  return (await OpfsSink.create(extension)) ?? new MemorySink();
}

// ---------------------------------------------------------------------------
// Audio mixing
// ---------------------------------------------------------------------------

interface MixedAudio {
  track: MediaStreamTrack | null;
  dispose: () => void;
}

/**
 * One audio track for the recorder. A single source is used as-is; two
 * (system + microphone) are summed in a WebAudio graph, which is cheaper than
 * encoding two tracks and works in every container.
 */
export function mixAudioTracks(tracks: MediaStreamTrack[]): MixedAudio {
  if (tracks.length === 0) return { track: null, dispose: () => undefined };
  if (tracks.length === 1) return { track: tracks[0]!, dispose: () => undefined };
  const ctx = new AudioContext();
  const destination = ctx.createMediaStreamDestination();
  for (const track of tracks) {
    ctx.createMediaStreamSource(new MediaStream([track])).connect(destination);
  }
  void ctx.resume().catch(() => undefined);
  return {
    track: destination.stream.getAudioTracks()[0] ?? null,
    dispose: () => void ctx.close().catch(() => undefined),
  };
}

// ---------------------------------------------------------------------------
// Recorder
// ---------------------------------------------------------------------------

export interface RecorderOptions {
  source: RecordingSource;
  quality: RecordingQuality;
  systemAudio: boolean;
  microphone: boolean;
  /** Input device from the voice settings; 'default' lets the browser choose. */
  micDeviceId?: string;
  /** The live screen-share tracks, for source 'share'. */
  shareTracks?: { video: MediaStreamTrack | null; audio: MediaStreamTrack | null };
}

export interface RecorderCallbacks {
  /** Called as chunks land, with the running size. */
  onProgress: (bytes: number) => void;
  /** The capture ended by itself (browser "Stop sharing" bar, window closed, error, limit). */
  onEnded: (reason: 'capture-ended' | 'error') => void;
}

export interface RecordingResult {
  blob: Blob;
  fileName: string;
  mimeType: string;
  extension: string;
  bytes: number;
  /** OPFS entry to clean up later, when the take lives on disk. */
  opfsName: string | null;
}

export interface RecorderStartInfo {
  /** Audio the user asked for that did not arrive. */
  missingSystemAudio: boolean;
  missingMicrophone: boolean;
  format: RecordingFormat;
  sink: ChunkSink['kind'];
}

export class RecorderError extends Error {
  constructor(public readonly code: 'unsupported' | 'no-video' | 'no-format' | 'denied' | 'capture', cause?: unknown) {
    super(code);
    this.name = 'RecorderError';
    this.cause = cause;
  }
}

export class ScreenRecorder {
  private recorder: MediaRecorder | null = null;
  private sink: ChunkSink | null = null;
  private format: RecordingFormat | null = null;
  private ownedTracks: MediaStreamTrack[] = [];
  private disposeMix: () => void = () => undefined;
  private stopped = false;
  private endReported = false;
  private finishing: Promise<RecordingResult> | null = null;
  private pendingWrites: Promise<void>[] = [];
  /**
   * The share track a 'share' take was cloned from. Stopping the share in the
   * app (or leaving the call) stops this original with track.stop(), which
   * fires no 'ended' event and leaves the clone running, so it is checked on
   * every chunk instead.
   */
  private shareSource: MediaStreamTrack | null = null;

  constructor(private readonly callbacks: RecorderCallbacks) {}

  /** Tells the owner once that the take has to end, unless it is already stopping. */
  private reportEnd(reason: 'capture-ended' | 'error'): void {
    if (this.stopped || this.endReported) return;
    this.endReported = true;
    this.callbacks.onEnded(reason);
  }

  async start(options: RecorderOptions): Promise<RecorderStartInfo> {
    const support = getRecordingSupport();
    if (!support.recorder) throw new RecorderError('unsupported');

    // The picture. Everything acquired below is released if a later step fails.
    let video: MediaStreamTrack | null = null;
    const audioTracks: MediaStreamTrack[] = [];
    let missingSystemAudio = false;
    let missingMicrophone = false;

    try {
      if (options.source === 'share') {
        const shared = options.shareTracks?.video;
        if (!shared || shared.readyState !== 'live') throw new RecorderError('no-video');
        video = shared.clone();
        this.ownedTracks.push(video);
        this.shareSource = shared;
        if (options.systemAudio) {
          const sharedAudio = options.shareTracks?.audio;
          if (sharedAudio && sharedAudio.readyState === 'live') {
            const clone = sharedAudio.clone();
            this.ownedTracks.push(clone);
            audioTracks.push(clone);
          } else {
            missingSystemAudio = true;
          }
        }
      } else {
        if (!support.picker) throw new RecorderError('unsupported');
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getDisplayMedia(buildDisplayConstraints(options.quality, options.systemAudio));
        } catch (err) {
          throw new RecorderError('denied', err);
        }
        video = stream.getVideoTracks()[0] ?? null;
        for (const t of stream.getTracks()) this.ownedTracks.push(t);
        if (!video) throw new RecorderError('no-video');
        const sysAudio = stream.getAudioTracks().find((t) => t.readyState === 'live');
        if (sysAudio) audioTracks.push(sysAudio);
        else if (options.systemAudio) missingSystemAudio = true;
      }

      if (options.microphone) {
        try {
          const mic = await navigator.mediaDevices.getUserMedia({
            audio: {
              ...(options.micDeviceId && options.micDeviceId !== 'default' ? { deviceId: { ideal: options.micDeviceId } } : {}),
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
          });
          for (const t of mic.getTracks()) this.ownedTracks.push(t);
          const micTrack = mic.getAudioTracks()[0];
          if (micTrack) audioTracks.push(micTrack);
          else missingMicrophone = true;
        } catch {
          missingMicrophone = true;
        }
      }

      const mixed = mixAudioTracks(audioTracks);
      this.disposeMix = mixed.dispose;
      const withAudio = mixed.track !== null;

      const format = pickRecordingFormat((mime) => MediaRecorder.isTypeSupported(mime), withAudio);
      if (!format) throw new RecorderError('no-format');
      this.format = format;

      const preset = QUALITY_PRESETS[options.quality];
      const sink = await createSink(format.extension);
      this.sink = sink;

      const stream = new MediaStream([video, ...(mixed.track ? [mixed.track] : [])]);
      const recorder = new MediaRecorder(stream, {
        mimeType: format.mimeType,
        videoBitsPerSecond: preset.videoBps,
        ...(withAudio ? { audioBitsPerSecond: preset.audioBps } : {}),
      });
      this.recorder = recorder;

      recorder.ondataavailable = (event: BlobEvent) => {
        if (this.shareSource && this.shareSource.readyState === 'ended') this.reportEnd('capture-ended');
        if (!event.data || event.data.size === 0) return;
        const write = sink.write(event.data).then(() => {
          // A failed disk write loses the take: end it now, not at the user's stop.
          if (sink.failed) this.reportEnd('error');
          else this.callbacks.onProgress(sink.bytes);
        });
        this.pendingWrites.push(write);
      };
      recorder.onerror = () => this.reportEnd('error');
      // The browser's own "Stop sharing" bar, or the shared window closing.
      video.addEventListener('ended', () => this.reportEnd('capture-ended'));
      // The capture may have ended while the microphone prompt was open,
      // before the listener above existed.
      if (video.readyState !== 'live' || (this.shareSource && this.shareSource.readyState !== 'live')) {
        throw new RecorderError('no-video');
      }

      recorder.start(CHUNK_MS);

      return { missingSystemAudio, missingMicrophone, format, sink: sink.kind };
    } catch (err) {
      await this.release(true);
      throw err;
    }
  }

  /** Stops the recorder and resolves with the finished take. Idempotent. */
  stop(): Promise<RecordingResult> {
    if (this.finishing) return this.finishing;
    this.stopped = true;
    this.finishing = this.finalize();
    return this.finishing;
  }

  private async finalize(): Promise<RecordingResult> {
    const recorder = this.recorder;
    const sink = this.sink;
    const format = this.format;
    if (!recorder || !sink || !format) throw new RecorderError('capture');

    await new Promise<void>((resolve) => {
      if (recorder.state === 'inactive') {
        resolve();
        return;
      }
      recorder.addEventListener('stop', () => resolve(), { once: true });
      recorder.stop();
    });
    let blob: Blob;
    const opfsName = sink instanceof OpfsSink ? sink.fileName : null;
    try {
      await Promise.all(this.pendingWrites);
      blob = await sink.finish(format.mimeType);
    } catch (err) {
      // The sinks drop their own file on a failed finish; this covers a failure
      // before it was reached.
      await sink.discard().catch(() => undefined);
      throw err;
    } finally {
      // Capture, microphone and the audio mix end whatever happened to the file.
      await this.release(false);
    }
    const bytes = blob.size;
    return {
      blob,
      fileName: buildRecordingFileName(new Date(), format.extension),
      mimeType: format.mimeType,
      extension: format.extension,
      bytes,
      opfsName,
    };
  }

  private async release(discard: boolean): Promise<void> {
    const recorder = this.recorder;
    if (recorder && recorder.state !== 'inactive') {
      recorder.ondataavailable = null;
      try {
        recorder.stop();
      } catch {
        // Already stopping.
      }
    }
    for (const track of this.ownedTracks) track.stop();
    this.ownedTracks = [];
    this.shareSource = null;
    this.disposeMix();
    this.disposeMix = () => undefined;
    if (discard && this.sink) await this.sink.discard().catch(() => undefined);
    this.recorder = null;
    this.sink = null;
  }
}

/** Starts a browser download of a finished take. */
export function downloadRecording(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Revoked late: a large take is read lazily while the download runs.
  window.setTimeout(() => URL.revokeObjectURL(url), OPFS_KEEP_MS);
}

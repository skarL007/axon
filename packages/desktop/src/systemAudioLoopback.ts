/**
 * Windows system audio for screen share, captured by our own helper instead of
 * Chromium's loopback.
 *
 * Chromium opens the default output for loopback asking for 2-channel float
 * without AUTOCONVERTPCM, which a surround endpoint (a 7.1 headset) refuses
 * with AUDCLNT_E_UNSUPPORTED_FORMAT, failing getDisplayMedia as a whole. The
 * helper (native/win-loopback/SystemAudioLoopback.cs) asks the same endpoint
 * with AUTOCONVERTPCM, gets the engine's own downmix, and writes interleaved
 * stereo float32 at 48 kHz to stdout. This module runs one helper per capture
 * and hands its PCM to the renderer, which turns it into a MediaStreamTrack.
 *
 * Pure of Electron: main.ts supplies the process spawner, the helper path and
 * the sink for each capture, so the lifecycle is testable on any platform.
 */
import type { ChildProcess, SpawnOptions } from 'child_process';

export const SYSTEM_AUDIO_SAMPLE_RATE = 48_000;
export const SYSTEM_AUDIO_CHANNELS = 2;
/** One interleaved stereo float32 frame. */
export const SYSTEM_AUDIO_FRAME_BYTES = SYSTEM_AUDIO_CHANNELS * 4;
/** How long the helper may take to open the device before the start counts as failed. */
export const SYSTEM_AUDIO_START_TIMEOUT_MS = 5_000;
/** After stdin closes, how long the helper gets to exit on its own before it is killed. */
export const SYSTEM_AUDIO_STOP_GRACE_MS = 1_000;
/** Concurrent captures one renderer may hold; a share needs one, a restage briefly two. */
export const SYSTEM_AUDIO_MAX_CAPTURES = 4;

export type SystemAudioIsolationMode = 'exclude-pid' | 'include-pid' | 'global';

export interface SystemAudioStartOptions {
  /** Electron desktopCapturer source id (e.g. `window:12345:0` or `screen:0:0`). */
  sourceId?: string | null;
  /** Axon main PID to exclude when capturing full screen / fallback mix. */
  excludePid?: number | null;
}

export type SystemAudioStartResult =
  | { ok: true; id: number; sampleRate: number; channels: number; mixChannels: number | null; isolationMode: SystemAudioIsolationMode }
  | { ok: false; reason: 'unsupported' | 'missing' | 'busy' | 'failed'; detail: string | null };

export interface SystemAudioEndInfo {
  /** Exit code of the helper; null when it was killed or failed to spawn. */
  code: number | null;
  /** The helper's last status line, typically an `error ... hr=0x...`. */
  detail: string | null;
}

export interface SystemAudioSink {
  /** A frame-aligned run of interleaved stereo float32 samples. */
  data(id: number, pcm: Buffer): void;
  /** The helper exited without being asked to. Not called after stop(). */
  ended(id: number, info: SystemAudioEndInfo): void;
}

export interface SystemAudioLoopbackDeps {
  platform: NodeJS.Platform;
  /** Absolute path of system-audio-loopback.exe, outside any asar archive. */
  helperPath: string;
  exists(path: string): boolean;
  spawn(command: string, args: readonly string[], options: SpawnOptions): ChildProcess;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

interface Capture {
  child: ChildProcess;
  sink: SystemAudioSink;
  /** Forward PCM only once the start has been answered, so no chunk precedes its id. */
  started: boolean;
  stopping: boolean;
  remainder: Buffer | null;
  lastStatus: string | null;
  /** Armed by stop(): kills a helper that does not exit after its stdin closes. */
  killTimer: unknown;
}

/** `ready mode=exclude-pid targetPid=123 mixChannels=8 mixRate=48000` -> 'exclude-pid'. */
export function parseIsolationMode(line: string): SystemAudioIsolationMode | null {
  const match = /\bmode=(exclude-pid|include-pid|global)\b/.exec(line);
  return (match?.[1] as SystemAudioIsolationMode | undefined) ?? null;
}

/**
 * Builds strict CLI args for `system-audio-loopback.exe`:
 * - Sharing a specific window (`window:<hwnd>:...`): passes `--include-hwnd <hwnd>`
 *   plus `--exclude-pid <pid>` as safety fallback so Axon never echoes itself.
 * - Sharing a whole screen (`screen:...`): passes `--exclude-pid <pid>` so
 *   call voices played by Axon are excluded from the Windows audio mix.
 */
export function buildLoopbackHelperArgs(options?: SystemAudioStartOptions): string[] {
  const args: string[] = [];
  const sourceId = typeof options?.sourceId === 'string' ? options.sourceId.trim() : '';
  const winMatch = /^window:(\d+):/.exec(sourceId);
  if (winMatch?.[1]) {
    args.push('--include-hwnd', winMatch[1]);
  }
  const pid = options?.excludePid;
  if (typeof pid === 'number' && Number.isInteger(pid) && pid > 0) {
    args.push('--exclude-pid', String(pid));
  }
  return args;
}

/** `ready mixChannels=8 mixRate=48000` → 8; null when the helper could not read the mix format. */
export function parseMixChannels(line: string): number | null {
  const match = /\bmixChannels=(\d+)/.exec(line);
  if (!match) return null;
  const channels = Number(match[1]);
  return channels > 0 ? channels : null;
}

/**
 * Splits `chunk` (prefixed with what was left over last time) at the last whole
 * frame. Pipes cut wherever they like; the renderer reads Float32 pairs.
 */
export function alignFrames(remainder: Buffer | null, chunk: Buffer): { frames: Buffer | null; remainder: Buffer | null } {
  const joined = remainder ? Buffer.concat([remainder, chunk]) : chunk;
  const whole = joined.length - (joined.length % SYSTEM_AUDIO_FRAME_BYTES);
  return {
    frames: whole > 0 ? joined.subarray(0, whole) : null,
    remainder: whole < joined.length ? Buffer.from(joined.subarray(whole)) : null,
  };
}

export class SystemAudioLoopback {
  private readonly captures = new Map<number, Capture>();
  private nextId = 1;

  constructor(private readonly deps: SystemAudioLoopbackDeps) {}

  /** Whether this build can capture at all, before anything is spawned. */
  isAvailable(): boolean {
    return this.deps.platform === 'win32' && this.deps.exists(this.deps.helperPath);
  }

  get activeCount(): number {
    return this.captures.size;
  }

  start(sink: SystemAudioSink, options?: SystemAudioStartOptions): Promise<SystemAudioStartResult> {
    if (this.deps.platform !== 'win32') return Promise.resolve({ ok: false, reason: 'unsupported', detail: null });
    if (!this.deps.exists(this.deps.helperPath)) return Promise.resolve({ ok: false, reason: 'missing', detail: this.deps.helperPath });
    if (this.captures.size >= SYSTEM_AUDIO_MAX_CAPTURES) return Promise.resolve({ ok: false, reason: 'busy', detail: null });

    const id = this.nextId++;
    const helperArgs = buildLoopbackHelperArgs(options);
    let child: ChildProcess;
    try {
      child = this.deps.spawn(this.deps.helperPath, helperArgs, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    } catch (err) {
      return Promise.resolve({ ok: false, reason: 'failed', detail: err instanceof Error ? err.message : String(err) });
    }
    const capture: Capture = { child, sink, started: false, stopping: false, remainder: null, lastStatus: null, killTimer: undefined };
    this.captures.set(id, capture);

    return new Promise<SystemAudioStartResult>((resolve) => {
      let answered = false;
      const answer = (result: SystemAudioStartResult): void => {
        if (answered) return;
        answered = true;
        this.deps.clearTimeout(timer);
        if (result.ok) capture.started = true;
        resolve(result);
      };
      const fail = (detail: string | null): void => {
        if (answered) return;
        this.stop(id);
        answer({ ok: false, reason: 'failed', detail });
      };
      const timer = this.deps.setTimeout(() => fail('The system-audio helper did not open the device in time'), SYSTEM_AUDIO_START_TIMEOUT_MS);

      let pendingLine = '';
      child.stderr?.setEncoding('utf8');
      child.stderr?.on('data', (text: string) => {
        pendingLine += text;
        let newline: number;
        while ((newline = pendingLine.indexOf('\n')) >= 0) {
          const line = pendingLine.slice(0, newline).trim();
          pendingLine = pendingLine.slice(newline + 1);
          if (!line) continue;
          capture.lastStatus = line;
          console.log(`[Main:SystemAudio] #${id} ${line}`);
          if (line.startsWith('ready')) {
            answer({
              ok: true,
              id,
              sampleRate: SYSTEM_AUDIO_SAMPLE_RATE,
              channels: SYSTEM_AUDIO_CHANNELS,
              mixChannels: parseMixChannels(line),
              isolationMode: parseIsolationMode(line) ?? 'global',
            });
          }
        }
      });

      child.stdout?.on('data', (chunk: Buffer) => {
        if (!capture.started || capture.stopping) return;
        const { frames, remainder } = alignFrames(capture.remainder, chunk);
        capture.remainder = remainder;
        if (frames) sink.data(id, frames);
      });

      // A closed pipe on our side (the helper exited first) must not surface as an
      // uncaught EPIPE in the main process.
      child.stdin?.on('error', () => undefined);

      child.on('error', (err) => {
        console.error(`[Main:SystemAudio] #${id} helper error:`, err);
        if (!answered) {
          this.captures.delete(id);
          answer({ ok: false, reason: 'failed', detail: err.message });
        }
      });

      child.on('exit', (code) => {
        const wasStopping = capture.stopping;
        this.captures.delete(id);
        if (capture.killTimer !== undefined) this.deps.clearTimeout(capture.killTimer);
        if (!answered) {
          answer({ ok: false, reason: 'failed', detail: capture.lastStatus });
          return;
        }
        if (!wasStopping) sink.ended(id, { code, detail: capture.lastStatus });
      });
    });
  }

  /**
   * Adjusts the local Windows session volume multiplier (0..1) for the target
   * app / non-Axon apps being captured, while keeping captured PCM compensated.
   */
  setLocalGain(id: number, gain: number): boolean {
    const capture = this.captures.get(id);
    if (!capture || !capture.started || capture.stopping || !Number.isFinite(gain)) return false;
    const clamped = Math.max(0, Math.min(1, gain));
    try {
      if (!capture.child.stdin || capture.child.stdin.destroyed || !capture.child.stdin.writable) return false;
      capture.child.stdin.write(`gain ${clamped.toFixed(4)}\n`);
      return true;
    } catch {
      return false;
    }
  }

  /** Ends one capture: sends stop and closes stdin so Windows volumes restore cleanly, then kills if it lingers. */
  stop(id: number): void {
    const capture = this.captures.get(id);
    if (!capture || capture.stopping) return;
    capture.stopping = true;
    try {
      if (capture.child.stdin && !capture.child.stdin.destroyed && capture.child.stdin.writable) {
        capture.child.stdin.write('stop\n');
      }
      capture.child.stdin?.end();
    } catch {
      // Pipe already closed.
    }
    capture.killTimer = this.deps.setTimeout(() => {
      if (capture.child.exitCode === null && capture.child.signalCode === null) capture.child.kill();
    }, SYSTEM_AUDIO_STOP_GRACE_MS);
  }

  /** Ends every capture: the page went away, so nothing will read them. */
  stopAll(): void {
    for (const id of [...this.captures.keys()]) this.stop(id);
  }

  /**
   * Gracefully stops every active capture and waits (up to `timeoutMs`) for the
   * helper processes to restore Windows ISimpleAudioVolume and exit before the
   * Electron main process tears down.
   */
  stopAllAndWait(timeoutMs = 600): Promise<void> {
    const active = [...this.captures.values()].map((c) => c.child);
    if (active.length === 0) return Promise.resolve();
    this.stopAll();
    return new Promise<void>((resolve) => {
      let remaining = active.filter((child) => child.exitCode === null && child.signalCode === null).length;
      if (remaining === 0) {
        resolve();
        return;
      }
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        this.deps.clearTimeout(timer);
        resolve();
      };
      const timer = this.deps.setTimeout(done, timeoutMs);
      for (const child of active) {
        if (child.exitCode !== null || child.signalCode !== null) continue;
        child.once('exit', () => {
          remaining -= 1;
          if (remaining <= 0) done();
        });
      }
    });
  }

  /** Synchronous last resort for app quit, when no timer will fire. */
  killAll(): void {
    for (const capture of this.captures.values()) {
      capture.stopping = true;
      try {
        if (capture.child.stdin && !capture.child.stdin.destroyed && capture.child.stdin.writable) {
          capture.child.stdin.write('stop\n');
          capture.child.stdin.end();
        }
      } catch {
        // Ignore pipe errors during shutdown.
      }
      capture.child.kill();
    }
    this.captures.clear();
  }
}

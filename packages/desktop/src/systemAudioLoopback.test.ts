import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChildProcess } from 'child_process';
import {
  SystemAudioLoopback,
  SYSTEM_AUDIO_MAX_CAPTURES,
  SYSTEM_AUDIO_START_TIMEOUT_MS,
  SYSTEM_AUDIO_STOP_GRACE_MS,
  alignFrames,
  buildLoopbackHelperArgs,
  parseIsolationMode,
  parseMixChannels,
  type SystemAudioLoopbackDeps,
  type SystemAudioSink,
} from './systemAudioLoopback';

class FakeChild extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  kill = vi.fn(() => {
    this.signalCode = 'SIGTERM';
    this.emit('exit', null);
    return true;
  });
  status(line: string): void {
    this.stderr.write(`${line}\r\n`);
  }
  exit(code: number): void {
    this.exitCode = code;
    this.emit('exit', code);
  }
}

let children: FakeChild[];
let timers: Array<{ fn: () => void; ms: number; cleared: boolean }>;
let present: boolean;

function deps(overrides: Partial<SystemAudioLoopbackDeps> = {}): SystemAudioLoopbackDeps {
  return {
    platform: 'win32',
    helperPath: 'C:\\Axon\\resources\\app.asar.unpacked\\resources\\win\\system-audio-loopback.exe',
    exists: () => present,
    spawn: () => {
      const child = new FakeChild();
      children.push(child);
      return child as unknown as ChildProcess;
    },
    setTimeout: (fn, ms) => {
      const timer = { fn, ms, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimeout: (handle) => { (handle as { cleared: boolean }).cleared = true; },
    ...overrides,
  };
}

function sink() {
  return { data: vi.fn<SystemAudioSink['data']>(), ended: vi.fn<SystemAudioSink['ended']>() };
}

/** Lets the PassThrough streams deliver what was written to them. */
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

beforeEach(() => {
  children = [];
  timers = [];
  present = true;
});

describe('helpers', () => {
  it('reads the mix channel count off the ready line', () => {
    expect(parseMixChannels('ready mixChannels=8 mixRate=48000')).toBe(8);
    expect(parseMixChannels('ready mixChannels=0 mixRate=0')).toBeNull();
    expect(parseMixChannels('ready')).toBeNull();
  });

  it('cuts chunks at whole stereo float32 frames and carries the rest', () => {
    const first = alignFrames(null, Buffer.alloc(13, 1));
    expect(first.frames?.length).toBe(8);
    expect(first.remainder?.length).toBe(5);
    const second = alignFrames(first.remainder, Buffer.alloc(3, 2));
    expect(second.frames?.length).toBe(8);
    expect(second.remainder).toBeNull();
    expect(alignFrames(null, Buffer.alloc(4)).frames).toBeNull();
  });
});

describe('SystemAudioLoopback with a surround output', () => {
  it.each([6, 8])('reports the %i-channel mix and still delivers stereo frames', async (mixChannels) => {
    const loopback = new SystemAudioLoopback(deps());
    const out = sink();
    const started = loopback.start(out);
    const child = children[0]!;
    child.status(`ready mixChannels=${mixChannels} mixRate=48000`);
    await expect(started).resolves.toEqual({ ok: true, id: 1, sampleRate: 48_000, channels: 2, mixChannels, isolationMode: 'global' });
    // The helper writes the engine's stereo downmix, whatever the endpoint mixes.
    child.stdout.write(Buffer.alloc(16));
    await flush();
    expect(out.data.mock.calls.map(([, pcm]) => pcm.length)).toEqual([16]);
  });
});

describe('SystemAudioLoopback', () => {
  it('answers once the helper has opened the device, then streams frame-aligned PCM', async () => {
    const loopback = new SystemAudioLoopback(deps());
    const out = sink();
    const started = loopback.start(out);
    const child = children[0]!;

    // PCM that races ahead of the ready line is dropped: the renderer has no id for it yet.
    child.stdout.write(Buffer.alloc(8));
    await flush();
    child.status('ready mixChannels=8 mixRate=48000');
    await expect(started).resolves.toEqual({ ok: true, id: 1, sampleRate: 48_000, channels: 2, mixChannels: 8, isolationMode: 'global' });
    expect(out.data).not.toHaveBeenCalled();

    child.stdout.write(Buffer.alloc(12, 1));
    child.stdout.write(Buffer.alloc(4, 1));
    await flush();
    const lengths = out.data.mock.calls.map(([, pcm]) => (pcm as Buffer).length);
    expect(lengths).toEqual([8, 8]);
    expect(out.data.mock.calls[0]![0]).toBe(1);
  });

  it('reports the helper error when the device will not open', async () => {
    const loopback = new SystemAudioLoopback(deps());
    const started = loopback.start(sink());
    const child = children[0]!;
    child.status('error Initialize hr=0x88890008');
    await flush();
    child.exit(3);
    await expect(started).resolves.toEqual({ ok: false, reason: 'failed', detail: 'error Initialize hr=0x88890008' });
    expect(loopback.activeCount).toBe(0);
  });

  it('gives up on a helper that never opens the device', async () => {
    const loopback = new SystemAudioLoopback(deps());
    const started = loopback.start(sink());
    const startTimer = timers.find((t) => t.ms === SYSTEM_AUDIO_START_TIMEOUT_MS)!;
    startTimer.fn();
    await expect(started).resolves.toMatchObject({ ok: false, reason: 'failed' });
    timers.find((t) => t.ms === SYSTEM_AUDIO_STOP_GRACE_MS)!.fn();
    expect(children[0]!.kill).toHaveBeenCalled();
  });

  it('closes stdin to stop, kills a helper that lingers, and does not report the stop as an end', async () => {
    const loopback = new SystemAudioLoopback(deps());
    const out = sink();
    const started = loopback.start(out);
    const child = children[0]!;
    child.status('ready mixChannels=2 mixRate=48000');
    await started;
    const closedStdin = new Promise<void>((resolve) => child.stdin.on('finish', () => resolve()));

    loopback.stop(1);
    await closedStdin;
    timers.find((t) => t.ms === SYSTEM_AUDIO_STOP_GRACE_MS)!.fn();

    expect(child.kill).toHaveBeenCalledTimes(1);
    expect(out.ended).not.toHaveBeenCalled();
    expect(loopback.activeCount).toBe(0);
  });

  it('does not kill a helper that already exited on its own after stdin closed', async () => {
    const loopback = new SystemAudioLoopback(deps());
    const started = loopback.start(sink());
    const child = children[0]!;
    child.status('ready mixChannels=2 mixRate=48000');
    await started;
    loopback.stop(1);
    child.exit(0);
    const grace = timers.find((t) => t.ms === SYSTEM_AUDIO_STOP_GRACE_MS)!;
    expect(grace.cleared).toBe(true);
  });

  it('tells the renderer when the helper dies by itself', async () => {
    const loopback = new SystemAudioLoopback(deps());
    const out = sink();
    const started = loopback.start(out);
    const child = children[0]!;
    child.status('ready mixChannels=8 mixRate=48000');
    await started;
    child.status('error GetNextPacketSize hr=0x88890004');
    await flush();
    child.exit(4);
    expect(out.ended).toHaveBeenCalledWith(1, { code: 4, detail: 'error GetNextPacketSize hr=0x88890004' });
  });

  it('refuses off Windows, without the helper, and beyond the capture cap', async () => {
    await expect(new SystemAudioLoopback(deps({ platform: 'darwin' })).start(sink())).resolves.toMatchObject({ ok: false, reason: 'unsupported' });
    present = false;
    const missing = new SystemAudioLoopback(deps());
    expect(missing.isAvailable()).toBe(false);
    await expect(missing.start(sink())).resolves.toMatchObject({ ok: false, reason: 'missing' });
    expect(children).toHaveLength(0);

    present = true;
    const loopback = new SystemAudioLoopback(deps());
    for (let i = 0; i < SYSTEM_AUDIO_MAX_CAPTURES; i++) void loopback.start(sink());
    await expect(loopback.start(sink())).resolves.toMatchObject({ ok: false, reason: 'busy' });
  });

  it('stops every capture at once when the page goes away', async () => {
    const loopback = new SystemAudioLoopback(deps());
    void loopback.start(sink());
    void loopback.start(sink());
    loopback.killAll();
    expect(children.every((c) => c.kill.mock.calls.length === 1)).toBe(true);
    expect(loopback.activeCount).toBe(0);
  });

  it('builds process-isolation helper args for window and screen sources', () => {
    expect(buildLoopbackHelperArgs({ sourceId: 'window:4242:0', excludePid: 1337 })).toEqual([
      '--include-hwnd', '4242',
      '--exclude-pid', '1337',
    ]);
    expect(buildLoopbackHelperArgs({ sourceId: 'screen:0:0', excludePid: 1337 })).toEqual([
      '--exclude-pid', '1337',
    ]);
    expect(buildLoopbackHelperArgs({ sourceId: 'window:notanumber:0', excludePid: -1 })).toEqual([]);
  });

  it('parses isolationMode from ready lines and forwards spawn args', async () => {
    const spawns: string[][] = [];
    const loopback = new SystemAudioLoopback(deps({
      spawn: (_cmd, args) => {
        spawns.push([...args]);
        const child = new FakeChild();
        children.push(child);
        return child as unknown as ChildProcess;
      },
    }));
    const started = loopback.start(sink(), { sourceId: 'window:9911:0', excludePid: 555 });
    const child = children[0]!;
    child.status('ready mode=include-pid targetPid=888 mixChannels=2 mixRate=48000');
    await expect(started).resolves.toMatchObject({ ok: true, isolationMode: 'include-pid', mixChannels: 2 });
    expect(spawns[0]).toEqual(['--include-hwnd', '9911', '--exclude-pid', '555']);
    expect(parseIsolationMode('ready mode=exclude-pid targetPid=10')).toBe('exclude-pid');
    expect(parseIsolationMode('ready mixChannels=2')).toBeNull();
  });

  it('forwards clamped local gain commands and sends stop before closing stdin', async () => {
    const loopback = new SystemAudioLoopback(deps());
    const started = loopback.start(sink(), { sourceId: 'window:77:0', excludePid: 123 });
    const child = children[0]!;
    const received: string[] = [];
    child.stdin.setEncoding('utf8');
    child.stdin.on('data', (chunk: string) => received.push(chunk));

    // Ignored before ready
    expect(loopback.setLocalGain(1, 0.25)).toBe(false);

    child.status('ready mode=include-pid targetPid=99 mixChannels=2 mixRate=48000');
    await started;

    expect(loopback.setLocalGain(1, 0.145)).toBe(true);
    expect(loopback.setLocalGain(1, -0.5)).toBe(true);
    expect(loopback.setLocalGain(1, 2.5)).toBe(true);
    loopback.stop(1);
    expect(loopback.setLocalGain(1, 0.5)).toBe(false);
    await flush();

    expect(received.join('')).toBe('gain 0.1450\ngain 0.0000\ngain 1.0000\nstop\n');
  });

  it('stopAllAndWait waits for helpers to exit cleanly on stop and bounds hanging helpers by timeout', async () => {
    const loopback = new SystemAudioLoopback(deps());
    // Empty resolves immediately
    await loopback.stopAllAndWait(500);

    const s1 = loopback.start(sink(), { sourceId: 'window:11:0', excludePid: 1 });
    const c1 = children[0]!;
    c1.status('ready mode=include-pid targetPid=11 mixChannels=2 mixRate=48000');
    await s1;

    let drained = false;
    const waitPromise = loopback.stopAllAndWait(500).then(() => { drained = true; });
    await flush();
    expect(drained).toBe(false);
    expect(c1.kill).not.toHaveBeenCalled();

    c1.exit(0);
    await waitPromise;
    expect(drained).toBe(true);
    expect(loopback.activeCount).toBe(0);

    // Now test timeout bound when a helper refuses to exit
    const s2 = loopback.start(sink(), { sourceId: 'window:22:0', excludePid: 1 });
    const c2 = children[1]!;
    c2.status('ready mode=include-pid targetPid=22 mixChannels=2 mixRate=48000');
    await s2;

    let timedOut = false;
    const bounded = loopback.stopAllAndWait(600).then(() => { timedOut = true; });
    await flush();
    expect(timedOut).toBe(false);
    const waitTimer = timers.find((t) => !t.cleared && t.ms === 600);
    expect(waitTimer).toBeDefined();
    waitTimer!.fn();
    await bounded;
    expect(timedOut).toBe(true);
  });
});

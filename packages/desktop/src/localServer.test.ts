import { describe, it, expect } from 'vitest';
import {
  classifyWatchdogText,
  LocalServerError,
  createLocalServer,
  decodeWslOutput,
  isDistroListed,
  parseConfig,
  parseCoreCount,
  parseInspectOutput,
  parseMeminfo,
  parseBackupTimes,
  parseSizeToMb,
  parseStatsOutput,
  parseWatchdogJournal,
  MAX_TELEMETRY_SAMPLES,
  TelemetryHistory,
  parseTrustedOrigin,
  validateLimits,
  type LocalServerResult,
  type LocalServerStatus,
  type StartProgress,
  type WslCallOptions,
  type WslResult,
} from './localServer';

const VALID_CONFIG = {
  distro: 'axon-wsl',
  composeDir: '/opt/axon',
  services: { app: 'axon', media: ['axon-livekit'] },
  trustedOrigins: ['https://backspace.example.net', 'http://localhost:5173'],
};

// ---------------------------------------------------------------------------
// Fake WSL
// ---------------------------------------------------------------------------

interface Call {
  args: readonly string[];
  options: WslCallOptions;
}

type Handler = (args: readonly string[], options: WslCallOptions) => WslResult | undefined | Promise<WslResult | undefined>;

const ok = (stdout = ''): WslResult => ({ code: 0, stdout, stderr: '' });

function inspectLine(over: { name?: string; running?: boolean; health?: string | null; memory?: number; nano?: number } = {}): string {
  const state: Record<string, unknown> = { Running: over.running ?? true };
  if (over.health !== null) state.Health = { Status: over.health ?? 'healthy' };
  return JSON.stringify({
    Name: `/${over.name ?? 'axon'}`,
    State: state,
    HostConfig: { Memory: over.memory ?? 2 * 1024 ** 3, NanoCpus: over.nano ?? 2e9 },
  });
}

const MEMINFO = 'MemTotal:       16384000 kB\nMemFree:         1000000 kB\nMemAvailable:    8192000 kB\n';

interface Rig {
  calls: Call[];
  exec: (args: readonly string[], options: WslCallOptions) => Promise<WslResult>;
  progress: StartProgress[];
  logs: string[];
  clock: { t: number };
  server: ReturnType<typeof createLocalServer>;
}

/** `handlers` are tried in order; the first that returns a value answers. */
function rig(handlers: Handler[], config: unknown = VALID_CONFIG): Rig {
  const calls: Call[] = [];
  const progress: StartProgress[] = [];
  const logs: string[] = [];
  const clock = { t: 0 };
  const exec = async (args: readonly string[], options: WslCallOptions): Promise<WslResult> => {
    calls.push({ args, options });
    for (const handler of handlers) {
      const answer = await handler(args, options);
      if (answer !== undefined) return answer;
    }
    throw new Error(`unexpected call: ${args.join(' ')}`);
  };
  const server = createLocalServer({
    configPath: 'local-server.json',
    exec,
    readFile: async () => {
      if (config === null) throw new Error('ENOENT');
      return typeof config === 'string' ? config : JSON.stringify(config);
    },
    sleep: async (ms) => {
      clock.t += ms;
    },
    now: () => clock.t,
    onProgress: (p) => progress.push(p),
    log: (m) => logs.push(m),
  });
  return { calls, exec, progress, logs, clock, server };
}

const wslListed: Handler = (args) =>
  args[0] === '--list' ? ok('axon-wsl\r\n') : undefined;
const wslNotListed: Handler = (args) =>
  args[0] === '--list' ? { code: 1, stdout: '', stderr: 'no running distributions' } : undefined;
const meminfo: Handler = (args) => (args.includes('/proc/meminfo') ? ok(MEMINFO) : undefined);
const nproc: Handler = (args) => (args.includes('nproc') ? ok('8\n') : undefined);
const inspectApp = (over?: Parameters<typeof inspectLine>[0]): Handler => (args) =>
  args.includes('inspect') ? ok(`${inspectLine(over)}\n${inspectLine({ name: 'axon-livekit', health: null })}\n`) : undefined;
const stats: Handler = (args) =>
  args.includes('stats')
    ? ok('{"Name":"axon","MemUsage":"512MiB / 2GiB","CPUPerc":"3.2%"}\n{"Name":"axon-livekit","MemUsage":"80.5MiB / 7.8GiB","CPUPerc":"1%"}\n')
    : undefined;

function expectOk<T>(result: LocalServerResult<T>): T {
  if (!result.ok) throw new Error(`expected ok, got ${result.error.code}: ${result.error.message}`);
  return result.value;
}

function expectError<T>(result: LocalServerResult<T>, code: string): void {
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.code).toBe(code);
}

// ---------------------------------------------------------------------------
// Pure pieces
// ---------------------------------------------------------------------------

describe('parseConfig', () => {
  it('accepts the documented shape and strips a trailing slash', () => {
    expect(parseConfig(VALID_CONFIG)).toEqual(VALID_CONFIG);
    expect(parseConfig({ ...VALID_CONFIG, composeDir: '/mnt/e/x/' })?.composeDir).toBe('/mnt/e/x');
  });

  it('rejects anything that is not an object', () => {
    for (const bad of [null, undefined, 'x', 3, [], true]) expect(parseConfig(bad)).toBeNull();
  });

  it('rejects an unsafe distro', () => {
    for (const distro of ['', 'a b', 'a;b', '-d', 'a'.repeat(65), 'ünï', 'a\nb', 42]) {
      expect(parseConfig({ ...VALID_CONFIG, distro })).toBeNull();
    }
  });

  it('rejects an unsafe compose directory', () => {
    for (const composeDir of ['', 'relative/path', '/', '/a/../b', '/a b', '/a;rm', '/a$HOME', `/${'a'.repeat(256)}`, 'C:\\x', '/a..b']) {
      expect(parseConfig({ ...VALID_CONFIG, composeDir })).toBeNull();
    }
  });

  it('rejects unsafe container names', () => {
    for (const app of ['', 'a b', '-rm', 'a/b', 'a'.repeat(65)]) {
      expect(parseConfig({ ...VALID_CONFIG, services: { app, media: [] } })).toBeNull();
    }
    expect(parseConfig({ ...VALID_CONFIG, services: { app: 'axon', media: ['ok', 'bad name'] } })).toBeNull();
    expect(parseConfig({ ...VALID_CONFIG, services: { app: 'axon', media: 'axon-livekit' } })).toBeNull();
    expect(parseConfig({ ...VALID_CONFIG, services: { app: 'axon' } })).toBeNull();
    expect(parseConfig({ ...VALID_CONFIG, services: undefined })).toBeNull();
  });

  it('requires a non-empty allowlist of valid origins and normalizes each to its exact origin', () => {
    const withoutOrigins = { ...VALID_CONFIG, trustedOrigins: undefined };
    expect(parseConfig(withoutOrigins)).toBeNull();
    expect(parseConfig({ ...VALID_CONFIG, trustedOrigins: [] })).toBeNull();
    expect(parseConfig({ ...VALID_CONFIG, trustedOrigins: 'https://a.example' })).toBeNull();
    expect(parseConfig({ ...VALID_CONFIG, trustedOrigins: ['https://a.example', 'ftp://a.example'] })).toBeNull();
    expect(parseConfig({ ...VALID_CONFIG, trustedOrigins: ['https://A.Example:443/', 'https://a.example'] })?.trustedOrigins).toEqual(['https://a.example']);
  });
});

describe('parseTrustedOrigin', () => {
  it('accepts https hosts and http only for localhost and 127.0.0.1', () => {
    expect(parseTrustedOrigin('https://backspace.example.net')).toBe('https://backspace.example.net');
    expect(parseTrustedOrigin('https://backspace.example.net:8443')).toBe('https://backspace.example.net:8443');
    expect(parseTrustedOrigin('http://localhost:5173')).toBe('http://localhost:5173');
    expect(parseTrustedOrigin('http://127.0.0.1:3005/')).toBe('http://127.0.0.1:3005');
  });

  it('rejects plain http elsewhere, paths, queries, credentials and non-strings', () => {
    for (const bad of [
      'http://backspace.example.net', 'http://192.168.0.5:3005', 'https://a.example/path', 'https://a.example/?x=1',
      'https://a.example/#h', 'https://user:pw@a.example', 'file:///C:/x', 'javascript:alert(1)', 'not a url', '', 42, null,
    ]) {
      expect(parseTrustedOrigin(bad)).toBeNull();
    }
  });
});

describe('output parsers', () => {
  it('decodes UTF-16LE output of wsl.exe and plain UTF-8', () => {
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('axon-wsl\r\n', 'utf16le')]);
    expect(decodeWslOutput(utf16)).toBe('axon-wsl\r\n');
    expect(decodeWslOutput(Buffer.from('plain\n', 'utf8'))).toBe('plain\n');
    expect(decodeWslOutput(Buffer.alloc(0))).toBe('');
  });

  it('finds the distro in the running list, with stray NULs and BOM', () => {
    expect(isDistroListed('axon-wsl\r\nUbuntu\r\n', 'axon-wsl')).toBe(true);
    expect(isDistroListed('\uFEFFa\0x\0o\0n-wsl\0\r\n', 'axon-wsl')).toBe(true);
    expect(isDistroListed('Ubuntu\r\n', 'axon-wsl')).toBe(false);
    expect(isDistroListed('', 'axon-wsl')).toBe(false);
    expect(isDistroListed('axon-wsl-2\r\n', 'axon-wsl')).toBe(false);
  });

  it('parses sizes in both unit families', () => {
    expect(parseSizeToMb('512MiB')).toBe(512);
    expect(parseSizeToMb('2GiB')).toBe(2048);
    expect(parseSizeToMb(' 1.5GiB ')).toBe(1536);
    expect(parseSizeToMb('1024KiB')).toBe(1);
    expect(parseSizeToMb('0B')).toBe(0);
    expect(parseSizeToMb('lots')).toBeNull();
    expect(parseSizeToMb('12 parsecs')).toBeNull();
    expect(parseSizeToMb('')).toBeNull();
  });

  it('parses docker inspect lines and reports unexpected output as a typed error', () => {
    const parsed = parseInspectOutput(`${inspectLine({ health: 'starting' })}\n\n${inspectLine({ name: 'b', running: false })}\n`);
    expect(parsed.get('axon')).toMatchObject({ running: true, health: 'starting', memoryLimitBytes: 2 * 1024 ** 3, nanoCpus: 2e9 });
    expect(parsed.get('b')?.running).toBe(false);
    expect(parseInspectOutput(inspectLine({ health: null })).get('axon')?.health).toBe('none');
    for (const bad of ['not json', '[]', '{"Name":1}', '{"Name":"/a"}']) {
      try {
        parseInspectOutput(bad);
        expect.unreachable();
      } catch (error) {
        expect(error).toBeInstanceOf(LocalServerError);
        expect((error as LocalServerError).code).toBe('command_failed');
      }
    }
  });

  it('parses docker stats lines', () => {
    const parsed = parseStatsOutput('{"Name":"axon","MemUsage":"512MiB / 2GiB"}\n{"Name":"x","MemUsage":"weird"}\n');
    expect(parsed.get('axon')).toEqual({ memUsageMb: 512, memLimitMb: 2048 });
    expect(parsed.get('x')).toEqual({ memUsageMb: null, memLimitMb: null });
    expect(() => parseStatsOutput('oops')).toThrow(LocalServerError);
  });

  it('parses meminfo and the core count', () => {
    expect(parseMeminfo(MEMINFO)).toEqual({ memTotalMb: 16000, memAvailableMb: 8000 });
    expect(() => parseMeminfo('nothing here')).toThrow(LocalServerError);
    expect(parseCoreCount('12\n')).toBe(12);
    for (const bad of ['', 'x', '0', '-2', '1.5']) expect(() => parseCoreCount(bad)).toThrow(LocalServerError);
  });
});

describe('validateLimits', () => {
  const host = { memTotalMb: 16000, cpuCores: 8 };

  it('accepts values inside the host', () => {
    expect(validateLimits({ memoryGb: 4, cpuCores: 2.5 }, host)).toEqual({ memoryGb: 4, cpuCores: 2.5 });
    expect(validateLimits({ memoryGb: 1, cpuCores: 1 }, host)).toEqual({ memoryGb: 1, cpuCores: 1 });
    expect(validateLimits({ memoryGb: 15, cpuCores: 8 }, host)).toEqual({ memoryGb: 15, cpuCores: 8 });
  });

  it('rejects out-of-range and malformed values', () => {
    const bad: unknown[] = [
      null, 'x', {}, { memoryGb: 4 }, { cpuCores: 2 },
      { memoryGb: 0, cpuCores: 2 }, { memoryGb: 16, cpuCores: 2 },
      { memoryGb: 2.5, cpuCores: 2 }, { memoryGb: '4', cpuCores: 2 },
      { memoryGb: 4, cpuCores: 0.5 }, { memoryGb: 4, cpuCores: 9 },
      { memoryGb: 4, cpuCores: 1.3 }, { memoryGb: Number.NaN, cpuCores: 2 },
      { memoryGb: 4, cpuCores: Number.POSITIVE_INFINITY }, { memoryGb: -1, cpuCores: 2 },
    ];
    for (const input of bad) {
      try {
        validateLimits(input, host);
        expect.unreachable();
      } catch (error) {
        expect((error as LocalServerError).code).toBe('invalid_limits');
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Controller
// ---------------------------------------------------------------------------

describe('getStatus', () => {
  it('is not configured without a valid file, and runs nothing', async () => {
    for (const config of [null, 'not json', { distro: 'x' }]) {
      const r = rig([], config);
      const status = expectOk(await r.server.getStatus());
      expect(status.configured).toBe(false);
      expect(r.calls).toHaveLength(0);
    }
  });

  it('does not wake WSL when it is off: it only lists, and reports every container down', async () => {
    const r = rig([wslNotListed]);
    const status = expectOk(await r.server.getStatus());
    expect(status).toMatchObject({ configured: true, wslRunning: false, host: null, limits: null });
    expect(status.containers.map((c) => [c.name, c.running, c.health])).toEqual([
      ['axon', false, 'unknown'],
      ['axon-livekit', false, 'unknown'],
    ]);
    expect(r.calls).toEqual([{ args: ['--list', '--running', '--quiet'], options: expect.objectContaining({ timeoutMs: expect.any(Number) }) }]);
  });

  it('reports containers, memory and the applied limits when everything runs', async () => {
    const r = rig([wslListed, inspectApp(), stats, meminfo, nproc]);
    const status = expectOk(await r.server.getStatus());
    expect(status.wslRunning).toBe(true);
    expect(status.host).toEqual({ memTotalMb: 16000, memAvailableMb: 8000, cpuCores: 8 });
    expect(status.limits).toEqual({ memoryGb: 2, cpuCores: 2 });
    expect(status.containers[0]).toEqual({ name: 'axon', running: true, health: 'healthy', memUsageMb: 512, memLimitMb: 2048, cpus: 2 });
    expect(status.containers[1]).toMatchObject({ name: 'axon-livekit', running: true, health: 'none', memUsageMb: 80.5 });
  });

  it('uses fixed argv with no shell and a timeout on every call', async () => {
    const r = rig([wslListed, inspectApp(), stats, meminfo, nproc]);
    await r.server.getStatus();
    for (const call of r.calls) {
      expect(call.options.timeoutMs).toBeGreaterThan(0);
      expect(['--list', '-d']).toContain(call.args[0]);
      expect(call.args).not.toContain('sh');
      expect(call.args).not.toContain('-c');
    }
    const inspectCall = r.calls.find((c) => c.args.includes('inspect'));
    expect(inspectCall?.args).toEqual(['-d', 'axon-wsl', '--exec', 'docker', 'inspect', '--format', '{{json .}}', 'axon', 'axon-livekit']);
  });

  it('asks for stats only about running containers, and skips it when none run', async () => {
    const r = rig([
      wslListed,
      (args) => (args.includes('inspect') ? ok(`${inspectLine({ running: false })}\n${inspectLine({ name: 'axon-livekit', running: false })}\n`) : undefined),
      meminfo,
      nproc,
    ]);
    const status = expectOk(await r.server.getStatus());
    expect(r.calls.some((c) => c.args.includes('stats'))).toBe(false);
    expect(status.containers.every((c) => !c.running && c.memUsageMb === null)).toBe(true);
  });

  it('treats a container that does not exist as down, not as an error', async () => {
    const r = rig([
      wslListed,
      (args) => (args.includes('inspect') ? { code: 1, stdout: '', stderr: 'Error: No such object: axon' } : undefined),
      meminfo,
      nproc,
    ]);
    const status = expectOk(await r.server.getStatus());
    expect(status.containers.every((c) => c.health === 'unknown' && !c.running)).toBe(true);
    expect(status.limits).toBeNull();
  });

  it('turns garbage output into a typed error, without the raw text', async () => {
    const r = rig([wslListed, (args) => (args.includes('inspect') ? ok('SECRET-GARBAGE') : undefined)]);
    const result = await r.server.getStatus();
    expectError(result, 'command_failed');
    expect(JSON.stringify(result)).not.toContain('SECRET-GARBAGE');
  });

  it('reports docker being down as command_failed and logs, but does not leak, stderr', async () => {
    const r = rig([wslListed, (args) => (args.includes('inspect') ? { code: 1, stdout: '', stderr: 'Cannot connect to the Docker daemon at /secret/path' } : undefined)]);
    const result = await r.server.getStatus();
    expectError(result, 'command_failed');
    expect(JSON.stringify(result)).not.toContain('/secret/path');
    expect(r.logs.join('\n')).toContain('/secret/path');
  });

  it('passes through the typed errors of the executor', async () => {
    for (const code of ['wsl_unavailable', 'timeout'] as const) {
      const r = rig([() => { throw new LocalServerError(code, 'x'); }]);
      expectError(await r.server.getStatus(), code);
    }
  });
});

describe('status cache and operations in progress', () => {
  const full = (): Handler[] => [wslListed, inspectApp(), stats, meminfo, nproc];
  const listCalls = (r: Rig): number => r.calls.filter((c) => c.args[0] === '--list').length;

  it('serves a status younger than 2 s from memory and refreshes after that', async () => {
    const r = rig(full());
    expectOk(await r.server.getStatus());
    const after = r.calls.length;
    expectOk(await r.server.getStatus());
    r.clock.t += 1_999;
    expectOk(await r.server.getStatus());
    expect(r.calls.length).toBe(after);
    r.clock.t += 2;
    expectOk(await r.server.getStatus());
    expect(r.calls.length).toBeGreaterThan(after);
  });

  it('shares one read between polls that overlap', async () => {
    const r = rig(full());
    const [one, two] = await Promise.all([r.server.getStatus(), r.server.getStatus()]);
    expect(expectOk(one)).toEqual(expectOk(two));
    expect(listCalls(r)).toBe(1);
  });

  it('drops the cache when an operation changes things', async () => {
    const r = rig([...full(), (args) => (args.includes('stop') ? ok() : undefined)]);
    expectOk(await r.server.getStatus());
    expectOk(await r.server.stop('stack'));
    const after = listCalls(r);
    expectOk(await r.server.getStatus());
    expect(listCalls(r)).toBeGreaterThan(after);
  });

  it('does not run anything in the distro for a poll that arrives during wsl --shutdown', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const r = rig([
      async (args) => {
        if (args[0] === '--shutdown') {
          await gate;
          return ok();
        }
        return undefined;
      },
      ...full(),
    ]);
    const stopping = r.server.stop('wsl');
    await new Promise((resolve) => setTimeout(resolve, 0));
    const polled = expectOk(await r.server.getStatus());
    expect(polled.wslRunning).toBe(true);
    expect(polled.host).toBeNull();
    const during = r.calls.filter((c) => c.args[0] !== '--shutdown');
    expect(during.every((c) => c.args[0] === '--list')).toBe(true);
    release();
    expectOk(await stopping);
  });

  it('stops a poll that was already running when the shutdown began, before it runs the next command', async () => {
    let releaseInspect: () => void = () => undefined;
    const inspectGate = new Promise<void>((resolve) => { releaseInspect = resolve; });
    let releaseShutdown: () => void = () => undefined;
    const shutdownGate = new Promise<void>((resolve) => { releaseShutdown = resolve; });
    const r = rig([
      async (args) => {
        if (args.includes('inspect') && r.calls.filter((c) => c.args.includes('inspect')).length === 1) {
          await inspectGate;
          return ok(`${inspectLine()}\n${inspectLine({ name: 'axon-livekit', health: null })}\n`);
        }
        return undefined;
      },
      async (args) => {
        if (args[0] === '--shutdown') {
          await shutdownGate;
          return ok();
        }
        return undefined;
      },
      ...full(),
    ]);
    const polling = r.server.getStatus();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const stopping = r.server.stop('wsl');
    await new Promise((resolve) => setTimeout(resolve, 0));
    releaseInspect();
    const polled = expectOk(await polling);
    expect(polled.host).toBeNull();
    expect(r.calls.some((c) => c.args.includes('/proc/meminfo') || c.args.includes('nproc') || c.args.includes('stats'))).toBe(false);
    releaseShutdown();
    expectOk(await stopping);
  });
});

describe('trustedOrigins', () => {
  it('exposes the allowlist of the current file and null when there is none', async () => {
    expect(await rig([]).server.trustedOrigins()).toEqual(['https://backspace.example.net', 'http://localhost:5173']);
    expect(await rig([], null).server.trustedOrigins()).toBeNull();
    expect(await rig([], { ...VALID_CONFIG, trustedOrigins: undefined }).server.trustedOrigins()).toBeNull();
  });
});

describe('stop', () => {
  const stopHandler: Handler = (args) => (args.includes('stop') ? ok() : undefined);

  it("'stack' stops only the configured containers that run, never the whole compose project", async () => {
    const r = rig([wslListed, stopHandler, inspectApp(), stats, meminfo, nproc]);
    expectOk(await r.server.stop('stack'));
    const stopCall = r.calls.find((c) => c.args.includes('stop'));
    expect(stopCall?.args).toEqual(['-d', 'axon-wsl', '--exec', 'docker', 'stop', 'axon', 'axon-livekit']);
    expect(r.calls.some((c) => c.args.includes('compose'))).toBe(false);
    expect(r.calls.some((c) => c.args[0] === '--shutdown')).toBe(false);
  });

  it("'stack' leaves out the containers that are already down", async () => {
    const r = rig([
      wslListed,
      stopHandler,
      (args) => (args.includes('inspect') ? ok(`${inspectLine()}\n${inspectLine({ name: 'axon-livekit', running: false, health: null })}\n`) : undefined),
      stats,
      meminfo,
      nproc,
    ]);
    expectOk(await r.server.stop('stack'));
    expect(r.calls.find((c) => c.args.includes('stop'))?.args.slice(-2)).toEqual(['stop', 'axon']);
  });

  it("'stack' runs no docker stop when nothing is running", async () => {
    const noneRunning: Handler = (args) =>
      args.includes('inspect') ? ok(`${inspectLine({ running: false })}\n${inspectLine({ name: 'axon-livekit', running: false, health: null })}\n`) : undefined;
    const quiet = rig([wslListed, stopHandler, noneRunning, stats, meminfo, nproc]);
    expectOk(await quiet.server.stop('stack'));
    expect(quiet.calls.some((c) => c.args.includes('stop'))).toBe(false);
  });

  it("'stack' does nothing, and does not wake WSL, when WSL is already off", async () => {
    const r = rig([wslNotListed]);
    const status = expectOk(await r.server.stop('stack'));
    expect(status.wslRunning).toBe(false);
    expect(r.calls.every((c) => c.args[0] === '--list')).toBe(true);
  });

  it("'wsl' runs wsl.exe --shutdown", async () => {
    let down = false;
    const r = rig([
      (args) => {
        if (args[0] === '--shutdown') {
          down = true;
          return ok();
        }
        return undefined;
      },
      (args) => (args[0] === '--list' ? (down ? { code: 1, stdout: '', stderr: '' } : ok('axon-wsl')) : undefined),
    ]);
    const status = expectOk(await r.server.stop('wsl'));
    expect(r.calls.find((c) => c.args[0] === '--shutdown')?.args).toEqual(['--shutdown']);
    expect(status.wslRunning).toBe(false);
  });

  it('reports a failing stop as command_failed', async () => {
    const r = rig([wslListed, (args) => (args.includes('stop') ? { code: 1, stdout: '', stderr: 'boom' } : undefined), inspectApp()]);
    expectError(await r.server.stop('stack'), 'command_failed');
  });

  it('refuses to run two operations at once', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const r = rig([
      wslListed,
      async (args) => {
        if (args.includes('stop')) {
          await gate;
          return ok();
        }
        return undefined;
      },
      inspectApp(),
      stats,
      meminfo,
      nproc,
    ]);
    const first = r.server.stop('stack');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expectError(await r.server.stop('stack'), 'command_failed');
    release();
    expectOk(await first);
    expectOk(await r.server.stop('stack'));
  });
});

describe('start', () => {
  const compose: Handler = (args) => (args.includes('compose') ? ok() : undefined);

  it('brings the stack up and waits until the app is healthy, reporting progress', async () => {
    let polls = 0;
    const r = rig([
      wslListed,
      compose,
      (args) => {
        if (!args.includes('inspect')) return undefined;
        polls += 1;
        const health = polls < 3 ? 'starting' : 'healthy';
        return ok(`${inspectLine({ health })}\n${inspectLine({ name: 'axon-livekit', health: null })}\n`);
      },
      stats,
      meminfo,
      nproc,
    ]);
    const status = expectOk(await r.server.start());
    expect(r.calls.find((c) => c.args.includes('compose'))?.args).toEqual([
      '-d', 'axon-wsl', '--exec', 'docker', 'compose', '--project-directory', '/opt/axon', 'up', '-d',
    ]);
    expect(r.progress.map((p) => p.phase)).toEqual(['compose-up', 'waiting-health', 'waiting-health', 'waiting-health']);
    expect(r.progress.map((p) => p.health).slice(1)).toEqual(['starting', 'starting', 'healthy']);
    expect(status.containers[0]?.health).toBe('healthy');
  });

  it('accepts a running app that has no health check', async () => {
    const r = rig([wslListed, compose, inspectApp({ health: null }), stats, meminfo, nproc]);
    expectOk(await r.server.start());
  });

  it('gives up with a timeout when the app never becomes healthy', async () => {
    const r = rig([wslListed, compose, inspectApp({ health: 'starting' }), stats, meminfo, nproc]);
    expectError(await r.server.start(), 'timeout');
    expect(r.clock.t).toBeGreaterThanOrEqual(120_000);
  });

  it('counts the health deadline from the end of compose up, not from the start of the operation', async () => {
    let polls = 0;
    const holder: { rig?: Rig } = {};
    holder.rig = rig([
      wslListed,
      (args) => {
        if (!args.includes('compose')) return undefined;
        if (holder.rig) holder.rig.clock.t += 150_000; // a slow image pull
        return ok();
      },
      (args) => {
        if (!args.includes('inspect')) return undefined;
        polls += 1;
        return ok(`${inspectLine({ health: polls < 3 ? 'starting' : 'healthy' })}\n${inspectLine({ name: 'axon-livekit', health: null })}\n`);
      },
      stats,
      meminfo,
      nproc,
    ]);
    expectOk(await holder.rig.server.start());
    expect(holder.rig.progress.find((p) => p.phase === 'waiting-health')?.elapsedMs).toBe(0);
  });

  it('fails early, not after the whole wait, when the app stays unhealthy', async () => {
    const r = rig([wslListed, compose, inspectApp({ health: 'unhealthy' }), stats, meminfo, nproc]);
    expectError(await r.server.start(), 'command_failed');
    expect(r.clock.t).toBeLessThan(30_000);
  });

  it('forgives a single unhealthy reading', async () => {
    let polls = 0;
    const r = rig([
      wslListed,
      compose,
      (args) => {
        if (!args.includes('inspect')) return undefined;
        polls += 1;
        const health = polls === 2 ? 'unhealthy' : polls < 4 ? 'starting' : 'healthy';
        return ok(`${inspectLine({ health })}\n${inspectLine({ name: 'axon-livekit', health: null })}\n`);
      },
      stats,
      meminfo,
      nproc,
    ]);
    expectOk(await r.server.start());
  });

  it('fails with command_failed when compose up fails', async () => {
    const r = rig([(args) => (args.includes('compose') ? { code: 1, stdout: '', stderr: 'no such service' } : undefined)]);
    expectError(await r.server.start(), 'command_failed');
  });

  it('is not_configured without a file', async () => {
    expectError(await rig([], null).server.start(), 'not_configured');
    expectError(await rig([], null).server.stop('stack'), 'not_configured');
    expectError(await rig([], null).server.setLimits({ memoryGb: 2, cpuCores: 2 }), 'not_configured');
  });
});

describe('setLimits', () => {
  function limitsRig(over: Partial<Record<'update' | 'write', WslResult>> = {}): Rig {
    return rig([
      wslListed,
      (args) => (args.includes('update') ? (over.update ?? ok('axon')) : undefined),
      (args) => (args.includes('sh') ? (over.write ?? ok()) : undefined),
      inspectApp({ memory: 4 * 1024 ** 3, nano: 3e9 }),
      stats,
      meminfo,
      nproc,
    ]);
  }

  it('applies the limits live and persists memory, cpus and swap in one invocation', async () => {
    const r = limitsRig();
    const status = expectOk(await r.server.setLimits({ memoryGb: 4, cpuCores: 3 }));
    expect(status.limits).toEqual({ memoryGb: 4, cpuCores: 3 });

    expect(r.calls.find((c) => c.args.includes('update'))?.args).toEqual([
      '-d', 'axon-wsl', '--exec', 'docker', 'update', '--memory', '4g', '--memory-swap', '4g', '--cpus', '3', 'axon',
    ]);

    const writes = r.calls.filter((c) => c.args.includes('sh'));
    expect(writes).toHaveLength(1);
    const write = writes[0];
    expect(write?.args.slice(0, 5)).toEqual(['-d', 'axon-wsl', '--exec', 'sh', '-c']);
    expect(write?.args.slice(6)).toEqual(['axon-write-env', '/opt/axon/.env', '4g', '3', '4g']);
    expect(write?.options.input).toBeUndefined();
    // The file is never read back to Windows: no `cat` of the .env.
    expect(r.calls.some((c) => c.args.includes('cat') && c.args.some((a) => a.endsWith('.env')))).toBe(false);
  });

  it('uses a constant script that refuses a symlink and swaps a mktemp file from the same directory', async () => {
    const r = limitsRig();
    expectOk(await r.server.setLimits({ memoryGb: 2, cpuCores: 1.5 }));
    const script = r.calls.find((c) => c.args.includes('sh'))?.args[5] ?? '';
    expect(script).toContain('[ -L "$f" ]');
    expect(script).toContain('mktemp "$(dirname "$f")/.env.XXXXXX"');
    expect(script).toContain('mv -f "$t" "$f"');
    expect(script).toContain('AXON_MEMSWAP');
    expect(script).not.toContain('.tmp');
    // Constant: neither the path nor the values are part of it.
    expect(script).not.toContain('/mnt/e');
    expect(script).not.toContain('1.5');
  });

  it('rejects invalid limits before touching docker', async () => {
    const r = limitsRig();
    const bad: unknown[] = [{ memoryGb: 0, cpuCores: 2 }, { memoryGb: 99, cpuCores: 2 }, { memoryGb: 2, cpuCores: 99 }, { memoryGb: 2 }, null, 'x'];
    for (const input of bad) expectError(await r.server.setLimits(input), 'invalid_limits');
    expect(r.calls.some((c) => c.args.includes('update'))).toBe(false);
    expect(r.calls.some((c) => c.args.includes('sh'))).toBe(false);
  });

  it('does not wake WSL to change limits', async () => {
    const r = rig([wslNotListed]);
    expectError(await r.server.setLimits({ memoryGb: 2, cpuCores: 2 }), 'wsl_unavailable');
    expect(r.calls.every((c) => c.args[0] === '--list')).toBe(true);
  });

  it('does not write the .env when docker update fails', async () => {
    const r = limitsRig({ update: { code: 1, stdout: '', stderr: 'memory limit too low' } });
    const result = await r.server.setLimits({ memoryGb: 2, cpuCores: 2 });
    expectError(result, 'command_failed');
    expect(r.calls.some((c) => c.args.includes('sh'))).toBe(false);
    expect(JSON.stringify(result)).not.toContain('too low');
  });

  it('says the limits were applied when only the persistence fails', async () => {
    const r = limitsRig({ write: { code: 3, stdout: '', stderr: 'refusing a symlink' } });
    const result = await r.server.setLimits({ memoryGb: 2, cpuCores: 2 });
    expectError(result, 'command_failed');
    if (!result.ok) expect(result.error.message).toMatch(/applied/);
    expect(JSON.stringify(result)).not.toContain('symlink');
  });
});

describe('typing', () => {
  it('returns a status object of the documented shape', async () => {
    const r = rig([wslListed, inspectApp(), stats, meminfo, nproc]);
    const status: LocalServerStatus = expectOk(await r.server.getStatus());
    expect(Object.keys(status).sort()).toEqual(['configured', 'containers', 'host', 'limits', 'wslRunning']);
  });
});

// ---------------------------------------------------------------------------
// Telemetry
// ---------------------------------------------------------------------------

const TELEMETRY_CONFIG = { ...VALID_CONFIG, watchdogUnit: 'axon-livekit-watchdog.service', backupDir: '/opt/axon/backups' };

describe('telemetry config fields', () => {
  it('accepts a valid watchdogUnit and backupDir and keeps them off the config when absent', () => {
    expect(parseConfig(TELEMETRY_CONFIG)).toEqual(TELEMETRY_CONFIG);
    expect(parseConfig(VALID_CONFIG)).not.toHaveProperty('watchdogUnit');
    expect(parseConfig({ ...TELEMETRY_CONFIG, backupDir: '/opt/axon/backups/' })?.backupDir).toBe('/opt/axon/backups');
  });

  it('rejects an invalid unit or backup directory, turning the whole file off', () => {
    for (const watchdogUnit of ['', '-x', 'a b', 'a;b', 'a'.repeat(81), 3, null]) {
      expect(parseConfig({ ...VALID_CONFIG, watchdogUnit })).toBeNull();
    }
    for (const backupDir of ['', 'rel', '/a/../b', '/a b', '/', 5, null]) {
      expect(parseConfig({ ...VALID_CONFIG, backupDir })).toBeNull();
    }
  });
});

describe('watchdog journal parsing', () => {
  const line = (message: string, time = '2026-11-14T10:00:00-0300'): string => `${time} axon-wsl watchdog[123]: ${message}`;

  it('classifies by text and assigns levels', () => {
    const events = parseWatchdogJournal(
      [
        line('reiniciando livekit'),
        line('ICE ok em 1.2s'),
        line('ICE falhou: sem candidato'),
        line('AVISO hairpin nao funciona'),
        line('HTTP sem resposta em /api'),
        line('tunel caiu'),
        line('tudo certo'),
      ].join('\n'),
    );
    expect(events.map((e) => [e.kind, e.level])).toEqual([
      ['restart', 'warn'],
      ['ice_ok', 'info'],
      ['ice_fail', 'error'],
      ['hairpin', 'warn'],
      ['http', 'error'],
      ['tunnel', 'warn'],
      ['other', 'info'],
    ]);
    expect(events[0]?.at).toBe('2026-11-14T13:00:00.000Z');
  });

  it('drops systemd lines, journal headers and garbage', () => {
    const events = parseWatchdogJournal(
      [
        '-- Journal begins at Mon 2026-11-01 --',
        '2026-11-14T10:00:00-0300 axon-wsl systemd[1]: Starting axon-livekit-watchdog.service...',
        '2026-11-14T10:00:01-0300 axon-wsl systemd[1]: Finished axon-livekit-watchdog.service.',
        '2026-11-14T10:00:01-0300 axon-wsl systemd[1]: axon-livekit-watchdog.service: Deactivated successfully.',
        '2026-11-14T10:00:01-0300 axon-wsl systemd[1]: axon-livekit-watchdog.service: Consumed 1s CPU time.',
        'not a journal line',
        line('ICE ok'),
      ].join('\n'),
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.kind).toBe('ice_ok');
  });

  it('replaces 12 or more digits with an ellipsis and caps the text at 200 characters', () => {
    const [event] = parseWatchdogJournal(line('usuario 123456789012345 e 12345678901 saiu'));
    expect(event?.text).toBe('usuario … e 12345678901 saiu');
    const [long] = parseWatchdogJournal(line(`ICE ok ${'x'.repeat(500)}`));
    expect(long?.text).toHaveLength(200);
  });
});

describe('backup parsing', () => {
  it('counts the files and measures the age of the newest', () => {
    const now = 1_800_000_000_000;
    const newest = now / 1000 - 3 * 3600;
    const info = parseBackupTimes(`${newest - 86400}.123\n${newest}.5\n\nnoise\n`, now);
    expect(info).toEqual({ count: 2, newestAgeHours: 3 });
  });

  it('answers zero files and no age for empty output', () => {
    expect(parseBackupTimes('', 1_800_000_000_000)).toEqual({ count: 0, newestAgeHours: null });
  });

  it('handles very large backup lists without overflowing the call stack (L-01)', () => {
    const now = 1_800_000_000_000;
    const newest = now / 1000 - 3600;
    const lines = new Array<string>(200_000);
    for (let i = 0; i < lines.length; i += 1) {
      lines[i] = String(newest - (lines.length - i));
    }
    const info = parseBackupTimes(lines.join('\n'), now);
    expect(info).toEqual({ count: 200_000, newestAgeHours: 1 });
  });
});

describe('TelemetryHistory', () => {
  it('keeps at most 240 samples and drops the oldest', () => {
    expect(MAX_TELEMETRY_SAMPLES).toBe(240);
    const history = new TelemetryHistory();
    for (let i = 0; i < 245; i += 1) history.push({ at: i, containers: [] });
    const snapshot = history.snapshot();
    expect(snapshot).toHaveLength(240);
    expect(snapshot[0]?.at).toBe(5);
    expect(snapshot[239]?.at).toBe(244);
  });
});

describe('getTelemetry', () => {
  const inspectWithState = (): Handler => (args) =>
    args.includes('inspect')
      ? ok(
          JSON.stringify({ Name: '/axon', RestartCount: 2, State: { Running: true, Health: { Status: 'healthy' }, StartedAt: '2026-11-14T10:00:00.5Z' }, HostConfig: { Memory: 2 * 1024 ** 3, NanoCpus: 2e9 } }) +
            '\n' +
            JSON.stringify({ Name: '/axon-livekit', RestartCount: 0, State: { Running: true, StartedAt: '2026-11-14T11:00:00Z' }, HostConfig: {} }) +
            '\n',
        )
      : undefined;
  const journal: Handler = (args) =>
    args.includes('journalctl') ? ok('2026-11-14T10:00:00-0300 h w[1]: reiniciando livekit\n') : undefined;
  const find: Handler = (args) => (args.includes('find') ? ok('1799990000.0\n') : undefined);

  it('collects containers, events and backup with fixed argv', async () => {
    const r = rig([wslListed, inspectWithState(), stats, journal, find], TELEMETRY_CONFIG);
    r.clock.t = 1_800_000_000_000;
    const value = expectOk(await r.server.getTelemetry());
    expect(value.containers[0]).toEqual({
      name: 'axon', running: true, health: 'healthy', cpuPercent: 3.2, memUsageMb: 512, memLimitMb: 2048, restartCount: 2, startedAt: '2026-11-14T10:00:00.500Z',
    });
    expect(value.containers[1]?.cpuPercent).toBe(1);
    expect(value.events).toHaveLength(1);
    expect(value.events[0]?.kind).toBe('restart');
    expect(value.backup).toEqual({ count: 1, newestAgeHours: 2.8 });
    expect(value.history).toHaveLength(1);
    const argvs = r.calls.map((c) => c.args.join(' '));
    expect(argvs).toContain('-d axon-wsl --exec journalctl -u axon-livekit-watchdog.service -n 30 -o short-iso --no-pager');
    expect(argvs).toContain('-d axon-wsl --exec find /opt/axon/backups -maxdepth 1 -name *.db -printf %T@\\n');
  });

  it('leaves events empty and backup null without the optional fields', async () => {
    const r = rig([wslListed, inspectWithState(), stats]);
    const value = expectOk(await r.server.getTelemetry());
    expect(value.events).toEqual([]);
    expect(value.backup).toBeNull();
    expect(r.calls.some((c) => c.args.includes('journalctl') || c.args.includes('find'))).toBe(false);
  });

  it('keeps the rest when the journal or backup read fails', async () => {
    const fail: Handler = (args) => (args.includes('journalctl') || args.includes('find') ? { code: 1, stdout: '', stderr: 'nope' } : undefined);
    const r = rig([wslListed, inspectWithState(), stats, fail], TELEMETRY_CONFIG);
    const value = expectOk(await r.server.getTelemetry());
    expect(value.events).toEqual([]);
    expect(value.backup).toEqual({ count: 0, newestAgeHours: null });
    expect(value.containers).toHaveLength(2);
  });

  it('caps the history at 240 samples across calls', async () => {
    const r = rig([wslListed, inspectWithState(), stats]);
    for (let i = 0; i < 245; i += 1) {
      r.clock.t = i;
      await r.server.getTelemetry();
    }
    const value = expectOk(await r.server.getTelemetry());
    expect(value.history).toHaveLength(240);
  });

  it('answers only the history, running nothing in the distro, while an operation runs', async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const r = rig([
      wslListed,
      inspectWithState(),
      stats,
      async (args) => {
        if (args.includes('compose')) {
          await gate;
          return ok();
        }
        return undefined;
      },
    ]);
    expectOk(await r.server.getTelemetry());
    const starting = r.server.start();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const before = r.calls.length;
    const value = expectOk(await r.server.getTelemetry());
    expect(value.containers).toEqual([]);
    expect(value.history).toHaveLength(1);
    expect(r.calls.slice(before).every((c) => !c.args.includes('--exec'))).toBe(true);
    release?.();
    await starting;
  });

  it('is unconfigured without a valid config', async () => {
    const r = rig([], null);
    expect(expectOk(await r.server.getTelemetry()).configured).toBe(false);
  });
});

describe('classifyWatchdogText against real netwatch.sh lines', () => {
  it.each([
    ['ICE ok (0% perda)', 'ice_ok'],
    ['ICE ok apos restart', 'ice_ok'],
    ['ICE falhou (1)', 'ice_fail'],
    ['ICE: perda de pacotes ou resumo ausente', 'ice_fail'],
    ['ICE: lk load-test rc=1', 'ice_fail'],
    ['ICE: credenciais ausentes em /root/axon-livekit-local/livekit.yaml', 'ice_fail'],
    ['ICE continua falhando apos restart', 'ice_fail'],
    ['reiniciando axon-livekit-local (HTTP sem resposta)', 'restart'],
    ['LiveKit HTTP sem resposta (2)', 'http'],
    ['LiveKit HTTP sem resposta, mas a API respondeu; sem restart', 'http'],
    ['tunel publico: HTTP 406 (1)', 'tunnel'],
    ['AVISO hairpin: 1:dono publica pelo IP publico do proprio servidor', 'hairpin'],
    ['LAN IPv4 mudou: 192.168.0.232 -> 192.168.0.11 (eth1)', 'other'],
  ])('%s -> %s', (text, kind) => {
    expect(classifyWatchdogText(text)).toBe(kind);
  });
});

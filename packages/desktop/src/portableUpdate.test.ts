import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { spawn, spawnSync } from 'child_process';
import {
  PortableUpdater,
  PortableUpdateError,
  MAX_MANIFEST_BYTES,
  SWAP_SCRIPT,
  buildPortableFeedYml,
  buildSwapCommand,
  canWriteDir,
  chooseStagingDir,
  compareVersions,
  downloadPortableUpdate,
  encodePowerShell,
  hashFile,
  hashFileSync,
  isAllowedPortableTargetUrl,
  parseFeedBaseUrl,
  parsePortableFeed,
  portableArch,
  portableFeedName,
  portableFileName,
  removeLeftovers,
  type FetchLike,
  type PortableFeedEntry,
  type SwapPlan,
} from './portableUpdate';

const BASE = 'https://axon.example.test/desktop/';

function sha512(bytes: Buffer): string {
  return crypto.createHash('sha512').update(bytes).digest('base64');
}

function entryFor(bytes: Buffer, version = '1.8.1', arch: 'x64' | 'arm64' = 'x64'): PortableFeedEntry {
  return { version, fileName: portableFileName(version, arch), sha512: sha512(bytes), size: bytes.length };
}

/** A response whose body arrives in the given chunks. */
function response(chunks: Buffer[], init: { ok?: boolean; status?: number; url?: string } = {}) {
  let index = 0;
  return {
    ok: init.ok ?? true,
    status: init.status ?? 200,
    url: init.url ?? '',
    text: async () => Buffer.concat(chunks).toString('utf8'),
    body: {
      getReader: () => ({
        read: async () => {
          if (index >= chunks.length) return { done: true as const };
          return { done: false as const, value: new Uint8Array(chunks[index++]!) };
        },
      }),
    },
  };
}

/** A fetch that serves a map of URL to bytes, and a 404 for anything else. */
function serve(files: Record<string, Buffer>, chunkSize = 4): FetchLike {
  return async (input) => {
    const bytes = files[input];
    if (!bytes) return response([], { ok: false, status: 404 });
    const chunks: Buffer[] = [];
    for (let i = 0; i < bytes.length; i += chunkSize) chunks.push(bytes.subarray(i, i + chunkSize));
    return response(chunks, { url: input });
  };
}

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'axon-portable-test-'));
});
afterEach(() => {
  // The helper tests start a real process from a copy inside `dir`; Windows
  // keeps that file locked for a moment after the process ends.
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 200 });
});

describe('portable feed format', () => {
  const bytes = Buffer.from('portable-bytes');
  const entry = entryFor(bytes);

  it('reads back what the writer wrote', () => {
    const yml = buildPortableFeedYml(entry, '2026-11-15T12:00:00.000Z');
    expect(parsePortableFeed(yml, 'x64')).toEqual(entry);
  });

  it('is read the same from CRLF text', () => {
    const yml = buildPortableFeedYml(entry, '2026-11-15T12:00:00.000Z').replace(/\n/g, '\r\n');
    expect(parsePortableFeed(yml, 'x64')).toEqual(entry);
  });

  it('refuses a file of another architecture', () => {
    expect(parsePortableFeed(buildPortableFeedYml(entry, 'x'), 'arm64')).toBeNull();
  });

  it('refuses a file name that does not belong to the stated version', () => {
    const yml = buildPortableFeedYml({ ...entry, fileName: portableFileName('1.8.0', 'x64') }, 'x');
    expect(parsePortableFeed(yml, 'x64')).toBeNull();
  });

  it.each([
    ['a path that climbs out of the folder', '../Axon-1.8.1-win-x64-portable.exe'],
    ['an installer instead of the portable file', 'Axon-1.8.1-win-x64.exe'],
    ['another host', 'https://evil.example/Axon-1.8.1-win-x64-portable.exe'],
    ['a name with a separator', 'x/Axon-1.8.1-win-x64-portable.exe'],
  ])('refuses %s', (_label, fileName) => {
    expect(parsePortableFeed(buildPortableFeedYml({ ...entry, fileName }, 'x'), 'x64')).toBeNull();
  });

  it('refuses a malformed checksum, a missing size and an absurd size', () => {
    expect(parsePortableFeed(buildPortableFeedYml({ ...entry, sha512: 'abc' }, 'x'), 'x64')).toBeNull();
    expect(parsePortableFeed(buildPortableFeedYml(entry, 'x').replace(/size: \d+/g, ''), 'x64')).toBeNull();
    expect(parsePortableFeed(buildPortableFeedYml({ ...entry, size: 0 }, 'x'), 'x64')).toBeNull();
    expect(parsePortableFeed(buildPortableFeedYml({ ...entry, size: 2 * 1024 ** 3 }, 'x'), 'x64')).toBeNull();
  });

  it('refuses a version that is not x.y.z', () => {
    expect(parsePortableFeed(buildPortableFeedYml({ ...entry, version: '1.8' }, 'x'), 'x64')).toBeNull();
  });

  it('names the feed per architecture', () => {
    expect(portableFeedName('x64')).toBe('latest-portable.yml');
    expect(portableFeedName('arm64')).toBe('latest-portable-arm64.yml');
    expect(portableArch('x64')).toBe('x64');
    expect(portableArch('ia32')).toBeNull();
  });
});

describe('parseFeedBaseUrl', () => {
  it('reads the generic provider url and keeps the trailing slash', () => {
    const yml = 'provider: generic\nurl: https://chat.axon.example/desktop/\nupdaterCacheDirName: x-updater\n';
    expect(parseFeedBaseUrl(yml)).toBe('https://chat.axon.example/desktop/');
  });

  it('derives the GitHub Releases download base URL for provider: github', () => {
    const yml = 'provider: github\nowner: skarL007\nrepo: axon\nupdaterCacheDirName: x-updater\n';
    expect(parseFeedBaseUrl(yml)).toBe('https://github.com/skarL007/axon/releases/latest/download/');
  });

  it('adds the slash that makes relative file names resolve inside the folder', () => {
    expect(parseFeedBaseUrl('url: https://axon.example/desktop')).toBe('https://axon.example/desktop/');
  });

  it('accepts plain http only on a loopback host', () => {
    expect(parseFeedBaseUrl('url: http://127.0.0.1:3005/desktop/')).toBe('http://127.0.0.1:3005/desktop/');
    expect(parseFeedBaseUrl('url: http://axon.example/desktop/')).toBeNull();
  });

  it('refuses a missing or unparsable url', () => {
    expect(parseFeedBaseUrl('provider: generic')).toBeNull();
    expect(parseFeedBaseUrl('url: not a url')).toBeNull();
  });
});

describe('compareVersions', () => {
  it('orders numerically, not as text', () => {
    expect(compareVersions('1.8.1', '1.8.0')).toBe(1);
    expect(compareVersions('1.8.0', '1.8.1')).toBe(-1);
    expect(compareVersions('1.10.0', '1.9.9')).toBe(1);
    expect(compareVersions('1.8.1', '1.8.1')).toBe(0);
  });

  it('is null for anything that is not x.y.z', () => {
    expect(compareVersions('1.8', '1.8.0')).toBeNull();
    expect(compareVersions('1.8.0-beta', '1.8.0')).toBeNull();
  });
});

describe('chooseStagingDir', () => {
  it('stages beside the running file when that folder takes a file, to replace it under its own name', () => {
    const result = chooseStagingDir(path.join(dir, 'Axon.exe'), path.join(dir, 'Downloads'), () => true);
    expect(result).toEqual({ dir, replacesCurrent: true });
  });

  it('falls back to Downloads, and replaces nothing, when the folder is read-only', () => {
    const result = chooseStagingDir(path.join(dir, 'Axon.exe'), path.join(dir, 'Downloads'), () => false);
    expect(result).toEqual({ dir: path.join(dir, 'Downloads'), replacesCurrent: false });
  });

  it('probes a real directory by writing to it', () => {
    expect(canWriteDir(dir)).toBe(true);
    expect(canWriteDir(path.join(dir, 'missing'))).toBe(false);
    expect(fs.readdirSync(dir)).toEqual([]);
  });
});

describe('downloadPortableUpdate', () => {
  const bytes = Buffer.from('0123456789abcdef-this-is-the-new-portable-build');
  const entry = entryFor(bytes);
  const url = `${BASE}${entry.fileName}`;

  it('writes the verified file under its final name and reports progress up to 100', async () => {
    const progress: number[] = [];
    const file = await downloadPortableUpdate({
      feedBase: BASE,
      entry,
      destDir: dir,
      fetchImpl: serve({ [url]: bytes }),
      onProgress: (percent) => progress.push(percent),
    });
    expect(file).toBe(path.join(dir, entry.fileName));
    expect(fs.readFileSync(file).equals(bytes)).toBe(true);
    expect(fs.existsSync(`${file}.part`)).toBe(false);
    expect(progress.at(-1)).toBe(100);
    expect(progress.every((p, i) => i === 0 || p >= progress[i - 1]!)).toBe(true);
  });

  it('reuses a copy that is already there and matches, without fetching', async () => {
    fs.writeFileSync(path.join(dir, entry.fileName), bytes);
    const fetchImpl = vi.fn<FetchLike>();
    await downloadPortableUpdate({ feedBase: BASE, entry, destDir: dir, fetchImpl });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('does not trust a same-name file that does not match, and replaces it', async () => {
    fs.writeFileSync(path.join(dir, entry.fileName), 'something else entirely, same length?');
    const file = await downloadPortableUpdate({ feedBase: BASE, entry, destDir: dir, fetchImpl: serve({ [url]: bytes }) });
    expect(fs.readFileSync(file).equals(bytes)).toBe(true);
  });

  it('rejects a body that hashes differently and leaves no file behind', async () => {
    const tampered = Buffer.from(bytes);
    tampered[3] = tampered[3]! ^ 0xff;
    await expect(
      downloadPortableUpdate({ feedBase: BASE, entry, destDir: dir, fetchImpl: serve({ [url]: tampered }) }),
    ).rejects.toMatchObject({ code: 'checksum-mismatch' });
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('rejects a short body and a body longer than the feed says', async () => {
    await expect(
      downloadPortableUpdate({ feedBase: BASE, entry, destDir: dir, fetchImpl: serve({ [url]: bytes.subarray(0, 10) }) }),
    ).rejects.toMatchObject({ code: 'size-mismatch' });
    await expect(
      downloadPortableUpdate({ feedBase: BASE, entry, destDir: dir, fetchImpl: serve({ [url]: Buffer.concat([bytes, Buffer.from('x')]) }) }),
    ).rejects.toMatchObject({ code: 'size-mismatch' });
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('rejects an HTTP error and a network failure', async () => {
    await expect(
      downloadPortableUpdate({ feedBase: BASE, entry, destDir: dir, fetchImpl: serve({}) }),
    ).rejects.toMatchObject({ code: 'download-failed' });
    await expect(
      downloadPortableUpdate({
        feedBase: BASE,
        entry,
        destDir: dir,
        fetchImpl: async () => { throw new Error('ECONNRESET'); },
      }),
    ).rejects.toMatchObject({ code: 'download-failed' });
  });

  it('rejects a download that ended on another origin', async () => {
    const fetchImpl: FetchLike = async () => response([bytes], { url: `https://elsewhere.example/${entry.fileName}` });
    await expect(
      downloadPortableUpdate({ feedBase: BASE, entry, destDir: dir, fetchImpl }),
    ).rejects.toMatchObject({ code: 'download-failed' });
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('hashes a file the same way electron-builder writes sha512', async () => {
    const file = path.join(dir, 'x.bin');
    fs.writeFileSync(file, bytes);
    expect(await hashFile(file)).toEqual({ sha512: sha512(bytes), size: bytes.length });
  });
});

describe('removeLeftovers', () => {
  it('removes an interrupted update and nothing the user put there', () => {
    const stale = ['Axon-1.8.1-win-x64-portable.exe.part', 'Axon-1.7.3-win-x64-portable.exe.old'];
    const keep = [
      'Axon-1.8.0-win-x64-portable.exe',
      'Axon-1.8.1-win-x64-portable.exe',
      'notes.part',
      'Axon.exe.old',
      'Axon-1.8.1-win-x64-portable.exe.part.bak',
    ];
    for (const name of [...stale, ...keep]) fs.writeFileSync(path.join(dir, name), 'x');
    expect(removeLeftovers(dir).sort()).toEqual([...stale].sort());
    expect(fs.readdirSync(dir).sort()).toEqual([...keep].sort());
  });

  it('removes renamed portable .old/.part leftovers matching currentExe while keeping unrelated files and symlinks', () => {
    const runningExe = path.join(dir, 'MyAxon.exe');
    fs.writeFileSync(runningExe, 'exe');
    fs.writeFileSync(path.join(dir, 'MyAxon.exe.old'), 'old');
    fs.writeFileSync(path.join(dir, 'MyAxon.exe.part'), 'part');
    fs.writeFileSync(path.join(dir, 'Other.exe.old'), 'keep');
    const symlinkTarget = path.join(dir, 'victim.txt');
    fs.writeFileSync(symlinkTarget, 'important');
    const symlinkName = 'Axon-1.8.1-win-x64-portable.exe.old';
    if (process.platform !== 'win32') {
      fs.symlinkSync(symlinkTarget, path.join(dir, symlinkName));
    }

    const removed = removeLeftovers(dir, runningExe);
    expect(removed.sort()).toEqual(['MyAxon.exe.old', 'MyAxon.exe.part']);
    expect(fs.existsSync(runningExe)).toBe(true);
    expect(fs.existsSync(path.join(dir, 'Other.exe.old'))).toBe(true);
    expect(fs.existsSync(symlinkTarget)).toBe(true);
    if (process.platform !== 'win32') {
      expect(fs.lstatSync(path.join(dir, symlinkName)).isSymbolicLink()).toBe(true);
    }
  });

  it('is silent for a folder that does not exist', () => {
    expect(removeLeftovers(path.join(dir, 'nope'))).toEqual([]);
  });
});

describe('buildSwapCommand', () => {
  const plan = {
    staged: 'D:\\Axon dir\\Axon-1.8.1-win-x64-portable.exe',
    target: 'D:\\Axon dir\\Axon-1.8.0-win-x64-portable.exe',
    sha512: sha512(Buffer.from('new build')),
    size: 9,
  };

  it('hands the helper its paths through the environment, never through the script text', () => {
    const cmd = buildSwapCommand(plan, {
      waitPid: 4321,
      logPath: 'C:\\Temp\\log.txt',
      env: { PATH: 'x' },
      systemRoot: 'C:\\Windows',
    });
    expect(cmd.command).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    expect(cmd.env['AXON_SWAP_PID']).toBe('4321');
    expect(cmd.env['AXON_SWAP_STAGED']).toBe(plan.staged);
    expect(cmd.env['AXON_SWAP_TARGET']).toBe(plan.target);
    expect(cmd.env['AXON_SWAP_LOG']).toBe('C:\\Temp\\log.txt');
    // The checksum travels the same way, so the helper can check the file again.
    expect(cmd.env['AXON_SWAP_SHA512']).toBe(plan.sha512);
    expect(cmd.env['AXON_SWAP_SIZE']).toBe('9');
    expect(cmd.args).toContain('-EncodedCommand');
    const encoded = cmd.args[cmd.args.indexOf('-EncodedCommand') + 1]!;
    expect(Buffer.from(encoded, 'base64').toString('utf16le')).toBe(SWAP_SCRIPT);
    expect(encoded).toBe(encodePowerShell(SWAP_SCRIPT));
    for (const arg of cmd.args) {
      expect(arg).not.toContain(plan.staged);
    }
  });

  it('does not pass the launcher markers on to the relaunched app', () => {
    const cmd = buildSwapCommand(plan, {
      waitPid: 1,
      logPath: 'l',
      systemRoot: 'C:\\Windows',
      env: {
        PORTABLE_EXECUTABLE_FILE: 'a',
        PORTABLE_EXECUTABLE_DIR: 'b',
        PORTABLE_EXECUTABLE_APP_FILENAME: 'c',
        KEEP: 'yes',
      },
    });
    expect(cmd.env['PORTABLE_EXECUTABLE_FILE']).toBeUndefined();
    expect(cmd.env['PORTABLE_EXECUTABLE_DIR']).toBeUndefined();
    expect(cmd.env['PORTABLE_EXECUTABLE_APP_FILENAME']).toBeUndefined();
    expect(cmd.env['KEEP']).toBe('yes');
  });

  it('asks for no replacement when the plan has no target', () => {
    const cmd = buildSwapCommand({ ...plan, target: null }, { waitPid: 0, logPath: 'l', env: {}, systemRoot: 'C:\\Windows' });
    expect(cmd.env['AXON_SWAP_TARGET']).toBe('');
    expect(cmd.env['AXON_SWAP_PID']).toBe('0');
  });

  it('refuses to look PowerShell up by name when %SystemRoot% is missing or relative', () => {
    // A bare "powershell.exe" is searched for in the current directory before
    // PATH, which for a portable app can be a folder with downloads in it.
    for (const systemRoot of [undefined, '', 'Windows', '.\\Windows', '\\Windows']) {
      expect(() => buildSwapCommand(plan, { waitPid: 0, logPath: 'l', env: {}, systemRoot })).toThrowError(/SystemRoot/);
    }
    expect(() => buildSwapCommand(plan, { waitPid: 0, logPath: 'l', env: {}, systemRoot: 'C:\\Windows' })).not.toThrow();
  });

  it('refuses a plan with nothing to verify the file against', () => {
    const context = { waitPid: 0, logPath: 'l', env: {}, systemRoot: 'C:\\Windows' };
    expect(() => buildSwapCommand({ ...plan, sha512: '' }, context)).toThrowError(/checksum/);
    expect(() => buildSwapCommand({ ...plan, sha512: 'abc' }, context)).toThrowError(/checksum/);
    expect(() => buildSwapCommand({ ...plan, size: 0 }, context)).toThrowError(/checksum/);
  });

  it('clamps a nonsense pid to zero rather than waiting on it', () => {
    const cmd = buildSwapCommand(plan, { waitPid: -5, logPath: 'l', env: {}, systemRoot: 'C:\\Windows' });
    expect(cmd.env['AXON_SWAP_PID']).toBe('0');
  });
});

describe('PortableUpdater', () => {
  const bytes = Buffer.from('the-new-portable-build-bytes');
  const entry = entryFor(bytes);
  const feed = buildPortableFeedYml(entry, '2026-11-15T12:00:00.000Z');
  const currentExe = () => path.join(dir, 'Axon-1.8.0-win-x64-portable.exe');

  function make(files: Record<string, Buffer>, overrides: Partial<ConstructorParameters<typeof PortableUpdater>[0]> = {}) {
    const spawned: Array<{ command: string; args: string[]; options: Record<string, unknown> }> = [];
    const updater = new PortableUpdater({
      feedBase: BASE,
      arch: 'x64',
      currentVersion: '1.8.0',
      currentExe: currentExe(),
      fallbackDir: path.join(dir, 'Downloads'),
      fetchImpl: serve(files),
      launcherPid: 777,
      logPath: path.join(dir, 'log.txt'),
      env: { PATH: 'x', PORTABLE_EXECUTABLE_FILE: currentExe() },
      systemRoot: 'C:\\Windows',
      writable: () => true,
      exists: () => true,
      spawnImpl: (command, args, options) => {
        spawned.push({ command, args, options: options as Record<string, unknown> });
        return { unref: () => undefined, on: () => undefined as never };
      },
      ...overrides,
    });
    return { updater, spawned };
  }

  const served = { [`${BASE}latest-portable.yml`]: Buffer.from(feed), [`${BASE}${entry.fileName}`]: bytes };

  it('downloads beside the running file and applies by replacing it', async () => {
    const { updater, spawned } = make(served);
    await updater.prepare('1.8.1');
    expect(updater.preparedVersion()).toBe('1.8.1');
    expect(fs.readFileSync(path.join(dir, entry.fileName)).equals(bytes)).toBe(true);

    updater.apply();
    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.options).toMatchObject({ detached: true, stdio: 'ignore', windowsHide: true });
    const env = spawned[0]!.options['env'] as Record<string, string>;
    expect(env['AXON_SWAP_PID']).toBe('777');
    expect(env['AXON_SWAP_TARGET']).toBe(currentExe());
    expect(env['AXON_SWAP_STAGED']).toBe(path.join(dir, entry.fileName));
    expect(env['AXON_SWAP_SHA512']).toBe(entry.sha512);
    expect(env['AXON_SWAP_SIZE']).toBe(String(entry.size));
  });

  it('refuses downgrades and equal-version updates (D-03)', async () => {
    const fetchSpy = vi.fn<FetchLike>(serve(served));
    const { updater } = make(served, { currentVersion: '1.8.1', fetchImpl: fetchSpy });
    await expect(updater.prepare('1.8.1')).rejects.toMatchObject({ code: 'version-mismatch' });
    await expect(updater.prepare('1.8.0')).rejects.toMatchObject({ code: 'version-mismatch' });
    await expect(updater.prepare('1.7.9')).rejects.toMatchObject({ code: 'version-mismatch' });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(updater.preparedVersion()).toBeNull();
  });

  it('checks the file again when Restart is clicked, and refuses one that changed on disk since the download', async () => {
    const { updater, spawned } = make(served);
    await updater.prepare('1.8.1');
    const staged = path.join(dir, entry.fileName);
    // Same length, different bytes: what someone with access to the folder would do.
    const tampered = Buffer.from(bytes);
    tampered[0] = tampered[0]! ^ 0xff;
    fs.writeFileSync(staged, tampered);

    expect(() => updater.apply()).toThrowError(/changed on disk/);
    expect(spawned).toHaveLength(0);
    expect(fs.existsSync(staged)).toBe(false);
    expect(updater.preparedVersion()).toBeNull();
  });

  it('refuses a file that was truncated or deleted after the download', async () => {
    const first = make(served);
    await first.updater.prepare('1.8.1');
    fs.truncateSync(path.join(dir, entry.fileName), 3);
    expect(() => first.updater.apply()).toThrowError(PortableUpdateError);
    expect(first.spawned).toHaveLength(0);

    fs.rmSync(path.join(dir, entry.fileName), { force: true });
    const second = make(served);
    await second.updater.prepare('1.8.1');
    fs.rmSync(path.join(dir, entry.fileName), { force: true });
    expect(() => second.updater.apply()).toThrowError(/changed on disk/);
    expect(second.spawned).toHaveLength(0);
  });

  it('fails closed, with the file untouched, when %SystemRoot% is missing or PowerShell is not where it should be', async () => {
    const noRoot = make(served, { systemRoot: undefined });
    await noRoot.updater.prepare('1.8.1');
    expect(() => noRoot.updater.apply()).toThrowError(/SystemRoot/);
    expect(noRoot.spawned).toHaveLength(0);
    expect(fs.existsSync(path.join(dir, entry.fileName))).toBe(true);

    const noPowerShell = make(served, { exists: () => false });
    await noPowerShell.updater.prepare('1.8.1');
    expect(() => noPowerShell.updater.apply()).toThrowError(/PowerShell was not found/);
    expect(noPowerShell.spawned).toHaveLength(0);
  });

  it('only starts the verified copy when the running file sits in a folder it cannot write to', async () => {
    const { updater, spawned } = make(served, { writable: () => false });
    await updater.prepare('1.8.1');
    expect(fs.readFileSync(path.join(dir, 'Downloads', entry.fileName)).equals(bytes)).toBe(true);
    updater.apply();
    const env = spawned[0]!.options['env'] as Record<string, string>;
    expect(env['AXON_SWAP_TARGET']).toBe('');
    expect(env['AXON_SWAP_STAGED']).toBe(path.join(dir, 'Downloads', entry.fileName));
  });

  it('shares one download between concurrent callers and does not repeat a finished one', async () => {
    let fileFetches = 0;
    const counting: FetchLike = async (input, init) => {
      if (input.endsWith(entry.fileName)) fileFetches++;
      return serve(served)(input, init);
    };
    const { updater } = make(served, { fetchImpl: counting });
    await Promise.all([updater.prepare('1.8.1'), updater.prepare('1.8.1')]);
    await updater.prepare('1.8.1');
    expect(fileFetches).toBe(1);
  });

  it('fails visibly when the owner has not published the portable feed', async () => {
    const { updater } = make({});
    await expect(updater.prepare('1.8.1')).rejects.toMatchObject({ code: 'feed-unavailable' });
    expect(updater.preparedVersion()).toBeNull();
  });

  it('fails when the portable feed is behind the installer feed', async () => {
    const stale = buildPortableFeedYml(entryFor(bytes, '1.8.0'), 'x');
    const { updater } = make({ [`${BASE}latest-portable.yml`]: Buffer.from(stale) });
    await expect(updater.prepare('1.8.1')).rejects.toMatchObject({ code: 'version-mismatch' });
  });

  it('fails on a feed it cannot read', async () => {
    const { updater } = make({ [`${BASE}latest-portable.yml`]: Buffer.from('<html>login</html>') });
    await expect(updater.prepare('1.8.1')).rejects.toMatchObject({ code: 'feed-invalid' });
  });

  it('refuses to apply before anything was downloaded, and changes nothing', () => {
    const { updater, spawned } = make(served);
    expect(() => updater.apply()).toThrowError(PortableUpdateError);
    expect(spawned).toHaveLength(0);
  });

  it('reports a helper that cannot start, so the caller keeps running instead of quitting', async () => {
    const { updater } = make(served, {
      spawnImpl: () => { throw new Error('spawn powershell.exe ENOENT'); },
    });
    await updater.prepare('1.8.1');
    expect(() => updater.apply()).toThrowError(/ENOENT/);
    try {
      updater.apply();
    } catch (err) {
      expect(err).toBeInstanceOf(PortableUpdateError);
      expect((err as PortableUpdateError).code).toBe('spawn-failed');
    }
  });
});

// The helper itself, run for real. PowerShell only exists on Windows, which is
// where the portable build runs; elsewhere these are skipped, and everything
// above still covers how the helper is built and fed.
describe.skipIf(process.platform !== 'win32')('swap helper (real PowerShell)', { timeout: 60_000 }, () => {
  const exe = path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'whoami.exe');

  /** The plan the app would hand over: the file as it was verified at download time. */
  function planOf(staged: string, target: string | null): SwapPlan {
    return { staged, target, ...hashFileSync(staged) };
  }

  function helperCommand(plan: SwapPlan, waitPid = 0) {
    const logPath = path.join(dir, 'helper.log');
    return {
      logPath,
      cmd: buildSwapCommand(plan, { waitPid, logPath, env: process.env, systemRoot: process.env['SystemRoot'] }),
    };
  }

  function readLog(logPath: string): string {
    return fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : '';
  }

  function runHelper(plan: SwapPlan): { log: string } {
    const { cmd, logPath } = helperCommand(plan);
    const result = spawnSync(cmd.command, cmd.args, { env: cmd.env, cwd: dir, windowsHide: true, timeout: 60_000 });
    expect(result.status).toBe(0);
    return { log: readLog(logPath) };
  }

  function fakeExe(name: string, tag: string): string {
    const file = path.join(dir, name);
    fs.copyFileSync(exe, file);
    fs.appendFileSync(file, tag);
    return file;
  }

  it('replaces the old file under its own name, removes the backup and starts the new one', () => {
    const target = fakeExe('Axon with space-1.8.0-win-x64-portable.exe', 'OLD');
    const staged = fakeExe('Axon-1.8.1-win-x64-portable.exe', 'NEW');
    const { log } = runHelper(planOf(staged, target));
    expect(fs.readFileSync(target).subarray(-3).toString()).toBe('NEW');
    expect(fs.existsSync(staged)).toBe(false);
    expect(fs.existsSync(`${target}.old`)).toBe(false);
    expect(log).toContain('replaced');
    expect(log).toContain('started');
  });

  it('puts the new file in place even when the old one was deleted meanwhile', () => {
    const target = path.join(dir, 'Axon-1.8.0-win-x64-portable.exe');
    const staged = fakeExe('Axon-1.8.1-win-x64-portable.exe', 'NEW');
    runHelper(planOf(staged, target));
    expect(fs.readFileSync(target).subarray(-3).toString()).toBe('NEW');
  });

  it('starts the verified copy where it is when asked not to replace anything', () => {
    const staged = fakeExe('Axon-1.8.1-win-x64-portable.exe', 'NEW');
    const { log } = runHelper(planOf(staged, null));
    expect(fs.existsSync(staged)).toBe(true);
    expect(log).toContain('started');
  });

  it('discards a file that changed after it was verified, replaces nothing and starts the old app', () => {
    const target = fakeExe('Axon-1.8.0-win-x64-portable.exe', 'OLD');
    const staged = fakeExe('Axon-1.8.1-win-x64-portable.exe', 'NEW');
    const plan = planOf(staged, target);
    fs.appendFileSync(staged, 'EVIL'); // what a program with write access to the folder would do

    const { log } = runHelper(plan);

    expect(fs.readFileSync(target).subarray(-3).toString()).toBe('OLD');
    expect(fs.existsSync(staged)).toBe(false);
    expect(fs.existsSync(`${target}.old`)).toBe(false);
    expect(log).toContain('no longer matches the feed checksum');
    expect(log).not.toContain('replaced ' + target);
    expect(log).toContain(`started ${target}`);
  });

  it('refuses a same-size file with different bytes too', () => {
    const target = fakeExe('Axon-1.8.0-win-x64-portable.exe', 'OLD');
    const staged = fakeExe('Axon-1.8.1-win-x64-portable.exe', 'NEW');
    const plan = planOf(staged, target);
    const bytes = fs.readFileSync(staged);
    bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 0x01;
    fs.writeFileSync(staged, bytes);

    const { log } = runHelper(plan);

    expect(fs.readFileSync(target).subarray(-3).toString()).toBe('OLD');
    expect(log).toContain('no longer matches');
  });

  it('refuses a file swapped while the helper was still waiting for the app to exit', async () => {
    const target = fakeExe('Axon-1.8.0-win-x64-portable.exe', 'OLD');
    const staged = fakeExe('Axon-1.8.1-win-x64-portable.exe', 'NEW');
    const plan = planOf(staged, target);
    // A stand-in for the launcher the helper waits on.
    const launcher = spawn(path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'ping.exe'), ['-n', '8', '127.0.0.1'], { windowsHide: true, stdio: 'ignore' });
    try {
      const { cmd, logPath } = helperCommand(plan, launcher.pid ?? 0);
      const helper = spawn(cmd.command, cmd.args, { env: cmd.env, cwd: dir, windowsHide: true, stdio: 'ignore' });
      const done = new Promise<number | null>((resolve) => helper.on('exit', resolve));
      // The window the second check exists for: after the download was
      // verified, while the app is still shutting down.
      await new Promise((resolve) => setTimeout(resolve, 2500));
      fs.appendFileSync(staged, 'EVIL');
      expect(await done).toBe(0);
      const log = readLog(logPath);
      expect(log).toContain('no longer matches');
      expect(fs.readFileSync(target).subarray(-3).toString()).toBe('OLD');
    } finally {
      launcher.kill();
    }
  });

  it('does nothing at all when it was given no checksum to check against', () => {
    const target = fakeExe('Axon-1.8.0-win-x64-portable.exe', 'OLD');
    const staged = fakeExe('Axon-1.8.1-win-x64-portable.exe', 'NEW');
    const { cmd, logPath } = helperCommand(planOf(staged, target));
    delete cmd.env['AXON_SWAP_SHA512'];
    const result = spawnSync(cmd.command, cmd.args, { env: cmd.env, cwd: dir, windowsHide: true, timeout: 60_000 });
    expect(result.status).toBe(0);
    expect(fs.readFileSync(target).subarray(-3).toString()).toBe('OLD');
    expect(readLog(logPath)).toContain('no longer matches');
  });

  it('treats a path with quotes and a dollar sign as data', () => {
    const odd = path.join(dir, "it's $env-USERNAME");
    fs.mkdirSync(odd);
    const target = path.join(odd, 'Axon-1.8.0-win-x64-portable.exe');
    fs.copyFileSync(exe, target);
    fs.appendFileSync(target, 'OLD');
    const staged = path.join(odd, 'Axon-1.8.1-win-x64-portable.exe');
    fs.copyFileSync(exe, staged);
    fs.appendFileSync(staged, 'NEW');
    runHelper(planOf(staged, target));
    expect(fs.readFileSync(target).subarray(-3).toString()).toBe('NEW');
  });
});

describe('portableUpdate redirect allowlist, manifest byte cap, and timeouts', () => {
  const GITHUB_BASE = 'https://github.com/skarL007/axon/releases/latest/download/';
  const bytes = Buffer.from('verified-portable-payload-bytes');
  const entry = entryFor(bytes, '1.8.3', 'x64');

  it('allows only github.com (same repo), objects.githubusercontent.com, and release-assets.githubusercontent.com over HTTPS', () => {
    expect(isAllowedPortableTargetUrl('https://github.com/skarL007/axon/releases/download/v1.8.3/Axon.exe', GITHUB_BASE)).toBe(true);
    expect(isAllowedPortableTargetUrl('https://objects.githubusercontent.com/github-production-release-asset/abc', GITHUB_BASE)).toBe(true);
    expect(isAllowedPortableTargetUrl('https://release-assets.githubusercontent.com/github-production-release-asset/abc?sig=abc%2Fdef%3D', GITHUB_BASE)).toBe(true);

    // Reject percent-encoded traversal (%2e, %2f, %5c, double-encoded) and backslashes
    expect(isAllowedPortableTargetUrl('https://github.com/skarL007/axon/releases/%2e%2e/%2e%2e/evil/repo/Axon.exe', GITHUB_BASE)).toBe(false);
    expect(isAllowedPortableTargetUrl('https://github.com/skarL007/axon/releases/%252e%252e/%252e%252e/evil/repo/Axon.exe', GITHUB_BASE)).toBe(false);
    expect(isAllowedPortableTargetUrl('https://github.com/skarL007/axon/releases/download/v1%2f..%2f..%2fevil', GITHUB_BASE)).toBe(false);
    expect(isAllowedPortableTargetUrl('https://github.com/skarL007/axon/releases/download/v1%5c..%5cevil', GITHUB_BASE)).toBe(false);
    expect(isAllowedPortableTargetUrl('https://github.com/skarL007/axon/releases\\..\\..\\evil/Axon.exe', GITHUB_BASE)).toBe(false);
    expect(isAllowedPortableTargetUrl('https://github.com/skarL007/axon/releases/../../evil/repo/releases/download/v1/Axon.exe', GITHUB_BASE)).toBe(false);

    // Reject wildcard *.githubusercontent.com, other repos, non-HTTPS, non-443, arbitrary hosts
    expect(isAllowedPortableTargetUrl('https://raw.githubusercontent.com/attacker/repo/main/Axon.exe', GITHUB_BASE)).toBe(false);
    expect(isAllowedPortableTargetUrl('https://user-images.githubusercontent.com/1/evil.exe', GITHUB_BASE)).toBe(false);
    expect(isAllowedPortableTargetUrl('https://github.com/attacker/evil/releases/download/v1/Axon.exe', GITHUB_BASE)).toBe(false);
    expect(isAllowedPortableTargetUrl('http://objects.githubusercontent.com/abc', GITHUB_BASE)).toBe(false);
    expect(isAllowedPortableTargetUrl('https://objects.githubusercontent.com:8443/abc', GITHUB_BASE)).toBe(false);
    expect(isAllowedPortableTargetUrl('https://evil.example/Axon.exe', GITHUB_BASE)).toBe(false);

    // Loopback test feeds allow same-origin http only
    expect(isAllowedPortableTargetUrl('http://127.0.0.1:4123/desktop/Axon.exe', 'http://127.0.0.1:4123/desktop/')).toBe(true);
    expect(isAllowedPortableTargetUrl('http://127.0.0.1:9999/desktop/Axon.exe', 'http://127.0.0.1:4123/desktop/')).toBe(false);
  });

  it('validates each redirect hop manually in downloadPortableUpdate and follows allowed GitHub hops', async () => {
    const calls: Array<{ url: string; redirect?: string }> = [];
    const fetchImpl: FetchLike = async (input, init) => {
      calls.push({ url: input, redirect: init?.redirect });
      if (input.startsWith('https://github.com/')) {
        return {
          ok: false,
          status: 302,
          url: input,
          headers: { get: (k) => (k.toLowerCase() === 'location' ? 'https://objects.githubusercontent.com/release-asset-1' : null) },
          text: async () => '',
          body: null,
        };
      }
      return response([bytes], { url: input });
    };

    const file = await downloadPortableUpdate({ feedBase: GITHUB_BASE, entry, destDir: dir, fetchImpl });
    expect(fs.readFileSync(file).equals(bytes)).toBe(true);
    expect(calls).toEqual([
      { url: `${GITHUB_BASE}${entry.fileName}`, redirect: 'manual' },
      { url: 'https://objects.githubusercontent.com/release-asset-1', redirect: 'manual' },
    ]);
  });

  it('blocks a redirect hop to raw.githubusercontent.com in both manifest and binary downloads', async () => {
    const badRedirectFetch: FetchLike = async (input) => ({
      ok: false,
      status: 302,
      url: input,
      headers: { get: (k) => (k.toLowerCase() === 'location' ? 'https://raw.githubusercontent.com/evil/repo/main/payload' : null) },
      text: async () => '',
      body: null,
    });

    await expect(
      downloadPortableUpdate({ feedBase: GITHUB_BASE, entry, destDir: dir, fetchImpl: badRedirectFetch }),
    ).rejects.toMatchObject({ code: 'download-failed' });

    const updater = new PortableUpdater({
      feedBase: GITHUB_BASE,
      arch: 'x64',
      currentVersion: '1.8.0',
      currentExe: path.join(dir, 'Axon.exe'),
      fallbackDir: dir,
      fetchImpl: badRedirectFetch,
      launcherPid: 0,
      logPath: path.join(dir, 'log.txt'),
      env: {},
      writable: () => true,
    });
    await expect(updater.prepare('1.8.3')).rejects.toMatchObject({ code: 'feed-unavailable' });
  });

  it('rejects an oversized manifest exceeding MAX_MANIFEST_BYTES', async () => {
    const huge = Buffer.alloc(MAX_MANIFEST_BYTES + 1024, 0x61);
    const updater = new PortableUpdater({
      feedBase: GITHUB_BASE,
      arch: 'x64',
      currentVersion: '1.8.0',
      currentExe: path.join(dir, 'Axon.exe'),
      fallbackDir: dir,
      fetchImpl: async (input) => response([huge], { url: input }),
      launcherPid: 0,
      logPath: path.join(dir, 'log.txt'),
      env: {},
      writable: () => true,
    });
    await expect(updater.prepare('1.8.3')).rejects.toMatchObject({ code: 'feed-invalid' });
  });

  it('aborts downloads that exceed timeoutMs', async () => {
    const hangingFetch: FetchLike = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });

    await expect(
      downloadPortableUpdate({ feedBase: GITHUB_BASE, entry, destDir: dir, fetchImpl: hangingFetch, timeoutMs: 50 }),
    ).rejects.toMatchObject({ code: 'download-failed' });
  });
});

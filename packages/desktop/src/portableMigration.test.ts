import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import crypto from 'crypto';
import { execFile, execFileSync, spawn } from 'child_process';
import type { AddressInfo } from 'net';
import { buildPortableFeedYml, portableFileName } from './portableUpdate';

// The one-off updater for portable builds that predate in-app updating
// (scripts/portable-migration). It is PowerShell, so it runs only on Windows,
// against a local server that stands in for the owner's feed. The executables it
// swaps are real ones compiled with csc (the compiler that ships with Windows),
// because the script trusts the version stored inside the .exe, not its name.
const SCRIPT = path.resolve(__dirname, '..', 'scripts', 'portable-migration', 'Atualizar-Axon-Portatil.ps1');
const BUILDER_YML = path.resolve(__dirname, '..', 'electron-builder.yml');
const ARCH = process.arch === 'arm64' ? 'arm64' : 'x64';
const CSC = path.join(process.env['WINDIR'] ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
const CAN_RUN = process.platform === 'win32' && fs.existsSync(CSC);

const LAUNCHER_SOURCE = `
using System.Diagnostics;
using System.Reflection;
[assembly: AssemblyFileVersion("__VERSION__")]
[assembly: AssemblyVersion("__VERSION__")]
class Launcher {
  static void Main(string[] args) {
    // Stands in for the portable launcher: runs the app it was given and waits.
    if (args.Length == 0) return;
    var app = Process.Start(args[0]);
    app.WaitForExit();
  }
}`;

const SLEEPER_SOURCE = `
using System.Diagnostics;
using System.Reflection;
using System.Threading;
[assembly: AssemblyFileVersion("__VERSION__")]
[assembly: AssemblyVersion("__VERSION__")]
class Sleeper {
  static void Main(string[] args) {
    // Stands in for Axon.exe: one child of its own, like the renderer processes.
    if (args.Length == 0) Process.Start(Assembly.GetExecutingAssembly().Location, "filho");
    Thread.Sleep(180000);
  }
}`;

describe.skipIf(!CAN_RUN)('portable migration script (real PowerShell)', { timeout: 120_000 }, () => {
  let dir: string;
  let home: string;
  let server: http.Server;
  let base: string;
  let routes: Map<string, Buffer | ((req: http.IncomingMessage, res: http.ServerResponse) => void)>;
  let fixtures: string;
  const spawned: number[] = [];

  /** A real, runnable .exe whose VersionInfo says `version`. */
  function compile(kind: 'launcher' | 'sleeper', version: string): string {
    const out = path.join(fixtures, `${kind}-${version}.exe`);
    if (fs.existsSync(out)) return out;
    const source = path.join(fixtures, `${kind}-${version}.cs`);
    fs.writeFileSync(source, (kind === 'launcher' ? LAUNCHER_SOURCE : SLEEPER_SOURCE).replace(/__VERSION__/g, `${version}.0`));
    execFileSync(CSC, ['/nologo', '/target:exe', `/out:${out}`, source], { windowsHide: true });
    return out;
  }

  /** The bytes of an executable that reports `version`, plus a tag to tell files apart. */
  const exeWith = (version: string, tag: string): Buffer => Buffer.concat([fs.readFileSync(compile('launcher', version)), Buffer.from(tag)]);
  const tailOf = (file: string): string => fs.readFileSync(file).subarray(-3).toString();
  const sha = (bytes: Buffer | string): string => crypto.createHash('sha512').update(bytes).digest('base64');
  const feedName = ARCH === 'x64' ? 'latest-portable.yml' : `latest-portable-${ARCH}.yml`;

  function publish(version: string, bytes: Buffer, opts: { sha512?: string; size?: number } = {}): void {
    const fileName = portableFileName(version, ARCH);
    routes.set(`/desktop/${feedName}`, Buffer.from(buildPortableFeedYml({
      version,
      fileName,
      sha512: opts.sha512 ?? sha(bytes),
      size: opts.size ?? bytes.length,
    }, '2026-11-15T12:00:00.000Z')));
    routes.set(`/desktop/${fileName}`, bytes);
  }

  function run(args: string[], feedUrl: string = base): Promise<{ code: number; out: string }> {
    return new Promise((resolve) => {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, '-FeedUrl', feedUrl, '-Yes', '-NoLaunch', ...args],
        { windowsHide: true, timeout: 90_000, cwd: home, env: { ...process.env, USERPROFILE: home } },
        (error, stdout, stderr) => {
          // execFile reports the exit status as a number in `code`; anything else
          // (a spawn error such as ENOENT) counts as a failure.
          const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0;
          resolve({ code, out: `${stdout}${stderr}` });
        },
      );
    });
  }

  function oldFile(name: string, version: string, folder: string = dir): string {
    const file = path.join(folder, name);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(file, exeWith(version, 'OLD'));
    return file;
  }

  beforeAll(() => {
    fixtures = fs.mkdtempSync(path.join(os.tmpdir(), 'axon-migrate-fixtures-'));
    compile('launcher', '1.8.0');
    compile('launcher', '1.8.1');
    compile('launcher', '1.9.0');
  });

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'axon-migrate-test-'));
    // A profile of its own, so what PowerShell creates in it stays out of `dir`.
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'axon-migrate-home-'));
    routes = new Map();
    server = http.createServer((req, res) => {
      const route = routes.get(req.url ?? '');
      if (!route) {
        res.statusCode = 404;
        res.end();
        return;
      }
      if (typeof route === 'function') {
        route(req, res);
        return;
      }
      res.statusCode = 200;
      res.end(route);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/desktop/`;
  });

  afterEach(async () => {
    for (const pid of spawned.splice(0)) {
      try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { /* already gone */ }
    }
    await new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); });
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 200 });
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 30, retryDelay: 200 });
  });

  describe('replacing the file', () => {
    it('replaces the old portable file under its own name with the verified new one', async () => {
      const old = oldFile(`Axon-1.8.0-win-${ARCH}-portable.exe`, '1.8.0');
      publish('1.8.1', exeWith('1.8.1', 'NEW'));

      const { code, out } = await run(['-OldFile', old]);

      expect(out).toContain('Download conferido');
      expect(code).toBe(0);
      expect(tailOf(old)).toBe('NEW');
      expect(fs.readdirSync(dir)).toEqual([path.basename(old)]);
    });

    it('takes the file when it is dragged onto the script (first positional argument)', async () => {
      const old = oldFile(`Axon-1.8.0-win-${ARCH}-portable.exe`, '1.8.0');
      publish('1.8.1', exeWith('1.8.1', 'NEW'));

      const { code } = await run([old]);

      expect(code).toBe(0);
      expect(tailOf(old)).toBe('NEW');
    });

    it('keeps a file the user renamed, in the folder the user chose, and reads its version from inside', async () => {
      const old = oldFile('Axon.exe', '1.8.0', path.join(dir, 'my apps'));
      publish('1.8.1', exeWith('1.8.1', 'NEW'));

      const { code, out } = await run(['-OldFile', old]);

      expect(code).toBe(0);
      // (no accent: the console code page garbles it in the captured output)
      expect(out).toContain('instalada: 1.8.0');
      expect(out).not.toContain('pelo nome do arquivo');
      expect(tailOf(old)).toBe('NEW');
      expect(fs.readdirSync(path.dirname(old))).toEqual(['Axon.exe']);
    });

    it('discards a download whose checksum does not match and leaves the old file untouched', async () => {
      const old = oldFile(`Axon-1.8.0-win-${ARCH}-portable.exe`, '1.8.0');
      publish('1.8.1', exeWith('1.8.1', 'NEW'), { sha512: sha('other') });

      const { code, out } = await run(['-OldFile', old]);

      expect(code).toBe(1);
      expect(out).toContain('sha512');
      expect(tailOf(old)).toBe('OLD');
      expect(fs.readdirSync(dir)).toEqual([path.basename(old)]);
    });

    it('says so, and changes nothing, when the owner has not published the portable feed', async () => {
      const old = oldFile(`Axon-1.8.0-win-${ARCH}-portable.exe`, '1.8.0');

      const { code, out } = await run(['-OldFile', old]);

      expect(code).toBe(1);
      expect(out).toContain('latest-portable');
      expect(tailOf(old)).toBe('OLD');
    });

    it('refuses a feed that names another file', async () => {
      const old = oldFile(`Axon-1.8.0-win-${ARCH}-portable.exe`, '1.8.0');
      const good = buildPortableFeedYml(
        { version: '1.8.1', fileName: portableFileName('1.8.1', ARCH), sha512: sha('x'), size: 1 },
        'x',
      );
      routes.set(`/desktop/${feedName}`, Buffer.from(good.replace(/Axon-1\.8\.1/g, '..\\Axon-1.8.1')));

      const { code } = await run(['-OldFile', old]);

      expect(code).toBe(1);
      expect(tailOf(old)).toBe('OLD');
    });
  });

  describe('never going backwards', () => {
    it('does nothing when the server is not newer, unless forced, and says what forcing means', async () => {
      const old = oldFile(`Axon-1.8.1-win-${ARCH}-portable.exe`, '1.8.1');
      publish('1.8.1', exeWith('1.8.1', 'NEW'));

      const same = await run(['-OldFile', old]);
      expect(same.code).toBe(0);
      expect(same.out).toContain('a mesma do servidor');
      expect(tailOf(old)).toBe('OLD');

      const forced = await run(['-OldFile', old, '-Force']);
      expect(forced.code).toBe(0);
      expect(forced.out).toContain('AVISO');
      expect(tailOf(old)).toBe('NEW');
    });

    it('refuses to replace a newer file with the server\'s older one, even when the file name lies about its version', async () => {
      // Named 1.8.0, but built as 1.9.0: a name is whatever the user left it as.
      const old = oldFile(`Axon-1.8.0-win-${ARCH}-portable.exe`, '1.9.0');
      publish('1.8.1', exeWith('1.8.1', 'NEW'));

      const { code, out } = await run(['-OldFile', old]);

      expect(code).toBe(0);
      expect(out).toContain('MAIS NOVO');
      expect(tailOf(old)).toBe('OLD');
      expect(fs.readdirSync(dir)).toEqual([path.basename(old)]);

      const forced = await run(['-OldFile', old, '-Force']);
      expect(forced.out).toContain('DOWNGRADE');
      expect(tailOf(old)).toBe('NEW');
    });

    it('trusts the version inside the file over a stale name (the name keeps saying 1.7.3 after an in-place update)', async () => {
      const old = oldFile(`Axon-1.7.3-win-${ARCH}-portable.exe`, '1.8.1');
      publish('1.8.1', exeWith('1.8.1', 'NEW'));

      const { code, out } = await run(['-OldFile', old]);

      expect(code).toBe(0);
      expect(out).toContain('a mesma do servidor');
      expect(tailOf(old)).toBe('OLD');
    });

    it('stops when the file\'s version cannot be known at all, unless forced', async () => {
      const old = path.join(dir, 'Axon.exe');
      fs.writeFileSync(old, 'not an executable OLD');
      publish('1.8.1', exeWith('1.8.1', 'NEW'));

      const { code, out } = await run(['-OldFile', old]);

      expect(code).toBe(1);
      expect(out).toContain('-Force');
      expect(fs.readFileSync(old, 'utf8')).toBe('not an executable OLD');

      const forced = await run(['-OldFile', old, '-Force']);
      expect(forced.code).toBe(0);
      expect(forced.out).toContain('AVISO');
      expect(tailOf(old)).toBe('NEW');
    });

    it('falls back to the name only when the file carries no version, and says so', async () => {
      const old = path.join(dir, `Axon-1.8.0-win-${ARCH}-portable.exe`);
      fs.writeFileSync(old, 'no version inside OLD');
      publish('1.8.1', exeWith('1.8.1', 'NEW'));

      const { code, out } = await run(['-OldFile', old]);

      expect(code).toBe(0);
      expect(out).toContain('pelo nome do arquivo');
      expect(tailOf(old)).toBe('NEW');
    });
  });

  describe('which server it will talk to', () => {
    it('only downloads from the Axon GitHub Releases feed or from this machine', async () => {
      const old = oldFile(`Axon-1.8.0-win-${ARCH}-portable.exe`, '1.8.0');
      for (const url of [
        'https://evil.example/desktop/',
        'http://axon.example.test/desktop/',
        'https://github.com.evil.example/skarL007/axon/releases/latest/download/',
        'https://github.com/other/repo/releases/latest/download/',
        'https://github.com:8443/skarL007/axon/releases/latest/download/',
        'http://github.com/skarL007/axon/releases/latest/download/',
        'ftp://github.com/skarL007/axon/releases/latest/download/',
      ]) {
        const { code, out } = await run(['-OldFile', old], url);
        expect(code, url).toBe(1);
        expect(out, url).toContain('github.com');
        expect(tailOf(old), url).toBe('OLD');
      }
    });

    it('is the same server the app updates from', () => {
      const yml = fs.readFileSync(BUILDER_YML, 'utf8');
      const publishSection = yml.slice(yml.indexOf('publish:'));
      const owner = /^\s*owner:\s*(\S+)/m.exec(publishSection)?.[1];
      const repo = /^\s*repo:\s*(\S+)/m.exec(publishSection)?.[1];
      const script = fs.readFileSync(SCRIPT, 'utf8');
      const defaultUrl = /\[string\]\$FeedUrl = '([^']+)'/.exec(script)?.[1];
      const fixedHost = /\$HostDoServidor = '([^']+)'/.exec(script)?.[1];
      expect(owner).toBeTruthy();
      expect(repo).toBeTruthy();
      expect(defaultUrl).toBe(`https://github.com/${owner}/${repo}/releases/latest/download/`);
      expect(fixedHost).toBe('github.com');
    });
  });

  describe('what it accepts from the server', () => {
    it('refuses a redirect for the file, and leaves no partial file', async () => {
      const old = oldFile(`Axon-1.8.0-win-${ARCH}-portable.exe`, '1.8.0');
      const bytes = exeWith('1.8.1', 'NEW');
      publish('1.8.1', bytes);
      routes.set(`/desktop/${portableFileName('1.8.1', ARCH)}`, (_req, res) => {
        res.statusCode = 302;
        res.setHeader('Location', '/desktop/somewhere-else.exe');
        res.end();
      });
      routes.set('/desktop/somewhere-else.exe', bytes);

      const { code, out } = await run(['-OldFile', old]);

      expect(code).toBe(1);
      expect(out).toContain('302');
      expect(tailOf(old)).toBe('OLD');
      expect(fs.readdirSync(dir)).toEqual([path.basename(old)]);
    });

    it('refuses a redirect for the feed itself', async () => {
      const old = oldFile(`Axon-1.8.0-win-${ARCH}-portable.exe`, '1.8.0');
      routes.set(`/desktop/${feedName}`, (_req, res) => {
        res.statusCode = 301;
        res.setHeader('Location', 'https://evil.example/latest-portable.yml');
        res.end();
      });

      const { code, out } = await run(['-OldFile', old]);

      expect(code).toBe(1);
      expect(out).toContain('301');
      expect(tailOf(old)).toBe('OLD');
    });

    it('asks for the file without a Cache-Control header, because some CDNs cut those downloads short', async () => {
      // With `Cache-Control: no-cache` in the request, some reverse proxies/CDNs close the
      // connection mid-stream with no error (HttpWebRequest then reads 0 and stops); without
      // it the same file arrives whole.
      const old = oldFile(`Axon-1.8.0-win-${ARCH}-portable.exe`, '1.8.0');
      const bytes = exeWith('1.8.1', 'NEW');
      publish('1.8.1', bytes);
      routes.set(`/desktop/${portableFileName('1.8.1', ARCH)}`, (req, res) => {
        res.statusCode = 200;
        res.setHeader('Content-Length', String(bytes.length));
        if (req.headers['cache-control'] !== undefined) {
          res.write(bytes.subarray(0, Math.floor(bytes.length / 2)));
          setImmediate(() => req.socket.destroy());
          return;
        }
        res.end(bytes);
      });

      const { code, out } = await run(['-OldFile', old]);

      expect(out).toContain('Download conferido');
      expect(code).toBe(0);
      expect(tailOf(old)).toBe('NEW');
    });

    it('stops a body that is bigger than the size the feed states, announced or not', async () => {
      const old = oldFile(`Axon-1.8.0-win-${ARCH}-portable.exe`, '1.8.0');
      const bytes = exeWith('1.8.1', 'NEW');
      publish('1.8.1', bytes);
      const fileRoute = `/desktop/${portableFileName('1.8.1', ARCH)}`;

      // Announced: the Content-Length is already too big.
      routes.set(fileRoute, Buffer.concat([bytes, Buffer.alloc(4096, 1)]));
      const announced = await run(['-OldFile', old]);
      expect(announced.code).toBe(1);
      expect(announced.out).toContain('maior do que o permitido');

      // Not announced: chunked, more than it said.
      routes.set(fileRoute, (_req, res) => {
        res.statusCode = 200;
        res.write(bytes);
        res.write(Buffer.alloc(4096, 1));
        res.end();
      });
      const chunked = await run(['-OldFile', old]);
      expect(chunked.code).toBe(1);
      expect(chunked.out).toContain('mais bytes do que o permitido');

      expect(tailOf(old)).toBe('OLD');
      expect(fs.readdirSync(dir)).toEqual([path.basename(old)]);
    });

    it('refuses a short body too', async () => {
      const old = oldFile(`Axon-1.8.0-win-${ARCH}-portable.exe`, '1.8.0');
      const bytes = exeWith('1.8.1', 'NEW');
      publish('1.8.1', bytes);
      routes.set(`/desktop/${portableFileName('1.8.1', ARCH)}`, bytes.subarray(0, bytes.length - 10));

      const { code, out } = await run(['-OldFile', old]);

      expect(code).toBe(1);
      expect(out).toContain('tamanho diferente');
      expect(fs.readdirSync(dir)).toEqual([path.basename(old)]);
    });
  });

  describe('closing Axon', () => {
    /** Starts launcher -> Axon.exe -> its own child, laid out like a real portable run. */
    function startPortableRun(folder: string): { launcherFile: string; launcherPid: number; axonDir: string } {
      const launcherFile = path.join(folder, `Axon-1.8.0-win-${ARCH}-portable.exe`);
      fs.mkdirSync(folder, { recursive: true });
      fs.copyFileSync(compile('launcher', '1.8.0'), launcherFile);
      const axonDir = path.join(folder, 'nsABC.tmp', 'app');
      fs.mkdirSync(axonDir, { recursive: true });
      fs.copyFileSync(compile('sleeper', '1.8.0'), path.join(axonDir, 'Axon.exe'));
      const child = spawn(launcherFile, [path.join(axonDir, 'Axon.exe')], { windowsHide: true, stdio: 'ignore', detached: true });
      child.unref();
      spawned.push(child.pid!);
      return { launcherFile, launcherPid: child.pid!, axonDir };
    }

    function pidsRunning(under: string): number[] {
      const script = `Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith('${under.replace(/'/g, "''")}', [StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { $_.ProcessId }`;
      const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true });
      return out.split(/\r?\n/).filter(Boolean).map(Number);
    }

    async function until(cond: () => boolean, ms = 20_000): Promise<boolean> {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        if (cond()) return true;
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
      return cond();
    }

    it('closes the Axon of the file it updates, and nothing else, even when another portable Axon is open', async () => {
      const mine = startPortableRun(path.join(dir, 'a'));
      const other = startPortableRun(path.join(dir, 'b'));
      // Each run: Axon.exe and Axon.exe's own child (the launcher is a different file).
      expect(await until(() => pidsRunning(mine.axonDir).length === 2 && pidsRunning(other.axonDir).length === 2)).toBe(true);
      const otherBefore = fs.readFileSync(other.launcherFile);
      publish('1.8.1', exeWith('1.8.1', 'NEW'));

      const { code, out } = await run(['-OldFile', mine.launcherFile]);

      expect(out).toContain('Trocado');
      expect(code).toBe(0);
      expect(tailOf(mine.launcherFile)).toBe('NEW');
      expect(pidsRunning(mine.axonDir)).toEqual([]);
      // The other portable Axon keeps running, all of it, and its file is untouched.
      expect(pidsRunning(other.axonDir)).toHaveLength(2);
      expect(() => process.kill(other.launcherPid, 0)).not.toThrow();
      expect(fs.readFileSync(other.launcherFile).equals(otherBefore)).toBe(true);
    });
  });
});

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WRITE_ENV_SCRIPT } from './localServer';

const loadCjs = createRequire(__filename);
const afterPack = loadCjs('../scripts/afterPack.js') as {
  archToString: (arch: number | string | undefined) => string | null;
  detectMachOArches: (filePath: string) => Set<string> | null;
  cleanNativeModules: (
    appDir: string,
    platform: string,
    targetArch?: string | null,
    options?: { hostUiohookDir?: string | null; hostPlatform?: string; hostArch?: string },
  ) => { promoted: boolean; reason: string; source?: string; destination?: string };
};

const DESKTOP_ROOT = path.resolve(__dirname, '..');

function makeThinMachO(cpuType: number, marker: string): Buffer {
  const buf = Buffer.alloc(64);
  buf.writeUInt32LE(0xfeedfacf, 0);
  buf.writeUInt32LE(cpuType, 4);
  buf.write(marker, 32, 'utf8');
  return buf;
}

function makeFatMachO(cpuTypes: number[], marker: string): Buffer {
  const buf = Buffer.alloc(8 + cpuTypes.length * 20 + 32);
  buf.writeUInt32BE(0xcafebabe, 0);
  buf.writeUInt32BE(cpuTypes.length, 4);
  cpuTypes.forEach((cpu, idx) => {
    buf.writeUInt32BE(cpu, 8 + idx * 20);
  });
  buf.write(marker, 8 + cpuTypes.length * 20, 'utf8');
  return buf;
}

describe('bundled HTML Content-Security-Policy (D-08)', () => {
  const pages = [
    { file: 'instance-picker.html', allowsRemoteConnect: true },
    { file: 'recovery.html', allowsRemoteConnect: false },
    { file: 'splash.html', allowsRemoteConnect: false },
  ] as const;

  it.each(pages)('$file declares strict CSP whose sha256 script hash matches the inline script', ({ file, allowsRemoteConnect }) => {
    const html = fs.readFileSync(path.join(DESKTOP_ROOT, 'resources', file), 'utf8').replace(/\r\n/g, '\n');
    const metaMatch = /<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"\s*\/?>/i.exec(html);
    expect(metaMatch?.[1]).toBeTruthy();
    const csp = metaMatch![1]!;

    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).not.toContain("'unsafe-eval'");
    expect(csp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
    if (allowsRemoteConnect) {
      expect(csp).toContain('connect-src https:');
    } else {
      expect(csp).not.toContain('connect-src');
    }

    const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(html);
    expect(scriptMatch?.[1]).toBeTruthy();
    const expectedHash = `sha256-${crypto.createHash('sha256').update(scriptMatch![1]!, 'utf8').digest('base64')}`;
    expect(csp).toContain(`'${expectedHash}'`);
  });
});

describe('afterPack.js patched macOS uiohook-napi promotion (D-05)', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'axon-afterpack-test-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function setupPackagedUiohook(): { appDir: string; uiohookDir: string } {
    const appDir = path.join(tmpDir, 'Resources');
    const uiohookDir = path.join(appDir, 'app.asar.unpacked', 'node_modules', 'uiohook-napi');
    for (const triple of ['darwin-arm64', 'darwin-x64', 'win32-x64', 'linux-x64']) {
      const p = path.join(uiohookDir, 'prebuilds', triple);
      fs.mkdirSync(p, { recursive: true });
      fs.writeFileSync(path.join(p, 'uiohook-napi.node'), `upstream-${triple}`);
    }
    return { appDir, uiohookDir };
  }

  it('maps electron-builder Arch enum values and detects thin & fat Mach-O architectures', () => {
    expect(afterPack.archToString(1)).toBe('x64');
    expect(afterPack.archToString(3)).toBe('arm64');
    expect(afterPack.archToString('arm64')).toBe('arm64');

    const armFile = path.join(tmpDir, 'arm64.node');
    const x64File = path.join(tmpDir, 'x64.node');
    const fatFile = path.join(tmpDir, 'fat.node');
    fs.writeFileSync(armFile, makeThinMachO(0x0100000c, 'PATCHED_ARM64'));
    fs.writeFileSync(x64File, makeThinMachO(0x01000007, 'PATCHED_X64'));
    fs.writeFileSync(fatFile, makeFatMachO([0x0100000c, 0x01000007], 'PATCHED_FAT'));

    expect([...(afterPack.detectMachOArches(armFile) ?? [])]).toEqual(['arm64']);
    expect([...(afterPack.detectMachOArches(x64File) ?? [])]).toEqual(['x64']);
    expect([...(afterPack.detectMachOArches(fatFile) ?? [])].sort()).toEqual(['arm64', 'x64']);
  });

  it('promotes locally compiled darwin build/Release/uiohook_napi.node into prebuilds/darwin-<arch>/uiohook-napi.node before deleting build/', () => {
    const { appDir, uiohookDir } = setupPackagedUiohook();
    const buildRelease = path.join(uiohookDir, 'build', 'Release');
    fs.mkdirSync(buildRelease, { recursive: true });
    const patchedBin = makeThinMachO(0x0100000c, 'LISTEN_ONLY_PATCHED');
    fs.writeFileSync(path.join(buildRelease, 'uiohook_napi.node'), patchedBin);

    const res = afterPack.cleanNativeModules(appDir, 'darwin', 'arm64', { hostUiohookDir: null });
    expect(res.promoted).toBe(true);
    // build/ was cleaned AFTER promotion
    expect(fs.existsSync(path.join(uiohookDir, 'build'))).toBe(false);
    // prebuilds/darwin-arm64/uiohook-napi.node now holds our patched addon
    const shipped = fs.readFileSync(path.join(uiohookDir, 'prebuilds', 'darwin-arm64', 'uiohook-napi.node'));
    expect(shipped.equals(patchedBin)).toBe(true);
    // Foreign platform prebuilds were stripped
    expect(fs.existsSync(path.join(uiohookDir, 'prebuilds', 'win32-x64'))).toBe(false);
    expect(fs.existsSync(path.join(uiohookDir, 'prebuilds', 'linux-x64'))).toBe(false);
  });

  it('promotes patched addon from host node_modules when electron-builder excluded build/ from app.asar, and refuses arch mismatch', () => {
    const hostUiohook = path.join(tmpDir, 'host-uiohook');
    fs.mkdirSync(path.join(hostUiohook, 'build', 'Release'), { recursive: true });
    const arm64Patched = makeThinMachO(0x0100000c, 'PATCHED_HOST_ARM64');
    fs.writeFileSync(path.join(hostUiohook, 'build', 'Release', 'uiohook_napi.node'), arm64Patched);

    // Matching target arch (darwin-arm64) -> promoted
    const { appDir: armAppDir, uiohookDir: armUiohook } = setupPackagedUiohook();
    const armRes = afterPack.cleanNativeModules(armAppDir, 'darwin', 'arm64', { hostUiohookDir: hostUiohook });
    expect(armRes.promoted).toBe(true);
    expect(fs.readFileSync(path.join(armUiohook, 'prebuilds', 'darwin-arm64', 'uiohook-napi.node')).equals(arm64Patched)).toBe(true);

    // Mismatched target arch (darwin-x64 with arm64 host build) -> refused, upstream x64 preserved
    fs.rmSync(armAppDir, { recursive: true, force: true });
    const { appDir: x64AppDir, uiohookDir: x64Uiohook } = setupPackagedUiohook();
    const x64Res = afterPack.cleanNativeModules(x64AppDir, 'darwin', 'x64', { hostUiohookDir: hostUiohook });
    expect(x64Res.promoted).toBe(false);
    expect(x64Res.reason).toBe('arch-mismatch');
    expect(fs.readFileSync(path.join(x64Uiohook, 'prebuilds', 'darwin-x64', 'uiohook-napi.node'), 'utf8')).toBe('upstream-darwin-x64');
  });
});

describe('verifyFuses.mjs --expect-count (D-05)', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'axon-verify-fuses-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('rejects partial multi-arch builds when --expect-count does not match found binaries', () => {
    const oneBin = path.join(tmpDir, 'linux-unpacked', 'Axon');
    fs.mkdirSync(path.dirname(oneBin), { recursive: true });
    fs.writeFileSync(oneBin, 'not-a-real-electron-bin');

    const scriptPath = path.join(DESKTOP_ROOT, 'scripts', 'verifyFuses.mjs');
    let stderr = '';
    try {
      execFileSync(process.execPath, [scriptPath, '--dist-dir', tmpDir, '--expect-count', '2'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      stderr = (err as { stderr?: string }).stderr ?? '';
    }
    expect(stderr).toContain('Expected 2 packaged Electron binary(ies)');
    expect(stderr).toContain('found 1');
  });

  it('rejects invalid --expect-count values', () => {
    const scriptPath = path.join(DESKTOP_ROOT, 'scripts', 'verifyFuses.mjs');
    let stderr = '';
    try {
      execFileSync(process.execPath, [scriptPath, '--expect-count', '0'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      stderr = (err as { stderr?: string }).stderr ?? '';
    }
    expect(stderr).toContain('Invalid --expect-count');
  });
});

describe.skipIf(process.platform === 'win32')('localServer WRITE_ENV_SCRIPT POSIX safety (L-01)', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'axon-write-env-'));
  });

  afterEach(() => {
    // Restore permissions so cleanup never fails on chmod 000 fixtures
    for (const name of fs.readdirSync(tmpDir)) {
      try { fs.chmodSync(path.join(tmpDir, name), 0o600); } catch { /* ignore */ }
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('preserves unrelated secrets, succeeds when grep finds 0 remaining lines (rc=1), and aborts without wiping on grep I/O error (rc=2)', () => {
    expect(WRITE_ENV_SCRIPT).not.toContain('|| true');
    expect(WRITE_ENV_SCRIPT).not.toContain('cp -p');

    const envFile = path.join(tmpDir, '.env');
    fs.writeFileSync(envFile, 'JWT_SECRET=supersecret\nAXON_MEMORY=2g\nAXON_CPUS=1\n', { mode: 0o600 });

    // 1. Normal update preserves unrelated secrets
    execFileSync('/bin/sh', ['-c', WRITE_ENV_SCRIPT, 'axon-write-env', envFile, '4g', '2', '4g']);
    const afterNormal = fs.readFileSync(envFile, 'utf8');
    expect(afterNormal).toContain('JWT_SECRET=supersecret');
    expect(afterNormal).toContain('AXON_MEMORY=4g');
    expect(afterNormal).toContain('AXON_CPUS=2');
    expect(afterNormal).toContain('AXON_MEMSWAP=4g');

    // 2. File containing ONLY the 3 AXON_* keys (grep exits 1) succeeds cleanly
    fs.writeFileSync(envFile, 'AXON_MEMORY=4g\nAXON_CPUS=2\nAXON_MEMSWAP=4g\n', { mode: 0o600 });
    execFileSync('/bin/sh', ['-c', WRITE_ENV_SCRIPT, 'axon-write-env', envFile, '6g', '3', '6g']);
    const afterOnlyKeys = fs.readFileSync(envFile, 'utf8');
    expect(afterOnlyKeys).toContain('AXON_MEMORY=6g');
    expect(afterOnlyKeys).toContain('AXON_CPUS=3');

    // 3. Unreadable .env causes grep exit code 2 -> MUST abort and leave original file intact
    // (Skip chmod-000 check if running as root, since root can read mode 000 files)
    if (typeof process.getuid === 'function' && process.getuid() !== 0) {
      fs.writeFileSync(envFile, 'JWT_SECRET=must-not-be-wiped\nAXON_MEMORY=2g\n', { mode: 0o600 });
      fs.chmodSync(envFile, 0o000);
      let exitCode: number | null = 0;
      try {
        execFileSync('/bin/sh', ['-c', WRITE_ENV_SCRIPT, 'axon-write-env', envFile, '8g', '4', '8g'], { stdio: 'pipe' });
      } catch (err) {
        exitCode = (err as { status?: number | null }).status ?? null;
      }
      expect(exitCode).toBe(2);
      fs.chmodSync(envFile, 0o600);
      expect(fs.readFileSync(envFile, 'utf8')).toBe('JWT_SECRET=must-not-be-wiped\nAXON_MEMORY=2g\n');
    }
  });
});

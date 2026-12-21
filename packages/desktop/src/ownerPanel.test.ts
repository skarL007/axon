import { describe, it, expect, vi } from 'vitest';
import {
  createOwnerPanelIpc,
  DEFAULT_OWNER_PANEL_PORT,
  parseAcessosMetadata,
  type OwnerPanelDeps,
} from './ownerPanel';
import type { LocalServerCaller } from './localServerIpc';

const CALLER_LOOPBACK: LocalServerCaller = {
  fromMainWindow: true,
  isMainFrame: true,
  url: 'http://127.0.0.1:8090/channels/1',
};

const CALLER_PUBLIC_OWN: LocalServerCaller = {
  fromMainWindow: true,
  isMainFrame: true,
  url: 'https://meu-axon.exemplo.com/channels/1',
};

const CALLER_REMOTE_OTHER: LocalServerCaller = {
  fromMainWindow: true,
  isMainFrame: true,
  url: 'https://outro-servidor.example.org/channels/1',
};

const PRIMARY_DIR = 'C:\\Users\\Demo\\AppData\\Local\\Axon Servidor';
const PRIMARY_EXE = `${PRIMARY_DIR}\\Axon Servidor.exe`;
const PRIMARY_ACESSOS = `${PRIMARY_DIR}\\ACESSOS.txt`;

const LEGACY_DIR = 'C:\\Users\\Demo\\AppData\\Local\\AxonServidor';
const LEGACY_EXE = `${LEGACY_DIR}\\Axon Servidor.exe`;
const LEGACY_ACESSOS = `${LEGACY_DIR}\\ACESSOS.txt`;

const SAMPLE_ACESSOS = [
  'AXON SERVIDOR - acessos desta instalacao',
  'LINK PARA OS AMIGOS: https://meu-axon.exemplo.com',
  'LINK CONVITE: https://meu-axon.exemplo.com/register?invite=secret123',
  'ERRO: veja https://untrusted-doc-link.example.net/help',
  'PAINEL ADMIN (127.0.0.1): http://127.0.0.1:8096/#t=supersecrettokenvalue',
].join('\n');

function makeDeps(overrides: Partial<OwnerPanelDeps> = {}): OwnerPanelDeps {
  return {
    platform: 'win32',
    env: { LOCALAPPDATA: 'C:\\Users\\Demo\\AppData\\Local' },
    existsSync: vi.fn((p: string) => p === PRIMARY_EXE || p === PRIMARY_ACESSOS),
    lstatSync: vi.fn((p: string) => ({
      isSymbolicLink: () => false,
      isFile: () => p !== PRIMARY_DIR && p !== LEGACY_DIR,
    })),
    readFileSync: vi.fn(() => SAMPLE_ACESSOS),
    probePort: vi.fn(async () => true),
    spawnLauncher: vi.fn(),
    openExternal: vi.fn(),
    ...overrides,
  };
}

describe('parseAcessosMetadata (D-06)', () => {
  it('only accepts trustedOrigins from explicit labeled public/site URL lines', () => {
    const meta = parseAcessosMetadata(SAMPLE_ACESSOS);
    expect(meta.port).toBe(8096);
    expect(meta.trustedOrigins).toEqual(['https://meu-axon.exemplo.com']);
    expect(meta.trustedOrigins).not.toContain('https://untrusted-doc-link.example.net');
  });

  it('accepts LINK PUBLICO / SITE labels and ignores unlabeled, credentialed, or invite URLs', () => {
    const text = [
      'LINK PUBLICO: https://server-a.example.com',
      'SITE: https://server-b.example.com:8443/app',
      'LINK PARA OS AMIGOS: https://user:pass@creds.example.com',
      'LINK PARA OS AMIGOS: https://invite.example.com/register?invite=abc',
      'Random comment mentioning https://evil.example.org/payload',
      'http://127.0.0.1:8095/#t=tok123',
    ].join('\n');
    const meta = parseAcessosMetadata(text);
    expect(meta.trustedOrigins).toEqual([
      'https://server-a.example.com',
      'https://server-b.example.com:8443',
    ]);
  });
});

describe('ownerPanel IPC', () => {
  it('denies callers outside the main window or from subframes', async () => {
    const deps = makeDeps();
    const ipc = createOwnerPanelIpc(deps);

    expect(await ipc.detect({ fromMainWindow: false, isMainFrame: true, url: CALLER_LOOPBACK.url })).toEqual({
      available: false,
      running: false,
      port: DEFAULT_OWNER_PANEL_PORT,
      hasLauncher: false,
    });
    expect(await ipc.open({ fromMainWindow: true, isMainFrame: false, url: CALLER_LOOPBACK.url })).toEqual({
      ok: false,
      mode: 'failed',
    });
    expect(deps.spawnLauncher).not.toHaveBeenCalled();
  });

  it('detects and launches the primary %LOCALAPPDATA%\\Axon Servidor path (with space) and never leaks the panel token', async () => {
    const deps = makeDeps();
    const ipc = createOwnerPanelIpc(deps);

    const status = await ipc.detect(CALLER_PUBLIC_OWN);
    expect(status).toEqual({
      available: true,
      running: true,
      port: 8096,
      hasLauncher: true,
    });
    expect(JSON.stringify(status)).not.toContain('supersecrettokenvalue');

    const openRes = await ipc.open(CALLER_PUBLIC_OWN);
    expect(openRes).toEqual({ ok: true, mode: 'launcher' });
    expect(deps.spawnLauncher).toHaveBeenCalledWith(PRIMARY_EXE);
    expect(deps.openExternal).not.toHaveBeenCalled();
  });

  it('falls back to legacy %LOCALAPPDATA%\\AxonServidor only inside LOCALAPPDATA', async () => {
    const deps = makeDeps({
      existsSync: vi.fn((p: string) => p === LEGACY_EXE || p === LEGACY_ACESSOS),
    });
    const ipc = createOwnerPanelIpc(deps);

    const openRes = await ipc.open(CALLER_PUBLIC_OWN);
    expect(openRes).toEqual({ ok: true, mode: 'launcher' });
    expect(deps.spawnLauncher).toHaveBeenCalledWith(LEGACY_EXE);
  });

  it('never scans or executes binaries from arbitrary drive roots (C:\\..Z:\\) (D-06)', async () => {
    const existsSync = vi.fn((p: string) => p.startsWith('E:\\') || p.startsWith('C:\\Axon'));
    const deps = makeDeps({ existsSync });
    const ipc = createOwnerPanelIpc(deps);

    expect(await ipc.detect(CALLER_LOOPBACK)).toEqual({
      available: true,
      running: true,
      port: DEFAULT_OWNER_PANEL_PORT,
      hasLauncher: false,
    });
    expect(await ipc.open(CALLER_PUBLIC_OWN)).toEqual({ ok: false, mode: 'failed' });
    expect(deps.spawnLauncher).not.toHaveBeenCalled();
    // Verify existsSync was never probed on drive-root paths
    const probed = existsSync.mock.calls.map(([p]) => p);
    expect(probed.some((p) => /^[C-Z]:\\Axon/i.test(p))).toBe(false);
  });

  it('rejects symlinked launcher executables and symlinked install directories via lstatSync (D-06)', async () => {
    const symlinkExeDeps = makeDeps({
      lstatSync: vi.fn((p: string) => ({
        isSymbolicLink: () => p === PRIMARY_EXE,
        isFile: () => p !== PRIMARY_DIR,
      })),
    });
    const ipcExe = createOwnerPanelIpc(symlinkExeDeps);
    expect(await ipcExe.detect(CALLER_PUBLIC_OWN)).toEqual({
      available: true,
      running: true,
      port: 8096,
      hasLauncher: false,
    });
    const openExeRes = await ipcExe.open(CALLER_PUBLIC_OWN);
    expect(openExeRes).toEqual({ ok: true, mode: 'browser', url: 'http://127.0.0.1:8096' });
    expect(symlinkExeDeps.spawnLauncher).not.toHaveBeenCalled();

    const symlinkDirDeps = makeDeps({
      lstatSync: vi.fn((p: string) => ({
        isSymbolicLink: () => p === PRIMARY_DIR,
        isFile: () => p !== PRIMARY_DIR,
      })),
    });
    const ipcDir = createOwnerPanelIpc(symlinkDirDeps);
    expect(await ipcDir.open(CALLER_PUBLIC_OWN)).toEqual({ ok: false, mode: 'failed' });
    expect(symlinkDirDeps.spawnLauncher).not.toHaveBeenCalled();
  });

  it('hides host detection and refuses to launch executable or open loopback for unrelated remote origins', async () => {
    const deps = makeDeps();
    const ipc = createOwnerPanelIpc(deps);

    expect(await ipc.detect(CALLER_REMOTE_OTHER)).toEqual({
      available: false,
      running: false,
      port: DEFAULT_OWNER_PANEL_PORT,
      hasLauncher: false,
    });

    const openRes = await ipc.open(CALLER_REMOTE_OTHER);
    expect(openRes).toEqual({
      ok: false,
      mode: 'failed',
    });
    expect(deps.spawnLauncher).not.toHaveBeenCalled();
    expect(deps.openExternal).not.toHaveBeenCalled();
    expect(JSON.stringify(openRes)).not.toContain('supersecrettokenvalue');
  });

  it('falls back gracefully to external loopback URL when launcher binary is missing', async () => {
    const deps = makeDeps({
      existsSync: vi.fn((p: string) => p === PRIMARY_ACESSOS),
    });
    const ipc = createOwnerPanelIpc(deps);

    const status = await ipc.detect(CALLER_LOOPBACK);
    expect(status).toEqual({
      available: true,
      running: true,
      port: 8096,
      hasLauncher: false,
    });

    const openRes = await ipc.open(CALLER_LOOPBACK);
    expect(openRes).toEqual({
      ok: true,
      mode: 'browser',
      url: 'http://127.0.0.1:8096',
    });
    expect(deps.openExternal).toHaveBeenCalledWith('http://127.0.0.1:8096');
  });
});

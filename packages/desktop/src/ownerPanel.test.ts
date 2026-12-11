import { describe, it, expect, vi } from 'vitest';
import { createOwnerPanelIpc, DEFAULT_OWNER_PANEL_PORT, type OwnerPanelDeps } from './ownerPanel';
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

const SAMPLE_ACESSOS = [
  'LINK PUBLICO: https://meu-axon.exemplo.com',
  'LINK CONVITE: https://meu-axon.exemplo.com/register?invite=secret123',
  'PAINEL ADMIN (127.0.0.1): http://127.0.0.1:8096/#t=supersecrettokenvalue',
].join('\n');

function makeDeps(overrides: Partial<OwnerPanelDeps> = {}): OwnerPanelDeps {
  return {
    platform: 'win32',
    env: { LOCALAPPDATA: 'C:\\Users\\Demo\\AppData\\Local' },
    existsSync: vi.fn((p: string) => {
      return p === 'C:\\Users\\Demo\\AppData\\Local\\AxonServidor\\Axon Servidor.exe'
        || p === 'C:\\Users\\Demo\\AppData\\Local\\AxonServidor\\ACESSOS.txt';
    }),
    readFileSync: vi.fn(() => SAMPLE_ACESSOS),
    probePort: vi.fn(async () => true),
    spawnLauncher: vi.fn(),
    openExternal: vi.fn(),
    getDriveRoots: vi.fn(() => ['C:\\']),
    ...overrides,
  };
}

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

  it('detects the portable server on Windows for matching origin and never leaks the panel token', async () => {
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
  });

  it('hides host detection and refuses to launch executable for unrelated remote origins', async () => {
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
      ok: true,
      mode: 'browser',
      url: 'http://127.0.0.1:8096',
    });
    expect(deps.spawnLauncher).not.toHaveBeenCalled();
    expect(deps.openExternal).toHaveBeenCalledWith('http://127.0.0.1:8096');
    expect(JSON.stringify(openRes)).not.toContain('supersecrettokenvalue');
  });

  it('launches Axon Servidor.exe --painel for trusted local/matching origins', async () => {
    const deps = makeDeps();
    const ipc = createOwnerPanelIpc(deps);

    const openRes = await ipc.open(CALLER_PUBLIC_OWN);
    expect(openRes).toEqual({ ok: true, mode: 'launcher' });
    expect(deps.spawnLauncher).toHaveBeenCalledWith('C:\\Users\\Demo\\AppData\\Local\\AxonServidor\\Axon Servidor.exe');
    expect(deps.openExternal).not.toHaveBeenCalled();
  });

  it('falls back gracefully to external loopback URL when launcher binary is missing', async () => {
    const deps = makeDeps({
      existsSync: vi.fn((p: string) => p === 'C:\\Users\\Demo\\AppData\\Local\\AxonServidor\\ACESSOS.txt'),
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

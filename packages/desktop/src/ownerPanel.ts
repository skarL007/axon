/**
 * Bridge to the standalone Axon Servidor ("Painel do Dono") running on
 * 127.0.0.1:8095 on the host Windows PC.
 *
 * Security invariants:
 * - Never reads or forwards `PAINEL_TOKEN` or `#t=...` fragments to the renderer.
 * - Spawns the desktop launcher (`Axon Servidor.exe --painel`) only when the IPC
 *   comes from the main window's top-level frame AND that frame's origin matches
 *   a loopback address or the public origin configured in `ACESSOS.txt`.
 * - Any untrusted or remote origin falls back to opening the unauthenticated
 *   `http://127.0.0.1:<port>` address in the user's system browser.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type { LocalServerCaller } from './localServerIpc';

export const DEFAULT_OWNER_PANEL_PORT = 8095;
const PORT_PROBE_TIMEOUT_MS = 250;
const DRIVE_LETTERS = 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('');

export interface OwnerPanelStatus {
  available: boolean;
  running: boolean;
  port: number;
  hasLauncher: boolean;
}

export interface OwnerPanelOpenResult {
  ok: boolean;
  mode: 'launcher' | 'browser' | 'failed';
  url?: string;
}

export interface OwnerPanelDeps {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  existsSync: (p: string) => boolean;
  readFileSync: (p: string) => string;
  probePort: (port: number) => Promise<boolean>;
  spawnLauncher: (exePath: string) => void;
  openExternal: (url: string) => Promise<void> | void;
  getDriveRoots: () => string[];
}

interface DiscoveredInstall {
  dir: string | null;
  exePath: string | null;
  port: number;
  trustedOrigins: string[];
}

function originOf(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    return parsed.origin === 'null' ? null : parsed.origin;
  } catch {
    return null;
  }
}

function isLoopbackOrigin(origin: string | null): boolean {
  if (!origin) return false;
  try {
    const u = new URL(origin);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
  } catch {
    return false;
  }
}

function parseAcessosMetadata(text: string): { port: number; trustedOrigins: string[] } {
  let port = DEFAULT_OWNER_PANEL_PORT;
  const portMatch = /http:\/\/127\.0\.0\.1:(\d{4,5})\/#t=[A-Za-z0-9._~+/-]+/.exec(text);
  if (portMatch) {
    const parsedPort = Number(portMatch[1]);
    if (Number.isInteger(parsedPort) && parsedPort >= 1024 && parsedPort <= 65535) {
      port = parsedPort;
    }
  }

  const origins = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    if (line.toLowerCase().includes('/register?invite=')) continue;
    const match = /https:\/\/[A-Za-z0-9._-]+(?::\d+)?/.exec(line);
    if (!match) continue;
    const origin = originOf(match[0]);
    if (origin) origins.add(origin);
  }
  return { port, trustedOrigins: [...origins] };
}

function probeTcpPort(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    let settled = false;
    const finish = (value: boolean): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(PORT_PROBE_TIMEOUT_MS);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

function defaultDeps(openExternal: (url: string) => Promise<void> | void): OwnerPanelDeps {
  return {
    platform: process.platform,
    env: process.env,
    existsSync: (p) => fs.existsSync(p),
    readFileSync: (p) => fs.readFileSync(p, 'utf8'),
    probePort: probeTcpPort,
    spawnLauncher: (exePath) => {
      const child = spawn(exePath, ['--painel'], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        shell: false,
      });
      child.unref();
    },
    openExternal,
    getDriveRoots: () =>
      DRIVE_LETTERS
        .map((letter) => `${letter}:\\`)
        .filter((root) => fs.existsSync(root)),
  };
}

export function createOwnerPanelIpc(
  openExternalOrDeps: ((url: string) => Promise<void> | void) | OwnerPanelDeps,
) {
  const deps: OwnerPanelDeps = typeof openExternalOrDeps === 'function'
    ? defaultDeps(openExternalOrDeps)
    : openExternalOrDeps;

  function discoverInstall(): DiscoveredInstall {
    if (deps.platform !== 'win32') {
      return { dir: null, exePath: null, port: DEFAULT_OWNER_PANEL_PORT, trustedOrigins: [] };
    }

    const candidates: string[] = [];
    const localAppData = deps.env.LOCALAPPDATA?.trim();
    if (localAppData) candidates.push(path.win32.join(localAppData, 'AxonServidor'));
    for (const root of deps.getDriveRoots()) {
      const candidate = path.win32.join(root, 'AxonServidor');
      if (!candidates.includes(candidate)) candidates.push(candidate);
    }

    for (const dir of candidates) {
      const exeCandidate = path.win32.join(dir, 'Axon Servidor.exe');
      const acessosPath = path.win32.join(dir, 'ACESSOS.txt');
      const markerPath = path.win32.join(dir, '.instalado');
      const hasExe = deps.existsSync(exeCandidate);
      const hasAcessos = deps.existsSync(acessosPath);
      const hasMarker = deps.existsSync(markerPath);
      if (!hasExe && !hasAcessos && !hasMarker) continue;

      let meta = { port: DEFAULT_OWNER_PANEL_PORT, trustedOrigins: [] as string[] };
      if (hasAcessos) {
        try {
          meta = parseAcessosMetadata(deps.readFileSync(acessosPath));
        } catch {
          // Best-effort metadata read; falls back to defaults.
        }
      }
      return {
        dir,
        exePath: hasExe ? exeCandidate : null,
        port: meta.port,
        trustedOrigins: meta.trustedOrigins,
      };
    }

    return { dir: null, exePath: null, port: DEFAULT_OWNER_PANEL_PORT, trustedOrigins: [] };
  }

  function isTrustedOriginForHost(callerUrl: string, install: DiscoveredInstall): boolean {
    const origin = originOf(callerUrl);
    if (!origin) return false;
    if (isLoopbackOrigin(origin)) return true;
    return install.trustedOrigins.includes(origin);
  }

  return {
    async detect(caller: LocalServerCaller): Promise<OwnerPanelStatus> {
      const fallback: OwnerPanelStatus = {
        available: false,
        running: false,
        port: DEFAULT_OWNER_PANEL_PORT,
        hasLauncher: false,
      };
      if (!caller.fromMainWindow || !caller.isMainFrame) return fallback;
      if (deps.platform !== 'win32') return fallback;

      const install = discoverInstall();
      if (!isTrustedOriginForHost(caller.url, install)) {
        return fallback;
      }

      const running = await deps.probePort(install.port);
      const hasLauncher = install.exePath !== null;
      return {
        available: hasLauncher || running,
        running,
        port: install.port,
        hasLauncher,
      };
    },

    async open(caller: LocalServerCaller): Promise<OwnerPanelOpenResult> {
      if (!caller.fromMainWindow || !caller.isMainFrame) {
        return { ok: false, mode: 'failed' };
      }
      const install = discoverInstall();
      const trusted = deps.platform === 'win32' && isTrustedOriginForHost(caller.url, install);
      // Never open a dead http://127.0.0.1:8095 browser tab when connected to a
      // remote VPS or when no local portable install exists on this PC.
      if (!trusted) {
        return { ok: false, mode: 'failed' };
      }
      if (install.exePath) {
        try {
          deps.spawnLauncher(install.exePath);
          return { ok: true, mode: 'launcher' };
        } catch {
          // Fall through to loopback URL only if the local panel port is alive.
        }
      }

      const running = await deps.probePort(install.port);
      if (!running) {
        return { ok: false, mode: 'failed' };
      }
      const safeUrl = `http://127.0.0.1:${install.port}`;
      try {
        await deps.openExternal(safeUrl);
        return { ok: true, mode: 'browser', url: safeUrl };
      } catch {
        return { ok: false, mode: 'failed' };
      }
    },
  };
}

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

export interface PathStatLike {
  isSymbolicLink(): boolean;
  isFile(): boolean;
}

export interface OwnerPanelDeps {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  existsSync: (p: string) => boolean;
  lstatSync: (p: string) => PathStatLike;
  readFileSync: (p: string) => string;
  probePort: (port: number) => Promise<boolean>;
  spawnLauncher: (exePath: string) => void;
  openExternal: (url: string) => Promise<void> | void;
}

interface DiscoveredInstall {
  dir: string | null;
  exePath: string | null;
  port: number;
  trustedOrigins: string[];
}

const LABELED_PUBLIC_URL_LINE =
  /^\s*(?:LINK\s+(?:PARA\s+OS\s+AMIGOS|P[UÚ]BLICO)|SITE(?:\s+P[UÚ]BLICO)?|PUBLIC\s+URL|URL\s+P[UÚ]BLICA)\s*:\s*(https:\/\/[^\s]+)\s*$/i;

function originOf(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.username !== '' || parsed.password !== '') return null;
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

/**
 * Extracts the local owner panel port and trusted HTTPS public origin(s) from
 * `ACESSOS.txt`. Only accepts HTTPS URLs on explicit labeled site/public URL
 * lines (e.g. `LINK PARA OS AMIGOS:`, `LINK PUBLICO:`, `SITE:`, `PUBLIC URL:`),
 * ignoring arbitrary URLs elsewhere in the file (such as error output or invites).
 */
export function parseAcessosMetadata(text: string): { port: number; trustedOrigins: string[] } {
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
    const match = LABELED_PUBLIC_URL_LINE.exec(line);
    if (!match?.[1]) continue;
    try {
      const parsed = new URL(match[1]);
      if (parsed.protocol !== 'https:') continue;
      if (parsed.username !== '' || parsed.password !== '') continue;
      if (!parsed.hostname || parsed.origin === 'null') continue;
      if (parsed.pathname.toLowerCase().includes('/register')) continue;
      origins.add(parsed.origin);
    } catch {
      // Ignore malformed URL on labeled line.
    }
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
    lstatSync: (p) => fs.lstatSync(p),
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
  };
}

export function createOwnerPanelIpc(
  openExternalOrDeps: ((url: string) => Promise<void> | void) | OwnerPanelDeps,
) {
  const deps: OwnerPanelDeps = typeof openExternalOrDeps === 'function'
    ? defaultDeps(openExternalOrDeps)
    : openExternalOrDeps;

  function isNonSymlinkPath(targetPath: string): boolean {
    try {
      return !deps.lstatSync(targetPath).isSymbolicLink();
    } catch {
      return false;
    }
  }

  function isSafeRegularFile(filePath: string): boolean {
    if (!deps.existsSync(filePath)) return false;
    try {
      const stat = deps.lstatSync(filePath);
      return !stat.isSymbolicLink() && stat.isFile();
    } catch {
      return false;
    }
  }

  function discoverInstall(): DiscoveredInstall {
    if (deps.platform !== 'win32') {
      return { dir: null, exePath: null, port: DEFAULT_OWNER_PANEL_PORT, trustedOrigins: [] };
    }

    const candidates: string[] = [];
    const localAppData = deps.env.LOCALAPPDATA?.trim();
    if (localAppData && /^[A-Za-z]:[\\/]/.test(localAppData)) {
      // Standard installer/portable path (`Axon Servidor`, matching AxonServidor.cs,
      // axon-servidor-setup.nsi, and migrar.ps1), with legacy fallback ONLY inside
      // `%LOCALAPPDATA%` (never scanning arbitrary drive roots C:\..Z:\).
      candidates.push(path.win32.join(localAppData, 'Axon Servidor'));
      candidates.push(path.win32.join(localAppData, 'AxonServidor'));
    }

    for (const dir of candidates) {
      const exeCandidate = path.win32.join(dir, 'Axon Servidor.exe');
      const acessosPath = path.win32.join(dir, 'ACESSOS.txt');
      const markerPath = path.win32.join(dir, '.instalado');
      const hasExe = isSafeRegularFile(exeCandidate);
      const hasAcessos = isSafeRegularFile(acessosPath);
      const hasMarker = isSafeRegularFile(markerPath);
      if (!hasExe && !hasAcessos && !hasMarker) continue;
      if (!isNonSymlinkPath(dir)) continue;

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
      if (install.exePath && install.dir && isNonSymlinkPath(install.dir) && isSafeRegularFile(install.exePath)) {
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

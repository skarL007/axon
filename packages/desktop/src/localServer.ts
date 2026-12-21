/**
 * Control of a server that runs on this same PC, inside Docker in WSL2.
 *
 * The web admin panel cannot start a server that is switched off, and an HTTP
 * "shut down" endpoint would let any admin of any remote instance stop the
 * host, so the control lives here, in the Electron main process, behind IPC.
 * See docs/systems/desktop.md ("Local server control").
 *
 * Security model:
 * - Every call to WSL is `execFile('wsl.exe', argv)` with a fixed argv. There
 *   is no shell on the Windows side and no command string is ever built by
 *   interpolation. Values that reach argv (distro, container names, compose
 *   directory) are validated against strict patterns first, and none may begin
 *   with a dash, so none can be read as an option.
 * - The one place that needs a shell inside the distro (rewriting `.env`)
 *   runs a constant script; the path and the values are positional parameters,
 *   never part of the script text. It refuses a symlink, writes through a
 *   `mktemp` file in the same directory and renames it over the target.
 * - Who may call is decided by the IPC layer (`localServerIpc.ts`): an origin
 *   allowlist (`trustedOrigins`) and a native confirmation for destructive
 *   actions. This module trusts its caller.
 * - Errors are typed. Raw stdout and stderr stay in the main process (they go
 *   to the optional `log`); the renderer only sees a code and a short fixed
 *   message.
 *
 * There is no module-level state: `createLocalServer` closes over its
 * dependencies, which is also what lets the tests inject a fake executor.
 */
import { execFile } from 'child_process';
import { resolveWindowsSystemBinary } from './ipcSender';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export type LocalServerErrorCode =
  | 'not_configured'
  | 'wsl_unavailable'
  | 'timeout'
  | 'invalid_limits'
  | 'command_failed'
  | 'cancelled';

export class LocalServerError extends Error {
  constructor(readonly code: LocalServerErrorCode, message: string) {
    super(message);
    this.name = 'LocalServerError';
  }
}

export type LocalServerResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: { code: LocalServerErrorCode; message: string } };

export interface LocalServerConfig {
  distro: string;
  /** Absolute Linux path of the folder that holds the compose files and `.env`. */
  composeDir: string;
  services: { app: string; media: string[] };
  /** Origins (`https://host[:port]`, or http for localhost) whose main frame may use the IPC. */
  trustedOrigins: string[];
  /** systemd unit of the voice watchdog whose journal feeds the telemetry events; absent means no events. */
  watchdogUnit?: string;
  /** Absolute Linux path of the folder with the database backups (`*.db`); absent means no backup figure. */
  backupDir?: string;
}

export type ContainerHealth = 'healthy' | 'unhealthy' | 'starting' | 'none' | 'unknown';

export interface ContainerStatus {
  name: string;
  running: boolean;
  /** `none`: running without a health check. `unknown`: the container does not exist or WSL is off. */
  health: ContainerHealth;
  memUsageMb: number | null;
  /** The memory limit in MB; null when it is unknown. An unlimited container reports the host total. */
  memLimitMb: number | null;
  /** The CPU limit in cores; null when unlimited or unknown. */
  cpus: number | null;
}

export interface LocalServerStatus {
  configured: boolean;
  wslRunning: boolean;
  containers: ContainerStatus[];
  /** What WSL sees; null while WSL is off. */
  host: { memTotalMb: number; memAvailableMb: number; cpuCores: number } | null;
  /** The limits now applied to the app container; null while WSL is off or the container is missing. */
  limits: { memoryGb: number; cpuCores: number } | null;
}

export type WatchdogLevel = 'info' | 'warn' | 'error';
export type WatchdogKind = 'restart' | 'ice_ok' | 'ice_fail' | 'hairpin' | 'http' | 'tunnel' | 'other';

export interface WatchdogEvent {
  /** ISO 8601, UTC. */
  at: string;
  level: WatchdogLevel;
  kind: WatchdogKind;
  /** Sanitized: long digit runs (user ids) removed, at most 200 characters. */
  text: string;
}

export interface ContainerTelemetry {
  name: string;
  running: boolean;
  health: ContainerHealth;
  cpuPercent: number | null;
  memUsageMb: number | null;
  memLimitMb: number | null;
  restartCount: number | null;
  /** ISO 8601 of the last start of the container; null when not running or unknown. */
  startedAt: string | null;
}

export interface BackupInfo {
  count: number;
  /** Age of the newest backup in hours; null when there is none. */
  newestAgeHours: number | null;
}

export interface TelemetrySample {
  /** Epoch ms of the reading. */
  at: number;
  containers: { name: string; cpuPercent: number; memUsageMb: number }[];
}

export interface LocalServerTelemetry {
  configured: boolean;
  wslRunning: boolean;
  containers: ContainerTelemetry[];
  events: WatchdogEvent[];
  backup: BackupInfo | null;
  history: TelemetrySample[];
}

export interface LocalServerLimits {
  memoryGb: number;
  cpuCores: number;
}

export type StopScope = 'stack' | 'wsl';

export interface StartProgress {
  phase: 'compose-up' | 'waiting-health';
  health: ContainerHealth;
  elapsedMs: number;
}

export interface WslCallOptions {
  timeoutMs: number;
  /** Written to the child's stdin, then stdin is closed. */
  input?: string;
}

export interface WslResult {
  code: number;
  stdout: string;
  stderr: string;
}

/**
 * Runs `wsl.exe` with the given argv. A non-zero exit resolves with its code;
 * only "wsl.exe is missing" (`wsl_unavailable`) and "ran out of time"
 * (`timeout`) reject, as a LocalServerError.
 */
export type WslExecutor = (args: readonly string[], options: WslCallOptions) => Promise<WslResult>;

export interface LocalServerDeps {
  configPath: string;
  exec: WslExecutor;
  /** Reads a file as UTF-8; rejects when it does not exist. */
  readFile: (filePath: string) => Promise<string>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  /** Receives the progress of `start`. */
  onProgress?: (progress: StartProgress) => void;
  /** Receives diagnostics that must not reach the renderer (raw command output, truncated). */
  log?: (message: string) => void;
}

export interface LocalServerController {
  /** The allowlist of the current config file; null when the file is missing or invalid. */
  trustedOrigins: () => Promise<string[] | null>;
  getStatus: () => Promise<LocalServerResult<LocalServerStatus>>;
  /** Container usage, watchdog events and backup age, plus the in-memory history of earlier readings. */
  getTelemetry: () => Promise<LocalServerResult<LocalServerTelemetry>>;
  start: () => Promise<LocalServerResult<LocalServerStatus>>;
  stop: (scope: StopScope) => Promise<LocalServerResult<LocalServerStatus>>;
  setLimits: (limits: unknown) => Promise<LocalServerResult<LocalServerStatus>>;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const DISTRO_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
const COMPOSE_DIR_PATTERN = /^\/[A-Za-z0-9._/-]{1,255}$/;
const CONTAINER_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
const MAX_MEDIA_CONTAINERS = 16;

const LIST_TIMEOUT_MS = 10_000;
const INSPECT_TIMEOUT_MS = 15_000;
const STATS_TIMEOUT_MS = 20_000;
const HOST_TIMEOUT_MS = 10_000;
const UPDATE_TIMEOUT_MS = 20_000;
const FILE_TIMEOUT_MS = 20_000;
const STOP_STACK_TIMEOUT_MS = 120_000;
const SHUTDOWN_TIMEOUT_MS = 60_000;
const UP_TIMEOUT_MS = 180_000;
const HEALTH_WAIT_MS = 120_000;
const HEALTH_POLL_MS = 3_000;

const MIN_MEMORY_GB = 1;
const MIN_CPU_CORES = 1;
const CPU_STEP = 0.5;
const BYTES_PER_GB = 1024 ** 3;
const MB_PER_GB = 1024;

/** Variables written to `<composeDir>/.env`; docker-compose.axon.yml reads them. */
const ENV_MEMORY_KEY = 'AXON_MEMORY';
const ENV_CPUS_KEY = 'AXON_CPUS';
const ENV_MEMSWAP_KEY = 'AXON_MEMSWAP';

/** A status read younger than this is served again instead of running docker. */
const STATUS_CACHE_MS = 2_000;
/** Consecutive `unhealthy` readings after which waiting for the app is given up. */
const UNHEALTHY_STRIKES = 3;
const MAX_TRUSTED_ORIGINS = 16;

/**
 * Constant script that rewrites `.env` in ONE invocation (read, filter and
 * swap happen together, so nothing can change the file in between). Positional
 * parameters: $1 the file, then the three values. It refuses a symlink (a
 * `.env` that points elsewhere would let the rename replace the link), builds
 * the new file with `mktemp` in the same directory (preserving the mode via
 * `chmod --reference` or falling back to `0600`), drops every old occurrence
 * of the three keys (aborting on `grep` I/O errors `rc > 1` so `.env` secrets
 * are never wiped), and appends the new values.
 */
export const WRITE_ENV_SCRIPT = [
  'set -e',
  'f="$1"',
  'if [ -L "$f" ]; then echo "refusing a symlink" >&2; exit 3; fi',
  't=$(mktemp "$(dirname "$f")/.env.XXXXXX")',
  'trap \'rm -f "$t"\' EXIT',
  'if [ -f "$f" ]; then',
  '  chmod --reference="$f" "$t" 2>/dev/null || chmod 600 "$t"',
  '  rc=0',
  `  grep -v -E '^[[:space:]]*(export[[:space:]]+)?(${ENV_MEMORY_KEY}|${ENV_CPUS_KEY}|${ENV_MEMSWAP_KEY})[[:space:]]*=' "$f" > "$t" || rc=$?`,
  '  [ "$rc" -le 1 ] || exit "$rc"',
  'else',
  '  chmod 600 "$t"',
  'fi',
  `printf '%s\\n' "${ENV_MEMORY_KEY}=$2" "${ENV_CPUS_KEY}=$3" "${ENV_MEMSWAP_KEY}=$4" >> "$t"`,
  'mv -f "$t" "$f"',
].join('\n');

const MAX_LOG_CHARS = 400;

const WATCHDOG_UNIT_PATTERN = /^[A-Za-z0-9@._-]{1,80}$/;
const JOURNAL_LINES = 30;
const JOURNAL_TIMEOUT_MS = 15_000;
const BACKUP_TIMEOUT_MS = 15_000;
/** The history buffer keeps this many readings; the panel's polling sets the pace. */
export const MAX_TELEMETRY_SAMPLES = 240;
const MAX_EVENT_TEXT = 200;

// ---------------------------------------------------------------------------
// Pure parsers
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSafeToken(value: string, pattern: RegExp): boolean {
  return pattern.test(value) && !value.startsWith('-');
}

/**
 * Normalizes one allowlist entry to its exact `origin`: `https://host[:port]`,
 * or `http://localhost[:port]` / `http://127.0.0.1[:port]`. Anything with a
 * path, query, fragment or credentials is refused, so what is stored is what is
 * compared.
 */
export function parseTrustedOrigin(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '' || url.pathname !== '/') return null;
  const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol === 'https:' && url.hostname !== '') return url.origin;
  if (url.protocol === 'http:' && loopback) return url.origin;
  return null;
}

function parseTrustedOrigins(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_TRUSTED_ORIGINS) return null;
  const origins: string[] = [];
  for (const entry of value) {
    const origin = parseTrustedOrigin(entry);
    if (origin === null) return null;
    if (!origins.includes(origin)) origins.push(origin);
  }
  return origins;
}

/**
 * Validates the contents of `local-server.json`. Returns null for anything
 * that is not exactly the documented shape, so a bad file turns the feature
 * off rather than reaching a command line.
 */
export function parseConfig(raw: unknown): LocalServerConfig | null {
  if (!isRecord(raw)) return null;
  const { distro, composeDir, services, trustedOrigins, watchdogUnit, backupDir } = raw;
  if (typeof distro !== 'string' || !isSafeToken(distro, DISTRO_PATTERN)) return null;
  if (typeof composeDir !== 'string' || !COMPOSE_DIR_PATTERN.test(composeDir)) return null;
  if (composeDir.includes('..')) return null;
  if (!isRecord(services)) return null;
  const { app, media } = services;
  if (typeof app !== 'string' || !isSafeToken(app, CONTAINER_PATTERN)) return null;
  if (!Array.isArray(media) || media.length > MAX_MEDIA_CONTAINERS) return null;
  const mediaNames: string[] = [];
  for (const name of media) {
    if (typeof name !== 'string' || !isSafeToken(name, CONTAINER_PATTERN)) return null;
    mediaNames.push(name);
  }
  const normalizedDir = composeDir.replace(/\/+$/, '');
  if (normalizedDir === '') return null;
  const origins = parseTrustedOrigins(trustedOrigins);
  if (origins === null) return null;
  const config: LocalServerConfig = { distro, composeDir: normalizedDir, services: { app, media: mediaNames }, trustedOrigins: origins };
  if (watchdogUnit !== undefined) {
    if (typeof watchdogUnit !== 'string' || !isSafeToken(watchdogUnit, WATCHDOG_UNIT_PATTERN)) return null;
    config.watchdogUnit = watchdogUnit;
  }
  if (backupDir !== undefined) {
    if (typeof backupDir !== 'string' || !COMPOSE_DIR_PATTERN.test(backupDir) || backupDir.includes('..')) return null;
    const normalizedBackup = backupDir.replace(/\/+$/, '');
    if (normalizedBackup === '') return null;
    config.backupDir = normalizedBackup;
  }
  return config;
}

/**
 * Decodes what `wsl.exe` printed. Its own subcommands (`--list`) write
 * UTF-16LE, while a command run inside the distro writes UTF-8. A NUL byte
 * after an ASCII character is the signature of UTF-16LE.
 */
export function decodeWslOutput(bytes: Uint8Array): string {
  const buffer = Buffer.from(bytes);
  const looksUtf16 = buffer.length >= 2 && buffer.subarray(0, Math.min(buffer.length, 64)).some((b, i) => i % 2 === 1 && b === 0);
  const text = looksUtf16 ? buffer.toString('utf16le') : buffer.toString('utf8');
  return text.replace(/^﻿/, '');
}

/** True when `distro` is among the lines of `wsl.exe --list --running --quiet`. */
export function isDistroListed(listOutput: string, distro: string): boolean {
  return listOutput
    .split(/\r?\n/)
    .map((line) => line.replace(/\0/g, '').replace(/^﻿/, '').trim())
    .some((line) => line === distro);
}

export interface InspectedContainer {
  running: boolean;
  health: ContainerHealth;
  memoryLimitBytes: number;
  nanoCpus: number;
  restartCount: number | null;
  startedAt: string | null;
}

function typed(code: LocalServerErrorCode, message: string): LocalServerError {
  return new LocalServerError(code, message);
}

/** Parses the lines of `docker inspect --format '{{json .}}'`, keyed by container name. */
export function parseInspectOutput(stdout: string): Map<string, InspectedContainer> {
  const result = new Map<string, InspectedContainer>();
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw typed('command_failed', 'Unexpected output from docker inspect.');
    }
    if (!isRecord(parsed) || typeof parsed.Name !== 'string' || !isRecord(parsed.State)) {
      throw typed('command_failed', 'Unexpected output from docker inspect.');
    }
    const state = parsed.State;
    const hostConfig = isRecord(parsed.HostConfig) ? parsed.HostConfig : {};
    let health: ContainerHealth = 'none';
    if (isRecord(state.Health) && typeof state.Health.Status === 'string') {
      const status = state.Health.Status;
      health = status === 'healthy' || status === 'unhealthy' || status === 'starting' ? status : 'none';
    }
    const memory = typeof hostConfig.Memory === 'number' && Number.isFinite(hostConfig.Memory) ? hostConfig.Memory : 0;
    const nano = typeof hostConfig.NanoCpus === 'number' && Number.isFinite(hostConfig.NanoCpus) ? hostConfig.NanoCpus : 0;
    const restarts = typeof parsed.RestartCount === 'number' && Number.isInteger(parsed.RestartCount) && parsed.RestartCount >= 0
      ? parsed.RestartCount
      : null;
    result.set(parsed.Name.replace(/^\//, ''), {
      running: state.Running === true,
      health,
      memoryLimitBytes: Math.max(0, memory),
      nanoCpus: Math.max(0, nano),
      restartCount: restarts,
      startedAt: typeof state.StartedAt === 'string' ? toIso(state.StartedAt) : null,
    });
  }
  return result;
}

const SIZE_UNITS_MB: Record<string, number> = {
  b: 1 / (1024 * 1024),
  kb: 1000 / (1024 * 1024),
  kib: 1 / 1024,
  mb: 1000 ** 2 / (1024 * 1024),
  mib: 1,
  gb: 1000 ** 3 / (1024 * 1024),
  gib: 1024,
  tb: 1000 ** 4 / (1024 * 1024),
  tib: 1024 * 1024,
};

/** `"123.4MiB"` to MiB; null when it is not a size. */
export function parseSizeToMb(text: string): number | null {
  const match = /^\s*([0-9]+(?:\.[0-9]+)?)\s*([A-Za-z]+)\s*$/.exec(text);
  if (!match) return null;
  const factor = SIZE_UNITS_MB[(match[2] as string).toLowerCase()];
  if (factor === undefined) return null;
  return Math.round(Number(match[1]) * factor * 10) / 10;
}

export interface ContainerUsage {
  memUsageMb: number | null;
  memLimitMb: number | null;
}

/** Parses the lines of `docker stats --no-stream --format '{{json .}}'`, keyed by container name. */
export function parseStatsOutput(stdout: string): Map<string, ContainerUsage> {
  const result = new Map<string, ContainerUsage>();
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw typed('command_failed', 'Unexpected output from docker stats.');
    }
    if (!isRecord(parsed) || typeof parsed.Name !== 'string') {
      throw typed('command_failed', 'Unexpected output from docker stats.');
    }
    let memUsageMb: number | null = null;
    let memLimitMb: number | null = null;
    if (typeof parsed.MemUsage === 'string') {
      const [used, limit] = parsed.MemUsage.split('/');
      if (used !== undefined) memUsageMb = parseSizeToMb(used);
      if (limit !== undefined) memLimitMb = parseSizeToMb(limit);
    }
    result.set(parsed.Name.replace(/^\//, ''), { memUsageMb, memLimitMb });
  }
  return result;
}

/** `"3.25%"` to 3.25; null when it is not a percentage. */
export function parseCpuPercent(text: string): number | null {
  const match = /^\s*([0-9]+(?:\.[0-9]+)?)\s*%\s*$/.exec(text);
  return match ? Math.round(Number(match[1]) * 100) / 100 : null;
}

/** CPU percentage per container from the same `docker stats` output; unreadable entries are null. */
export function parseCpuPercents(stdout: string): Map<string, number | null> {
  const result = new Map<string, number | null>();
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw typed('command_failed', 'Unexpected output from docker stats.');
    }
    if (!isRecord(parsed) || typeof parsed.Name !== 'string') {
      throw typed('command_failed', 'Unexpected output from docker stats.');
    }
    result.set(parsed.Name.replace(/^\//, ''), typeof parsed.CPUPerc === 'string' ? parseCpuPercent(parsed.CPUPerc) : null);
  }
  return result;
}

/** A timestamp as ISO 8601 UTC; null when it does not parse or is docker's "never" (year 1). */
function toIso(value: string): string | null {
  const time = Date.parse(value);
  if (!Number.isFinite(time) || time < Date.UTC(1971, 0, 1)) return null;
  return new Date(time).toISOString();
}

const JOURNAL_LINE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?)\s+\S+\s+[^\s:]+:\s*(.*)$/;
const SYSTEMD_NOISE = /\b(Starting|Finished|Deactivated|Consumed)\b/;

const EVENT_LEVEL: Record<WatchdogKind, WatchdogLevel> = {
  restart: 'warn',
  ice_ok: 'info',
  ice_fail: 'error',
  hairpin: 'warn',
  http: 'error',
  tunnel: 'warn',
  other: 'info',
};

/** Classifies a watchdog message by its text. The first matching rule wins. */
export function classifyWatchdogText(text: string): WatchdogKind {
  if (/reiniciando/i.test(text)) return 'restart';
  if (/AVISO hairpin/i.test(text)) return 'hairpin';
  if (/HTTP sem resposta/i.test(text)) return 'http';
  if (/t[uú]nel/i.test(text)) return 'tunnel';
  // netwatch.sh only ever reports success as "ICE ok ...". Every other ICE line
  // is a failure or its follow-up ("ICE falhou (1)", "ICE: perda de pacotes ou
  // resumo ausente", "ICE: lk load-test rc=1", "ICE: credenciais ausentes").
  if (/\bICE\b/i.test(text)) return /\bICE ok\b/i.test(text) ? 'ice_ok' : 'ice_fail';
  return 'other';
}

/** Removes ids (12 or more digits in a row) and caps the length. */
export function sanitizeEventText(text: string): string {
  const cleaned = text.replace(/\d{12,}/g, '…').trim();
  return cleaned.length > MAX_EVENT_TEXT ? cleaned.slice(0, MAX_EVENT_TEXT) : cleaned;
}

/**
 * Parses `journalctl -o short-iso` output into events, oldest first. Journal
 * headers, systemd's own lifecycle lines and anything that is not a timestamped
 * entry are dropped.
 */
export function parseWatchdogJournal(stdout: string): WatchdogEvent[] {
  const events: WatchdogEvent[] = [];
  for (const raw of stdout.split(/\r?\n/)) {
    const match = JOURNAL_LINE.exec(raw.trim());
    if (!match) continue;
    const message = match[2] as string;
    if (message === '' || SYSTEMD_NOISE.test(message)) continue;
    // short-iso writes the offset as +HHMM; Date.parse wants +HH:MM.
    const at = toIso((match[1] as string).replace(',', '.').replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
    if (at === null) continue;
    const kind = classifyWatchdogText(message);
    events.push({ at, level: EVENT_LEVEL[kind], kind, text: sanitizeEventText(message) });
  }
  return events;
}

/** Parses the `%T@` lines printed by `find -printf` (epoch seconds) into the backup figures. */
export function parseBackupTimes(stdout: string, nowMs: number): BackupInfo {
  let count = 0;
  let newest = -Infinity;
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!/^[0-9]+(?:\.[0-9]+)?$/.test(trimmed)) continue;
    const t = Number(trimmed);
    if (t > newest) newest = t;
    count += 1;
  }
  if (count === 0) return { count: 0, newestAgeHours: null };
  const ageHours = Math.max(0, (nowMs / 1000 - newest) / 3600);
  return { count, newestAgeHours: Math.round(ageHours * 10) / 10 };
}

/** Fixed-size history of readings: the oldest is dropped once the limit is reached. */
export class TelemetryHistory {
  private samples: TelemetrySample[] = [];

  constructor(private readonly limit: number = MAX_TELEMETRY_SAMPLES) {}

  push(sample: TelemetrySample): void {
    this.samples.push(sample);
    if (this.samples.length > this.limit) this.samples.splice(0, this.samples.length - this.limit);
  }

  snapshot(): TelemetrySample[] {
    return this.samples.map((s) => ({ at: s.at, containers: s.containers.map((c) => ({ ...c })) }));
  }
}

/** MemTotal and MemAvailable of `/proc/meminfo`, in MB. */
export function parseMeminfo(text: string): { memTotalMb: number; memAvailableMb: number } {
  const read = (key: string): number | null => {
    const match = new RegExp(`^${key}:\\s+([0-9]+)\\s*kB`, 'm').exec(text);
    return match ? Math.round(Number(match[1]) / 1024) : null;
  };
  const total = read('MemTotal');
  const available = read('MemAvailable');
  if (total === null || available === null) throw typed('command_failed', 'Unexpected output from /proc/meminfo.');
  return { memTotalMb: total, memAvailableMb: available };
}

export function parseCoreCount(text: string): number {
  const value = Number(text.trim());
  if (!Number.isInteger(value) || value < 1 || value > 4096) throw typed('command_failed', 'Unexpected output from nproc.');
  return value;
}

/** Validates the payload of `set-limits` against the host and returns it in canonical form. */
export function validateLimits(
  input: unknown,
  host: { memTotalMb: number; cpuCores: number },
): LocalServerLimits {
  if (!isRecord(input)) throw typed('invalid_limits', 'Limits must be an object.');
  const { memoryGb, cpuCores } = input;
  if (typeof memoryGb !== 'number' || !Number.isInteger(memoryGb)) {
    throw typed('invalid_limits', 'Memory must be a whole number of GB.');
  }
  if (typeof cpuCores !== 'number' || !Number.isFinite(cpuCores) || (cpuCores / CPU_STEP) % 1 !== 0) {
    throw typed('invalid_limits', 'CPU cores must be a multiple of 0.5.');
  }
  const maxMemoryGb = Math.floor(host.memTotalMb / MB_PER_GB);
  if (memoryGb < MIN_MEMORY_GB || memoryGb > maxMemoryGb) {
    throw typed('invalid_limits', `Memory must be between ${MIN_MEMORY_GB} and ${maxMemoryGb} GB.`);
  }
  if (cpuCores < MIN_CPU_CORES || cpuCores > host.cpuCores) {
    throw typed('invalid_limits', `CPU cores must be between ${MIN_CPU_CORES} and ${host.cpuCores}.`);
  }
  return { memoryGb, cpuCores };
}

// ---------------------------------------------------------------------------
// Real executor
// ---------------------------------------------------------------------------

/**
 * The executor used in the app: `execFile(<System32>\wsl.exe, argv)` on Windows
 * (absolute `%SystemRoot%\System32\wsl.exe`, preventing CWD binary planting),
 * no shell.
 */
export function createWslExecutor(systemRoot?: string): WslExecutor {
  return (args, options) =>
    new Promise<WslResult>((resolve, reject) => {
      let wslBinary: string;
      if (process.platform === 'win32') {
        const resolved = resolveWindowsSystemBinary('wsl.exe', systemRoot);
        if (!resolved) {
          reject(typed('wsl_unavailable', 'Could not locate System32\\wsl.exe because %SystemRoot% is not set to an absolute path.'));
          return;
        }
        wslBinary = resolved;
      } else {
        wslBinary = 'wsl.exe';
      }

      const child = execFile(
        wslBinary,
        [...args],
        {
          timeout: options.timeoutMs,
          windowsHide: true,
          encoding: 'buffer',
          maxBuffer: 8 * 1024 * 1024,
          // Makes wsl.exe write UTF-8 instead of UTF-16LE; the decoder below
          // still sniffs UTF-16LE for builds that ignore the variable.
          env: { ...process.env, WSL_UTF8: '1' },
        },
        (error, stdout, stderr) => {
          const out = decodeWslOutput(stdout);
          const err = decodeWslOutput(stderr);
          if (error === null) {
            resolve({ code: 0, stdout: out, stderr: err });
            return;
          }
          const failure = error as NodeJS.ErrnoException & { killed?: boolean };
          if (failure.code === 'ENOENT') {
            reject(typed('wsl_unavailable', 'wsl.exe was not found on this computer.'));
          } else if (failure.killed === true) {
            reject(typed('timeout', 'The command took too long.'));
          } else if (typeof failure.code === 'number') {
            resolve({ code: failure.code, stdout: out, stderr: err });
          } else {
            reject(typed('command_failed', 'The command could not be run.'));
          }
        },
      );
      child.stdin?.on('error', () => undefined);
      child.stdin?.end(options.input ?? '');
    });
}

// ---------------------------------------------------------------------------
// Controller
// ---------------------------------------------------------------------------

function truncate(text: string): string {
  return text.length > MAX_LOG_CHARS ? `${text.slice(0, MAX_LOG_CHARS)}...` : text;
}

/** Thrown inside a status poll when a mutating operation began meanwhile: the poll must stop touching the distro. */
class StatusInterrupted extends Error {}

export function createLocalServer(deps: LocalServerDeps): LocalServerController {
  let busy = false;
  // Bumped whenever a mutating operation starts or ends; a poll that began in
  // an earlier epoch must not store its (possibly stale) answer in the cache.
  let epoch = 0;
  let cache: { at: number; value: LocalServerStatus } | null = null;
  let inflight: Promise<LocalServerResult<LocalServerStatus>> | null = null;
  let inflightTelemetry: Promise<LocalServerResult<LocalServerTelemetry>> | null = null;
  const history = new TelemetryHistory();

  const log = (message: string): void => {
    deps.log?.(message);
  };

  async function loadConfig(): Promise<LocalServerConfig | null> {
    let text: string;
    try {
      text = await deps.readFile(deps.configPath);
    } catch {
      return null;
    }
    try {
      return parseConfig(JSON.parse(text));
    } catch {
      return null;
    }
  }

  async function requireConfig(): Promise<LocalServerConfig> {
    const config = await loadConfig();
    if (config === null) throw typed('not_configured', 'No valid local server configuration was found.');
    return config;
  }

  /**
   * Runs `docker` (or any program) inside the distro with `--exec`, so no shell
   * is involved. Running a program wakes a stopped distro, which is why the
   * status poll passes `guarded`: once a start or stop is in progress it must
   * not run anything in the distro, or a poll during `wsl --shutdown` would
   * boot WSL again (and, with `restart: unless-stopped`, the whole stack).
   */
  async function inDistro(
    config: LocalServerConfig,
    program: readonly string[],
    options: WslCallOptions,
    guarded = false,
  ): Promise<WslResult> {
    if (guarded && busy) throw new StatusInterrupted();
    return deps.exec(['-d', config.distro, '--exec', ...program], options);
  }

  async function mustSucceed(result: Promise<WslResult>, what: string): Promise<string> {
    const { code, stdout, stderr } = await result;
    if (code !== 0) {
      log(`${what} exited with ${code}: ${truncate(stderr.trim() || stdout.trim())}`);
      throw typed('command_failed', `${what} failed.`);
    }
    return stdout;
  }

  async function isRunning(config: LocalServerConfig): Promise<boolean> {
    // `--list --running` does not start the distro, unlike running a program in it.
    const { code, stdout } = await deps.exec(['--list', '--running', '--quiet'], { timeoutMs: LIST_TIMEOUT_MS });
    return code === 0 && isDistroListed(stdout, config.distro);
  }

  function containerNames(config: LocalServerConfig): string[] {
    return [config.services.app, ...config.services.media];
  }

  async function inspect(config: LocalServerConfig, guarded = false): Promise<Map<string, InspectedContainer>> {
    const { code, stdout, stderr } = await inDistro(
      config,
      ['docker', 'inspect', '--format', '{{json .}}', ...containerNames(config)],
      { timeoutMs: INSPECT_TIMEOUT_MS },
      guarded,
    );
    // A missing container makes docker exit 1 while it still prints the others.
    if (code !== 0 && stdout.trim() === '' && !/no such (object|container)/i.test(stderr)) {
      log(`docker inspect exited with ${code}: ${truncate(stderr.trim())}`);
      throw typed('command_failed', 'Docker did not answer inside WSL.');
    }
    return parseInspectOutput(stdout);
  }

  async function readHost(config: LocalServerConfig, guarded = false): Promise<{ memTotalMb: number; memAvailableMb: number; cpuCores: number }> {
    const [meminfo, nproc] = await Promise.all([
      mustSucceed(inDistro(config, ['cat', '/proc/meminfo'], { timeoutMs: HOST_TIMEOUT_MS }, guarded), 'Reading memory'),
      mustSucceed(inDistro(config, ['nproc'], { timeoutMs: HOST_TIMEOUT_MS }, guarded), 'Reading CPU count'),
    ]);
    return { ...parseMeminfo(meminfo), cpuCores: parseCoreCount(nproc) };
  }

  function downContainers(config: LocalServerConfig): ContainerStatus[] {
    return containerNames(config).map((name) => ({ name, running: false, health: 'unknown', memUsageMb: null, memLimitMb: null, cpus: null }));
  }

  /** What is known without running anything in the distro: only whether it is up. */
  async function idleStatus(config: LocalServerConfig): Promise<LocalServerStatus> {
    return { configured: true, wslRunning: await isRunning(config), containers: downContainers(config), host: null, limits: null };
  }

  async function readStatus(config: LocalServerConfig, guarded = false): Promise<LocalServerStatus> {
    const names = containerNames(config);
    if (!(await isRunning(config))) {
      return { configured: true, wslRunning: false, containers: downContainers(config), host: null, limits: null };
    }

    const inspected = await inspect(config, guarded);
    const runningNames = names.filter((name) => inspected.get(name)?.running === true);
    const [host, usage] = await Promise.all([
      readHost(config, guarded),
      runningNames.length === 0
        ? Promise.resolve(new Map<string, ContainerUsage>())
        : inDistro(config, ['docker', 'stats', '--no-stream', '--format', '{{json .}}', ...runningNames], { timeoutMs: STATS_TIMEOUT_MS }, guarded)
            .then((result) => {
              if (result.code !== 0) {
                log(`docker stats exited with ${result.code}: ${truncate(result.stderr.trim())}`);
                throw typed('command_failed', 'Reading container usage failed.');
              }
              return parseStatsOutput(result.stdout);
            }),
    ]);

    const containers = names.map<ContainerStatus>((name) => {
      const found = inspected.get(name);
      if (found === undefined) {
        return { name, running: false, health: 'unknown', memUsageMb: null, memLimitMb: null, cpus: null };
      }
      const stats = usage.get(name);
      return {
        name,
        running: found.running,
        health: found.running ? found.health : 'none',
        memUsageMb: found.running ? (stats?.memUsageMb ?? null) : null,
        memLimitMb:
          found.memoryLimitBytes > 0
            ? Math.round(found.memoryLimitBytes / (1024 * 1024))
            : found.running ? (stats?.memLimitMb ?? null) : null,
        cpus: found.nanoCpus > 0 ? found.nanoCpus / 1e9 : null,
      };
    });

    const app = inspected.get(config.services.app);
    const limits = app === undefined
      ? null
      : {
          memoryGb: app.memoryLimitBytes > 0
            ? Math.round((app.memoryLimitBytes / BYTES_PER_GB) * 100) / 100
            : Math.floor(host.memTotalMb / MB_PER_GB),
          cpuCores: app.nanoCpus > 0 ? app.nanoCpus / 1e9 : host.cpuCores,
        };
    return { configured: true, wslRunning: true, containers, host, limits };
  }

  function emptyTelemetry(configured: boolean, wslRunning: boolean): LocalServerTelemetry {
    return { configured, wslRunning, containers: [], events: [], backup: null, history: history.snapshot() };
  }

  /** Runs an optional extra read inside the distro; a failure costs only that part of the telemetry. */
  async function optionalRead(config: LocalServerConfig, program: readonly string[], timeoutMs: number, what: string): Promise<string | null> {
    const result = await inDistro(config, program, { timeoutMs }, true);
    if (result.code !== 0) {
      log(`${what} exited with ${result.code}: ${truncate(result.stderr.trim())}`);
      return null;
    }
    return result.stdout;
  }

  async function readTelemetry(config: LocalServerConfig, startedEpoch: number): Promise<LocalServerTelemetry> {
    const names = containerNames(config);
    if (!(await isRunning(config))) return emptyTelemetry(true, false);

    const inspected = await inspect(config, true);
    const runningNames = names.filter((name) => inspected.get(name)?.running === true);
    const [statsOut, journalOut, backupOut] = await Promise.all([
      runningNames.length === 0
        ? Promise.resolve('')
        : inDistro(config, ['docker', 'stats', '--no-stream', '--format', '{{json .}}', ...runningNames], { timeoutMs: STATS_TIMEOUT_MS }, true)
            .then((result) => {
              if (result.code !== 0) {
                log(`docker stats exited with ${result.code}: ${truncate(result.stderr.trim())}`);
                throw typed('command_failed', 'Reading container usage failed.');
              }
              return result.stdout;
            }),
      config.watchdogUnit === undefined
        ? Promise.resolve(null)
        : optionalRead(
            config,
            ['journalctl', '-u', config.watchdogUnit, '-n', String(JOURNAL_LINES), '-o', 'short-iso', '--no-pager'],
            JOURNAL_TIMEOUT_MS,
            'Reading the watchdog journal',
          ),
      config.backupDir === undefined
        ? Promise.resolve(null)
        : optionalRead(
            config,
            ['find', config.backupDir, '-maxdepth', '1', '-name', '*.db', '-printf', '%T@\\n'],
            BACKUP_TIMEOUT_MS,
            'Listing the backups',
          ),
    ]);

    const usage = parseStatsOutput(statsOut);
    const cpu = parseCpuPercents(statsOut);
    const containers = names.map<ContainerTelemetry>((name) => {
      const found = inspected.get(name);
      if (found === undefined) {
        return { name, running: false, health: 'unknown', cpuPercent: null, memUsageMb: null, memLimitMb: null, restartCount: null, startedAt: null };
      }
      const stats = usage.get(name);
      return {
        name,
        running: found.running,
        health: found.running ? found.health : 'none',
        cpuPercent: found.running ? (cpu.get(name) ?? null) : null,
        memUsageMb: found.running ? (stats?.memUsageMb ?? null) : null,
        memLimitMb:
          found.memoryLimitBytes > 0
            ? Math.round(found.memoryLimitBytes / (1024 * 1024))
            : found.running ? (stats?.memLimitMb ?? null) : null,
        restartCount: found.restartCount,
        startedAt: found.running ? found.startedAt : null,
      };
    });

    const now = deps.now();
    const sampled = containers.flatMap((c) =>
      c.cpuPercent !== null && c.memUsageMb !== null ? [{ name: c.name, cpuPercent: c.cpuPercent, memUsageMb: c.memUsageMb }] : [],
    );
    // A start/stop that began meanwhile makes this reading stale; it is shown but not remembered.
    if (sampled.length > 0 && epoch === startedEpoch) history.push({ at: now, containers: sampled });

    return {
      configured: true,
      wslRunning: true,
      containers,
      events: journalOut === null ? [] : parseWatchdogJournal(journalOut),
      backup: config.backupDir === undefined ? null : parseBackupTimes(backupOut ?? '', now),
      history: history.snapshot(),
    };
  }

  async function run<T>(operation: () => Promise<T>): Promise<LocalServerResult<T>> {
    try {
      return { ok: true, value: await operation() };
    } catch (error) {
      if (error instanceof LocalServerError) return { ok: false, error: { code: error.code, message: error.message } };
      log(`unexpected error: ${error instanceof Error ? error.message : String(error)}`);
      return { ok: false, error: { code: 'command_failed', message: 'The operation failed.' } };
    }
  }

  /** Mutating operations do not overlap: two `up`/`stop` at once would fight over the same containers. */
  async function exclusive(operation: () => Promise<LocalServerStatus>): Promise<LocalServerResult<LocalServerStatus>> {
    if (busy) {
      return { ok: false, error: { code: 'command_failed', message: 'Another operation is still running.' } };
    }
    busy = true;
    epoch += 1;
    cache = null;
    try {
      return await run(operation);
    } finally {
      busy = false;
      epoch += 1;
      cache = null;
    }
  }

  /**
   * Waits for the app container to be healthy. The deadline counts from the
   * moment this is called (the end of `compose up`, which can take minutes on
   * its own), and a container that stays unhealthy fails early instead of
   * burning the whole wait.
   */
  async function waitForApp(config: LocalServerConfig): Promise<void> {
    const waitStartedAt = deps.now();
    let unhealthyPolls = 0;
    for (;;) {
      const app = (await inspect(config)).get(config.services.app);
      const health: ContainerHealth = app === undefined ? 'unknown' : app.running ? app.health : 'none';
      const elapsedMs = deps.now() - waitStartedAt;
      deps.onProgress?.({ phase: 'waiting-health', health, elapsedMs });
      if (app?.running === true && (app.health === 'healthy' || app.health === 'none')) return;
      unhealthyPolls = app?.running === true && app.health === 'unhealthy' ? unhealthyPolls + 1 : 0;
      if (unhealthyPolls >= UNHEALTHY_STRIKES) throw typed('command_failed', 'The server reports itself unhealthy.');
      if (elapsedMs >= HEALTH_WAIT_MS) throw typed('timeout', 'The server did not become healthy in time.');
      await deps.sleep(HEALTH_POLL_MS);
    }
  }

  return {
    trustedOrigins: async () => (await loadConfig())?.trustedOrigins ?? null,

    getStatus: async () => {
      const config = await loadConfig();
      if (config === null) {
        return { ok: true, value: { configured: false, wslRunning: false, containers: [], host: null, limits: null } };
      }
      // During a start or stop only ask whether the distro is up.
      if (busy) return run(() => idleStatus(config));
      if (cache !== null && deps.now() - cache.at < STATUS_CACHE_MS) return { ok: true, value: cache.value };
      if (inflight !== null) return inflight;

      const startedEpoch = epoch;
      const pending = run(async () => {
        try {
          const value = await readStatus(config, true);
          if (epoch === startedEpoch) cache = { at: deps.now(), value };
          return value;
        } catch (error) {
          if (error instanceof StatusInterrupted) return idleStatus(config);
          throw error;
        }
      }).finally(() => {
        inflight = null;
      });
      inflight = pending;
      return pending;
    },

    getTelemetry: async () => {
      const config = await loadConfig();
      if (config === null) return { ok: true, value: emptyTelemetry(false, false) };
      // During a start or stop run nothing in the distro: only the history is served.
      if (busy) return run(async () => emptyTelemetry(true, await isRunning(config)));
      if (inflightTelemetry !== null) return inflightTelemetry;

      const startedEpoch = epoch;
      const pending = run(async () => {
        try {
          return await readTelemetry(config, startedEpoch);
        } catch (error) {
          if (error instanceof StatusInterrupted) return emptyTelemetry(true, await isRunning(config));
          throw error;
        }
      }).finally(() => {
        inflightTelemetry = null;
      });
      inflightTelemetry = pending;
      return pending;
    },

    start: () =>
      exclusive(async () => {
        const config = await requireConfig();
        deps.onProgress?.({ phase: 'compose-up', health: 'unknown', elapsedMs: 0 });
        await mustSucceed(
          inDistro(config, ['docker', 'compose', '--project-directory', config.composeDir, 'up', '-d'], { timeoutMs: UP_TIMEOUT_MS }),
          'Starting the server',
        );
        await waitForApp(config);
        return readStatus(config);
      }),

    stop: (scope) =>
      exclusive(async () => {
        const config = await requireConfig();
        if (scope === 'wsl') {
          await mustSucceed(deps.exec(['--shutdown'], { timeoutMs: SHUTDOWN_TIMEOUT_MS }), 'Shutting down WSL');
        } else if (await isRunning(config)) {
          // Only the configured containers, not `compose stop`: the compose
          // project can hold other services (a tunnel, a proxy) that this
          // feature never lists and must not stop.
          const inspected = await inspect(config);
          const running = containerNames(config).filter((name) => inspected.get(name)?.running === true);
          if (running.length > 0) {
            await mustSucceed(
              inDistro(config, ['docker', 'stop', ...running], { timeoutMs: STOP_STACK_TIMEOUT_MS }),
              'Stopping the server',
            );
          }
        }
        return readStatus(config);
      }),

    setLimits: (input) =>
      exclusive(async () => {
        const config = await requireConfig();
        if (!(await isRunning(config))) {
          throw typed('wsl_unavailable', 'WSL is not running; start the server before changing its limits.');
        }
        const limits = validateLimits(input, await readHost(config));
        const memory = `${limits.memoryGb}g`;
        // Swap equals memory (no swap) and is set together with it so lowering
        // the limit cannot be refused for leaving swap below memory. The same
        // value is persisted as AXON_MEMSWAP so the next `up` matches.
        await mustSucceed(
          inDistro(
            config,
            ['docker', 'update', '--memory', memory, '--memory-swap', memory, '--cpus', String(limits.cpuCores), config.services.app],
            { timeoutMs: UPDATE_TIMEOUT_MS },
          ),
          'Applying the limits',
        );

        // One invocation reads, rewrites and swaps the file, so nothing can
        // change it between the read and the write.
        const write = await inDistro(
          config,
          ['sh', '-c', WRITE_ENV_SCRIPT, 'axon-write-env', `${config.composeDir}/.env`, memory, String(limits.cpuCores), memory],
          { timeoutMs: FILE_TIMEOUT_MS },
        );
        if (write.code !== 0) {
          log(`writing .env exited with ${write.code}: ${truncate(write.stderr.trim())}`);
          throw typed('command_failed', 'The limits were applied but could not be saved for the next start.');
        }
        return readStatus(config);
      }),
  };
}

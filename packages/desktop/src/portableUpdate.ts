import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { spawn as nodeSpawn } from 'child_process';
import type { SpawnOptions, ChildProcess } from 'child_process';

/**
 * In-place updates for the Windows portable build.
 *
 * Why this exists. electron-updater only knows how to update an installed app:
 * it downloads the NSIS installer and runs it. A portable build is not
 * installed. Its single .exe is a launcher (templates/nsis/portable.nsi in
 * app-builder-lib) that unpacks the app into %TEMP%, runs it with `ExecWait`,
 * and deletes the unpacked copy when the app exits. Running the NSIS installer
 * from there creates a second, installed copy of Axon and leaves the portable
 * file untouched, so the user keeps launching the old version. Before this
 * module the portable build therefore opened the download page and left the
 * swap to the user (updateCapability.ts used to answer `manual`).
 *
 * What this does instead, using the one thing electron-updater does well for
 * us, which is telling that a newer version exists:
 *
 *   1. Read `latest-portable.yml` from the same feed as `latest.yml`. It names
 *      the portable file and carries its sha512 and size. electron-builder
 *      writes no update info for the portable target, so scripts/portableFeed.js
 *      writes this file after the build, with the writer in this module.
 *   2. Download that file next to the running portable .exe (or into the
 *      Downloads folder when that folder cannot be written), checking the size
 *      and the sha512 before it is allowed to be launched.
 *   3. On "Restart", start a short PowerShell helper that waits for the
 *      launcher process to exit (the launcher holds the .exe open until the app
 *      is gone), swaps the verified file in over the running one and starts it.
 *      If the swap cannot be done the helper starts the verified copy where it
 *      is and leaves the old file alone.
 *
 * User data lives in %APPDATA%\Axon, not beside the .exe, so none of this
 * touches settings, sign-in or window state.
 *
 * The functions below are pure or take their dependencies as arguments, so the
 * whole path is testable without Electron.
 */

/** The portable file electron-builder writes: `portable.artifactName` in electron-builder.yml. */
const PORTABLE_FILE_RE = /^Axon-(\d+\.\d+\.\d+)-win-(x64|arm64)-portable\.exe$/;

/** Leftovers of an interrupted update, and only those. Nothing else in a user's folder is ever removed. */
const PORTABLE_LEFTOVER_RE = /^Axon-\d+\.\d+\.\d+-win-(?:x64|arm64)-portable\.exe\.(?:part|old)$/;

/** A sha512 as electron-builder writes it: base64 of 64 bytes. */
const SHA512_B64_RE = /^[A-Za-z0-9+/]{86}==$/;

/** The portable file is about 100 MB. Anything past this is a broken or hostile feed. */
const MAX_PORTABLE_BYTES = 1024 * 1024 * 1024;
/** `latest-portable.yml` is a few hundred bytes; refuse oversized manifest responses. */
export const MAX_MANIFEST_BYTES = 64 * 1024;
const MANIFEST_TIMEOUT_MS = 30_000;
const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_REDIRECTS = 5;

const ALLOWED_GITHUB_REDIRECT_HOSTS: ReadonlySet<string> = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '[::1]' || lower === '::1';
}

/**
 * Checks whether a portable-update request or redirect hop URL is allowed for
 * the configured `feedBase`:
 * - Rejects embedded credentials on all targets.
 * - For loopback test feeds (`http://127.0.0.1:...` / `localhost` / `[::1]`):
 *   allows same-origin only.
 * - For `https://github.com/<owner>/<repo>/releases/...` feeds: allows ONLY
 *   HTTPS default-port targets on `github.com` (under `/<owner>/<repo>/releases/`),
 *   `objects.githubusercontent.com`, or `release-assets.githubusercontent.com`
 *   (never wildcard `*.githubusercontent.com`).
 * - For other HTTPS feeds (self-hosted): allows same-origin HTTPS only.
 */
export function isAllowedPortableTargetUrl(targetUrl: string, feedBase: string): boolean {
  if (targetUrl.includes('\\')) return false;
  const rawBeforeQuery = targetUrl.split(/[?#]/, 1)[0] ?? '';
  if (/%(?:25)*(?:2e|2f|5c)/i.test(rawBeforeQuery)) return false;

  let target: URL;
  let base: URL;
  try {
    target = new URL(targetUrl);
    base = new URL(feedBase);
  } catch {
    return false;
  }

  if (/%(?:25)*(?:2e|2f|5c)/i.test(target.pathname)) return false;
  // Also reject literal `.` or `..` path segments before URL normalization.
  const schemeEnd = rawBeforeQuery.indexOf('://');
  const pathStart = schemeEnd >= 0 ? rawBeforeQuery.indexOf('/', schemeEnd + 3) : -1;
  if (pathStart >= 0) {
    const rawPath = rawBeforeQuery.slice(pathStart);
    if (/(?:^|\/)\.\.?(?:\/|$)/.test(rawPath)) return false;
  }

  if (target.username !== '' || target.password !== '') return false;
  if (base.username !== '' || base.password !== '') return false;

  if (base.protocol === 'http:') {
    return isLoopbackHost(base.hostname) && target.origin === base.origin;
  }

  if (base.protocol !== 'https:' || target.protocol !== 'https:') return false;

  const baseHost = base.hostname.toLowerCase();
  const targetHost = target.hostname.toLowerCase();

  if (baseHost === 'github.com') {
    if (target.port !== '' && target.port !== '443') return false;
    if (!ALLOWED_GITHUB_REDIRECT_HOSTS.has(targetHost)) return false;
    if (targetHost === 'github.com') {
      // Pin github.com redirects to the same owner/repo releases prefix.
      const baseSegments = base.pathname.split('/').filter(Boolean);
      if (baseSegments.length >= 3 && baseSegments[2]!.toLowerCase() === 'releases') {
        const expectedPrefix = `/${baseSegments[0]}/${baseSegments[1]}/releases/`.toLowerCase();
        if (!target.pathname.toLowerCase().startsWith(expectedPrefix)) return false;
      }
    }
    return true;
  }

  return target.origin === base.origin;
}

export type PortableArch = 'x64' | 'arm64';

export type PortableUpdateErrorCode =
  | 'feed-unavailable'
  | 'feed-invalid'
  | 'version-mismatch'
  | 'download-failed'
  | 'size-mismatch'
  | 'checksum-mismatch'
  | 'not-prepared'
  | 'spawn-failed';

export class PortableUpdateError extends Error {
  readonly code: PortableUpdateErrorCode;

  constructor(code: PortableUpdateErrorCode, message: string) {
    super(message);
    this.name = 'PortableUpdateError';
    this.code = code;
  }
}

export interface PortableFeedEntry {
  version: string;
  fileName: string;
  sha512: string;
  size: number;
}

/** The architecture of this process, narrowed to the two the portable build ships. */
export function portableArch(processArch: string): PortableArch | null {
  if (processArch === 'x64' || processArch === 'arm64') return processArch;
  return null;
}

/** `latest-portable.yml` for x64 (the build the web download page offers), `latest-portable-arm64.yml` beside it. */
export function portableFeedName(arch: PortableArch): string {
  return arch === 'x64' ? 'latest-portable.yml' : `latest-portable-${arch}.yml`;
}

/** The portable file for a version and architecture, exactly as electron-builder names it. */
export function portableFileName(version: string, arch: PortableArch): string {
  return `Axon-${version}-win-${arch}-portable.exe`;
}

function yamlScalar(yml: string, key: string): string | null {
  for (const raw of yml.split(/\r?\n/)) {
    const match = new RegExp(`^${key}:\\s*(.+?)\\s*$`).exec(raw);
    if (!match?.[1]) continue;
    return match[1].replace(/^['"]|['"]$/g, '');
  }
  return null;
}

/**
 * Serialises the feed entry for one portable file. The reader below is the
 * other half of the same format, and scripts/portableFeed.js calls this one, so
 * the writer and the reader cannot drift apart.
 */
export function buildPortableFeedYml(entry: PortableFeedEntry, releaseDate: string): string {
  return [
    `version: ${entry.version}`,
    'files:',
    `  - url: ${entry.fileName}`,
    `    sha512: ${entry.sha512}`,
    `    size: ${entry.size}`,
    `path: ${entry.fileName}`,
    `sha512: ${entry.sha512}`,
    `size: ${entry.size}`,
    `releaseDate: '${releaseDate}'`,
    '',
  ].join('\n');
}

/**
 * Reads the portable feed. Null for anything that is not a plain version, a
 * portable file name of that same version and architecture, a well-formed
 * sha512 and a believable size: a broken feed must never become a download.
 */
export function parsePortableFeed(yml: string, arch: PortableArch): PortableFeedEntry | null {
  const version = yamlScalar(yml, 'version');
  const fileName = yamlScalar(yml, 'path');
  const sha512 = yamlScalar(yml, 'sha512');
  const sizeText = yamlScalar(yml, 'size');
  if (!version || !fileName || !sha512 || !sizeText) return null;
  if (!/^\d+\.\d+\.\d+$/.test(version)) return null;
  const nameMatch = PORTABLE_FILE_RE.exec(fileName);
  if (!nameMatch || nameMatch[1] !== version || nameMatch[2] !== arch) return null;
  if (!SHA512_B64_RE.test(sha512)) return null;
  if (!/^\d+$/.test(sizeText)) return null;
  const size = Number(sizeText);
  if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_PORTABLE_BYTES) return null;
  return { version, fileName, sha512, size };
}

/**
 * The feed's base URL out of the `app-update.yml` electron-builder ships in the
 * packaged app (the `publish` url of electron-builder.yml). The portable feed
 * and the portable file live beside `latest.yml`, so they share it. https only,
 * except for a loopback host, so a tampered file cannot make the app download
 * over plain http.
 */
export function parseFeedBaseUrl(appUpdateYml: string): string | null {
  const provider = yamlScalar(appUpdateYml, 'provider');
  if (provider === 'github') {
    const owner = yamlScalar(appUpdateYml, 'owner');
    const repo = yamlScalar(appUpdateYml, 'repo');
    if (owner && repo && /^[A-Za-z0-9._-]+$/.test(owner) && /^[A-Za-z0-9._-]+$/.test(repo)) {
      return `https://github.com/${owner}/${repo}/releases/latest/download/`;
    }
    return null;
  }
  const raw = yamlScalar(appUpdateYml, 'url');
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) return null;
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  url.search = '';
  url.hash = '';
  return url.toString();
}

/** Compares two `x.y.z` versions. Null when either is not one. */
export function compareVersions(a: string, b: string): -1 | 0 | 1 | null {
  const parse = (v: string): number[] | null => {
    if (!/^\d+\.\d+\.\d+$/.test(v)) return null;
    return v.split('.').map(Number);
  };
  const left = parse(a);
  const right = parse(b);
  if (!left || !right) return null;
  for (let i = 0; i < 3; i++) {
    const l = left[i] ?? 0;
    const r = right[i] ?? 0;
    if (l < r) return -1;
    if (l > r) return 1;
  }
  return 0;
}

export type FetchLike = (
  input: string,
  init?: { signal?: AbortSignal; redirect?: 'manual' | 'follow' | 'error' },
) => Promise<{
  ok: boolean;
  status: number;
  url: string;
  headers?: { get(name: string): string | null };
  text(): Promise<string>;
  body: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }> } } | null;
}>;

/**
 * Fetches a manifest or binary URL with per-request timeout and manual
 * hop-by-hop redirect validation against `isAllowedPortableTargetUrl`.
 */
async function fetchPortableWithPolicy(
  initialUrl: string,
  feedBase: string,
  fetchImpl: FetchLike,
  opts: { timeoutMs: number; errorCode: 'feed-unavailable' | 'download-failed'; label: string },
): Promise<{ response: Awaited<ReturnType<FetchLike>>; cleanup: () => void }> {
  if (!isAllowedPortableTargetUrl(initialUrl, feedBase)) {
    throw new PortableUpdateError(opts.errorCode, `Refused disallowed update URL for ${opts.label}.`);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  const cleanup = () => clearTimeout(timer);

  try {
    let currentUrl = initialUrl;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const response = await fetchImpl(currentUrl, {
        signal: controller.signal,
        redirect: 'manual',
      });

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers?.get('location');
        if (!location) {
          throw new PortableUpdateError(opts.errorCode, `${opts.label} answered ${response.status} without a redirect target.`);
        }
        let nextUrl: string;
        try {
          nextUrl = new URL(location, currentUrl).toString();
        } catch {
          throw new PortableUpdateError(opts.errorCode, `${opts.label} redirected to an invalid URL.`);
        }
        if (!isAllowedPortableTargetUrl(nextUrl, feedBase)) {
          throw new PortableUpdateError(opts.errorCode, `${opts.label} redirected to a disallowed host.`);
        }
        currentUrl = nextUrl;
        continue;
      }

      // Defense in depth: if a custom fetch implementation followed a redirect
      // internally despite `redirect: 'manual'`, verify the final URL too.
      if (response.url && !isAllowedPortableTargetUrl(response.url, feedBase)) {
        throw new PortableUpdateError(opts.errorCode, 'The download was redirected away from the update feed.');
      }

      return { response, cleanup };
    }
    throw new PortableUpdateError(opts.errorCode, `${opts.label} exceeded the maximum number of redirects.`);
  } catch (err) {
    cleanup();
    if (err instanceof PortableUpdateError) throw err;
    throw new PortableUpdateError(opts.errorCode, `Could not read ${opts.label}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function readBoundedText(
  response: Awaited<ReturnType<FetchLike>>,
  maxBytes: number,
  label: string,
): Promise<string> {
  const clHeader = response.headers?.get('content-length');
  if (clHeader && /^\d+$/.test(clHeader) && Number(clHeader) > maxBytes) {
    throw new PortableUpdateError('feed-invalid', `${label} exceeds the ${maxBytes}-byte manifest limit.`);
  }
  if (response.body) {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      received += value.length;
      if (received > maxBytes) {
        throw new PortableUpdateError('feed-invalid', `${label} exceeds the ${maxBytes}-byte manifest limit.`);
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength))).toString('utf8');
  }
  const text = await response.text();
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new PortableUpdateError('feed-invalid', `${label} exceeds the ${maxBytes}-byte manifest limit.`);
  }
  return text;
}

/** Whether `dir` accepts a new file. Probed by writing one: Windows ACLs make `access()` unreliable. */
export function canWriteDir(dir: string): boolean {
  const probe = path.join(dir, `.axon-write-test-${process.pid}-${Date.now()}`);
  try {
    fs.writeFileSync(probe, '');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

/**
 * Where the update is staged. Beside the running .exe when that folder takes a
 * file, because only then can the helper replace the running file under its own
 * name (keeping the user's shortcuts and any rename they chose). Otherwise the
 * fallback folder, from which the verified copy is simply started.
 */
export function chooseStagingDir(
  currentExe: string,
  fallbackDir: string,
  writable: (dir: string) => boolean = canWriteDir,
): { dir: string; replacesCurrent: boolean } {
  const exeDir = path.dirname(currentExe);
  if (writable(exeDir)) return { dir: exeDir, replacesCurrent: true };
  return { dir: fallbackDir, replacesCurrent: false };
}

/** sha512 (base64) and size of a file, read in a stream so 100 MB never sits in memory. */
export async function hashFile(file: string): Promise<{ sha512: string; size: number }> {
  const hash = crypto.createHash('sha512');
  let size = 0;
  const stream = fs.createReadStream(file);
  for await (const chunk of stream) {
    const buf = chunk as Buffer;
    hash.update(buf);
    size += buf.length;
  }
  return { sha512: hash.digest('base64'), size };
}

async function fileMatches(file: string, entry: PortableFeedEntry): Promise<boolean> {
  try {
    const stat = await fs.promises.stat(file);
    if (!stat.isFile() || stat.size !== entry.size) return false;
    return (await hashFile(file)).sha512 === entry.sha512;
  } catch {
    return false;
  }
}

export interface DownloadOptions {
  feedBase: string;
  entry: PortableFeedEntry;
  destDir: string;
  fetchImpl: FetchLike;
  onProgress?: (percent: number, bytesPerSecond: number) => void;
  now?: () => number;
  timeoutMs?: number;
}

/**
 * Downloads the portable file into `destDir` and returns its path. The bytes
 * land in `<name>.part`, are checked against the feed's size and sha512, and
 * only then renamed to the final name, so a file with the final name has always
 * been verified. A copy already there that matches is reused (the user said
 * "later" last time).
 */
export async function downloadPortableUpdate(opts: DownloadOptions): Promise<string> {
  const { feedBase, entry, destDir, fetchImpl, onProgress } = opts;
  const now = opts.now ?? Date.now;
  const timeoutMs = opts.timeoutMs ?? DOWNLOAD_TIMEOUT_MS;
  const finalPath = path.join(destDir, entry.fileName);
  const partPath = `${finalPath}.part`;

  if (await fileMatches(finalPath, entry)) {
    onProgress?.(100, 0);
    return finalPath;
  }

  const url = new URL(entry.fileName, feedBase);
  const { response, cleanup } = await fetchPortableWithPolicy(url.toString(), feedBase, fetchImpl, {
    timeoutMs,
    errorCode: 'download-failed',
    label: entry.fileName,
  });

  if (!response.ok || !response.body) {
    cleanup();
    throw new PortableUpdateError('download-failed', `The feed answered ${response.status} for ${entry.fileName}.`);
  }

  const hash = crypto.createHash('sha512');
  const reader = response.body.getReader();
  // The fallback folder is the user's Downloads, which can be missing on a
  // profile that never used it.
  await fs.promises.mkdir(destDir, { recursive: true });
  const handle = await fs.promises.open(partPath, 'w');
  let received = 0;
  let lastPercent = -1;
  const startedAt = now();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      received += value.length;
      if (received > entry.size) {
        throw new PortableUpdateError('size-mismatch', `The download is larger than the ${entry.size} bytes the feed states.`);
      }
      hash.update(value);
      await handle.write(value);
      const percent = Math.min(99, Math.floor((received / entry.size) * 100));
      if (percent !== lastPercent) {
        lastPercent = percent;
        const seconds = Math.max(0.001, (now() - startedAt) / 1000);
        onProgress?.(percent, Math.round(received / seconds));
      }
    }
    await handle.close();
    if (received !== entry.size) {
      throw new PortableUpdateError('size-mismatch', `Received ${received} bytes, the feed states ${entry.size}.`);
    }
    if (hash.digest('base64') !== entry.sha512) {
      throw new PortableUpdateError('checksum-mismatch', 'The downloaded file does not match the feed checksum.');
    }
    await fs.promises.rename(partPath, finalPath);
  } catch (err) {
    await handle.close().catch(() => undefined);
    await fs.promises.rm(partPath, { force: true }).catch(() => undefined);
    if (err instanceof PortableUpdateError) throw err;
    throw new PortableUpdateError('download-failed', err instanceof Error ? err.message : String(err));
  } finally {
    cleanup();
  }
  onProgress?.(100, 0);
  return finalPath;
}

/**
 * Removes what an interrupted update leaves in `dir` (`.part` and `.old` files
 * of this app's own portable naming, plus `<currentExeName>.old`/`.part` when
 * `currentExe` resides in `dir` and was renamed by the user) and nothing else.
 * Rejects symlinks and non-regular files via `lstatSync`.
 */
export function removeLeftovers(dir: string, currentExe?: string): string[] {
  const removed: string[] = [];
  if (!dir) return removed;
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return removed;
  }

  const renamedLeftovers = new Set<string>();
  if (typeof currentExe === 'string' && currentExe.trim() !== '') {
    const exeDir = path.dirname(currentExe);
    const sameDir =
      process.platform === 'win32'
        ? path.win32.resolve(exeDir).toLowerCase() === path.win32.resolve(dir).toLowerCase()
        : path.resolve(exeDir) === path.resolve(dir);
    const exeBase = path.basename(currentExe);
    if (sameDir && /\.exe$/i.test(exeBase) && !exeBase.includes('/') && !exeBase.includes('\\')) {
      renamedLeftovers.add(`${exeBase}.old`.toLowerCase());
      renamedLeftovers.add(`${exeBase}.part`.toLowerCase());
    }
  }

  for (const name of names) {
    if (!PORTABLE_LEFTOVER_RE.test(name) && !renamedLeftovers.has(name.toLowerCase())) continue;
    const fullPath = path.join(dir, name);
    try {
      const stat = fs.lstatSync(fullPath);
      if (stat.isSymbolicLink() || !stat.isFile()) continue;
      fs.unlinkSync(fullPath);
      removed.push(name);
    } catch {
      // In use or protected: leave it, the next start tries again.
    }
  }
  return removed;
}

export interface SwapPlan {
  /** The file to put in place, verified when it was downloaded and verified again before use. */
  staged: string;
  /** The running portable .exe to replace, or null to just start `staged`. */
  target: string | null;
  /** The feed's sha512 (base64) of `staged`. The helper checks it again before it moves or starts anything. */
  sha512: string;
  /** The feed's size of `staged`, in bytes. */
  size: number;
}

/** sha512 (base64) and size of a file, read synchronously: for the one check made at the moment the user clicks Restart. */
export function hashFileSync(file: string): { sha512: string; size: number } {
  const hash = crypto.createHash('sha512');
  const fd = fs.openSync(file, 'r');
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let size = 0;
    for (;;) {
      const read = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (read === 0) break;
      hash.update(buffer.subarray(0, read));
      size += read;
    }
    return { sha512: hash.digest('base64'), size };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * The helper PowerShell runs after the app exits. Passed to `-EncodedCommand`,
 * which sidesteps every quoting and execution-policy problem a script file
 * would bring, and fed through environment variables so a path with spaces,
 * quotes or `$` is data and never code. A fixed string: nothing in it is
 * interpolated.
 *
 *   1. Wait for the launcher (the app's parent) to exit. It holds the .exe open
 *      until the app is gone, and removes its temp copy on the way out.
 *   2. Check the downloaded file against the feed's size and sha512 again. It
 *      may have sat for hours in a folder that other people or programs can
 *      write to (a shared folder, a USB stick), so the check made at download
 *      time is not enough. On a mismatch the file is deleted, nothing is
 *      replaced, and the old app is started.
 *   3. Replace: move the running file aside, move the verified one in, check it
 *      once more at its new place, delete the old one. A failed second move, or
 *      a file that no longer verifies, puts the old file back. The pair is
 *      retried for ~20 s because antivirus scans lock a fresh file briefly.
 *   4. Start whatever is now current. If the swap never worked, that is the
 *      verified copy at its own name (checked again), so the user still lands
 *      on the new version and the old file is left untouched.
 */
export const SWAP_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$waitPid = [int]$env:AXON_SWAP_PID
$staged = $env:AXON_SWAP_STAGED
$target = $env:AXON_SWAP_TARGET
$log = $env:AXON_SWAP_LOG
$wantSha = $env:AXON_SWAP_SHA512
$wantSize = [int64]$env:AXON_SWAP_SIZE
function Write-Log([string]$message) {
  try { Add-Content -LiteralPath $log -Value ('{0} {1}' -f (Get-Date -Format o), $message) } catch { }
}
# The file was checked when it was downloaded, but it may have sat in a folder
# other people or programs can write to for hours. Check it again right before
# it is moved and right before it is started. Opened with FileShare.Read so
# nothing can write to it while it is being hashed. Anything unexpected is
# "not verified".
function Test-Verified([string]$file) {
  try {
    if (-not $wantSha -or $wantSize -le 0) { return $false }
    if ((Get-Item -LiteralPath $file -ErrorAction Stop).Length -ne $wantSize) { return $false }
    $stream = [IO.File]::Open($file, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
    try {
      $hasher = [Security.Cryptography.SHA512]::Create()
      try { return ([Convert]::ToBase64String($hasher.ComputeHash($stream)) -ceq $wantSha) } finally { $hasher.Dispose() }
    } finally { $stream.Dispose() }
  } catch { return $false }
}
# What to start if the new file cannot be trusted: the app that was running.
$launch = $null
if ($target -and (Test-Path -LiteralPath $target)) { $launch = $target }
try {
  if ($waitPid -gt 0) {
    $launcher = Get-Process -Id $waitPid -ErrorAction SilentlyContinue
    if ($launcher) { [void]$launcher.WaitForExit(60000) }
  }
  if (-not (Test-Verified $staged)) {
    Write-Log 'the downloaded file no longer matches the feed checksum: discarded, nothing was replaced'
    Remove-Item -LiteralPath $staged -Force -ErrorAction SilentlyContinue
  } elseif (-not $target) {
    $launch = $staged
  } else {
    $backup = $target + '.old'
    $done = $false
    for ($i = 0; $i -lt 40 -and -not $done; $i++) {
      try {
        if (Test-Path -LiteralPath $backup) { Remove-Item -LiteralPath $backup -Force }
        $hadTarget = Test-Path -LiteralPath $target
        if ($hadTarget) { Move-Item -LiteralPath $target -Destination $backup -Force }
        try {
          Move-Item -LiteralPath $staged -Destination $target -Force
          $done = $true
        } catch {
          if ($hadTarget) { Move-Item -LiteralPath $backup -Destination $target -Force }
          throw
        }
      } catch {
        Write-Log ('swap attempt {0} failed: {1}' -f $i, $_.Exception.Message)
        Start-Sleep -Milliseconds 500
      }
    }
    if ($done) {
      if (Test-Verified $target) {
        Remove-Item -LiteralPath $backup -Force -ErrorAction SilentlyContinue
        $launch = $target
        Write-Log ('replaced ' + $target)
      } else {
        # Changed between the check and the move: put the old file back.
        Write-Log 'the new file changed while it was being put in place: rolled back'
        Remove-Item -LiteralPath $target -Force -ErrorAction SilentlyContinue
        if (Test-Path -LiteralPath $backup) { Move-Item -LiteralPath $backup -Destination $target -Force }
        if (Test-Path -LiteralPath $target) { $launch = $target }
      }
    } elseif (Test-Verified $staged) {
      Write-Log 'swap gave up, starting the verified copy in place'
      $launch = $staged
    } else {
      Write-Log 'swap gave up and the downloaded file no longer verifies: discarded'
      Remove-Item -LiteralPath $staged -Force -ErrorAction SilentlyContinue
    }
  }
} catch {
  Write-Log ('helper failed: ' + $_.Exception.Message)
}
if ($launch) {
  try {
    Start-Process -FilePath $launch -WorkingDirectory (Split-Path -Parent $launch)
    Write-Log ('started ' + $launch)
  } catch {
    Write-Log ('could not start ' + $launch + ': ' + $_.Exception.Message)
  }
}
`;

/** PowerShell's `-EncodedCommand` takes base64 of the UTF-16LE text. */
export function encodePowerShell(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}

export interface SwapCommand {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}

/**
 * The command that runs the helper. `waitPid` is the launcher's pid (the app's
 * parent); 0 skips the wait, which the retry loop then covers.
 *
 * PowerShell is started by absolute path under `%SystemRoot%`, never by name.
 * Looked up by name, Windows searches the current directory before PATH, which
 * for a portable app can be a folder the user keeps downloads in. When
 * `systemRoot` is missing or not an absolute path this throws instead of
 * falling back: failing to update is safe, running the wrong program is not.
 */
export function buildSwapCommand(
  plan: SwapPlan,
  context: { waitPid: number; logPath: string; env: NodeJS.ProcessEnv; systemRoot?: string },
): SwapCommand {
  const root = context.systemRoot;
  // A drive letter is required: "\Windows" counts as absolute for Node, but it
  // means "on whatever drive is current", which is not a path to trust.
  if (!root || !/^[A-Za-z]:[\\/]/.test(root)) {
    throw new PortableUpdateError('spawn-failed', 'Cannot locate Windows PowerShell: %SystemRoot% is not set to an absolute path.');
  }
  if (!SHA512_B64_RE.test(plan.sha512) || !Number.isSafeInteger(plan.size) || plan.size <= 0) {
    throw new PortableUpdateError('spawn-failed', 'The update has no checksum to verify before it is installed.');
  }
  const command = path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  // The new process must not inherit the launcher's markers, or it would be
  // taken for the old portable session. The stub of the next launch sets them again.
  const env: NodeJS.ProcessEnv = { ...context.env };
  delete env['PORTABLE_EXECUTABLE_FILE'];
  delete env['PORTABLE_EXECUTABLE_DIR'];
  delete env['PORTABLE_EXECUTABLE_APP_FILENAME'];
  env['AXON_SWAP_PID'] = String(Math.max(0, Math.trunc(context.waitPid)));
  env['AXON_SWAP_STAGED'] = plan.staged;
  env['AXON_SWAP_TARGET'] = plan.target ?? '';
  env['AXON_SWAP_LOG'] = context.logPath;
  env['AXON_SWAP_SHA512'] = plan.sha512;
  env['AXON_SWAP_SIZE'] = String(plan.size);
  return {
    command,
    args: [
      '-NoProfile',
      '-NonInteractive',
      '-WindowStyle',
      'Hidden',
      '-EncodedCommand',
      encodePowerShell(SWAP_SCRIPT),
    ],
    env,
  };
}

type SpawnLike = (command: string, args: string[], options: SpawnOptions) => Pick<ChildProcess, 'unref' | 'on'>;

export interface PortableUpdaterDeps {
  /** Base URL of the feed, with the trailing slash. */
  feedBase: string;
  arch: PortableArch;
  /** Currently running app version (`app.getVersion()`); updates must be strictly newer. */
  currentVersion: string;
  /** `PORTABLE_EXECUTABLE_FILE`: the .exe the user double-clicked. */
  currentExe: string;
  /** Used when the .exe's folder is read-only. */
  fallbackDir: string;
  fetchImpl: FetchLike;
  /** The launcher's pid, `process.ppid`. */
  launcherPid: number;
  logPath: string;
  env: NodeJS.ProcessEnv;
  systemRoot?: string;
  spawnImpl?: SpawnLike;
  writable?: (dir: string) => boolean;
  /** Whether a path exists. Replaced in tests; defaults to `fs.existsSync`. */
  exists?: (file: string) => boolean;
}

/**
 * The portable update flow, from "a newer version exists" to "swapped and
 * relaunched". Holds the one prepared download so Restart has something to apply.
 */
export class PortableUpdater {
  private prepared: { version: string; plan: SwapPlan } | null = null;
  private inflight: { version: string; promise: Promise<string> } | null = null;

  constructor(private readonly deps: PortableUpdaterDeps) {}

  /** The version waiting to be applied, or null. */
  preparedVersion(): string | null {
    return this.prepared?.version ?? null;
  }

  /**
   * Fetches the feed, checks it names `version` and is strictly newer than
   * `currentVersion`, downloads and verifies the file. Concurrent calls for one
   * version share the work, and a version that is already prepared returns at
   * once, because the periodic check fires again every four hours while the
   * user is still deciding.
   */
  prepare(version: string, onProgress?: (percent: number, bytesPerSecond: number) => void): Promise<string> {
    if (this.prepared?.version === version) return Promise.resolve(this.prepared.version);
    if (this.inflight?.version === version) return this.inflight.promise;
    const promise = this.run(version, onProgress).finally(() => {
      if (this.inflight?.promise === promise) this.inflight = null;
    });
    this.inflight = { version, promise };
    return promise;
  }

  private async run(
    version: string,
    onProgress?: (percent: number, bytesPerSecond: number) => void,
  ): Promise<string> {
    const { feedBase, arch, currentVersion, currentExe, fallbackDir, fetchImpl } = this.deps;
    const requestedCmp = compareVersions(version, currentVersion);
    if (requestedCmp === null || requestedCmp <= 0) {
      throw new PortableUpdateError(
        'version-mismatch',
        `Refused portable update to ${version}: not newer than running version ${currentVersion}.`,
      );
    }

    const feedName = portableFeedName(arch);
    const feedUrl = new URL(feedName, feedBase).toString();

    let text: string;
    const { response, cleanup } = await fetchPortableWithPolicy(feedUrl, feedBase, fetchImpl, {
      timeoutMs: MANIFEST_TIMEOUT_MS,
      errorCode: 'feed-unavailable',
      label: feedName,
    });
    try {
      if (!response.ok) {
        throw new PortableUpdateError('feed-unavailable', `${feedName} answered ${response.status}.`);
      }
      text = await readBoundedText(response, MAX_MANIFEST_BYTES, feedName);
    } catch (err) {
      if (err instanceof PortableUpdateError) throw err;
      throw new PortableUpdateError('feed-unavailable', `Could not read ${feedName}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      cleanup();
    }

    const entry = parsePortableFeed(text, arch);
    if (!entry) throw new PortableUpdateError('feed-invalid', `${portableFeedName(arch)} is not a valid portable feed.`);
    if (entry.version !== version) {
      throw new PortableUpdateError('version-mismatch', `The portable feed is at ${entry.version} while the installer feed is at ${version}.`);
    }
    const entryCmp = compareVersions(entry.version, currentVersion);
    if (entryCmp === null || entryCmp <= 0) {
      throw new PortableUpdateError(
        'version-mismatch',
        `Refused portable update to ${entry.version}: not newer than running version ${currentVersion}.`,
      );
    }

    const { dir, replacesCurrent } = chooseStagingDir(currentExe, fallbackDir, this.deps.writable);
    const staged = await downloadPortableUpdate({ feedBase, entry, destDir: dir, fetchImpl, onProgress });
    this.prepared = {
      version,
      plan: { staged, target: replacesCurrent ? currentExe : null, sha512: entry.sha512, size: entry.size },
    };
    return version;
  }

  /**
   * Starts the helper that swaps the file once this process is gone. The caller
   * quits the app right after. Throws when there is nothing prepared or the
   * helper cannot start, in which case nothing has changed on disk.
   */
  apply(): void {
    if (!this.prepared) throw new PortableUpdateError('not-prepared', 'No portable update has been downloaded.');
    const { plan } = this.prepared;

    // The file was verified when it was downloaded, possibly hours ago, in a
    // folder other people or programs may write to. Check it again now, so a
    // file that changed in the meantime is refused here, with the app still
    // open to say so, and not only later by the helper.
    let actual: { sha512: string; size: number } | null;
    try {
      actual = hashFileSync(plan.staged);
    } catch {
      actual = null;
    }
    if (!actual || actual.size !== plan.size || actual.sha512 !== plan.sha512) {
      this.prepared = null;
      try {
        fs.rmSync(plan.staged, { force: true });
      } catch {
        // The next start's cleanup or the next download replaces it.
      }
      throw new PortableUpdateError('checksum-mismatch', 'The downloaded update changed on disk after it was verified, so it was discarded.');
    }

    const swap = buildSwapCommand(plan, {
      waitPid: this.deps.launcherPid,
      logPath: this.deps.logPath,
      env: this.deps.env,
      systemRoot: this.deps.systemRoot,
    });
    const exists = this.deps.exists ?? fs.existsSync;
    if (!exists(swap.command)) {
      throw new PortableUpdateError('spawn-failed', `Windows PowerShell was not found at ${swap.command}.`);
    }
    const spawnImpl: SpawnLike = this.deps.spawnImpl ?? nodeSpawn;
    try {
      const child = spawnImpl(swap.command, swap.args, {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env: swap.env,
      });
      child.on('error', () => undefined);
      child.unref();
    } catch (err) {
      throw new PortableUpdateError('spawn-failed', err instanceof Error ? err.message : String(err));
    }
  }
}

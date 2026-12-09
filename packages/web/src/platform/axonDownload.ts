/**
 * The Axon desktop builds this instance serves itself. The server hands out
 * whatever sits in data/desktop/ at /desktop/ (packages/server/src/index.ts):
 * electron-updater's `latest.yml` beside the installer it names, plus an
 * optional portable build. Reading the feed instead of hardcoding a filename
 * means the web always offers exactly the build the installed apps update to.
 */

/** Where the instance serves its desktop builds. Same origin as the web client. */
export const DESKTOP_FEED = '/desktop/';

/** Public GitHub Releases base URL when this instance does not self-host installers in /desktop/. */
export const GITHUB_RELEASES_BASE_URL = 'https://github.com/skarL007/axon/releases';
export const GITHUB_RELEASES_LATEST_URL = `${GITHUB_RELEASES_BASE_URL}/latest`;

const SEMVER_VERSION_RE = /^\d+\.\d+\.\d+$/;

export interface GitHubReleaseFallback {
  windows: AxonRelease;
  server: AxonServerRelease;
  releasePageUrl: string;
}

/**
 * Direct GitHub Releases download links for a published three-part semver
 * version (e.g. `1.8.3`), used when the current instance does not self-host
 * installers under `/desktop/`. Returns null when `version` is absent or not
 * a plain semver tag.
 */
export function buildGitHubReleaseFallback(
  version: string | null | undefined,
): GitHubReleaseFallback | null {
  const trimmed = typeof version === 'string' ? version.trim() : '';
  if (!SEMVER_VERSION_RE.test(trimmed)) return null;
  const base = `${GITHUB_RELEASES_BASE_URL}/download/v${trimmed}`;
  const serverFilename = `Axon-Servidor-${trimmed}.zip`;
  return {
    windows: {
      version: trimmed,
      installerUrl: `${base}/Axon-${trimmed}-win-x64.exe`,
      installerSize: null,
      portableUrl: `${base}/${portableFileName(trimmed)}`,
      portableSize: null,
      portableUpdaterUrl: `${base}/${PORTABLE_UPDATER_FILE}`,
    },
    server: {
      version: trimmed,
      commit: null,
      releasedAt: null,
      filename: serverFilename,
      downloadUrl: `${base}/${serverFilename}`,
      size: null,
      sha256: null,
      changelog: [],
      migrationPackage: {
        filename: 'Migrar-Axon-Servidor.zip',
        downloadUrl: `${base}/Migrar-Axon-Servidor.zip`,
        size: null,
        sha256: null,
      },
    },
    releasePageUrl: `${GITHUB_RELEASES_BASE_URL}/tag/v${trimmed}`,
  };
}

export interface AxonRelease {
  version: string;
  installerUrl: string;
  /** Bytes, when the feed states it. */
  installerSize: number | null;
  /** The portable build of the same version, or null when the feed has none. */
  portableUrl: string | null;
  /** Bytes for the portable build, when `latest-portable.yml` states it. */
  portableSize: number | null;
  /**
   * The one-off updater for portable builds that cannot update themselves
   * (1.8.0 and earlier), or null until the owner publishes it. Only probed
   * when there is a portable build to talk about.
   */
  portableUpdaterUrl: string | null;
}

export interface AxonPortableFeed {
  version: string;
  portableUrl: string;
  portableSize: number | null;
}

/**
 * The portable build's file name for a version. electron-builder writes the
 * installer as `Axon-<version>-win-x64.exe` (artifactName in
 * packages/desktop/electron-builder.yml) and the portable target as this.
 */
export function portableFileName(version: string): string {
  return `Axon-${version}-win-x64-portable.exe`;
}

/**
 * The updater for old portable builds: a zip of packages/desktop/scripts/portable-migration
 * (the .cmd, the .ps1 and the instructions), which the owner copies beside the
 * installer. Nothing is linked to until the file is really served.
 */
export const PORTABLE_UPDATER_FILE = 'Atualizar-Axon-Portatil.zip';

function field(yml: string, name: string): string | null {
  const match = new RegExp(`^${name}:\\s*(.+?)\\s*$`, 'm').exec(yml);
  if (!match?.[1]) return null;
  return match[1].replace(/^['"]|['"]$/g, '');
}

/**
 * The version, installer and size out of electron-updater's latest.yml. Only
 * the top-level keys are read: `version`, `path`, and the first `size` (the
 * installer's, which the `files` list states first). Null when the feed does
 * not name a plain version and an .exe, so a broken feed never yields a link.
 */
export function parseLatestYml(yml: string): Omit<AxonRelease, 'portableUrl' | 'portableSize' | 'portableUpdaterUrl'> | null {
  const version = field(yml, 'version');
  const file = field(yml, 'path');
  if (!version || !/^\d+\.\d+\.\d+$/.test(version)) return null;
  if (!file || !/^[\w.-]+\.exe$/.test(file)) return null;
  const sizeMatch = /^\s*size:\s*(\d+)\s*$/m.exec(yml);
  const size = sizeMatch?.[1] ? Number(sizeMatch[1]) : null;
  return {
    version,
    installerUrl: `${DESKTOP_FEED}${encodeURIComponent(file)}`,
    installerSize: size !== null && Number.isFinite(size) && size > 0 ? size : null,
  };
}

/**
 * Reads the portable feed (`latest-portable.yml`) published beside the
 * installer so `/download` can display the portable build's byte size without
 * guessing.
 */
export function parseLatestPortableYml(yml: string): AxonPortableFeed | null {
  const parsed = parseLatestYml(yml);
  if (!parsed) return null;
  return {
    version: parsed.version,
    portableUrl: parsed.installerUrl,
    portableSize: parsed.installerSize,
  };
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Pick<Response, 'ok' | 'text'>>;

/**
 * Reads the feed and checks for the portable build. Resolves null when the
 * feed is missing or unreadable; never rejects.
 */
export async function fetchAxonRelease(fetchImpl: FetchLike = (input, init) => fetch(input, init)): Promise<AxonRelease | null> {
  try {
    const response = await fetchImpl(`${DESKTOP_FEED}latest.yml`, { cache: 'no-store' });
    if (!response.ok) return null;
    const release = parseLatestYml(await response.text());
    if (!release) return null;
    const portablePath = `${DESKTOP_FEED}${portableFileName(release.version)}`;
    const updaterPath = `${DESKTOP_FEED}${PORTABLE_UPDATER_FILE}`;
    const exists = async (path: string): Promise<boolean> => {
      try {
        return (await fetchImpl(path, { method: 'HEAD', cache: 'no-store' })).ok;
      } catch {
        // A file that cannot be probed is a file that is not offered.
        return false;
      }
    };
    const fetchPortableMeta = async (): Promise<AxonPortableFeed | null> => {
      try {
        const res = await fetchImpl(`${DESKTOP_FEED}latest-portable.yml`, { cache: 'no-store' });
        if (!res.ok) return null;
        return parseLatestPortableYml(await res.text());
      } catch {
        return null;
      }
    };
    const [portableMeta, hasDefaultPortable, hasUpdater] = await Promise.all([
      fetchPortableMeta(),
      exists(portablePath),
      exists(updaterPath),
    ]);
    const matchingMeta = portableMeta && portableMeta.version === release.version ? portableMeta : null;
    let portableUrl: string | null = null;
    if (matchingMeta) {
      const targetExists = matchingMeta.portableUrl === portablePath
        ? hasDefaultPortable
        : await exists(matchingMeta.portableUrl);
      if (targetExists) portableUrl = matchingMeta.portableUrl;
    } else if (hasDefaultPortable) {
      portableUrl = portablePath;
    }
    const portableSize = portableUrl && matchingMeta ? matchingMeta.portableSize : null;
    return {
      ...release,
      portableUrl,
      portableSize,
      // The updater is for people who already have a portable file, so it is
      // only worth offering next to the portable build.
      portableUpdaterUrl: portableUrl && hasUpdater ? updaterPath : null,
    };
  } catch {
    return null;
  }
}

/** The CPU a Mac build runs on, as electron-builder spells it in the file name. */
export type MacArch = 'arm64' | 'x64' | 'universal';

export interface AxonMacBuild {
  arch: MacArch;
  url: string;
  /** Bytes, when the feed states it. */
  size: number | null;
}

export interface AxonMacRelease {
  version: string;
  /** The builds of that version, one per CPU, Apple silicon first. Never empty. */
  builds: AxonMacBuild[];
}

const MAC_ARCH_ORDER: readonly MacArch[] = ['arm64', 'universal', 'x64'];

/**
 * The version and dmg builds out of the Mac feed, `latest-mac.yml`. Each entry
 * of its `files` list names one artifact (`Axon-<version>-mac-<arch>.dmg`,
 * artifactName in packages/desktop/electron-builder.yml, or a release .zip) and
 * its size. The first entry per
 * CPU wins; anything that is not a dmg or zip of that exact version is
 * skipped, so a hand-edited path never yields a link. Null when none is left.
 */
export function parseLatestMacYml(yml: string): AxonMacRelease | null {
  const version = field(yml, 'version');
  if (!version || !/^\d+\.\d+\.\d+$/.test(version)) return null;
  const builds: AxonMacBuild[] = [];
  for (const entry of yml.split(/^\s*-\s+url:/m).slice(1)) {
    const name = /^\s*['"]?([^\s'"]+)/.exec(entry)?.[1];
    const arch = name ? new RegExp(`^Axon-${version.replace(/\./g, '\\.')}-mac-(arm64|x64|universal)\\.(?:dmg|zip)$`).exec(name)?.[1] : undefined;
    if (!name || !arch || builds.some(build => build.arch === arch)) continue;
    const sizeMatch = /^\s*size:\s*(\d+)\s*$/m.exec(entry);
    const size = sizeMatch?.[1] ? Number(sizeMatch[1]) : null;
    builds.push({
      arch: arch as MacArch,
      url: `${DESKTOP_FEED}${encodeURIComponent(name)}`,
      size: size !== null && Number.isFinite(size) && size > 0 ? size : null,
    });
  }
  if (builds.length === 0) return null;
  builds.sort((a, b) => MAC_ARCH_ORDER.indexOf(a.arch) - MAC_ARCH_ORDER.indexOf(b.arch));
  return { version, builds };
}

/**
 * Reads the Mac feed. Resolves null while the instance serves no Mac build, or
 * when the feed is unreadable; never rejects.
 */
export async function fetchAxonMacRelease(fetchImpl: FetchLike = (input, init) => fetch(input, init)): Promise<AxonMacRelease | null> {
  try {
    const response = await fetchImpl(`${DESKTOP_FEED}latest-mac.yml`, { cache: 'no-store' });
    if (!response.ok) return null;
    return parseLatestMacYml(await response.text());
  } catch {
    return null;
  }
}

/**
 * The build to offer first on a Mac: the one for its CPU, else the universal
 * one, else whatever the feed has. Safari never reveals the CPU, so `arch` is
 * often the Apple silicon default; the other build stays one link away.
 */
export function primaryMacBuild(release: AxonMacRelease, arch: 'arm64' | 'x64' | null): AxonMacBuild {
  return release.builds.find(build => build.arch === arch)
    ?? release.builds.find(build => build.arch === 'universal')
    ?? release.builds[0]!;
}

export interface AxonServerMigration {
  filename: string;
  downloadUrl: string;
  size: number | null;
  sha256: string | null;
}

export interface AxonServerRelease {
  version: string;
  commit: string | null;
  releasedAt: string | null;
  downloadUrl: string;
  filename: string;
  size: number | null;
  sha256: string | null;
  changelog: string[];
  /** Lightweight migration updater zip for legacy portable installs, when published. */
  migrationPackage?: AxonServerMigration | null;
}

const SERVER_PACKAGE_FILE_RE = /^[\w.-]+\.(?:zip|tar\.gz)$/;
const SERVER_MIGRATION_FILE_RE = /^[\w.-]+\.zip$/;
const SHA256_RE = /^[a-f0-9]{64}$/i;
const COMMIT_RE = /^[a-f0-9]{6,40}$/i;

/**
 * Parses `latest-server.json` (schemaVersion 1) published by
 * `server-portable/gerar-feed-servidor.mjs`.
 *
 * The browser download link is always constructed from the validated basename
 * under `/desktop/` (same origin), never trusting an arbitrary URL field in
 * the JSON payload.
 */
export function parseLatestServerJson(raw: string): AxonServerRelease | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const obj = parsed as Record<string, unknown>;
  if (obj.schemaVersion !== 1) return null;

  const version = typeof obj.version === 'string' ? obj.version.trim() : '';
  if (!/^\d+\.\d+\.\d+$/.test(version)) return null;

  const pkg = obj.fullPackage;
  if (typeof pkg !== 'object' || pkg === null) return null;
  const pkgObj = pkg as Record<string, unknown>;
  const filename = typeof pkgObj.filename === 'string' ? pkgObj.filename.trim() : '';
  if (!filename || !SERVER_PACKAGE_FILE_RE.test(filename)) return null;

  const rawSize = pkgObj.size;
  const size = typeof rawSize === 'number' && Number.isFinite(rawSize) && rawSize > 0 ? rawSize : null;
  const rawSha = typeof pkgObj.sha256 === 'string' ? pkgObj.sha256.trim() : '';
  const sha256 = SHA256_RE.test(rawSha) ? rawSha.toLowerCase() : null;
  const rawCommit = typeof obj.commit === 'string' ? obj.commit.trim() : '';
  const commit = COMMIT_RE.test(rawCommit) ? rawCommit : null;
  const releasedAt = typeof obj.releasedAt === 'string' && obj.releasedAt.trim() !== '' ? obj.releasedAt.trim() : null;
  const changelog = Array.isArray(obj.changelog)
    ? obj.changelog
      .filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '')
      .map(entry => entry.trim())
      .slice(0, 5)
    : [];

  let migrationPackage: AxonServerMigration | null = null;
  if (typeof obj.migrationPackage === 'object' && obj.migrationPackage !== null) {
    const migObj = obj.migrationPackage as Record<string, unknown>;
    const migFile = typeof migObj.filename === 'string' ? migObj.filename.trim() : '';
    if (migFile && SERVER_MIGRATION_FILE_RE.test(migFile)) {
      const migRawSize = migObj.size;
      const migSize = typeof migRawSize === 'number' && Number.isFinite(migRawSize) && migRawSize > 0 ? migRawSize : null;
      const migRawSha = typeof migObj.sha256 === 'string' ? migObj.sha256.trim() : '';
      const migSha = SHA256_RE.test(migRawSha) ? migRawSha.toLowerCase() : null;
      migrationPackage = {
        filename: migFile,
        downloadUrl: `${DESKTOP_FEED}${encodeURIComponent(migFile)}`,
        size: migSize,
        sha256: migSha,
      };
    }
  }

  return {
    version,
    commit,
    releasedAt,
    downloadUrl: `${DESKTOP_FEED}${encodeURIComponent(filename)}`,
    filename,
    size,
    sha256,
    changelog,
    migrationPackage,
  };
}

/**
 * Reads `/desktop/latest-server.json`. Resolves null while no portable server
 * package is published or when the feed is unreadable; never rejects.
 */
export async function fetchAxonServerRelease(
  fetchImpl: FetchLike = (input, init) => fetch(input, init),
): Promise<AxonServerRelease | null> {
  try {
    const response = await fetchImpl(`${DESKTOP_FEED}latest-server.json`, { cache: 'no-store' });
    if (!response.ok) return null;
    return parseLatestServerJson(await response.text());
  } catch {
    return null;
  }
}

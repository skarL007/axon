import { describe, expect, it, vi } from 'vitest';
import {
  buildGitHubReleaseFallback,
  fetchAxonMacRelease,
  fetchAxonRelease,
  fetchAxonServerRelease,
  GITHUB_RELEASES_BASE_URL,
  GITHUB_RELEASES_LATEST_URL,
  parseLatestMacYml,
  parseLatestPortableYml,
  parseLatestServerJson,
  parseLatestYml,
  portableFileName,
  primaryMacBuild,
  PORTABLE_UPDATER_FILE,
} from './axonDownload';

const LATEST = `version: 1.7.2
files:
  - url: Axon-1.7.2-win-x64.exe
    sha512: B6NXBxvx==
    size: 105840064
path: Axon-1.7.2-win-x64.exe
sha512: B6NXBxvx==
releaseDate: '2026-10-25T11:48:16.639Z'
`;

function reply(ok: boolean, text = '') {
  return { ok, text: () => Promise.resolve(text) };
}

describe('the Axon desktop feed', () => {
  it('reads the version, the installer and its size from latest.yml', () => {
    expect(parseLatestYml(LATEST)).toEqual({
      version: '1.7.2',
      installerUrl: '/desktop/Axon-1.7.2-win-x64.exe',
      installerSize: 105840064,
    });
    expect(portableFileName('1.7.2')).toBe('Axon-1.7.2-win-x64-portable.exe');
  });

  it('refuses a feed that names no plain version or no installer', () => {
    expect(parseLatestYml('version: 1.7.2-beta\npath: Axon.exe\n')).toBeNull();
    expect(parseLatestYml('version: 1.7.2\npath: ../../etc/passwd\n')).toBeNull();
    expect(parseLatestYml('<!doctype html><html></html>')).toBeNull();
  });

  it('offers the portable build only when the feed serves it', async () => {
    const withPortable = vi.fn((url: string) => Promise.resolve(url.endsWith('latest.yml') ? reply(true, LATEST) : reply(true)));
    expect(await fetchAxonRelease(withPortable)).toMatchObject({
      version: '1.7.2',
      portableUrl: '/desktop/Axon-1.7.2-win-x64-portable.exe',
    });
    expect(withPortable).toHaveBeenCalledWith('/desktop/Axon-1.7.2-win-x64-portable.exe', { method: 'HEAD', cache: 'no-store' });

    const without = vi.fn((url: string) => Promise.resolve(url.endsWith('latest.yml') ? reply(true, LATEST) : reply(false)));
    expect(await fetchAxonRelease(without)).toMatchObject({ portableUrl: null, portableUpdaterUrl: null });
  });

  it('links the one-off updater for old portable builds only when it is really served, and only beside the portable build', async () => {
    const serves = (files: string[]) => vi.fn((url: string) =>
      Promise.resolve(url.endsWith('latest.yml') ? reply(true, LATEST) : reply(files.some(file => url.endsWith(file)))));

    expect(await fetchAxonRelease(serves([portableFileName('1.7.2'), PORTABLE_UPDATER_FILE]))).toMatchObject({
      portableUrl: '/desktop/Axon-1.7.2-win-x64-portable.exe',
      portableUpdaterUrl: `/desktop/${PORTABLE_UPDATER_FILE}`,
    });
    // Not published yet: no link to a file that is not there.
    expect(await fetchAxonRelease(serves([portableFileName('1.7.2')]))).toMatchObject({ portableUpdaterUrl: null });
    // No portable build in the feed: nobody to offer an updater to.
    expect(await fetchAxonRelease(serves([PORTABLE_UPDATER_FILE]))).toMatchObject({ portableUrl: null, portableUpdaterUrl: null });
  });

  it('keeps the installer offer when a probe throws', async () => {
    const flaky = vi.fn((url: string) => (url.endsWith('latest.yml') ? Promise.resolve(reply(true, LATEST)) : Promise.reject(new Error('offline'))));
    expect(await fetchAxonRelease(flaky)).toMatchObject({ version: '1.7.2', portableUrl: null, portableUpdaterUrl: null });
  });

  it('resolves null instead of rejecting when the feed is missing or offline', async () => {
    expect(await fetchAxonRelease(() => Promise.resolve(reply(false)))).toBeNull();
    expect(await fetchAxonRelease(() => Promise.reject(new Error('offline')))).toBeNull();
  });
});

const LATEST_MAC = `version: 1.8.0
files:
  - url: Axon-1.8.0-mac-x64.dmg
    sha512: Xx==
    size: 120000000
  - url: Axon-1.8.0-mac-arm64.dmg
    sha512: Yy==
    size: 115000000
  - url: Axon-1.8.0-mac-arm64.zip
    sha512: Zz==
    size: 1
path: Axon-1.8.0-mac-x64.dmg
sha512: Xx==
releaseDate: '2026-10-27T10:00:00.000Z'
`;

describe('the Axon Mac feed', () => {
  it('reads every dmg of the version, Apple silicon first, skipping anything else', () => {
    expect(parseLatestMacYml(LATEST_MAC)).toEqual({
      version: '1.8.0',
      builds: [
        { arch: 'arm64', url: '/desktop/Axon-1.8.0-mac-arm64.dmg', size: 115000000 },
        { arch: 'x64', url: '/desktop/Axon-1.8.0-mac-x64.dmg', size: 120000000 },
      ],
    });
  });

  it('refuses a feed with no dmg of its own version', () => {
    expect(parseLatestMacYml('version: 1.8.0\nfiles:\n  - url: Axon-1.7.0-mac-arm64.dmg\n')).toBeNull();
    expect(parseLatestMacYml('version: 1.8.0\nfiles:\n  - url: ../../etc/passwd\n')).toBeNull();
    expect(parseLatestMacYml('<!doctype html><html></html>')).toBeNull();
  });

  it('offers the build for the CPU first, then universal, then any', () => {
    const release = parseLatestMacYml(LATEST_MAC)!;
    expect(primaryMacBuild(release, 'x64').arch).toBe('x64');
    expect(primaryMacBuild(release, 'arm64').arch).toBe('arm64');
    const universal = { version: '1.8.0', builds: [{ arch: 'universal' as const, url: '/u', size: null }] };
    expect(primaryMacBuild(universal, 'x64').arch).toBe('universal');
  });

  it('resolves null while the instance serves no Mac build', async () => {
    expect(await fetchAxonMacRelease(() => Promise.resolve(reply(false)))).toBeNull();
    expect(await fetchAxonMacRelease(() => Promise.reject(new Error('offline')))).toBeNull();
    expect(await fetchAxonMacRelease(() => Promise.resolve(reply(true, LATEST_MAC)))).toMatchObject({ version: '1.8.0' });
  });
});

describe('the Mac feed built without a Mac', () => {
  it('offers the zips when there are no dmgs', () => {
    const yml = 'version: 1.8.0\nfiles:\n  - url: Axon-1.8.0-mac-arm64.zip\n    sha512: A==\n    size: 123026456\n  - url: Axon-1.8.0-mac-x64.zip\n    sha512: B==\n    size: 129097996\n';
    expect(parseLatestMacYml(yml)?.builds.map(build => build.url)).toEqual([
      '/desktop/Axon-1.8.0-mac-arm64.zip',
      '/desktop/Axon-1.8.0-mac-x64.zip',
    ]);
    expect(parseLatestMacYml('version: 1.8.0\nfiles:\n  - url: Axon-1x8x0-mac-arm64xzip\n')).toBeNull();
  });
});

const LATEST_PORTABLE = `version: 1.7.2
files:
  - url: Axon-1.7.2-win-x64-portable.exe
    sha512: P0rt==
    size: 98765432
path: Axon-1.7.2-win-x64-portable.exe
sha512: P0rt==
releaseDate: '2026-10-25T11:48:16.639Z'
`;

describe('the Axon portable feed', () => {
  it('reads portable size from latest-portable.yml when versions match and the binary exists', async () => {
    expect(parseLatestPortableYml(LATEST_PORTABLE)).toEqual({
      version: '1.7.2',
      portableUrl: '/desktop/Axon-1.7.2-win-x64-portable.exe',
      portableSize: 98765432,
    });

    const fetcher = vi.fn((url: string) => {
      if (url.endsWith('latest.yml')) return Promise.resolve(reply(true, LATEST));
      if (url.endsWith('latest-portable.yml')) return Promise.resolve(reply(true, LATEST_PORTABLE));
      if (url.endsWith('Axon-1.7.2-win-x64-portable.exe')) return Promise.resolve(reply(true));
      return Promise.resolve(reply(false));
    });

    expect(await fetchAxonRelease(fetcher)).toMatchObject({
      version: '1.7.2',
      portableUrl: '/desktop/Axon-1.7.2-win-x64-portable.exe',
      portableSize: 98765432,
    });
  });

  it('ignores latest-portable.yml when its version does not match latest.yml', async () => {
    const stalePortable = LATEST_PORTABLE.replace(/1\.7\.2/g, '1.7.1');
    const fetcher = vi.fn((url: string) => {
      if (url.endsWith('latest.yml')) return Promise.resolve(reply(true, LATEST));
      if (url.endsWith('latest-portable.yml')) return Promise.resolve(reply(true, stalePortable));
      return Promise.resolve(reply(false));
    });
    expect(await fetchAxonRelease(fetcher)).toMatchObject({
      version: '1.7.2',
      portableUrl: null,
      portableSize: null,
    });
  });
});

const LATEST_SERVER_JSON = JSON.stringify({
  schemaVersion: 1,
  version: '1.8.2',
  commit: 'a1b2c3d',
  releasedAt: '2026-12-08T12:00:00.000Z',
  changelog: ['Auto-update via Owner Panel', 'SQLite rollback'],
  downloadPageUrl: 'https://github.com/skarL007/axon/releases/latest',
  fullPackage: {
    filename: 'Axon-Servidor-1.8.2.zip',
    url: 'https://evil.example.com/ignored.zip',
    size: 512000000,
    sha256: 'a'.repeat(64),
  },
});

describe('the Axon portable server feed', () => {
  it('parses latest-server.json and builds a safe same-origin download URL', () => {
    expect(parseLatestServerJson(LATEST_SERVER_JSON)).toEqual({
      version: '1.8.2',
      commit: 'a1b2c3d',
      releasedAt: '2026-12-08T12:00:00.000Z',
      downloadUrl: '/desktop/Axon-Servidor-1.8.2.zip',
      filename: 'Axon-Servidor-1.8.2.zip',
      size: 512000000,
      sha256: 'a'.repeat(64),
      changelog: ['Auto-update via Owner Panel', 'SQLite rollback'],
      migrationPackage: null,
    });
  });

  it('parses optional migrationPackage safely and drops invalid or traversal filenames', () => {
    const withMig = JSON.parse(LATEST_SERVER_JSON) as Record<string, unknown>;
    withMig.migrationPackage = {
      filename: 'Migrar-Axon-Servidor.zip',
      url: 'https://evil.example.com/ignored.zip',
      size: 185000,
      sha256: 'b'.repeat(64),
    };
    expect(parseLatestServerJson(JSON.stringify(withMig))?.migrationPackage).toEqual({
      filename: 'Migrar-Axon-Servidor.zip',
      downloadUrl: '/desktop/Migrar-Axon-Servidor.zip',
      size: 185000,
      sha256: 'b'.repeat(64),
    });

    const badMig = JSON.parse(LATEST_SERVER_JSON) as Record<string, unknown>;
    badMig.migrationPackage = {
      filename: '../escape.zip',
      size: 123,
    };
    expect(parseLatestServerJson(JSON.stringify(badMig))?.migrationPackage).toBeNull();
  });

  it('rejects traversal filenames, wrong schemaVersion, or missing fullPackage', () => {
    expect(parseLatestServerJson(JSON.stringify({
      schemaVersion: 2,
      version: '1.8.2',
      fullPackage: { filename: 'Axon-Servidor-1.8.2.zip', size: 10 },
    }))).toBeNull();
    expect(parseLatestServerJson(JSON.stringify({
      schemaVersion: 1,
      version: '1.8.2',
      fullPackage: { filename: '../../etc/passwd.zip', size: 10 },
    }))).toBeNull();
    expect(parseLatestServerJson(JSON.stringify({
      schemaVersion: 1,
      version: '1.8.2',
    }))).toBeNull();
    expect(parseLatestServerJson('<!doctype html>')).toBeNull();
  });

  it('fetches latest-server.json and resolves null on error or 404', async () => {
    expect(await fetchAxonServerRelease(() => Promise.resolve(reply(false)))).toBeNull();
    expect(await fetchAxonServerRelease(() => Promise.reject(new Error('offline')))).toBeNull();
    expect(await fetchAxonServerRelease(() => Promise.resolve(reply(true, LATEST_SERVER_JSON))))
      .toMatchObject({
        version: '1.8.2',
        downloadUrl: '/desktop/Axon-Servidor-1.8.2.zip',
        size: 512000000,
      });
  });
});

describe('buildGitHubReleaseFallback', () => {
  it('builds direct GitHub Releases URLs for a valid three-part semver version', () => {
    const fallback = buildGitHubReleaseFallback('1.8.3');
    expect(GITHUB_RELEASES_LATEST_URL).toBe(`${GITHUB_RELEASES_BASE_URL}/latest`);
    expect(fallback).toEqual({
      windows: {
        version: '1.8.3',
        installerUrl: 'https://github.com/skarL007/axon/releases/download/v1.8.3/Axon-1.8.3-win-x64.exe',
        installerSize: null,
        portableUrl: 'https://github.com/skarL007/axon/releases/download/v1.8.3/Axon-1.8.3-win-x64-portable.exe',
        portableSize: null,
        portableUpdaterUrl: 'https://github.com/skarL007/axon/releases/download/v1.8.3/Atualizar-Axon-Portatil.zip',
      },
      server: {
        version: '1.8.3',
        commit: null,
        releasedAt: null,
        filename: 'Axon-Servidor-1.8.3.zip',
        downloadUrl: 'https://github.com/skarL007/axon/releases/download/v1.8.3/Axon-Servidor-1.8.3.zip',
        size: null,
        sha256: null,
        changelog: [],
        migrationPackage: {
          filename: 'Migrar-Axon-Servidor.zip',
          downloadUrl: 'https://github.com/skarL007/axon/releases/download/v1.8.3/Migrar-Axon-Servidor.zip',
          size: null,
          sha256: null,
        },
      },
      releasePageUrl: 'https://github.com/skarL007/axon/releases/tag/v1.8.3',
    });
  });

  it('returns null when version is missing or not a plain three-part semver', () => {
    expect(buildGitHubReleaseFallback(null)).toBeNull();
    expect(buildGitHubReleaseFallback(undefined)).toBeNull();
    expect(buildGitHubReleaseFallback('')).toBeNull();
    expect(buildGitHubReleaseFallback('v1.8.3')).toBeNull();
    expect(buildGitHubReleaseFallback('1.8.3-dev')).toBeNull();
    expect(buildGitHubReleaseFallback('../evil')).toBeNull();
  });
});

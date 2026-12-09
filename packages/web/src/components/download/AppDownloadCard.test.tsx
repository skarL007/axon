import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { DetectedPlatform } from '../../platform/desktopDownload';
import type { AxonMacRelease, AxonServerRelease } from '../../platform/axonDownload';

const feeds = vi.hoisted(() => ({
  platform: { os: 'windows', arch: 'x64', archGuessed: true } as DetectedPlatform,
  windows: true,
  mac: null as AxonMacRelease | null,
  server: null as AxonServerRelease | null,
  portable: false,
  portableSize: null as number | null,
  updater: false,
  instanceVersion: null as string | null,
}));

vi.mock('../../hooks/useHomeInstanceInfo', () => ({
  useHomeInstanceInfo: () => (feeds.instanceVersion ? { version: feeds.instanceVersion } : null),
}));

vi.mock('../../platform/desktopDownload', () => ({
  detectDesktopPlatform: () => Promise.resolve(feeds.platform),
}));
vi.mock('../../platform/axonDownload', async importOriginal => ({
  ...(await importOriginal<typeof import('../../platform/axonDownload')>()),
  fetchAxonRelease: () => Promise.resolve(feeds.windows ? {
    version: '1.8.0',
    installerUrl: '/desktop/Axon-1.8.0-win-x64.exe',
    installerSize: 100,
    portableUrl: feeds.portable ? '/desktop/Axon-1.8.0-win-x64-portable.exe' : null,
    portableSize: feeds.portable ? feeds.portableSize : null,
    portableUpdaterUrl: feeds.portable && feeds.updater ? '/desktop/Atualizar-Axon-Portatil.zip' : null,
  } : null),
  fetchAxonMacRelease: () => Promise.resolve(feeds.mac),
  fetchAxonServerRelease: () => Promise.resolve(feeds.server),
}));

import { AppDownloadCard } from './AppDownloadCard';

const MAC: AxonMacRelease = {
  version: '1.8.0',
  builds: [
    { arch: 'arm64', url: '/desktop/Axon-1.8.0-mac-arm64.dmg', size: 100 },
    { arch: 'x64', url: '/desktop/Axon-1.8.0-mac-x64.dmg', size: 100 },
  ],
};

function downloadLinks(): string[] {
  return screen.getAllByRole('link').map(link => link.getAttribute('href') ?? '');
}

afterEach(() => {
  cleanup();
  feeds.windows = true;
  feeds.mac = null;
  feeds.server = null;
  feeds.portable = false;
  feeds.portableSize = null;
  feeds.updater = false;
  feeds.instanceVersion = null;
});

describe('the download card', () => {
  it('leads with Windows on a PC and says the Mac app is coming while there is none', async () => {
    feeds.platform = { os: 'windows', arch: 'x64', archGuessed: true };
    render(<AppDownloadCard />);
    await screen.findByText('macOS');
    expect(downloadLinks()).toEqual(['/desktop/Axon-1.8.0-win-x64.exe']);
    expect(screen.getByText(/The Mac app is on its way/)).toBeTruthy();
  });

  it('leads with the dmg for the Mac CPU on a Mac, the other one a link away', async () => {
    feeds.platform = { os: 'mac', arch: 'x64', archGuessed: false };
    feeds.mac = MAC;
    render(<AppDownloadCard />);
    await screen.findByText('macOS');
    expect(downloadLinks()).toEqual([
      '/desktop/Axon-1.8.0-mac-x64.dmg',
      '/desktop/Axon-1.8.0-mac-arm64.dmg',
      '/desktop/Axon-1.8.0-win-x64.exe',
    ]);
  });
});

describe('the download card on a PC', () => {
  it('leads the Mac section with Apple silicon, whatever the PC runs', async () => {
    feeds.platform = { os: 'windows', arch: 'x64', archGuessed: true };
    feeds.mac = MAC;
    render(<AppDownloadCard />);
    await screen.findByText('macOS');
    expect(downloadLinks()).toEqual([
      '/desktop/Axon-1.8.0-win-x64.exe',
      '/desktop/Axon-1.8.0-mac-arm64.dmg',
      '/desktop/Axon-1.8.0-mac-x64.dmg',
    ]);
  });
});

describe('the portable build on the download card', () => {
  it('points people with an older portable file at the one-off updater, once it is published', async () => {
    feeds.platform = { os: 'windows', arch: 'x64', archGuessed: true };
    feeds.portable = true;
    feeds.updater = true;
    render(<AppDownloadCard />);
    await screen.findByText('macOS');
    expect(downloadLinks()).toEqual([
      '/desktop/Axon-1.8.0-win-x64.exe',
      '/desktop/Axon-1.8.0-win-x64-portable.exe',
      '/desktop/Atualizar-Axon-Portatil.zip',
    ]);
  });

  it('does not link to an updater that is not there', async () => {
    feeds.platform = { os: 'windows', arch: 'x64', archGuessed: true };
    feeds.portable = true;
    render(<AppDownloadCard />);
    await screen.findByText('macOS');
    expect(downloadLinks()).toEqual([
      '/desktop/Axon-1.8.0-win-x64.exe',
      '/desktop/Axon-1.8.0-win-x64-portable.exe',
    ]);
  });

  it('displays the portable build byte size when latest-portable.yml supplies it', async () => {
    feeds.platform = { os: 'windows', arch: 'x64', archGuessed: true };
    feeds.portable = true;
    feeds.portableSize = 104_857_600; // 100 MB
    render(<AppDownloadCard />);
    await screen.findByText('macOS');
    expect(screen.getByText(/100\s*MB/)).toBeTruthy();
  });
});

describe('the Axon Server section on the download card', () => {
  it('offers the self-hosted Axon Server bundle with version, size, and changelog when published', async () => {
    feeds.platform = { os: 'windows', arch: 'x64', archGuessed: true };
    feeds.server = {
      version: '1.8.2',
      commit: 'a1b2c3d',
      releasedAt: '2026-12-08T12:00:00.000Z',
      downloadUrl: '/desktop/Axon-Servidor-1.8.2.zip',
      filename: 'Axon-Servidor-1.8.2.zip',
      size: 524_288_000, // 500 MB
      sha256: 'a'.repeat(64),
      changelog: ['1-click Owner Panel updater'],
    };
    render(<AppDownloadCard />);
    await screen.findByText('Axon Server (Self-Host)');
    expect(downloadLinks()).toEqual([
      '/desktop/Axon-1.8.0-win-x64.exe',
      '/desktop/Axon-Servidor-1.8.2.zip',
    ]);
    expect(screen.getByText(/Version 1\.8\.2/)).toBeTruthy();
    expect(screen.getByText(/500\s*MB/)).toBeTruthy();
    expect(screen.getByText('1-click Owner Panel updater')).toBeTruthy();
  });

  it('offers the legacy migration updater link only when migrationPackage is published', async () => {
    feeds.platform = { os: 'windows', arch: 'x64', archGuessed: true };
    feeds.server = {
      version: '1.8.3',
      commit: 'b2c3d4e',
      releasedAt: '2026-12-08T12:00:00.000Z',
      downloadUrl: '/desktop/Axon-Servidor-1.8.3.zip',
      filename: 'Axon-Servidor-1.8.3.zip',
      size: 524_288_000,
      sha256: 'a'.repeat(64),
      changelog: [],
      migrationPackage: {
        filename: 'Migrar-Axon-Servidor.zip',
        downloadUrl: '/desktop/Migrar-Axon-Servidor.zip',
        size: 194_560, // 190 KB
        sha256: 'b'.repeat(64),
      },
    };
    render(<AppDownloadCard />);
    await screen.findByText('Axon Server (Self-Host)');
    expect(downloadLinks()).toEqual([
      '/desktop/Axon-1.8.0-win-x64.exe',
      '/desktop/Axon-Servidor-1.8.3.zip',
      '/desktop/Migrar-Axon-Servidor.zip',
    ]);
    expect(screen.getByText(/Download the migration updater/)).toBeTruthy();
  });

  it('renders direct 1-click GitHub Releases links when no local /desktop/ feeds exist and instance version is semver', async () => {
    feeds.platform = { os: 'windows', arch: 'x64', archGuessed: true };
    feeds.windows = false;
    feeds.mac = null;
    feeds.server = null;
    feeds.instanceVersion = '1.8.3';
    render(<AppDownloadCard />);
    await screen.findByText('Axon Server (Self-Host)');
    expect(downloadLinks()).toEqual([
      'https://github.com/skarL007/axon/releases/download/v1.8.3/Axon-1.8.3-win-x64.exe',
      'https://github.com/skarL007/axon/releases/download/v1.8.3/Axon-1.8.3-win-x64-portable.exe',
      'https://github.com/skarL007/axon/releases/download/v1.8.3/Atualizar-Axon-Portatil.zip',
      'https://github.com/skarL007/axon/releases/download/v1.8.3/Axon-Servidor-1.8.3.zip',
      'https://github.com/skarL007/axon/releases/download/v1.8.3/Migrar-Axon-Servidor.zip',
      'https://github.com/skarL007/axon/releases/tag/v1.8.3',
    ]);
    for (const link of screen.getAllByRole('link')) {
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    }
  });

  it('offers the generic GitHub Releases latest card when no local /desktop/ files exist and version is unavailable or non-semver', async () => {
    feeds.platform = { os: 'windows', arch: 'x64', archGuessed: true };
    feeds.windows = false;
    feeds.mac = null;
    feeds.server = null;
    feeds.instanceVersion = '1.8.3-dev';
    render(<AppDownloadCard />);
    const link = await screen.findByRole('link', { name: /Download on GitHub Releases/ });
    expect(link).toHaveAttribute('href', 'https://github.com/skarL007/axon/releases/latest');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.queryByText(/not available right now/i)).toBeNull();
  });
});

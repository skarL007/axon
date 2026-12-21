import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../audio/AudioManager', () => ({
  AudioManager: {
    getInstance: () => ({
      setOutputDevice: vi.fn(),
      setVolume: vi.fn(),
    }),
  },
}));

import { attUrlOf } from './chat/AttachmentRenderer';
import { resolveAssetUrl, normalizeUserAssets, normalizeMessageAssets } from '../utils/assetUrls';
import { HtmlVideoSurface } from './voice/cinema/WatchPartySurfaces';
import { DownloadPage } from './download/DownloadPage';
import { api, type BackspaceApiClient } from '../api/client';
import { setApiForOriginResolver } from '../utils/crossStoreResolvers';

vi.mock('../hooks/useHomeInstanceInfo', () => ({
  useHomeInstanceInfo: () => ({
    name: 'Axon',
    version: '1.8.14',
    commit: 'deadbeef',
    sourceCodeUrl: 'https://github.com/skarL007/axon',
    registrationOpen: true,
  }),
}));

vi.mock('../platform/desktopDownload', () => ({
  detectDesktopPlatform: () => Promise.resolve({ os: 'windows', arch: 'x64', archGuessed: true }),
}));

vi.mock('../platform/axonDownload', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../platform/axonDownload')>()),
  fetchAxonRelease: () => Promise.resolve(null),
  fetchAxonMacRelease: () => Promise.resolve(null),
  fetchAxonServerRelease: () => Promise.resolve(null),
}));

beforeEach(() => {
  setApiForOriginResolver((origin: string) => ({
    uploads: { url: (filename: string) => `${origin}/api/uploads/${filename}` },
  }) as unknown as BackspaceApiClient);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Attachment & asset URL hardening', () => {
  it('attUrlOf rejects protocol-relative and non-HTTP schemes while keeping valid uploads', () => {
    expect(attUrlOf('photo.png')).toBe('/api/uploads/photo.png');
    expect(attUrlOf('/api/uploads/photo.png')).toBe('/api/uploads/photo.png');
    expect(attUrlOf('https://remote.example/api/uploads/photo.png')).toBe(
      'https://remote.example/api/uploads/photo.png',
    );
    expect(attUrlOf('//evil.example/payload.png')).toBe('');
    expect(attUrlOf('/\\evil.example/payload.png')).toBe('');
    expect(attUrlOf('javascript:alert(1)')).toBe('');
    expect(attUrlOf('data:text/html,<script>alert(1)</script>')).toBe('');
  });

  it('resolveAssetUrl rejects protocol-relative and non-HTTP schemes on home and remote origins', () => {
    expect(resolveAssetUrl('avatar.png', '')).toBe('avatar.png');
    expect(resolveAssetUrl('avatar.png', 'https://remote.example')).toBe(
      'https://remote.example/api/uploads/avatar.png',
    );
    expect(resolveAssetUrl('https://cdn.example/a.png', 'https://remote.example')).toBe(
      'https://cdn.example/a.png',
    );
    expect(resolveAssetUrl('//evil.example/a.png', 'https://remote.example')).toBeNull();
    expect(resolveAssetUrl('//evil.example/a.png', '')).toBeNull();
    expect(resolveAssetUrl('javascript:alert(1)', 'https://remote.example')).toBeNull();
    expect(resolveAssetUrl('data:image/svg+xml,<svg/>', '')).toBeNull();

    const user = { id: 'u1', username: 'alice', avatar: 'javascript:alert(1)', banner: '//evil.example/b.png' };
    normalizeUserAssets(user, 'https://remote.example');
    expect(user.avatar).toBeNull();
    expect(user.banner).toBeNull();

    const msg = {
      user: { avatar: 'ok.png' as string | null },
      attachments: [{ filename: '//evil.example/x.png', thumbnailFilename: 'javascript:alert(1)' as string | null }],
    };
    normalizeMessageAssets(msg, 'https://remote.example');
    expect(msg.user.avatar).toBe('https://remote.example/api/uploads/ok.png');
    expect(msg.attachments[0]!.filename).toBe('');
    expect(msg.attachments[0]!.thumbnailFilename).toBeNull();
  });
});

describe('HtmlVideoSurface URL validation', () => {
  it('refuses javascript: and relative URLs without assigning video.src', () => {
    const onPlayer = vi.fn();
    const onFailure = vi.fn();
    const { container } = render(
      <HtmlVideoSurface
        trackKey="t1"
        url="javascript:alert(1)"
        onPlayer={onPlayer}
        onFailure={onFailure}
      />,
    );
    const video = container.querySelector('video')!;
    expect(video.getAttribute('src')).toBeNull();
    expect(onFailure).toHaveBeenCalledWith('t1', 'unsupported');
    expect(onPlayer).not.toHaveBeenCalled();

    cleanup();
    onFailure.mockClear();
    const { container: relContainer } = render(
      <HtmlVideoSurface
        trackKey="t2"
        url="/api/uploads/video.mp4"
        onPlayer={onPlayer}
        onFailure={onFailure}
      />,
    );
    expect(relContainer.querySelector('video')!.getAttribute('src')).toBeNull();
    expect(onFailure).toHaveBeenCalledWith('t2', 'unsupported');
  });
});

describe('DownloadPage AGPL § 13 source link', () => {
  it('renders SourceCodeLink visibly on /download', () => {
    render(
      <MemoryRouter initialEntries={['/download']}>
        <DownloadPage />
      </MemoryRouter>,
    );
    const link = screen.getByRole('link', { name: /Source code/i });
    expect(link).toHaveAttribute('href', 'https://github.com/skarL007/axon');
  });
});

describe('api client handleUnauthorized storage cleanup', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    localStorage.clear();
  });

  it('clears persisted drafts, pending messages, transfers, and true-home status keys on 401', async () => {
    localStorage.setItem('backspace_token', 'jwt-1');
    localStorage.setItem('backspace_instances', '{}');
    localStorage.setItem('backspace_instances_u1', '{}');
    localStorage.setItem('composerStore@v1', '{"draft":"secret"}');
    localStorage.setItem('pendingMessageStore@v1', '{"pending":[]}');
    localStorage.setItem('transferStore@v1', '{"transfers":[]}');
    localStorage.setItem('backspace_true_home_status:home.example:u1', 'dnd');

    // Navigate mock pathname to /login so handleUnauthorized skips window.location.href assignment in jsdom.
    window.history.pushState({}, '', '/login');

    (globalThis.fetch as unknown) = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      }),
    );

    await expect(api.users.me()).rejects.toThrow();

    expect(localStorage.getItem('backspace_token')).toBeNull();
    expect(localStorage.getItem('backspace_instances')).toBeNull();
    expect(localStorage.getItem('backspace_instances_u1')).toBeNull();
    expect(localStorage.getItem('composerStore@v1')).toBeNull();
    expect(localStorage.getItem('pendingMessageStore@v1')).toBeNull();
    expect(localStorage.getItem('transferStore@v1')).toBeNull();
    expect(localStorage.getItem('backspace_true_home_status:home.example:u1')).toBeNull();
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { openSafeExternalUrl, sanitizeEmbedIframeUrl, sanitizeHttpUrl } from './safeUrl';

describe('sanitizeHttpUrl', () => {
  it('allows valid https and http URLs', () => {
    expect(sanitizeHttpUrl('https://example.com/path?a=1#b')).toBe('https://example.com/path?a=1#b');
    expect(sanitizeHttpUrl('http://localhost:8090/test')).toBe('http://localhost:8090/test');
  });

  it('blocks dangerous schemes and control characters', () => {
    expect(sanitizeHttpUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeHttpUrl('  JaVaScRiPt:alert(1)')).toBeNull();
    expect(sanitizeHttpUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(sanitizeHttpUrl('vbscript:msgbox(1)')).toBeNull();
    expect(sanitizeHttpUrl('file:///etc/passwd')).toBeNull();
    expect(sanitizeHttpUrl('blob:https://example.com/123')).toBeNull();
    expect(sanitizeHttpUrl('https://example.com/\nfoo')).toBeNull();
    expect(sanitizeHttpUrl('')).toBeNull();
    expect(sanitizeHttpUrl(null)).toBeNull();
  });

  it('allows root-relative paths only when allowRelative is true and blocks protocol-relative URLs', () => {
    expect(sanitizeHttpUrl('/api/uploads/photo.png')).toBeNull();
    expect(sanitizeHttpUrl('/api/uploads/photo.png', { allowRelative: true })).toBe('/api/uploads/photo.png');
    expect(sanitizeHttpUrl('//evil.example/x.png', { allowRelative: true })).toBeNull();
    expect(sanitizeHttpUrl('/\\evil.example/x.png', { allowRelative: true })).toBeNull();
  });
});

describe('sanitizeEmbedIframeUrl', () => {
  it('allows exact https embed origins with expected path prefixes', () => {
    expect(sanitizeEmbedIframeUrl('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ')).toBe(
      'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
    );
    expect(sanitizeEmbedIframeUrl('https://player.vimeo.com/video/123456')).toBe(
      'https://player.vimeo.com/video/123456',
    );
    expect(sanitizeEmbedIframeUrl('https://open.spotify.com/embed/track/abc123')).toBe(
      'https://open.spotify.com/embed/track/abc123',
    );
  });

  it('blocks arbitrary origins, http, credentials, wrong paths, and dangerous schemes', () => {
    expect(sanitizeEmbedIframeUrl('https://evil.example/embed/1')).toBeNull();
    expect(sanitizeEmbedIframeUrl('http://www.youtube-nocookie.com/embed/abc')).toBeNull();
    expect(sanitizeEmbedIframeUrl('https://www.youtube-nocookie.com/watch?v=abc')).toBeNull();
    expect(sanitizeEmbedIframeUrl('https://user:pass@www.youtube-nocookie.com/embed/abc')).toBeNull();
    expect(sanitizeEmbedIframeUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeEmbedIframeUrl('data:text/html,<h1>x</h1>')).toBeNull();
    expect(sanitizeEmbedIframeUrl(`${window.location.origin}/api/health`)).toBeNull();
  });
});

describe('openSafeExternalUrl', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('opens valid URLs with noopener,noreferrer and refuses unsafe ones', () => {
    const spy = vi.spyOn(window, 'open').mockImplementation(() => null);

    expect(openSafeExternalUrl('https://example.com/a')).toBe(true);
    expect(spy).toHaveBeenCalledWith('https://example.com/a', '_blank', 'noopener,noreferrer');

    spy.mockClear();
    expect(openSafeExternalUrl('javascript:alert(1)')).toBe(false);
    expect(openSafeExternalUrl('data:text/html,hi')).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });
});

import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Embed } from '@backspace/shared';
import { VideoEmbed } from './VideoEmbed';
import { RichEmbed } from './RichEmbed';
import { GenericEmbed } from './GenericEmbed';
import { ImageEmbed } from './ImageEmbed';

function makeEmbed(overrides: Partial<Embed>): Embed {
  return {
    url: 'https://example.com/page',
    title: 'Sample',
    description: 'Description',
    image: null,
    embedType: 'generic',
    provider: null,
    embedUrl: null,
    width: null,
    height: null,
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
});

describe('Embed URL and iframe hardening', () => {
  it('blocks javascript: and data: links in GenericEmbed', () => {
    const { container: c1 } = render(<GenericEmbed embed={makeEmbed({ url: 'javascript:alert(1)' })} />);
    expect(c1.firstChild).toBeNull();

    const { container: c2 } = render(<GenericEmbed embed={makeEmbed({ url: 'data:text/html,<b>x</b>' })} />);
    expect(c2.firstChild).toBeNull();
  });

  it('blocks arbitrary or same-origin embedUrl in RichEmbed and allows Spotify https embed', () => {
    const { container: bad } = render(
      <RichEmbed embed={makeEmbed({ embedType: 'rich', provider: 'evil', embedUrl: 'https://evil.example/embed/1' })} />,
    );
    expect(bad.firstChild).toBeNull();

    const { container: sameOrigin } = render(
      <RichEmbed embed={makeEmbed({ embedType: 'rich', provider: 'self', embedUrl: `${window.location.origin}/channels/@me` })} />,
    );
    expect(sameOrigin.firstChild).toBeNull();

    render(
      <RichEmbed
        embed={makeEmbed({
          embedType: 'rich',
          provider: 'spotify',
          embedUrl: 'https://open.spotify.com/embed/track/123',
        })}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Load Spotify/i }));
    const iframe = screen.getByTitle('Sample');
    expect(iframe.tagName).toBe('IFRAME');
    expect(iframe).toHaveAttribute('src', 'https://open.spotify.com/embed/track/123');
    expect(iframe).toHaveAttribute('referrerpolicy', 'no-referrer');
    expect(iframe).toHaveAttribute('sandbox', 'allow-scripts allow-same-origin allow-popups');
  });

  it('blocks untrusted iframe embedUrl in VideoEmbed and sandboxes allowlisted YouTube iframes', () => {
    const { container: bad } = render(
      <VideoEmbed
        embed={makeEmbed({
          embedType: 'video',
          provider: 'youtube',
          embedUrl: 'javascript:alert(1)',
        })}
      />,
    );
    expect(bad.firstChild).toBeNull();

    render(
      <VideoEmbed
        embed={makeEmbed({
          embedType: 'video',
          provider: 'youtube',
          url: 'https://www.youtube.com/watch?v=abc123',
          embedUrl: 'https://www.youtube-nocookie.com/embed/abc123',
        })}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Play Sample/i }));
    const iframe = screen.getByTitle('Sample');
    expect(iframe.tagName).toBe('IFRAME');
    expect(iframe.getAttribute('src')).toMatch(/^https:\/\/www\.youtube-nocookie\.com\/embed\/abc123\?/);
    expect(iframe).toHaveAttribute('sandbox', 'allow-scripts allow-same-origin allow-presentation allow-popups');
    expect(iframe).toHaveAttribute('referrerpolicy', 'no-referrer');
  });

  it('blocks javascript: URLs in ImageEmbed and direct VideoEmbed', () => {
    const { container: imgBad } = render(
      <ImageEmbed embed={makeEmbed({ embedType: 'image', url: 'javascript:alert(1)' })} />,
    );
    expect(imgBad.firstChild).toBeNull();

    const { container: vidBad } = render(
      <VideoEmbed embed={makeEmbed({ embedType: 'video', url: 'javascript:alert(1)' })} />,
    );
    expect(vidBad.firstChild).toBeNull();
  });

  it('clamps RichEmbed iframeHeight to safe bounds [120, 800] and renders visible focus-visible styles', () => {
    render(
      <RichEmbed
        embed={makeEmbed({
          embedType: 'rich',
          provider: 'spotify',
          embedUrl: 'https://open.spotify.com/embed/track/low',
          height: 12,
        })}
      />,
    );
    const loadBtn = screen.getByRole('button', { name: /Load Spotify/i });
    expect(loadBtn.className).toContain('focus-visible:ring-2');
    fireEvent.click(loadBtn);
    expect(screen.getByTitle('Sample')).toHaveAttribute('height', '120');

    cleanup();
    render(
      <RichEmbed
        embed={makeEmbed({
          embedType: 'rich',
          provider: 'spotify',
          embedUrl: 'https://open.spotify.com/embed/track/high',
          height: 50000,
        })}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Load Spotify/i }));
    expect(screen.getByTitle('Sample')).toHaveAttribute('height', '800');
  });

  it('renders visible focus-visible ring on VideoEmbed play trigger button', () => {
    render(
      <VideoEmbed
        embed={makeEmbed({
          embedType: 'video',
          provider: 'youtube',
          url: 'https://www.youtube.com/watch?v=abc123',
          embedUrl: 'https://www.youtube-nocookie.com/embed/abc123',
        })}
      />,
    );
    const playBtn = screen.getByRole('button', { name: /Play Sample/i });
    expect(playBtn.className).toContain('focus-visible:ring-2');
  });
});

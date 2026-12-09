import { describe, expect, it } from 'vitest';
import {
  classifyWatchPartyInput,
  classifyWatchPartyUrl,
  isProtectedStreamingUrl,
  parseWatchPartyMultiLinks,
  WATCH_PARTY_MAX_BATCH_URLS,
  WATCH_PARTY_MAX_QUEUE_ITEMS,
  WATCH_PARTY_PROTECTED_DOMAINS,
} from './watchParty';

const refused = (url: string) => classifyWatchPartyUrl(url);

describe('protected streaming services', () => {
  it.each(WATCH_PARTY_PROTECTED_DOMAINS)('refuses %s and its subdomains', (domain) => {
    expect(refused(`https://${domain}/title/123`)).toEqual({ ok: false, reason: 'protected_service' });
    expect(refused(`https://www.${domain}/title/123`)).toEqual({ ok: false, reason: 'protected_service' });
    expect(refused(`https://app.${domain.toUpperCase()}/x`)).toEqual({ ok: false, reason: 'protected_service' });
  });

  it('names the services the product promises', () => {
    expect(refused('https://www.netflix.com/watch/80100172').ok).toBe(false);
    expect(refused('https://play.hbomax.com/video/watch/abc').ok).toBe(false);
    expect(refused('https://play.max.com/video/watch/abc').ok).toBe(false);
    expect(refused('https://www.disneyplus.com/video/abc').ok).toBe(false);
    expect(refused('https://www.primevideo.com/detail/abc').ok).toBe(false);
    expect(refused('https://globoplay.globo.com/v/123/').ok).toBe(false);
    expect(refused('https://tv.apple.com/br/movie/abc').ok).toBe(false);
    expect(refused('https://www.crunchyroll.com/watch/abc').ok).toBe(false);
    expect(refused('https://www.paramountplus.com/movies/abc').ok).toBe(false);
    expect(refused('https://www.hulu.com/watch/abc').ok).toBe(false);
  });

  it('refuses Amazon only under /gp/video, in any country domain', () => {
    expect(refused('https://www.amazon.com/gp/video/detail/B0ABC')).toEqual({ ok: false, reason: 'protected_service' });
    expect(refused('https://www.amazon.com.br/gp/video/detail/B0ABC')).toEqual({ ok: false, reason: 'protected_service' });
    expect(refused('https://www.amazon.co.uk/gp/video/storefront').ok).toBe(false);
    expect(refused('https://www.amazon.de/gp/product/B0ABC').ok).toBe(true);
    expect(refused('https://www.amazon.com/dp/B0ABC').ok).toBe(true);
  });

  it('does not match look-alike hosts, other Globo hosts, or the host in a path or query', () => {
    expect(refused('https://notnetflix.com/a.mp4').ok).toBe(true);
    expect(refused('https://netflix.com.example.org/a.mp4').ok).toBe(true);
    expect(refused('https://globo.com/noticias').ok).toBe(true);
    expect(refused('https://example.org/watch?u=netflix.com').ok).toBe(true);
    expect(refused('https://example.org/netflix.com/a.mp4').ok).toBe(true);
    expect(refused('https://mymax.com/a.mp4').ok).toBe(true);
  });

  it('does not match prefixed look-alikes, a bare apple.com, or a different TLD of a service', () => {
    expect(refused('https://evilnetflix.com/a.mp4').ok).toBe(true);
    expect(refused('https://netflix.com.evil.com/a.mp4').ok).toBe(true);
    expect(refused('https://notmax.com/a.mp4').ok).toBe(true);
    expect(refused('https://apple.com/br/').ok).toBe(true);
    expect(refused('https://www.apple.com/br/tv/').ok).toBe(true);
    expect(refused('https://hulu.com.br.example.org/a.mp4').ok).toBe(true);
  });

  it('a trailing dot on the host and an upper-case host still match', () => {
    expect(refused('https://netflix.com./title/1')).toEqual({ ok: false, reason: 'protected_service' });
    expect(refused('https://WWW.NETFLIX.COM/title/1')).toEqual({ ok: false, reason: 'protected_service' });
  });

  it('refuses the common Prime Video paths on Amazon, with or without a language prefix', () => {
    expect(refused('https://www.amazon.com/video/detail/B0ABC').ok).toBe(false);
    expect(refused('https://www.amazon.com/-/pt/gp/video/detail/B0ABC').ok).toBe(false);
    expect(refused('https://www.amazon.com/prime-video/').ok).toBe(false);
    expect(refused('https://www.amazon.com/videogames').ok).toBe(true);
  });

  it('leaves YouTube and direct media links alone', () => {
    expect(refused('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toMatchObject({ ok: true, value: { source: { kind: 'youtube' } } });
    expect(refused('https://youtu.be/dQw4w9WgXcQ')).toMatchObject({ ok: true });
    expect(refused('https://media.example.org/film.mp4')).toMatchObject({ ok: true, value: { source: { kind: 'url' } } });
    expect(refused('http://192.168.1.10:8096/Videos/1/stream.mp4')).toMatchObject({ ok: true });
  });

  it('answers on the URL directly too', () => {
    expect(isProtectedStreamingUrl(new URL('https://www.hulu.com/'))).toBe(true);
    expect(isProtectedStreamingUrl(new URL('https://www.youtube.com/'))).toBe(false);
  });
});

describe('YouTube normalization and playlist classification', () => {
  it('accepts scheme-less, mobile, trailing-slash and attribution YouTube video links', () => {
    for (const raw of [
      'youtu.be/dQw4w9WgXcQ?si=abc',
      'www.youtu.be/dQw4w9WgXcQ',
      'https://www.youtube.com/watch/?v=dQw4w9WgXcQ',
      'https://www.youtube.com./watch?v=dQw4w9WgXcQ',
      'https://www.youtube.com/attribution_link?u=%2Fwatch%3Fv%3DdQw4w9WgXcQ',
    ]) {
      expect(classifyWatchPartyUrl(raw)).toEqual({
        ok: true,
        value: { source: { kind: 'youtube', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }, startAtSec: 0 },
      });
    }
  });

  it('detects pure YouTube playlist links and video links with attached list ids', () => {
    expect(classifyWatchPartyInput('https://www.youtube.com/playlist?list=PL1234567890abcdef')).toEqual({
      ok: true,
      kind: 'youtube_playlist',
      value: {
        kind: 'youtube_playlist',
        playlistId: 'PL1234567890abcdef',
        url: 'https://www.youtube.com/playlist?list=PL1234567890abcdef',
      },
    });
    expect(classifyWatchPartyInput('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL1234567890abcdef&index=2')).toEqual({
      ok: true,
      kind: 'media',
      value: {
        source: { kind: 'youtube', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
        startAtSec: 0,
        youtubePlaylistId: 'PL1234567890abcdef',
        youtubePlaylistIndex: 2,
      },
    });
  });

  it('does not throw URIError on malformed percent-encoding in hash timestamps', () => {
    expect(classifyWatchPartyInput('https://youtu.be/dQw4w9WgXcQ#t=100%')).toEqual({
      ok: true,
      kind: 'media',
      value: {
        source: { kind: 'youtube', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
        startAtSec: 0,
      },
    });
  });
});

describe('parseWatchPartyMultiLinks', () => {
  it('exports WATCH_PARTY_MAX_BATCH_URLS aligned with queue limit', () => {
    expect(WATCH_PARTY_MAX_BATCH_URLS).toBe(WATCH_PARTY_MAX_QUEUE_ITEMS);
  });

  it('returns empty collections for blank input', () => {
    expect(parseWatchPartyMultiLinks('')).toEqual({ entries: [], valid: [], invalid: [] });
    expect(parseWatchPartyMultiLinks('   \n\t\n  ')).toEqual({ entries: [], valid: [], invalid: [] });
  });

  it('parses newline-, bullet-, number-, and space-separated links in order', () => {
    const parsed = parseWatchPartyMultiLinks([
      '1. https://youtu.be/dQw4w9WgXcQ?t=15',
      '- youtu.be/jNQXAC9IVRw',
      '• <https://www.youtube.com/shorts/aqz-KE-bpKQ>,',
      'https://www.youtube.com/playlist?list=PL1234567890abcdef https://media.example.org/movie.mp4',
    ].join('\n'));

    expect(parsed.invalid).toEqual([]);
    expect(parsed.valid).toHaveLength(5);
    expect(parsed.valid[0]).toMatchObject({
      kind: 'media',
      value: { source: { kind: 'youtube', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }, startAtSec: 15 },
    });
    expect(parsed.valid[1]).toMatchObject({
      kind: 'media',
      value: { source: { kind: 'youtube', url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw' }, startAtSec: 0 },
    });
    expect(parsed.valid[2]).toMatchObject({
      kind: 'media',
      value: { source: { kind: 'youtube', url: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ' }, startAtSec: 0 },
    });
    expect(parsed.valid[3]).toMatchObject({
      kind: 'youtube_playlist',
      value: { playlistId: 'PL1234567890abcdef' },
    });
    expect(parsed.valid[4]).toMatchObject({
      kind: 'media',
      value: { source: { kind: 'url', url: 'https://media.example.org/movie.mp4' } },
    });
  });

  it('splits concatenated https URLs while keeping query-param URLs intact', () => {
    const parsed = parseWatchPartyMultiLinks(
      'https://youtu.be/dQw4w9WgXcQhttps://youtu.be/jNQXAC9IVRw https://example.org/watch?u=https://other.example/a.mp4',
    );
    expect(parsed.invalid).toEqual([]);
    expect(parsed.valid).toHaveLength(3);
    expect(parsed.valid[0]).toMatchObject({ value: { source: { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' } } });
    expect(parsed.valid[1]).toMatchObject({ value: { source: { url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw' } } });
    expect(parsed.valid[2]).toMatchObject({ value: { source: { url: 'https://example.org/watch?u=https://other.example/a.mp4' } } });
  });

  it('separates invalid and protected links without dropping valid links', () => {
    const parsed = parseWatchPartyMultiLinks([
      'https://youtu.be/dQw4w9WgXcQ',
      'https://www.netflix.com/watch/80100172',
      'https://www.youtube.com/channel/UC12345',
      'not a valid link',
      'https://youtu.be/jNQXAC9IVRw',
    ].join('\n'));

    expect(parsed.valid.map((item) => item.kind === 'media' ? item.value.source.url : item.value.url)).toEqual([
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      'https://www.youtube.com/watch?v=jNQXAC9IVRw',
    ]);
    expect(parsed.invalid).toEqual([
      { ok: false, raw: 'https://www.netflix.com/watch/80100172', reason: 'protected_service' },
      { ok: false, raw: 'https://www.youtube.com/channel/UC12345', reason: 'unsupported_youtube_url' },
      { ok: false, raw: 'not a valid link', reason: 'invalid_url' },
    ]);
  });
});

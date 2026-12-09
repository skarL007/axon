import { describe, expect, it, vi } from 'vitest';
import {
  parseYouTubeFeedXml,
  parseYouTubePlaylistHtml,
  resolveYouTubePlaylist,
  resolveYouTubeVideoTitle,
  type FetchLike,
} from './youtubePlaylist.js';

function htmlWithInitialData(data: unknown): string {
  return `<!doctype html><html><body><script>var ytInitialData = ${JSON.stringify(data)};</script></body></html>`;
}

function fakeResponse(body: string, status = 200): Response {
  return new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}

describe('parseYouTubePlaylistHtml', () => {
  it('extracts playable playlistVideoRenderer entries in order, deduplicates, and handles braces in titles', () => {
    const html = htmlWithInitialData({
      contents: {
        twoColumnBrowseResultsRenderer: {
          tabs: [
            {
              playlistVideoListRenderer: {
                contents: [
                  {
                    playlistVideoRenderer: {
                      videoId: 'dQw4w9WgXcQ',
                      title: { runs: [{ text: 'Track {1} — Intro' }] },
                      isPlayable: true,
                    },
                  },
                  {
                    playlistVideoRenderer: {
                      videoId: 'private1234',
                      title: { simpleText: '[Private video]' },
                      isPlayable: false,
                    },
                  },
                  {
                    playlistVideoRenderer: {
                      videoId: 'M7lc1UVf-VE',
                      title: { simpleText: 'Track 2' },
                    },
                  },
                  {
                    playlistVideoRenderer: {
                      videoId: 'dQw4w9WgXcQ',
                      title: { simpleText: 'Duplicate of Track 1' },
                    },
                  },
                ],
              },
            },
          ],
        },
      },
    });

    expect(parseYouTubePlaylistHtml(html)).toEqual([
      { videoId: 'dQw4w9WgXcQ', title: 'Track {1} — Intro' },
      { videoId: 'M7lc1UVf-VE', title: 'Track 2' },
    ]);
  });

  it('extracts playlistPanelVideoRenderer entries from watch-with-list / Mix pages and skips unplayable items', () => {
    const html = htmlWithInitialData({
      contents: {
        twoColumnWatchNextResults: {
          playlist: {
            playlist: {
              contents: [
                {
                  playlistPanelVideoRenderer: {
                    videoId: 'aaaaaaaaaaa',
                    title: { simpleText: 'Mix Song 1' },
                  },
                },
                {
                  playlistPanelVideoRenderer: {
                    videoId: 'bbbbbbbbbbb',
                    title: { simpleText: 'Blocked Song' },
                    unplayableText: { simpleText: 'Unavailable' },
                  },
                },
                {
                  playlistPanelVideoRenderer: {
                    videoId: 'ccccccccccc',
                    title: { runs: [{ text: 'Mix ' }, { text: 'Song 3' }] },
                  },
                },
              ],
            },
          },
        },
      },
    });

    expect(parseYouTubePlaylistHtml(html, 2)).toEqual([
      { videoId: 'aaaaaaaaaaa', title: 'Mix Song 1' },
      { videoId: 'ccccccccccc', title: 'Mix Song 3' },
    ]);
  });
});

describe('parseYouTubeFeedXml', () => {
  it('parses Atom feed entries and decodes XML entities', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <feed xmlns:yt="http://www.youtube.com/xml/schemas/2015">
        <entry>
          <yt:videoId>dQw4w9WgXcQ</yt:videoId>
          <title>Tom &amp; Jerry &#39;Classic&#39; &quot;Ep 1&quot;</title>
        </entry>
        <entry>
          <yt:videoId>M7lc1UVf-VE</yt:videoId>
          <title>Second Video</title>
        </entry>
      </feed>`;

    expect(parseYouTubeFeedXml(xml)).toEqual([
      { videoId: 'dQw4w9WgXcQ', title: `Tom & Jerry 'Classic' "Ep 1"` },
      { videoId: 'M7lc1UVf-VE', title: 'Second Video' },
    ]);
  });
});

describe('resolveYouTubePlaylist and resolveYouTubeVideoTitle', () => {
  it('falls back to the Atom RSS feed when the playlist HTML page has no ytInitialData', async () => {
    const fetchImpl = vi.fn<FetchLike>(async (url) => {
      if (url.includes('/playlist?list=')) return fakeResponse('<html>consent wall</html>');
      if (url.includes('/feeds/videos.xml')) {
        return fakeResponse('<feed><entry><yt:videoId>M7lc1UVf-VE</yt:videoId><title>Fallback Track</title></entry></feed>');
      }
      return fakeResponse('', 404);
    });

    const tracks = await resolveYouTubePlaylist('PL1234567890abcdef', { fetchImpl });
    expect(tracks).toEqual([{ videoId: 'M7lc1UVf-VE', title: 'Fallback Track' }]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('uses the watch page when seedVideoId is given (supporting Mix RD playlists)', async () => {
    const fetchImpl = vi.fn<FetchLike>(async (url) => {
      if (url.includes('/watch?v=aaaaaaaaaaa&list=RDaaaaaaaaaaa')) {
        return fakeResponse(htmlWithInitialData({
          list: [
            { playlistPanelVideoRenderer: { videoId: 'aaaaaaaaaaa', title: { simpleText: 'Seed' } } },
            { playlistPanelVideoRenderer: { videoId: 'bbbbbbbbbbb', title: { simpleText: 'Next Mix' } } },
          ],
        }));
      }
      return fakeResponse('', 404);
    });

    const tracks = await resolveYouTubePlaylist('RDaaaaaaaaaaa', { seedVideoId: 'aaaaaaaaaaa', fetchImpl });
    expect(tracks).toEqual([
      { videoId: 'aaaaaaaaaaa', title: 'Seed' },
      { videoId: 'bbbbbbbbbbb', title: 'Next Mix' },
    ]);
  });

  it('resolves oEmbed title and returns null on network failures', async () => {
    const okFetch = vi.fn<FetchLike>(async () => fakeResponse(JSON.stringify({ title: '  Great Song  ' })));
    expect(await resolveYouTubeVideoTitle('dQw4w9WgXcQ', { fetchImpl: okFetch })).toBe('Great Song');

    const failFetch = vi.fn<FetchLike>(async () => { throw new Error('offline'); });
    expect(await resolveYouTubeVideoTitle('dQw4w9WgXcQ', { fetchImpl: failFetch })).toBeNull();
    expect(await resolveYouTubePlaylist('bad', { fetchImpl: failFetch })).toEqual([]);
  });
});

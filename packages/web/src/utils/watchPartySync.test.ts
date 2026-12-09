import { describe, it, expect } from 'vitest';
import {
  activeWatchPartyTrackKey,
  classifyWatchPartyInput,
  classifyWatchPartyUrl,
  getWatchPartyQueue,
  liveWatchPartyPosition,
  parseYouTubeStartTime,
  youtubeThumbnailUrl,
} from '@backspace/shared/src/watchParty';
import {
  ClockOffsetEstimator,
  isNoopCorrection,
  planPlaybackCorrection,
  watchPartyTarget,
} from './watchPartySync';

const base = { isPlaying: true, positionSec: 100, playbackRate: 1, updatedAt: 1_000_000 };

describe('liveWatchPartyPosition', () => {
  it('advances by elapsed time times rate while playing', () => {
    expect(liveWatchPartyPosition(base, 1_010_000)).toBeCloseTo(110, 6);
    expect(liveWatchPartyPosition({ ...base, playbackRate: 1.5 }, 1_010_000)).toBeCloseTo(115, 6);
    expect(liveWatchPartyPosition({ ...base, playbackRate: 0.5 }, 1_004_000)).toBeCloseTo(102, 6);
  });

  it('stays put while paused', () => {
    expect(liveWatchPartyPosition({ ...base, isPlaying: false }, 9_999_999)).toBe(100);
  });

  it('never runs backwards when the client clock reads before updatedAt', () => {
    expect(liveWatchPartyPosition(base, 999_000)).toBe(100);
  });
});

describe('ClockOffsetEstimator', () => {
  it('trusts the local clock before any sample', () => {
    const est = new ClockOffsetEstimator();
    expect(est.hasSamples).toBe(false);
    expect(est.offsetMs).toBe(0);
    expect(est.toServerTime(5_000)).toBe(5_000);
  });

  it('keeps the least-delayed sample: delay can only make a sample smaller', () => {
    const est = new ClockOffsetEstimator();
    // True offset +2000 ms; delays of 300, 40 and 120 ms.
    est.addSample(12_000, 10_300);
    est.addSample(22_000, 20_040);
    est.addSample(32_000, 30_120);
    expect(est.offsetMs).toBe(1_960);
    expect(est.toServerTime(40_000)).toBe(41_960);
  });

  it('forgets samples beyond its window so a clock adjustment ages out', () => {
    const est = new ClockOffsetEstimator(2);
    est.addSample(10_000, 5_000); // +5000, stale
    est.addSample(10_000, 9_900); // +100
    est.addSample(20_000, 19_950); // +50
    expect(est.offsetMs).toBe(100);
  });

  it('ignores non-finite samples', () => {
    const est = new ClockOffsetEstimator();
    est.addSample(Number.NaN, 1);
    expect(est.hasSamples).toBe(false);
  });
});

describe('watchPartyTarget', () => {
  it('follows the live position when the duration is unknown', () => {
    expect(watchPartyTarget(base, 1_002_000, null)).toEqual({ positionSec: 102, isPlaying: true, playbackRate: 1, ended: false });
  });

  it('holds at the end once the live position passes the duration', () => {
    expect(watchPartyTarget(base, 1_050_000, 120)).toEqual({ positionSec: 120, isPlaying: false, playbackRate: 1, ended: true });
  });
});

describe('planPlaybackCorrection', () => {
  const playing = { positionSec: 100, isPlaying: true, playbackRate: 1, ended: false };

  it('leaves small drift alone while playing', () => {
    const plan = planPlaybackCorrection(playing, { positionSec: 101.2, isPlaying: true, playbackRate: 1 });
    expect(isNoopCorrection(plan)).toBe(true);
  });

  it('seeks when drift passes ~1.5 s, in either direction', () => {
    expect(planPlaybackCorrection(playing, { positionSec: 101.6, isPlaying: true, playbackRate: 1 }).seekToSec).toBe(100);
    expect(planPlaybackCorrection(playing, { positionSec: 97, isPlaying: true, playbackRate: 1 }).seekToSec).toBe(100);
  });

  it('does not seek again during the cooldown after a seek', () => {
    const observed = { positionSec: 90, isPlaying: true, playbackRate: 1 };
    expect(planPlaybackCorrection(playing, observed, { msSinceLastSeek: 500 }).seekToSec).toBeNull();
    expect(planPlaybackCorrection(playing, observed, { msSinceLastSeek: 2_500 }).seekToSec).toBe(100);
  });

  it('puts a paused player on the paused frame within half a second', () => {
    const paused = { positionSec: 42, isPlaying: false, playbackRate: 1, ended: false };
    expect(planPlaybackCorrection(paused, { positionSec: 42.3, isPlaying: false, playbackRate: 1 }).seekToSec).toBeNull();
    expect(planPlaybackCorrection(paused, { positionSec: 43, isPlaying: false, playbackRate: 1 }).seekToSec).toBe(42);
  });

  it('follows play, pause and rate', () => {
    expect(planPlaybackCorrection(playing, { positionSec: 100, isPlaying: false, playbackRate: 1 })).toMatchObject({ play: true, pause: false });
    expect(planPlaybackCorrection({ ...playing, isPlaying: false }, { positionSec: 100, isPlaying: true, playbackRate: 1 })).toMatchObject({ play: false, pause: true });
    expect(planPlaybackCorrection({ ...playing, playbackRate: 1.25 }, { positionSec: 100, isPlaying: true, playbackRate: 1 }).setRate).toBe(1.25);
  });

  it('end to end: a client 2 s behind on its clock still lands within tolerance', () => {
    // Server clock = local + 2000 ms; the event arrived 80 ms after it was stamped.
    const est = new ClockOffsetEstimator();
    const session = { isPlaying: true, positionSec: 30, playbackRate: 1, updatedAt: 50_000 };
    est.addSample(50_000, 47_000 + 80);
    // 10 s later on the local clock.
    const target = watchPartyTarget(session, est.toServerTime(57_080), null);
    // True live position is 40 s; the estimate is off only by the 80 ms trip.
    expect(Math.abs(target.positionSec - 40)).toBeLessThan(0.1);
  });
});

describe('classifyWatchPartyUrl', () => {
  it('canonicalises every single-video YouTube form including share, mobile, trailing slash/dot, attribution and scheme-less links', () => {
    for (const raw of [
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      'https://youtube.com/watch?v=dQw4w9WgXcQ&list=PL1',
      'https://www.youtube.com/watch/?v=dQw4w9WgXcQ&si=abc123',
      'https://www.youtube.com./watch?v=dQw4w9WgXcQ',
      'https://m.youtube.com/watch?v=dQw4w9WgXcQ',
      'https://music.youtube.com/watch?v=dQw4w9WgXcQ',
      'https://youtu.be/dQw4w9WgXcQ',
      'https://youtu.be/dQw4w9WgXcQ?si=sharetoken',
      'https://www.youtu.be/dQw4w9WgXcQ',
      'https://m.youtu.be/dQw4w9WgXcQ/',
      'youtu.be/dQw4w9WgXcQ',
      'www.youtube.com/watch?v=dQw4w9WgXcQ',
      'https://www.youtube.com/shorts/dQw4w9WgXcQ',
      'https://www.youtube.com/embed/dQw4w9WgXcQ',
      'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
      'https://www.youtube.com/live/dQw4w9WgXcQ',
      'https://www.youtube.com/attribution_link?u=%2Fwatch%3Fv%3DdQw4w9WgXcQ',
    ]) {
      const result = classifyWatchPartyUrl(raw);
      expect(result).toEqual({ ok: true, value: { source: { kind: 'youtube', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }, startAtSec: 0 } });
    }
  });

  it('carries a shared timestamp from query or hash and extracts valid YouTube playlist ids', () => {
    const result = classifyWatchPartyUrl('https://youtu.be/dQw4w9WgXcQ?t=1h2m3s');
    expect(result.ok && result.value.startAtSec).toBe(3_723);
    const hashTs = classifyWatchPartyUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ#t=1m30');
    expect(hashTs.ok && hashTs.value.startAtSec).toBe(90);
    const badHashTs = classifyWatchPartyInput('https://youtu.be/dQw4w9WgXcQ#t=100%');
    expect(badHashTs).toEqual({
      ok: true,
      kind: 'media',
      value: { source: { kind: 'youtube', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }, startAtSec: 0 },
    });
    expect(parseYouTubeStartTime('90')).toBe(90);
    expect(parseYouTubeStartTime('90.7')).toBe(90);
    expect(parseYouTubeStartTime('2m')).toBe(120);
    expect(parseYouTubeStartTime('1m30')).toBe(90);
    expect(parseYouTubeStartTime('1H2M3S')).toBe(3_723);
    expect(parseYouTubeStartTime('abc')).toBeNull();

    const withList = classifyWatchPartyInput('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL1234567890abcdef&index=4');
    expect(withList).toEqual({
      ok: true,
      kind: 'media',
      value: {
        source: { kind: 'youtube', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
        startAtSec: 0,
        youtubePlaylistId: 'PL1234567890abcdef',
        youtubePlaylistIndex: 4,
      },
    });

    const purePlaylist = classifyWatchPartyInput('https://www.youtube.com/playlist?list=PL1234567890abcdef');
    expect(purePlaylist).toEqual({
      ok: true,
      kind: 'youtube_playlist',
      value: {
        kind: 'youtube_playlist',
        playlistId: 'PL1234567890abcdef',
        url: 'https://www.youtube.com/playlist?list=PL1234567890abcdef',
      },
    });
  });

  it('refuses YouTube links that are not a video or valid public playlist', () => {
    expect(classifyWatchPartyUrl('https://www.youtube.com/playlist?list=PL1')).toEqual({ ok: false, reason: 'unsupported_youtube_url' });
    expect(classifyWatchPartyInput('https://www.youtube.com/playlist?list=WL')).toEqual({ ok: false, reason: 'unsupported_youtube_url' });
    expect(classifyWatchPartyInput('https://www.youtube.com/@channel')).toEqual({ ok: false, reason: 'unsupported_youtube_url' });
  });

  it('normalizes legacy sessions without queue and computes track keys and YouTube thumbnails', () => {
    const legacy = {
      sessionId: 's-1',
      channelId: 'vc-1',
      source: { kind: 'youtube' as const, url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
      startedBy: 'u1',
      isPlaying: false,
      positionSec: 0,
      playbackRate: 1,
      updatedAt: 0,
    };
    expect(getWatchPartyQueue(legacy)).toEqual({
      items: [{ id: 's-1', source: legacy.source, addedBy: 'u1' }],
      currentIndex: 0,
    });
    expect(activeWatchPartyTrackKey(legacy)).toBe('s-1:https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    expect(youtubeThumbnailUrl(legacy.source)).toBe('https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg');
    expect(youtubeThumbnailUrl({ kind: 'url', url: 'https://media.example/film.mp4' })).toBeNull();
  });

  it('accepts direct media and Jellyfin stream urls as they are', () => {
    expect(classifyWatchPartyUrl(' https://media.example/film.mp4 ', ' Film ')).toEqual({
      ok: true, value: { source: { kind: 'url', url: 'https://media.example/film.mp4', title: 'Film' }, startAtSec: 0 },
    });
    const jellyfin = 'https://jf.example/Videos/abc/stream?static=true&api_key=k';
    expect(classifyWatchPartyUrl(jellyfin)).toMatchObject({ ok: true, value: { source: { kind: 'url', url: jellyfin } } });
  });

  it('refuses other schemes, credentials and junk', () => {
    for (const raw of ['javascript:alert(1)', 'file:///etc/passwd', 'ftp://x/y.mp4', 'https://user:pw@host/v.mp4', 'not a url', '', `https://x/${'a'.repeat(2_100)}`]) {
      expect(classifyWatchPartyUrl(raw)).toEqual({ ok: false, reason: 'invalid_url' });
    }
  });
});

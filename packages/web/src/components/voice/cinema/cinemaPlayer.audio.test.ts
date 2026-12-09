import { describe, expect, it, vi } from 'vitest';
import { htmlVideoCinemaPlayer, youtubeCinemaPlayer } from './cinemaPlayer';
import type { YouTubePlayer } from '../../../utils/youtubeIframeApi';

describe('htmlVideoCinemaPlayer audio state', () => {
  it('reads the real mute and volume of the element', () => {
    const video = document.createElement('video');
    const player = htmlVideoCinemaPlayer(video);
    video.muted = false;
    video.volume = 1;
    expect(player.isMuted()).toBe(false);
    video.muted = true;
    expect(player.isMuted()).toBe(true);
    video.muted = false;
    video.volume = 0;
    expect(player.isMuted()).toBe(true);
  });

  it('tells a listener when the browser changes the volume on its own, until unsubscribed', () => {
    const video = document.createElement('video');
    const player = htmlVideoCinemaPlayer(video);
    const listener = vi.fn();
    const unsubscribe = player.subscribeAudio(listener);
    video.dispatchEvent(new Event('volumechange'));
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    video.dispatchEvent(new Event('volumechange'));
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe('youtubeCinemaPlayer audio state', () => {
  it('reports the embed mute state and re-reads it on every player state change', () => {
    let muted = true;
    const embed = { isMuted: () => muted } as unknown as YouTubePlayer;
    const listeners = new Set<(state: number) => void>();
    const player = youtubeCinemaPlayer(embed, (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    });
    expect(player.isMuted()).toBe(true);
    const listener = vi.fn();
    const unsubscribe = player.subscribeAudio(listener);
    muted = false;
    for (const emit of listeners) emit(1);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(player.isMuted()).toBe(false);
    unsubscribe();
    expect(listeners.size).toBe(0);
  });

  it('never throws after dispose or when the destroyed YT.Player throws, and cancels in-flight play()', async () => {
    const brokenEmbed = {
      getCurrentTime: () => { throw new TypeError('destroyed'); },
      getDuration: () => { throw new TypeError('destroyed'); },
      getPlayerState: () => { throw new TypeError('destroyed'); },
      getPlaybackRate: () => { throw new TypeError('destroyed'); },
      playVideo: () => { throw new TypeError('destroyed'); },
      pauseVideo: () => { throw new TypeError('destroyed'); },
      seekTo: () => { throw new TypeError('destroyed'); },
      setPlaybackRate: () => { throw new TypeError('destroyed'); },
      setVolume: () => { throw new TypeError('destroyed'); },
      mute: () => { throw new TypeError('destroyed'); },
      unMute: () => { throw new TypeError('destroyed'); },
      isMuted: () => { throw new TypeError('destroyed'); },
      getVideoData: () => { throw new TypeError('destroyed'); },
    } as unknown as YouTubePlayer;

    const listeners = new Set<(state: number) => void>();
    const player = youtubeCinemaPlayer(brokenEmbed, (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    });

    expect(player.getCurrentTime()).toBe(0);
    expect(player.getDuration()).toBeNull();
    expect(player.isPlaying()).toBe(false);
    expect(player.getPlaybackRate()).toBe(1);
    expect(player.isMuted()).toBe(false);
    expect(player.getTitle()).toBeNull();
    expect(() => player.pause()).not.toThrow();
    expect(() => player.seek(10, true)).not.toThrow();
    expect(() => player.setPlaybackRate(1.5)).not.toThrow();
    expect(() => player.setVolume(50, false)).not.toThrow();

    const playPromise = player.play();
    player.dispose?.();
    await expect(playPromise).resolves.toBe(true);
    expect(listeners.size).toBe(0);
  });

  it('shields against stale metadata from the previous video while switching tracks on a reused iframe', () => {
    let loadedId = 'videoAAAAAA';
    let confirmed = false;
    const embed = {
      getCurrentTime: () => 240,
      getDuration: () => 240,
      getPlayerState: () => 0,
      getPlaybackRate: () => 1,
      isMuted: () => false,
      getVideoData: () => ({ video_id: loadedId, title: loadedId === 'videoAAAAAA' ? 'Old Video' : 'New Video' }),
    } as unknown as YouTubePlayer;

    const player = youtubeCinemaPlayer(embed, () => () => {}, {
      expectedVideoId: 'videoBBBBBB',
      isTrackConfirmed: () => confirmed,
      initialPositionSec: 12,
    });

    // Still showing videoAAAAAA metadata — never leak old duration/position/title.
    expect(player.getDuration()).toBeNull();
    expect(player.getCurrentTime()).toBe(12);
    expect(player.getTitle()).toBeNull();

    // Even if confirmed flips early, mismatched video_id still shields stale data.
    confirmed = true;
    expect(player.getDuration()).toBeNull();
    expect(player.getTitle()).toBeNull();

    // Once YouTube reports the new video_id, real metadata flows through.
    loadedId = 'videoBBBBBB';
    expect(player.getDuration()).toBe(240);
    expect(player.getTitle()).toBe('New Video');
  });
});

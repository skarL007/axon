import { perceptualPercentToLinear } from '../../../audio/streamDucking';
import { YouTubePlayerState, type YouTubePlayer } from '../../../utils/youtubeIframeApi';

/**
 * One interface over the two players a watch party can use, so the sync loop
 * (`useWatchPartyPlayback`) does not care which is mounted.
 */
export interface CinemaPlayer {
  getCurrentTime(): number;
  /** Seconds, or null while unknown (metadata not loaded, live stream). */
  getDuration(): number | null;
  /** Playing, or buffering on the way to playing. */
  isPlaying(): boolean;
  getPlaybackRate(): number;
  /** Resolves false when the browser refused to start playback without a user gesture. */
  play(): Promise<boolean>;
  pause(): void;
  /** `staysPaused`: the session is paused, so the seek must not start playback. */
  seek(positionSec: number, staysPaused: boolean): void;
  setPlaybackRate(rate: number): void;
  /** `volume` is 0–100. */
  setVolume(volume: number, muted: boolean): void;
  /**
   * The player's real mute state, which the browser or the embed may set on
   * its own (autoplay policy, the user's tab mute) apart from what the
   * watch party asked for.
   */
  isMuted(): boolean;
  /** Calls `listener` when the real mute or volume may have changed. */
  subscribeAudio(listener: () => void): () => void;
  /** The media's own title where the player knows one (YouTube). */
  getTitle(): string | null;
  /** Optional teardown hook invoked when the underlying player is destroyed or superseded. */
  dispose?(): void;
}

export interface YouTubeCinemaPlayerOptions {
  /** Returns false once the underlying YT.Player has been destroyed or switched to another track. */
  isAlive?: () => boolean;
  /** Expected video id for this track; shields against stale metadata right after loadVideoById/cueVideoById. */
  expectedVideoId?: string;
  /** Returns true once the player has switched over to the expected track. */
  isTrackConfirmed?: () => boolean;
  /** Position to report while the player is still swapping from the previous video's metadata. */
  initialPositionSec?: number;
}

function finiteDuration(value: number): number | null {
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** How long a YouTube play request may take to reach PLAYING before it counts as refused. */
const YOUTUBE_PLAY_CONFIRM_MS = 1_500;

/**
 * Wraps a ready YouTube player. `subscribeState` lets `play()` resolve as
 * soon as the player reports PLAYING or BUFFERING; the IFrame API has no
 * promise to await, and a refusal by the autoplay policy shows only as the
 * state not changing.
 *
 * Every method guards against a destroyed or superseded `YT.Player`: during a
 * video switch or unmount, parent effects can still touch a wrapper for one
 * commit before React re-renders with the replacement player, and YouTube's
 * `destroy()` tears down internal iframe handles so unguarded calls throw.
 */
export function youtubeCinemaPlayer(
  player: YouTubePlayer,
  subscribeState: (listener: (state: number) => void) => () => void,
  options: YouTubeCinemaPlayerOptions = {},
): CinemaPlayer {
  const playingStates: readonly number[] = [YouTubePlayerState.PLAYING, YouTubePlayerState.BUFFERING];
  let disposed = false;
  const pendingCancels = new Set<() => void>();

  const alive = (): boolean => !disposed && (options.isAlive ? options.isAlive() : true);

  const safe = <T,>(fn: () => T, fallback: T): T => {
    if (!alive()) return fallback;
    try {
      return fn();
    } catch {
      return fallback;
    }
  };

  /** True when the iframe is still reporting the previous video's metadata right after a switch. */
  const isStaleMetadata = (): boolean => {
    if (options.isTrackConfirmed && !options.isTrackConfirmed()) return true;
    if (!options.expectedVideoId) return false;
    const loadedId = safe(() => player.getVideoData?.()?.video_id, undefined);
    return typeof loadedId === 'string' && loadedId.length > 0 && loadedId !== options.expectedVideoId;
  };

  const fallbackPos = options.initialPositionSec ?? 0;

  return {
    getCurrentTime: () => {
      if (!alive()) return fallbackPos;
      if (isStaleMetadata()) return fallbackPos;
      const value = safe(() => player.getCurrentTime(), fallbackPos);
      return Number.isFinite(value) && value >= 0 ? value : fallbackPos;
    },
    getDuration: () => {
      if (!alive() || isStaleMetadata()) return null;
      return safe(() => finiteDuration(player.getDuration()), null);
    },
    isPlaying: () => {
      if (!alive() || isStaleMetadata()) return false;
      return safe(() => playingStates.includes(player.getPlayerState()), false);
    },
    getPlaybackRate: () => safe(() => {
      const rate = player.getPlaybackRate();
      return Number.isFinite(rate) && rate > 0 ? rate : 1;
    }, 1),
    play: () => new Promise<boolean>((resolve) => {
      if (!alive()) {
        resolve(true);
        return;
      }
      if (!isStaleMetadata() && safe(() => playingStates.includes(player.getPlayerState()), false)) {
        resolve(true);
        return;
      }
      let settled = false;
      const finish = (result: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        unsubscribe();
        pendingCancels.delete(cancel);
        resolve(result);
      };
      const cancel = () => finish(true);
      pendingCancels.add(cancel);
      const unsubscribe = subscribeState((state) => {
        if (!alive()) {
          finish(true);
          return;
        }
        if (playingStates.includes(state)) finish(true);
      });
      const timer = setTimeout(() => {
        if (!alive()) {
          finish(true);
          return;
        }
        finish(safe(() => playingStates.includes(player.getPlayerState()), false));
      }, YOUTUBE_PLAY_CONFIRM_MS);
      safe(() => {
        player.playVideo();
      }, undefined);
    }),
    pause: () => {
      safe(() => {
        player.pauseVideo();
      }, undefined);
    },
    seek: (positionSec, staysPaused) => {
      safe(() => {
        // From the cued or unstarted state, seekTo also starts playback, so a
        // paused session would briefly play (with sound) until the next tick.
        const startsPlayback = player.getPlayerState() !== YouTubePlayerState.PAUSED;
        player.seekTo(positionSec, true);
        if (staysPaused && startsPlayback) player.pauseVideo();
      }, undefined);
    },
    setPlaybackRate: (rate) => {
      safe(() => {
        player.setPlaybackRate(rate);
      }, undefined);
    },
    setVolume: (volume, muted) => {
      safe(() => {
        player.setVolume(volume);
        if (muted || volume === 0) player.mute();
        else player.unMute();
      }, undefined);
    },
    isMuted: () => safe(() => Boolean(player.isMuted()), false),
    // The IFrame API has no volume event; a state change is the cheap moment
    // to read the real mute again (autoplay policy acts when playback starts).
    subscribeAudio: (listener) => subscribeState(() => {
      if (alive()) listener();
    }),
    getTitle: () => {
      if (!alive() || isStaleMetadata()) return null;
      return safe(() => {
        const title = player.getVideoData?.()?.title;
        return title && title.trim().length > 0 ? title : null;
      }, null);
    },
    dispose: () => {
      disposed = true;
      for (const cancel of [...pendingCancels]) cancel();
      pendingCancels.clear();
    },
  };
}

/** Wraps a `<video>` element playing a direct media url. */
export function htmlVideoCinemaPlayer(video: HTMLVideoElement, isAlive?: () => boolean): CinemaPlayer {
  let disposed = false;
  const alive = (): boolean => !disposed && (isAlive ? isAlive() : true);
  return {
    getCurrentTime: () => (alive() && Number.isFinite(video.currentTime) ? video.currentTime : 0),
    getDuration: () => (alive() ? finiteDuration(video.duration) : null),
    // A video waiting for data while not paused is on its way to playing.
    isPlaying: () => alive() && !video.paused && !video.ended,
    getPlaybackRate: () => (alive() && Number.isFinite(video.playbackRate) && video.playbackRate > 0 ? video.playbackRate : 1),
    play: async () => {
      if (!alive()) return true;
      try {
        await video.play();
        return true;
      } catch (err) {
        if (!alive()) return true;
        // NotAllowedError is the autoplay policy; AbortError is a play()
        // interrupted by a pause or a source change, which the next sync tick
        // retries. Anything else surfaces through the element's error event.
        if (err instanceof DOMException && err.name === 'NotAllowedError') return false;
        return !video.paused;
      }
    },
    pause: () => {
      if (alive()) video.pause();
    },
    // Setting currentTime never starts playback, so `staysPaused` needs nothing here.
    seek: (positionSec) => {
      if (alive()) video.currentTime = positionSec;
    },
    setPlaybackRate: (rate) => {
      if (alive()) video.playbackRate = rate;
    },
    setVolume: (volume, muted) => {
      if (!alive()) return;
      video.volume = perceptualPercentToLinear(volume);
      video.muted = muted || volume === 0;
    },
    isMuted: () => alive() && (video.muted || video.volume === 0),
    subscribeAudio: (listener) => {
      const guarded = () => {
        if (alive()) listener();
      };
      video.addEventListener('volumechange', guarded);
      return () => video.removeEventListener('volumechange', guarded);
    },
    getTitle: () => null,
    dispose: () => {
      disposed = true;
    },
  };
}

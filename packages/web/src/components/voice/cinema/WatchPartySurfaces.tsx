import { useCallback, useEffect, useRef, useState } from 'react';
import {
  loadYouTubeIframeApi,
  YOUTUBE_PLAYER_HOST,
  YouTubePlayerState,
  type YouTubePlayer,
} from '../../../utils/youtubeIframeApi';
import { useVoiceStore } from '../../../stores/voiceStore';
import { sanitizeHttpUrl } from '../../../utils/safeUrl';
import { htmlVideoCinemaPlayer, youtubeCinemaPlayer, type CinemaPlayer } from './cinemaPlayer';

/** Why a player could not show the video; each maps to a `voice:cinema.player.*` message. */
export type CinemaPlayerFailure =
  | 'youtubeUnavailable'
  | 'youtubeNotFound'
  | 'youtubeEmbedBlocked'
  | 'unsupported'
  | 'loadFailed';

interface SurfaceProps {
  /** Stable id of the currently playing track (queue item id or session+url). */
  trackKey: string;
  onPlayer: (trackKey: string | null, player: CinemaPlayer | null) => void;
  onFailure: (trackKey: string, failure: CinemaPlayerFailure) => void;
  onEnded?: (trackKey: string) => void;
}

interface YouTubeSurfaceProps extends SurfaceProps {
  videoId: string;
  startAtSec: number;
  shouldPlay: boolean;
}

/** Fallback timeout in ms to mark a switched track confirmed if the embed omits video_id/state events. */
const YOUTUBE_SWITCH_CONFIRM_MS = 1_200;

/** YouTube IFrame API error codes: 100 not found or private; 101 and 150 embedding disabled by the owner. */
function youtubeFailure(code: number): CinemaPlayerFailure {
  if (code === 100) return 'youtubeNotFound';
  if (code === 101 || code === 150) return 'youtubeEmbedBlocked';
  return 'loadFailed';
}

function readLoadedVideoId(player: YouTubePlayer): string | null {
  try {
    const id = player.getVideoData?.()?.video_id;
    return typeof id === 'string' && id.length > 0 ? id : null;
  } catch {
    return null;
  }
}

interface ActiveTrackState {
  trackKey: string;
  videoId: string;
  startAtSec: number;
  shouldPlay: boolean;
  confirmed: boolean;
}

/**
 * The YouTube player. The IFrame API replaces the element it is given with
 * its iframe, so it is handed a child created here rather than a node React
 * owns, and `destroy()` removes it again on unmount.
 *
 * Switching from one YouTube video to another reuses the live `YT.Player`
 * via `loadVideoById` / `cueVideoById` instead of destroying and recreating the
 * iframe: this keeps browser autoplay activation intact across playlist
 * advances, avoids reloading the YouTube embed bundle, and eliminates the
 * destroyed-player race when replacing links.
 *
 * YouTube's own controls and keyboard handling are off (`controls: 0`,
 * `disablekb: 1`): the watch party's controls are the only way to steer it,
 * so a click inside the frame can never desynchronise one viewer.
 */
export function YouTubeSurface({
  trackKey,
  videoId,
  startAtSec,
  shouldPlay,
  onPlayer,
  onFailure,
  onEnded,
}: YouTubeSurfaceProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [remountNonce, setRemountNonce] = useState(0);
  const callbacks = useRef({ onPlayer, onFailure, onEnded });
  useEffect(() => {
    callbacks.current = { onPlayer, onFailure, onEnded };
  }, [onPlayer, onFailure, onEnded]);

  const ytPlayerRef = useRef<YouTubePlayer | null>(null);
  const wrapperRef = useRef<CinemaPlayer | null>(null);
  const stateListenersRef = useRef(new Set<(state: number) => void>());
  const disposedRef = useRef(false);
  const apiFailedRef = useRef(false);
  const confirmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedTrackKeyRef = useRef<string | null>(null);
  const activeTrackRef = useRef<ActiveTrackState>({
    trackKey,
    videoId,
    startAtSec,
    shouldPlay,
    confirmed: true,
  });

  const clearConfirmTimer = useCallback(() => {
    if (confirmTimerRef.current !== null) {
      clearTimeout(confirmTimerRef.current);
      confirmTimerRef.current = null;
    }
  }, []);

  const publishWrapper = useCallback((ytPlayer: YouTubePlayer, track: ActiveTrackState) => {
    wrapperRef.current?.dispose?.();
    const boundTrackKey = track.trackKey;
    const wrapper = youtubeCinemaPlayer(
      ytPlayer,
      (listener) => {
        stateListenersRef.current.add(listener);
        return () => { stateListenersRef.current.delete(listener); };
      },
      {
        isAlive: () => !disposedRef.current && activeTrackRef.current.trackKey === boundTrackKey,
        expectedVideoId: track.videoId,
        isTrackConfirmed: () => activeTrackRef.current.trackKey === boundTrackKey && activeTrackRef.current.confirmed,
        initialPositionSec: track.startAtSec,
      },
    );
    wrapperRef.current = wrapper;
    callbacks.current.onPlayer(boundTrackKey, wrapper);
  }, []);

  const loadTrackOnExistingPlayer = useCallback((ytPlayer: YouTubePlayer, track: ActiveTrackState): boolean => {
    clearConfirmTimer();
    const startSeconds = Math.max(0, Math.floor(track.startAtSec));
    try {
      if (track.shouldPlay && typeof ytPlayer.loadVideoById === 'function') {
        ytPlayer.loadVideoById({ videoId: track.videoId, startSeconds });
      } else if (!track.shouldPlay && typeof ytPlayer.cueVideoById === 'function') {
        ytPlayer.cueVideoById({ videoId: track.videoId, startSeconds });
      } else if (typeof ytPlayer.loadVideoById === 'function') {
        ytPlayer.loadVideoById({ videoId: track.videoId, startSeconds });
        if (!track.shouldPlay) ytPlayer.pauseVideo();
      } else {
        return false;
      }
    } catch {
      return false;
    }

    const expectedKey = track.trackKey;
    confirmTimerRef.current = setTimeout(() => {
      confirmTimerRef.current = null;
      if (disposedRef.current || activeTrackRef.current.trackKey !== expectedKey) return;
      activeTrackRef.current.confirmed = true;
    }, YOUTUBE_SWITCH_CONFIRM_MS);

    publishWrapper(ytPlayer, track);
    return true;
  }, [clearConfirmTimer, publishWrapper]);

  // Mount one YT.Player for the lifetime of this YouTube surface (or recreate on hard recovery).
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const stateListeners = stateListenersRef.current;
    disposedRef.current = false;
    apiFailedRef.current = false;
    ytPlayerRef.current = null;
    stateListeners.clear();

    const initialTrack = activeTrackRef.current;
    const bootTrackKey = initialTrack.trackKey;
    mountedTrackKeyRef.current = bootTrackKey;
    let localPlayer: YouTubePlayer | null = null;

    const mount = document.createElement('div');
    mount.className = 'h-full w-full';
    container.appendChild(mount);

    loadYouTubeIframeApi()
      .then((api) => {
        if (disposedRef.current) return;
        const startSeconds = Math.max(0, Math.floor(initialTrack.startAtSec));
        localPlayer = new api.Player(mount, {
          host: YOUTUBE_PLAYER_HOST,
          videoId: initialTrack.videoId,
          width: '100%',
          height: '100%',
          playerVars: {
            controls: 0,
            disablekb: 1,
            fs: 0,
            iv_load_policy: 3,
            playsinline: 1,
            rel: 0,
            enablejsapi: 1,
            origin: window.location.origin,
            ...(startSeconds > 0 ? { start: startSeconds } : {}),
          },
          events: {
            onReady: (event) => {
              if (disposedRef.current) return;
              ytPlayerRef.current = event.target;
              const current = activeTrackRef.current;
              if (current.trackKey !== bootTrackKey) {
                if (!loadTrackOnExistingPlayer(event.target, current)) {
                  setRemountNonce((n) => n + 1);
                }
                return;
              }
              current.confirmed = true;
              publishWrapper(event.target, current);
            },
            onStateChange: (event) => {
              if (disposedRef.current) return;
              const current = activeTrackRef.current;
              const loadedId = readLoadedVideoId(event.target);
              if (!current.confirmed) {
                const nonEndedState = event.data !== YouTubePlayerState.ENDED;
                const activeState = event.data === YouTubePlayerState.CUED
                  || event.data === YouTubePlayerState.BUFFERING
                  || event.data === YouTubePlayerState.PLAYING
                  || event.data === YouTubePlayerState.PAUSED;
                if ((loadedId === current.videoId && nonEndedState) || (!loadedId && activeState)) {
                  current.confirmed = true;
                  clearConfirmTimer();
                }
              }
              for (const listener of [...stateListeners]) listener(event.data);
              if (current.confirmed && event.data === YouTubePlayerState.ENDED && (!loadedId || loadedId === current.videoId)) {
                callbacks.current.onEnded?.(current.trackKey);
              }
            },
            onError: (event) => {
              if (disposedRef.current) return;
              clearConfirmTimer();
              if (!ytPlayerRef.current) apiFailedRef.current = true;
              callbacks.current.onFailure(activeTrackRef.current.trackKey, youtubeFailure(event.data));
            },
          },
        });
      })
      .catch(() => {
        if (disposedRef.current) return;
        apiFailedRef.current = true;
        callbacks.current.onFailure(activeTrackRef.current.trackKey, 'youtubeUnavailable');
      });

    return () => {
      // Mark disposed and cancel wrapper timers BEFORE destroying the iframe so
      // any parent effect running later in the same commit is safely no-oped.
      disposedRef.current = true;
      clearConfirmTimer();
      wrapperRef.current?.dispose?.();
      wrapperRef.current = null;
      stateListeners.clear();
      ytPlayerRef.current = null;
      callbacks.current.onPlayer(null, null);
      try {
        localPlayer?.destroy();
      } catch {
        // The iframe may already be gone with its document; nothing to release.
      }
      mount.remove();
      container.replaceChildren();
    };
  }, [remountNonce, clearConfirmTimer, publishWrapper, loadTrackOnExistingPlayer]);

  // Switch videos in-place whenever trackKey or videoId changes on the live player.
  useEffect(() => {
    if (mountedTrackKeyRef.current === trackKey) return;
    const nextTrack: ActiveTrackState = {
      trackKey,
      videoId,
      startAtSec,
      shouldPlay,
      confirmed: false,
    };
    activeTrackRef.current = nextTrack;
    mountedTrackKeyRef.current = trackKey;

    if (apiFailedRef.current) {
      setRemountNonce((n) => n + 1);
      return;
    }

    const ytPlayer = ytPlayerRef.current;
    if (!ytPlayer) {
      // The iframe is still booting: onReady will immediately switch to activeTrackRef.current.
      wrapperRef.current?.dispose?.();
      wrapperRef.current = null;
      return;
    }

    if (!loadTrackOnExistingPlayer(ytPlayer, nextTrack)) {
      setRemountNonce((n) => n + 1);
    }
  }, [trackKey, videoId, startAtSec, shouldPlay, loadTrackOnExistingPlayer]);

  return <div ref={containerRef} className="absolute inset-0 [&_iframe]:h-full [&_iframe]:w-full" />;
}

/** HLS is played only where the browser plays it natively (Safari, some Chromium builds). */
function isHlsUrl(url: string): boolean {
  try {
    return new URL(url).pathname.toLowerCase().endsWith('.m3u8');
  } catch {
    return false;
  }
}

/**
 * A direct media url (mp4, webm, native HLS, a Jellyfin stream url) in the
 * browser's own `<video>`. No `controls`: as with YouTube, only the watch
 * party controls steer it.
 */
export function HtmlVideoSurface({ trackKey, url, onPlayer, onFailure, onEnded }: SurfaceProps & { url: string }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const callbacks = useRef({ onPlayer, onFailure, onEnded });
  useEffect(() => {
    callbacks.current = { onPlayer, onFailure, onEnded };
  }, [onPlayer, onFailure, onEnded]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let disposed = false;
    const safeUrl = sanitizeHttpUrl(url, { allowRelative: false });
    if (!safeUrl) {
      callbacks.current.onFailure(trackKey, 'unsupported');
      return;
    }
    if (isHlsUrl(safeUrl) && video.canPlayType('application/vnd.apple.mpegurl') === '') {
      callbacks.current.onFailure(trackKey, 'unsupported');
      return;
    }
    const handleError = () => {
      if (disposed) return;
      const code = video.error?.code;
      callbacks.current.onFailure(
        trackKey,
        code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED || code === MediaError.MEDIA_ERR_DECODE
          ? 'unsupported'
          : 'loadFailed',
      );
    };
    const handleEnded = () => {
      if (!disposed) callbacks.current.onEnded?.(trackKey);
    };
    video.addEventListener('error', handleError);
    video.addEventListener('ended', handleEnded);
    video.src = safeUrl;
    video.load();
    const wrapper = htmlVideoCinemaPlayer(video, () => !disposed);
    callbacks.current.onPlayer(trackKey, wrapper);
    return () => {
      disposed = true;
      wrapper.dispose?.();
      video.removeEventListener('error', handleError);
      video.removeEventListener('ended', handleEnded);
      callbacks.current.onPlayer(null, null);
      video.pause();
      video.removeAttribute('src');
      video.load();
    };
  }, [trackKey, url]);

  // Follow the speaker the user picked for the call. Calls go through the
  // AudioContext's sink (voice.md "Output routing"); a <video> has its own,
  // where the browser offers one. The YouTube iframe cannot be routed and
  // plays on the system default.
  const outputDeviceId = useVoiceStore((s) => s.outputDeviceId);
  useEffect(() => {
    const video = videoRef.current as (HTMLVideoElement & { setSinkId?: (id: string) => Promise<void> }) | null;
    if (!video || typeof video.setSinkId !== 'function') return;
    video.setSinkId(outputDeviceId === 'default' ? '' : outputDeviceId).catch(() => {
      // A device that vanished or a permission the page lacks: keep the current sink.
    });
  }, [outputDeviceId]);

  return (
    <video
      ref={videoRef}
      playsInline
      preload="auto"
      className="absolute inset-0 h-full w-full object-contain bg-black"
    />
  );
}

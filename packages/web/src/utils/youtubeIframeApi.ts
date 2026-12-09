/**
 * Loader for the official YouTube IFrame Player API, used by the watch party
 * player. The script comes from `https://www.youtube.com/iframe_api` (and its
 * widget script from the same origin), which is why that one origin is in
 * `script-src` of both the server header and the meta policy in index.html;
 * see docs/systems/web-security.md. It is loaded on first use only, so a
 * session that never opens a YouTube watch party never fetches it.
 *
 * Only the members the player uses are typed here.
 */

export const YOUTUBE_IFRAME_API_URL = 'https://www.youtube.com/iframe_api';
/** The player is framed from the privacy-enhanced host, the same one link embeds use. */
export const YOUTUBE_PLAYER_HOST = 'https://www.youtube-nocookie.com';

export const YouTubePlayerState = {
  UNSTARTED: -1,
  ENDED: 0,
  PLAYING: 1,
  PAUSED: 2,
  BUFFERING: 3,
  CUED: 5,
} as const;

export interface YouTubePlayer {
  playVideo(): void;
  pauseVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  loadVideoById?(options: { videoId: string; startSeconds?: number } | string, startSeconds?: number): void;
  cueVideoById?(options: { videoId: string; startSeconds?: number } | string, startSeconds?: number): void;
  getCurrentTime(): number;
  getDuration(): number;
  getPlayerState(): number;
  setPlaybackRate(rate: number): void;
  getPlaybackRate(): number;
  setVolume(volume: number): void;
  getVolume(): number;
  mute(): void;
  isMuted(): boolean;
  unMute(): void;
  destroy(): void;
  getVideoData?: () => { video_id?: string; title?: string };
}

export interface YouTubePlayerEvent {
  target: YouTubePlayer;
  data: number;
}

export interface YouTubePlayerOptions {
  host?: string;
  videoId: string;
  width?: string | number;
  height?: string | number;
  playerVars?: Record<string, string | number>;
  events?: {
    onReady?: (event: { target: YouTubePlayer }) => void;
    onStateChange?: (event: YouTubePlayerEvent) => void;
    onError?: (event: YouTubePlayerEvent) => void;
    onPlaybackRateChange?: (event: YouTubePlayerEvent) => void;
  };
}

export interface YouTubeNamespace {
  Player: new (element: HTMLElement, options: YouTubePlayerOptions) => YouTubePlayer;
}

declare global {
  interface Window {
    YT?: Partial<YouTubeNamespace>;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let loading: Promise<YouTubeNamespace> | null = null;

function readyNamespace(): YouTubeNamespace | null {
  const yt = window.YT;
  return yt && typeof yt.Player === 'function' ? { Player: yt.Player } : null;
}

/**
 * Resolves with the API once it is ready. Concurrent callers share one load;
 * a failed load (blocked by an extension, offline, CSP) rejects and the next
 * call tries again.
 */
export function loadYouTubeIframeApi(): Promise<YouTubeNamespace> {
  const ready = readyNamespace();
  if (ready) return Promise.resolve(ready);
  if (loading) return loading;

  loading = new Promise<YouTubeNamespace>((resolve, reject) => {
    const previous = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      previous?.();
      const api = readyNamespace();
      if (api) resolve(api);
      else {
        loading = null;
        reject(new Error('YouTube IFrame API loaded without a Player'));
      }
    };
    const script = document.createElement('script');
    script.src = YOUTUBE_IFRAME_API_URL;
    script.async = true;
    script.onerror = () => {
      loading = null;
      script.remove();
      reject(new Error('YouTube IFrame API could not be loaded'));
    };
    document.head.appendChild(script);
  });
  return loading;
}

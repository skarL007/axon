import { outputRefusesLoopback } from './systemAudioLoopback';

/**
 * Whether a kind of share carries sound:
 *   - `yes`: it does;
 *   - `no`: it cannot here;
 *   - `stereoOnly`: only while the Windows output mixes in stereo (Chromium's
 *     loopback is refused by a 5.1 or 7.1 output, see systemAudioLoopback.ts);
 *   - `desktopOnly`: only in the desktop app.
 */
export type SurfaceAudioSupport = 'yes' | 'no' | 'stereoOnly' | 'desktopOnly';

export interface ScreenShareAudioSupport {
  /** Null in the desktop app, which has no browser tabs to pick. */
  tab: SurfaceAudioSupport | null;
  screen: SurfaceAudioSupport;
  window: SurfaceAudioSupport;
  /** The browser can capture no screen audio at all. */
  noneAtAll: boolean;
  /** The output's channel count when it is the reason a row says `stereoOnly`. */
  surroundChannels: number | null;
}

export interface ScreenShareAudioFacts {
  /** The desktop app. */
  desktop: boolean;
  /** `browserCanCaptureDisplayAudio()`: the browser lists display-audio constraints. */
  browserCapturesAudio: boolean;
  /** The desktop build carries the native system-audio helper (any output channel count). */
  nativeHelper: boolean;
  /** Channel count of the Windows default output, null when unknown or not Windows. */
  outputChannels: number | null;
  /** A system loopback already failed on this device. */
  loopbackRefused: boolean;
}

/**
 * What will carry sound, from what the platform reported rather than from the
 * user agent. In the desktop app the system audio is the whole output mix, so
 * a window share carries the sound of everything playing, not of that window.
 */
export function screenShareAudioSupport(facts: ScreenShareAudioFacts): ScreenShareAudioSupport {
  const surround = facts.outputChannels !== null && outputRefusesLoopback(facts.outputChannels);
  const refused = facts.loopbackRefused || surround;
  const surroundChannels = surround ? facts.outputChannels : null;

  if (facts.desktop) {
    const system: SurfaceAudioSupport = facts.nativeHelper || !refused ? 'yes' : 'stereoOnly';
    return { tab: null, screen: system, window: system, noneAtAll: false, surroundChannels: system === 'stereoOnly' ? surroundChannels : null };
  }
  if (!facts.browserCapturesAudio) {
    return { tab: 'no', screen: 'no', window: 'desktopOnly', noneAtAll: true, surroundChannels: null };
  }
  return {
    tab: 'yes',
    screen: refused ? 'stereoOnly' : 'yes',
    window: 'desktopOnly',
    noneAtAll: false,
    surroundChannels: refused ? surroundChannels : null,
  };
}

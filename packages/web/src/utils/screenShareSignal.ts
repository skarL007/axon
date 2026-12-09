/**
 * Whether the sound a user is sharing really has a signal in it. A published
 * `SCREEN_SHARE_AUDIO` track can still be silent at the source (a surround
 * system loopback the browser records as zeros, a muted tab, nothing playing),
 * and the streamer should be told which, without waiting for a viewer to
 * complain. All the decisions live here as pure functions; the meter that
 * feeds them is `hooks/useLocalScreenSignal.ts`.
 */

/** A sample whose absolute peak reaches this counts as sound (about -60 dBFS). */
export const SIGNAL_PEAK_THRESHOLD = 0.001;

/** Continuous time under the threshold before the share is called silent. */
export const SIGNAL_SILENCE_MS = 8_000;

/** How often the meter reads the track. */
export const SIGNAL_SAMPLE_MS = 250;

export type ScreenShareSignalState = 'idle' | 'capturing' | 'signal' | 'silent';

export interface ScreenShareSignalInfo {
  state: ScreenShareSignalState;
  /** Whole seconds under the threshold, only meaningful while `silent`. */
  silentSec: number;
  /** `displaySurface` of the shared video track when the browser reported it. */
  surface: string | null;
}

export const IDLE_SIGNAL: ScreenShareSignalInfo = { state: 'idle', silentSec: 0, surface: null };

export interface SignalClock {
  /** When the meter started. */
  startedAt: number;
  /** The last time a sample reached the threshold, null until one does. */
  lastSignalAt: number | null;
}

export function startSignalClock(now: number): SignalClock {
  return { startedAt: now, lastSignalAt: null };
}

/** Folds one peak reading into the clock. */
export function observePeak(clock: SignalClock, now: number, peak: number): SignalClock {
  return peak >= SIGNAL_PEAK_THRESHOLD ? { ...clock, lastSignalAt: now } : clock;
}

/**
 * `capturing` until a first sound or until the window has passed, `signal`
 * while the last sound is younger than the window, `silent` once the window
 * has run with nothing above the threshold.
 */
export function signalState(
  clock: SignalClock,
  now: number,
): { state: Exclude<ScreenShareSignalState, 'idle'>; silentSec: number } {
  const since = clock.lastSignalAt ?? clock.startedAt;
  const quietMs = Math.max(0, now - since);
  if (quietMs >= SIGNAL_SILENCE_MS) return { state: 'silent', silentSec: Math.floor(quietMs / 1000) };
  return { state: clock.lastSignalAt === null ? 'capturing' : 'signal', silentSec: 0 };
}

export type SilenceReason = 'surround' | 'quiet';

/**
 * Why a published track is silent. A browser share of a screen or a window
 * records the system mix through the Windows loopback, which a 5.1 or 7.1
 * output hands over as silence; a tab share is not affected, and the desktop
 * app has its own capture. Everything else is nothing playing or a muted tab.
 */
export function silenceReason(facts: { surface: string | null; outputChannels: number | null; desktop: boolean }): SilenceReason {
  if (facts.desktop) return 'quiet';
  const wholeSystem = facts.surface === 'monitor' || facts.surface === 'window';
  return wholeSystem && facts.outputChannels !== null && facts.outputChannels > 2 ? 'surround' : 'quiet';
}

/** What the streamer reads in the quality controls: a catalog key plus the figures it needs. */
export type SignalNote =
  | { key: 'capturing' }
  | { key: 'signal' }
  | { key: 'silentSurround'; seconds: number; channels: number }
  | { key: 'silentQuiet'; seconds: number };

export function signalNote(
  info: ScreenShareSignalInfo,
  facts: { outputChannels: number | null; desktop: boolean },
): SignalNote | null {
  switch (info.state) {
    case 'idle': return null;
    case 'capturing': return { key: 'capturing' };
    case 'signal': return { key: 'signal' };
    case 'silent': {
      const reason = silenceReason({ surface: info.surface, outputChannels: facts.outputChannels, desktop: facts.desktop });
      return reason === 'surround' && facts.outputChannels !== null
        ? { key: 'silentSurround', seconds: info.silentSec, channels: facts.outputChannels }
        : { key: 'silentQuiet', seconds: info.silentSec };
    }
  }
}

export type StreamAudioHint = 'watch' | 'soundOff' | null;

/**
 * What a viewer is told about a stream that carries sound. Without the click
 * to watch nothing plays (the audio is only subscribed while watching), and a
 * stream the viewer muted or turned to 0 is silent for a reason worth naming.
 * Never starts sound: the hint only points at the one-click action.
 */
export function streamAudioHint(facts: {
  streamHasAudio: boolean;
  watching: boolean;
  volume: number;
  muted: boolean;
}): StreamAudioHint {
  if (!facts.streamHasAudio) return null;
  if (!facts.watching) return 'watch';
  return facts.muted || facts.volume === 0 ? 'soundOff' : null;
}

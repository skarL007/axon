import type { WatchPartySession } from '@backspace/shared';
import { liveWatchPartyPosition, WATCH_PARTY_DRIFT_THRESHOLD_SEC } from '@backspace/shared/src/watchParty';

/**
 * The client half of watch party sync: turning the server's session into the
 * position this player should be at, and deciding what to do about the
 * difference. Pure, so the arithmetic is tested without a player.
 * See docs/systems/voice.md "Cinema mode".
 */

/** A paused player is put exactly where the session paused, within this margin. */
export const WATCH_PARTY_PAUSED_TOLERANCE_SEC = 0.5;
/** After a corrective seek, give the player this long to buffer before seeking again. */
export const WATCH_PARTY_SEEK_COOLDOWN_MS = 2_000;
/** How many offset samples the estimator keeps. */
export const CLOCK_OFFSET_SAMPLES = 8;

/**
 * Estimates `serverClock - localClock` from the `serverNow` stamp on each
 * `watch_party_state` event.
 *
 * A sample taken at receipt is `trueOffset - networkDelay`: the stamp was
 * written before the trip, so delay only ever makes a sample smaller. The
 * largest recent sample is therefore the least delayed and the best estimate.
 * A bounded window lets a local clock adjustment age out.
 */
export class ClockOffsetEstimator {
  private samples: number[] = [];

  constructor(private readonly capacity: number = CLOCK_OFFSET_SAMPLES) {}

  addSample(serverNowMs: number, localReceiveMs: number): void {
    if (!Number.isFinite(serverNowMs) || !Number.isFinite(localReceiveMs)) return;
    this.samples.push(serverNowMs - localReceiveMs);
    if (this.samples.length > this.capacity) this.samples.shift();
  }

  get hasSamples(): boolean {
    return this.samples.length > 0;
  }

  /** Best offset estimate in ms; 0 (trust the local clock) before any sample. */
  get offsetMs(): number {
    return this.samples.length === 0 ? 0 : Math.max(...this.samples);
  }

  toServerTime(localMs: number): number {
    return localMs + this.offsetMs;
  }

  reset(): void {
    this.samples = [];
  }
}

export interface PlaybackTarget {
  positionSec: number;
  isPlaying: boolean;
  playbackRate: number;
  /** The live position has run past the end of the media: hold on the last frame. */
  ended: boolean;
}

/**
 * Where this player should be at `serverNowMs`. A known duration caps the
 * position: the server does not know how long the media is, so a session
 * left playing keeps counting past the end, and every client stops at it.
 */
export function watchPartyTarget(
  session: Pick<WatchPartySession, 'isPlaying' | 'positionSec' | 'playbackRate' | 'updatedAt'>,
  serverNowMs: number,
  durationSec: number | null,
): PlaybackTarget {
  const live = liveWatchPartyPosition(session, serverNowMs);
  if (durationSec !== null && durationSec > 0 && live >= durationSec) {
    return { positionSec: durationSec, isPlaying: false, playbackRate: session.playbackRate, ended: true };
  }
  return { positionSec: live, isPlaying: session.isPlaying, playbackRate: session.playbackRate, ended: false };
}

export interface PlayerObservation {
  positionSec: number;
  /** Playing or buffering towards playing. */
  isPlaying: boolean;
  playbackRate: number;
}

export interface PlaybackCorrection {
  seekToSec: number | null;
  play: boolean;
  pause: boolean;
  setRate: number | null;
}

export interface CorrectionOptions {
  driftThresholdSec?: number;
  pausedToleranceSec?: number;
  /** Ms since this player last received a corrective seek; null when it never has. */
  msSinceLastSeek?: number | null;
  seekCooldownMs?: number;
}

/**
 * What to do to the player so it matches the target.
 *
 * - While playing, a drift beyond ~1.5 s seeks to the live position. Smaller
 *   drift is left alone: seeking stalls playback, and a second of skew is not
 *   noticeable in a shared viewing.
 * - While paused, the player is put within half a second of the paused
 *   position, so everyone sees the same frame.
 * - A seek within the cooldown of the previous one is skipped, because a
 *   player still buffering after a seek reports a stale position and would
 *   otherwise be seeked again and again.
 * - Play/pause and rate always follow the session.
 */
export function planPlaybackCorrection(
  target: PlaybackTarget,
  observed: PlayerObservation,
  options: CorrectionOptions = {},
): PlaybackCorrection {
  const driftThreshold = options.driftThresholdSec ?? WATCH_PARTY_DRIFT_THRESHOLD_SEC;
  const pausedTolerance = options.pausedToleranceSec ?? WATCH_PARTY_PAUSED_TOLERANCE_SEC;
  const cooldown = options.seekCooldownMs ?? WATCH_PARTY_SEEK_COOLDOWN_MS;
  const sinceLastSeek = options.msSinceLastSeek ?? null;

  const drift = Math.abs(observed.positionSec - target.positionSec);
  const tolerance = target.isPlaying ? driftThreshold : pausedTolerance;
  const coolingDown = sinceLastSeek !== null && sinceLastSeek < cooldown;
  const seekToSec = drift > tolerance && !coolingDown ? target.positionSec : null;

  return {
    seekToSec,
    play: target.isPlaying && !observed.isPlaying,
    pause: !target.isPlaying && observed.isPlaying,
    setRate: observed.playbackRate !== target.playbackRate ? target.playbackRate : null,
  };
}

/** True when nothing needs doing. */
export function isNoopCorrection(correction: PlaybackCorrection): boolean {
  return correction.seekToSec === null && !correction.play && !correction.pause && correction.setRate === null;
}

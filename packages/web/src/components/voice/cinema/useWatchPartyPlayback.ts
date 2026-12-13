import { useCallback, useEffect, useRef, useState } from 'react';
import type { WatchPartySession } from '@backspace/shared';
import { getWatchPartyClock } from '../../../stores/watchPartyStore';
import { useCinemaStore } from '../../../stores/cinemaStore';
import { useVoiceStore } from '../../../stores/voiceStore';
import { duckedPlayerVolume, useRampedValue } from '../../../audio/streamDucking';
import { requestWatchPartySync } from '../../../utils/watchPartyCommands';
import { isNoopCorrection, planPlaybackCorrection, watchPartyTarget } from '../../../utils/watchPartySync';
import type { CinemaPlayer } from './cinemaPlayer';

/** How often the player is compared with the session while nothing else happens. */
export const WATCH_PARTY_SYNC_INTERVAL_MS = 500;

export interface WatchPartyPlayback {
  /** Where this player is (seconds), refreshed every sync tick. */
  currentTimeSec: number;
  durationSec: number | null;
  /** The session's live position has passed the end of the media. */
  ended: boolean;
  /** Playback should be running but the browser wants a click first. */
  needsGesture: boolean;
  /** Call from a click handler: starts playback inside the gesture. */
  resumeWithGesture: () => void;
  /** The player itself is silent (muted or at volume 0), whatever the store says. */
  playerSilent: boolean;
}

/**
 * Keeps `player` in step with `session`.
 *
 * Every tick (and at once on every session change) the session's live
 * position is computed on the hosting instance's clock — the local clock plus
 * the offset estimated from `serverNow` stamps — and `planPlaybackCorrection`
 * decides whether to play, pause, change rate or seek. The player is only ever
 * driven from here: the user's controls send commands to the server, and the
 * resulting session is what moves the player, so there is no echo loop.
 */
export function useWatchPartyPlayback(
  player: CinemaPlayer | null,
  session: WatchPartySession,
  origin: string,
  trackKey: string,
): WatchPartyPlayback {
  const [currentTimeSec, setCurrentTimeSec] = useState(session.positionSec);
  const [durationSec, setDurationSec] = useState<number | null>(null);
  const [ended, setEnded] = useState(false);
  const [needsGesture, setNeedsGesture] = useState(false);
  const [playerSilent, setPlayerSilent] = useState(false);
  const lastSeekAtRef = useRef<number | null>(null);
  const playInFlightRef = useRef(false);
  const playGenerationRef = useRef(0);
  const needsGestureRef = useRef(false);
  const sessionRef = useRef(session);
  // Declared before the sync effects so a tick in the same commit reads the new session.
  useEffect(() => {
    sessionRef.current = session;
  }, [session]);

  const volume = useCinemaStore((s) => s.playerVolume);
  const muted = useCinemaStore((s) => s.playerMuted);

  const tick = useCallback(() => {
    if (!player) return;
    try {
      const now = Date.now();
      const duration = player.getDuration();
      const target = watchPartyTarget(sessionRef.current, getWatchPartyClock(origin).toServerTime(now), duration);
      const observed = {
        positionSec: player.getCurrentTime(),
        isPlaying: player.isPlaying(),
        playbackRate: player.getPlaybackRate(),
      };
      const plan = planPlaybackCorrection(target, observed, {
        msSinceLastSeek: lastSeekAtRef.current === null ? null : now - lastSeekAtRef.current,
      });

      if (!isNoopCorrection(plan)) {
        if (plan.setRate !== null) player.setPlaybackRate(plan.setRate);
        if (plan.seekToSec !== null) {
          player.seek(plan.seekToSec, !target.isPlaying);
          lastSeekAtRef.current = now;
        }
        if (plan.pause) player.pause();
        if (plan.play && !playInFlightRef.current && !needsGestureRef.current) {
          playInFlightRef.current = true;
          const gen = playGenerationRef.current;
          void player.play().then((started) => {
            if (playGenerationRef.current !== gen) return;
            playInFlightRef.current = false;
            if (!started) {
              needsGestureRef.current = true;
              setNeedsGesture(true);
            }
          });
        }
      }
      if (!target.isPlaying && needsGestureRef.current) {
        // Nothing to play: the session paused (or ended) while we waited.
        needsGestureRef.current = false;
        setNeedsGesture(false);
      }

      setCurrentTimeSec(plan.seekToSec ?? observed.positionSec);
      setDurationSec(duration);
      setEnded(target.ended);
    } catch {
      // Defensive guard if the underlying player tore down mid-tick.
    }
  }, [player, origin]);

  // A new track or session starts with a clean slate — invalidate any in-flight
  // play() from the previous video and clear stale duration/ended/position.
  useEffect(() => {
    playGenerationRef.current += 1;
    playInFlightRef.current = false;
    lastSeekAtRef.current = null;
    needsGestureRef.current = false;
    setNeedsGesture(false);
    setCurrentTimeSec(sessionRef.current.positionSec);
    setDurationSec(null);
    setEnded(false);
  }, [trackKey, session.sessionId]);

  // Switching the player instance also invalidates any pending play promise on the old player.
  useEffect(() => {
    playGenerationRef.current += 1;
    playInFlightRef.current = false;
  }, [player]);

  // Sync on every session change, then on a steady beat.
  useEffect(() => {
    tick();
  }, [tick, session]);

  useEffect(() => {
    if (!player) return;
    const interval = setInterval(tick, WATCH_PARTY_SYNC_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [player, tick]);

  // A backgrounded tab's timers are throttled and its clock sample may be
  // stale: on return, ask for a fresh snapshot and re-sync at once.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      requestWatchPartySync();
      tick();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [tick]);

  // While someone in the call talks, the film dips with the rest of the
  // call's media (GlobalAudioRenderer sets the gain), gliding down and back.
  const duck = useRampedValue(useVoiceStore((s) => s.mediaDuck));
  const outputVolume = useVoiceStore((s) => s.outputVolume);
  const isDeafened = useVoiceStore((s) => s.isDeafened);
  useEffect(() => {
    if (!player) return;
    try {
      const outputScale = Math.max(0, Math.min(1, outputVolume / 100));
      const effectiveVolume = outputScale === 0 ? 0 : Math.max(volume > 0 ? 1 : 0, Math.round(volume * outputScale));
      player.setVolume(duckedPlayerVolume(effectiveVolume, duck), muted || isDeafened || outputScale === 0);
      setPlayerSilent(player.isMuted());
    } catch {
      // Ignore if player tore down between renders.
    }
  }, [player, volume, muted, duck, outputVolume, isDeafened]);

  // The browser or the embed can silence the player on its own; read the
  // real state whenever the player says its audio or state changed.
  useEffect(() => {
    if (!player) {
      setPlayerSilent(false);
      return;
    }
    const read = () => {
      try {
        setPlayerSilent(player.isMuted());
      } catch {
        setPlayerSilent(false);
      }
    };
    read();
    return player.subscribeAudio(read);
  }, [player]);

  const resumeWithGesture = useCallback(() => {
    if (!player) return;
    needsGestureRef.current = false;
    setNeedsGesture(false);
    playInFlightRef.current = true;
    const gen = playGenerationRef.current;
    void player.play().then((started) => {
      if (playGenerationRef.current !== gen) return;
      playInFlightRef.current = false;
      if (!started) {
        needsGestureRef.current = true;
        setNeedsGesture(true);
        return;
      }
      tick();
    });
  }, [player, tick]);

  return { currentTimeSec, durationSec, ended, needsGesture, resumeWithGesture, playerSilent };
}

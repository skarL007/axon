import { useEffect, useRef, useState } from 'react';
import type { ParticipantInfo } from '../hooks/useLiveKit';

/**
 * How long the stream stays ducked after the last voice in the call stops.
 * The speaking detector already holds each voice for 250 ms; this longer
 * hold bridges the pauses between sentences and between two people taking
 * turns, so the stream does not pump up and down mid-conversation.
 */
export const DUCK_RELEASE_HOLD_MS = 700;

/**
 * Whether anyone whose voice should duck the stream is talking right now.
 * Remote voices count unless you muted that person for yourself; your own
 * voice counts when `includeSelf` is on.
 */
export function isAnyoneTalking(
  participants: ParticipantInfo[],
  speakingIds: ReadonlySet<string>,
  includeSelf: boolean,
  locallyMuted: ReadonlyMap<string, boolean> = new Map(),
): boolean {
  return participants.some((p) => {
    if (!speakingIds.has(p.identity)) return false;
    if (p.isLocal) return includeSelf;
    return locallyMuted.get(p.userId) !== true;
  });
}

/**
 * The quietest ducking ever makes call media: 8% of the volume the user chose.
 * Ducking only keeps the conversation on top; it must never read as "the sound
 * is gone". Silence stays the user's own act (mute, volume 0, deafen).
 */
export const DUCK_FLOOR = 0.08;

/**
 * The gain multiplier for stream audio: 1 untouched, lower while ducked, and
 * never below `DUCK_FLOOR` whatever the strength.
 */
export function duckMultiplier(enabled: boolean, ducked: boolean, strength: number): number {
  if (!enabled || !ducked) return 1;
  const clamped = Math.max(0, Math.min(100, Number.isFinite(strength) ? strength : 0));
  return Math.max(DUCK_FLOOR, 1 - clamped / 100);
}

/**
 * The 0-100 volume for a player whose volume is a plain integer, after the
 * duck. A user volume above zero never rounds down to zero here, because a
 * player treats volume 0 as muted.
 */
export function duckedPlayerVolume(volume: number, duck: number): number {
  if (volume <= 0) return 0;
  return Math.max(1, Math.round(volume * duck));
}

/**
 * `talking` with the release held for `DUCK_RELEASE_HOLD_MS`: it turns on at
 * once and turns off only after the call has been quiet for the hold.
 */
export function useHeldTalking(talking: boolean, holdMs: number = DUCK_RELEASE_HOLD_MS): boolean {
  const [held, setHeld] = useState(talking);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (talking) {
      setHeld(true);
      return;
    }
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setHeld(false);
    }, holdMs);
  }, [talking, holdMs]);

  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
  }, []);

  return held;
}

/** Duck in fast (~0.25 s for a full dip), come back slowly (~1 s). */
const RAMP_STEP_MS = 50;
const RAMP_DOWN_PER_STEP = 0.2;
const RAMP_UP_PER_STEP = 0.05;

/**
 * Glides toward `target` (0..1) for players whose volume is a plain number,
 * not a Web Audio gain (the watch-party player): a fast dip when a voice
 * starts, a slow return when the call goes quiet, so the music never jumps.
 */
export function useRampedValue(target: number): number {
  const [value, setValue] = useState(target);
  useEffect(() => {
    if (value === target) return;
    const id = window.setTimeout(() => {
      setValue((current) => {
        const step = target < current ? -RAMP_DOWN_PER_STEP : RAMP_UP_PER_STEP;
        const next = current + step;
        return step < 0 ? Math.max(target, next) : Math.min(target, next);
      });
    }, RAMP_STEP_MS);
    return () => window.clearTimeout(id);
  }, [value, target]);
  return value;
}

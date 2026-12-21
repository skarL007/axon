import { useRef, useEffect } from 'react';
import { AudioManager } from '../audio/AudioManager';

interface UseAudioTrackPlayerOptions {
  track: MediaStreamTrack | null;
  volume: number;  // final computed value, 0.0 – 4.0+
  muted: boolean;  // deafen, stream mute, etc.
  /**
   * Ducking multiplier, 0.0 – 1.0 (1 = untouched). Applied on its own gain
   * stage with asymmetric ramps: it dips fast when a voice starts and comes
   * back slowly, the way a radio host's music bed behaves, instead of the
   * 15 ms step used for volume changes.
   */
  duck?: number;
}

/** Time constant of the dip when a voice starts (reaches ~95% in ~0.2 s). */
export const DUCK_ATTACK_TAU = 0.06;
/** Time constant of the recovery after the voice stops (~95% in ~1 s). */
export const DUCK_RELEASE_TAU = 0.33;

function anchorAudioParam(param: AudioParam, now: number): number {
  const withHold = param as AudioParam & { cancelAndHoldAtTime?: (cancelTime: number) => AudioParam };
  if (typeof withHold.cancelAndHoldAtTime === 'function') {
    try {
      withHold.cancelAndHoldAtTime(now);
      return param.value;
    } catch {
      // Fall through to cancelScheduledValues + setValueAtTime.
    }
  }
  const current = param.value;
  param.cancelScheduledValues(now);
  param.setValueAtTime(current, now);
  return current;
}

/**
 * Hybrid audio pipeline for a single remote audio track.
 *
 * Architecture:
 *   1. A MUTED <audio> element keeps Chrome's WebRTC audio pipeline alive
 *      for the track. Chrome requires an HTML media element consuming a
 *      WebRTC MediaStreamTrack or it stops processing it. The element is
 *      always muted (volume=0, muted=true) — it never produces audible output.
 *
 *   2. A Web Audio pipeline handles ALL actual audio output:
 *      MediaStreamTrack -> MediaStream -> MediaStreamAudioSourceNode -> GainNode -> ctx.destination
 *
 * This gives us:
 *   - Chrome compatibility (muted <audio> keep-alive)
 *   - No ducking (all elements are muted, only Web Audio produces sound)
 *   - Clean mixing (single ctx.destination for all tracks)
 *   - Full volume range (0.0 – 4.0+) via GainNode
 *   - Smooth transitions via setTargetAtTime (no clicks/pops)
 */
export function useAudioTrackPlayer(
  opts: UseAudioTrackPlayerOptions,
): React.RefObject<HTMLAudioElement> {
  const { track, volume, muted, duck = 1 } = opts;

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const gainRef = useRef<GainNode | null>(null);
  const duckRef = useRef<GainNode | null>(null);
  const duckValueRef = useRef(duck);
  duckValueRef.current = duck;

  // Keep current volume/muted in refs so Effect 1 can read them
  // for the initial ramp without depending on them
  const volumeRef = useRef(volume);
  const mutedRef = useRef(muted);
  volumeRef.current = volume;
  mutedRef.current = muted;

  // Effect 1: Track attachment (keep-alive) + Web Audio pipeline build
  useEffect(() => {
    const audioEl = audioRef.current;

    // Tear down previous Web Audio graph
    if (sourceRef.current) {
      sourceRef.current.disconnect();
      sourceRef.current = null;
    }
    if (gainRef.current) {
      gainRef.current.disconnect();
      gainRef.current = null;
    }
    if (duckRef.current) {
      duckRef.current.disconnect();
      duckRef.current = null;
    }

    if (!track) {
      if (audioEl) audioEl.srcObject = null;
      return;
    }

    // --- Keep-alive: attach track to <audio> element (always muted) ---
    // Chrome needs an HTML element consuming the WebRTC track or it
    // stops the audio pipeline for that track entirely.
    if (audioEl) {
      audioEl.srcObject = new MediaStream([track]);
      audioEl.muted = true;
      audioEl.volume = 0;
      audioEl.play().catch(() => {});
    }

    // --- Web Audio pipeline for actual output ---
    const ctx = AudioManager.getInstance().ensureContext();
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }

    const stream = new MediaStream([track]);
    const source = ctx.createMediaStreamSource(stream);
    const gain = ctx.createGain();

    // Start gain at 0 to prevent pop, then ramp to target
    gain.gain.setValueAtTime(0, ctx.currentTime);
    const targetGain = mutedRef.current ? 0 : volumeRef.current;
    gain.gain.setTargetAtTime(targetGain, ctx.currentTime, 0.015);

    const duckGain = ctx.createGain();
    duckGain.gain.setValueAtTime(duckValueRef.current, ctx.currentTime);

    source.connect(gain);
    gain.connect(duckGain);
    duckGain.connect(AudioManager.getInstance().getMasterOutput());

    sourceRef.current = source;
    gainRef.current = gain;
    duckRef.current = duckGain;

    return () => {
      if (audioEl) audioEl.srcObject = null;
      source.disconnect();
      gain.disconnect();
      duckGain.disconnect();
      sourceRef.current = null;
      gainRef.current = null;
      duckRef.current = null;
    };
  }, [track]);

  // Effect 2: Update gain when volume or muted changes (no graph rebuild)
  useEffect(() => {
    if (!gainRef.current) return;

    const ctx = AudioManager.getInstance().ensureContext();
    if (!muted && volume > 0 && ctx.state === 'suspended') {
      void ctx.resume();
    }
    const targetGain = muted ? 0 : volume;
    const now = ctx.currentTime;
    anchorAudioParam(gainRef.current.gain, now);
    gainRef.current.gain.setTargetAtTime(targetGain, now, 0.015);
  }, [volume, muted]);

  // Effect 3: Ducking, on its own stage so a volume change never fights it.
  useEffect(() => {
    const duckGain = duckRef.current;
    if (!duckGain) return;
    const ctx = AudioManager.getInstance().ensureContext();
    const target = Math.max(0, Math.min(1, duck));
    const param = duckGain.gain;
    const now = ctx.currentTime;
    // Anchor the ramp at the value heard right now, so reversing mid-ramp
    // continues from where it is instead of jumping.
    const current = anchorAudioParam(param, now);
    param.setTargetAtTime(target, now, target < current ? DUCK_ATTACK_TAU : DUCK_RELEASE_TAU);
  }, [duck]);

  return audioRef;
}

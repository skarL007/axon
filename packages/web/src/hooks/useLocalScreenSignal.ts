import { useEffect } from 'react';
import { AudioManager } from '../audio/AudioManager';
import { useVoiceStore } from '../stores/voiceStore';
import {
  IDLE_SIGNAL,
  SIGNAL_SAMPLE_MS,
  observePeak,
  signalState,
  startSignalClock,
  type ScreenShareSignalInfo,
} from '../utils/screenShareSignal';

/**
 * Reads the level of the screen-share audio this user publishes and keeps
 * `voiceStore.screenShareSignal` current. Uses the app's one AudioContext
 * (`AudioManager`) with an analyser that is never connected to the output, so
 * it adds no second context and no sound. Everything it creates is released
 * when the track goes away or the share ends.
 */
export function useLocalScreenSignal(track: MediaStreamTrack | null, surface: string | null): void {
  useEffect(() => {
    if (!track || track.readyState !== 'live') {
      useVoiceStore.getState().setScreenShareSignal(IDLE_SIGNAL);
      return;
    }
    const ctx = AudioManager.getInstance().ensureContext();
    // A suspended context reads zeros, which would look like a silent share.
    if (ctx.state === 'suspended') void ctx.resume();
    const source = ctx.createMediaStreamSource(new MediaStream([track]));
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
    const buffer = new Float32Array(analyser.fftSize);

    let clock = startSignalClock(Date.now());
    let last: ScreenShareSignalInfo = { state: 'capturing', silentSec: 0, surface };
    useVoiceStore.getState().setScreenShareSignal(last);

    const timer = setInterval(() => {
      analyser.getFloatTimeDomainData(buffer);
      let peak = 0;
      for (let i = 0; i < buffer.length; i++) {
        const value = Math.abs(buffer[i]!);
        if (value > peak) peak = value;
      }
      const now = Date.now();
      clock = observePeak(clock, now, peak);
      const next = signalState(clock, now);
      // Only a change reaches the store, so a steady signal costs no re-render.
      if (next.state !== last.state || next.silentSec !== last.silentSec) {
        last = { ...next, surface };
        useVoiceStore.getState().setScreenShareSignal(last);
      }
    }, SIGNAL_SAMPLE_MS);

    return () => {
      clearInterval(timer);
      source.disconnect();
      analyser.disconnect();
      useVoiceStore.getState().setScreenShareSignal(IDLE_SIGNAL);
    };
  }, [track, surface]);
}

import i18n from '../i18n';
import { useStudyStore, timerRemainingMs } from '../stores/studyStore';
import { AudioManager } from '../audio/AudioManager';
import { sendNotification } from '../platform/notifications';
import type { StudyPhase, StudyTimerMode } from './studyModel';
import { useStudyPeersStore } from './studyChannel';
import { advanceRoom } from './studyRoom';

/**
 * A soft two-note bell through the app's audio output (so it follows the
 * chosen output device). Rising for "back to focus", falling for "break".
 */
export function playStudyChime(volume: number, toFocus: boolean): void {
  try {
    const manager = AudioManager.getInstance();
    const ctx = manager.ensureContext();
    if (ctx.state === 'suspended') void ctx.resume();
    const out = manager.getMasterOutput();
    const notes = toFocus ? [523.25, 783.99] : [783.99, 523.25];
    const peak = 0.25 * Math.max(0, Math.min(1, volume / 100));
    notes.forEach((freq, i) => {
      const t0 = ctx.currentTime + i * 0.22;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t0);
      gain.gain.setValueAtTime(0, t0);
      gain.gain.linearRampToValueAtTime(peak, t0 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 1.4);
      osc.connect(gain);
      gain.connect(out);
      osc.start(t0);
      osc.stop(t0 + 1.5);
      osc.onended = () => {
        osc.disconnect();
        gain.disconnect();
      };
    });
  } catch (err) {
    console.warn('[study] chime failed:', err);
  }
}

/** The bell and, while the app is in the background, a notification. */
function announcePhaseEnd(mode: StudyTimerMode, ended: StudyPhase, toFocus: boolean): void {
  const { settings } = useStudyStore.getState();
  if (settings.chime) playStudyChime(settings.chimeVolume, toFocus);
  if (settings.notifications && document.visibilityState !== 'visible') {
    const key = mode === 'countdown' ? 'countdownDone' : ended === 'focus' ? 'focusDone' : 'breakDone';
    sendNotification(i18n.t(`study:notify.${key}.title`), i18n.t(`study:notify.${key}.body`));
  }
}

/**
 * Ends the running phase if its time is up: logs it, starts the next one,
 * rings and notifies. Safe to call from several tickers (the main page and
 * the always-on-top window, whose timers keep running while the main tab is
 * hidden and throttled): the first call ends the phase, later ones find a new
 * phase with time left and do nothing.
 *
 * In a call with a room session, the session advances instead (every client
 * by the same rule, so everyone hears the bell together) and your timer
 * follows it through StudyController's mirror.
 */
export function advanceStudyTimer(now = Date.now()): void {
  const peers = useStudyPeersStore.getState();
  if (peers.room) {
    const { room, ended } = advanceRoom(peers.room, now);
    const last = ended[ended.length - 1];
    if (!last) return;
    peers.advanceRoomTo(room);
    announcePhaseEnd('pomodoro', last, room.phase === 'focus');
    return;
  }
  const state = useStudyStore.getState();
  if (state.timer.status !== 'running' || state.timer.suspended) return;
  const remaining = timerRemainingMs(state.timer, now);
  if (remaining === null || remaining > 0) return;
  const ended: StudyPhase = state.timer.phase;
  const mode = state.timer.mode;
  state.completePhase(now);
  announcePhaseEnd(mode, ended, mode === 'pomodoro' && ended !== 'focus');
}

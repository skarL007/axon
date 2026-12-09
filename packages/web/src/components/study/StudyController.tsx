import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useStudyStore, isFocusPhase, timerRemainingMs } from '../../stores/studyStore';
import { useVoiceStore } from '../../stores/voiceStore';
import { useActivityStore } from '../../stores/activityStore';
import { getActiveRoom } from '../../hooks/useLiveKit';
import { advanceStudyTimer } from '../../study/studyTick';
import {
  encodeStudyStatus,
  publishStudy,
  setStaleRoomResponder,
  useStudyPeersStore,
  type StudyPeerStatus,
} from '../../study/studyChannel';
import {
  clearRoomEndRetry,
  inStudyRoom,
  mirrorRoomToTimer,
  shareRoomSession,
  startStudyTimer,
} from '../../study/studyRoomControl';
import { offerRadioToRoom, shareRadio } from '../../study/studyRadioSync';
import { formatClock, startOfDay, sumFocus } from '../../study/studyModel';
import { StudyRadioPlayer } from './StudyRadioPlayer';

const TICK_MS = 250;
const HEARTBEAT_MS = 30_000;
/** How long a fresh call waits to hear of a room session before starting one. */
const ROOM_DISCOVERY_MS = 1_500;

/**
 * Always-mounted study engine: advances the timer, chimes and notifies when a
 * phase ends, keeps the tab title counting down, holds the clock in
 * pure-time mode, mutes the mic in focus when asked, talks to the call (your
 * status, the room session everyone shares) and shows "studying" as your
 * activity to the space. Also hosts the radio player, so music keeps playing
 * while you move around the app.
 */
export function StudyController() {
  const { t } = useTranslation('study');
  const timer = useStudyStore((s) => s.timer);
  const settings = useStudyStore((s) => s.settings);
  const subject = useStudyStore((s) => s.currentSubject);
  const goal = useStudyStore((s) => s.sessionGoal);
  const currentVoiceChannelId = useVoiceStore((s) => s.currentVoiceChannelId);
  const activeDmChannelId = useVoiceStore((s) => s.activeDmCall?.dmChannelId ?? null);
  const callKey = currentVoiceChannelId ?? activeDmChannelId;
  const inCall = callKey !== null;
  const participantKey = useVoiceStore((s) => s.participants.map((p) => p.identity).join('|'));
  const hasRoom = useStudyPeersStore((s) => s.room !== null);
  const roomRev = useStudyPeersStore((s) => s.roomRev);
  const hasRadio = useStudyPeersStore((s) => s.radioRev > 0);
  const away = useStudyPeersStore((s) => s.away);
  const [, setTick] = useState(0);
  const mutedByStudyRef = useRef(false);
  const baseTitleRef = useRef<string | null>(null);

  // ── Tick and phase completion ────────────────────────────────────────────
  useEffect(() => {
    if (timer.status !== 'running') return;
    const id = window.setInterval(() => {
      advanceStudyTimer();
      setTick((n) => (n + 1) % 1_000_000);
    }, TICK_MS);
    return () => window.clearInterval(id);
  }, [timer.status]);

  // ── Tab title countdown ──────────────────────────────────────────────────
  const remaining = timerRemainingMs(timer, Date.now());
  const titleText = timer.status === 'idle'
    ? null
    : `${timer.status === 'paused' ? '⏸' : isFocusPhase(timer) ? '●' : '☕'} ${formatClock(remaining ?? (timer.accumulatedMs + (timer.runningSince ? Date.now() - timer.runningSince : 0)))}`;
  useEffect(() => {
    if (titleText === null) {
      if (baseTitleRef.current !== null) {
        document.title = baseTitleRef.current;
        baseTitleRef.current = null;
      }
      return;
    }
    if (baseTitleRef.current === null) baseTitleRef.current = document.title;
    document.title = `${titleText} · ${baseTitleRef.current}`;
  }, [titleText]);
  useEffect(() => () => {
    if (baseTitleRef.current !== null) document.title = baseTitleRef.current;
  }, []);

  // ── Pure study time: the clock holds while the window is hidden ──────────
  useEffect(() => {
    const apply = () => {
      const state = useStudyStore.getState();
      const hidden = document.visibilityState === 'hidden';
      if (state.settings.pureTime && hidden && isFocusPhase(state.timer)) state.suspend();
      else state.unsuspend();
    };
    apply();
    document.addEventListener('visibilitychange', apply);
    return () => document.removeEventListener('visibilitychange', apply);
  }, [settings.pureTime, timer.phase, timer.status]);

  // ── Silence in focus, talk on the break ──────────────────────────────────
  const inFocus = timer.status === 'running' && isFocusPhase(timer);
  useEffect(() => {
    const voice = useVoiceStore.getState();
    if (!inCall || !settings.autoMuteInFocus) {
      mutedByStudyRef.current = false;
      return;
    }
    if (inFocus && !voice.isMuted) {
      voice.setMuted(true);
      mutedByStudyRef.current = true;
    } else if (!inFocus && mutedByStudyRef.current) {
      mutedByStudyRef.current = false;
      if (voice.isMuted) voice.setMuted(false);
    }
  }, [inFocus, inCall, settings.autoMuteInFocus]);

  // ── Leaving the call forgets the room ────────────────────────────────────
  // Your timer keeps running on its own (the mirror leaves it as it is).
  useEffect(() => {
    if (!inCall) {
      clearRoomEndRetry();
      useStudyPeersStore.getState().clear();
    }
  }, [inCall]);

  // ── Anti-entropy reply when a peer broadcasts a stale pre-end revision ───
  useEffect(() => {
    setStaleRoomResponder(() => shareRoomSession());
    return () => setStaleRoomResponder(null);
  }, []);

  // ── Your timer follows the room session ──────────────────────────────────
  useEffect(() => useStudyPeersStore.subscribe((state, prev) => {
    if (state.room !== prev.room) mirrorRoomToTimer(prev.room, state.room);
  }), []);

  // ── My status, to everyone in the call (voice channels AND DM calls) ─────
  const statusKey = [
    settings.shareStatus, timer.mode, timer.phase, timer.status, timer.phaseSerial,
    timer.suspended, subject, goal, away, callKey, participantKey,
  ].join('§');
  useEffect(() => {
    if (!inCall) return;
    const send = () => {
      const state = useStudyStore.getState();
      const now = Date.now();
      const sharing = state.settings.shareStatus;
      const status: StudyPeerStatus = sharing
        ? {
          mode: state.timer.mode,
          phase: state.timer.phase,
          status: state.timer.status,
          remainingMs: state.timer.status === 'idle' ? null : timerRemainingMs(state.timer, now),
          subject: state.currentSubject,
          goal: state.sessionGoal.trim() || null,
          todayFocusMs: sumFocus(state.sessions, startOfDay(now)),
          away: useStudyPeersStore.getState().away,
        }
        : { mode: 'pomodoro', phase: 'focus', status: 'idle', remainingMs: null, subject: null, goal: null, todayFocusMs: 0, away: null };
      publishStudy(getActiveRoom(), encodeStudyStatus(status));
    };
    // A short delay lets a just-joined room finish connecting.
    const first = window.setTimeout(send, 400);
    const heartbeat = window.setInterval(send, HEARTBEAT_MS);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(heartbeat);
    };
  }, [statusKey, inCall]);

  // ── The room session reaches everyone in the call ────────────────────────
  // Whoever holds a session sends it when the people in the call change (a
  // short random delay spreads the copies) and every 30 s, so someone who
  // joins or missed a message catches up. After a session ends (`roomRev > 0`
  // and `!hasRoom`), also share the ended tombstone once when participants
  // change so a reconnecting peer exits cleanly without waiting for a heartbeat.
  useEffect(() => {
    if (!inCall) return;
    if (!hasRoom) {
      if (roomRev === 0) return;
      const once = window.setTimeout(() => shareRoomSession(), 200 + Math.random() * 400);
      return () => window.clearTimeout(once);
    }
    const first = window.setTimeout(() => shareRoomSession(), 200 + Math.random() * 700);
    const heartbeat = window.setInterval(() => shareRoomSession(), HEARTBEAT_MS);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(heartbeat);
    };
  }, [inCall, hasRoom, roomRev, participantKey]);

  // The shared radio travels the same way (studyRadioSync.ts).
  useEffect(() => {
    if (!inCall || !hasRadio) return;
    const first = window.setTimeout(() => shareRadio(), 200 + Math.random() * 700);
    const heartbeat = window.setInterval(() => shareRadio(), HEARTBEAT_MS);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(heartbeat);
    };
  }, [inCall, hasRadio, participantKey]);

  // A solo pomodoro you actively started before joining a call becomes the
  // room's, unless the call already had a room session (running or ended).
  // Never auto-resurrect a paused timer, an expired persisted timer, or a
  // timer inherited from a previous group call.
  useEffect(() => {
    if (!inCall) return;
    const id = window.setTimeout(() => {
      offerRadioToRoom();
      const { timer: mine } = useStudyStore.getState();
      const peers = useStudyPeersStore.getState();
      const remainingMs = timerRemainingMs(mine, Date.now());
      if (
        peers.room
        || peers.roomRev > 0
        || mine.mode !== 'pomodoro'
        || mine.status !== 'running'
        || mine.fromRoom
        || !remainingMs
        || !inStudyRoom()
      ) return;
      startStudyTimer();
    }, ROOM_DISCOVERY_MS);
    return () => window.clearTimeout(id);
  }, [inCall]);

  // ── "Studying" as your activity, for the whole space to see ──────────────
  const phaseLabel = timer.mode === 'pomodoro' ? t(`phase.${timer.phase}`) : t(`mode.${timer.mode}`);
  const presenceName = settings.shareStatus && timer.status !== 'idle'
    ? t(hasRoom ? 'presence.group' : 'presence.solo', { phase: phaseLabel })
    : null;
  const presenceSinceRef = useRef<number | null>(null);
  useEffect(() => {
    const activity = useActivityStore.getState();
    if (!presenceName) {
      presenceSinceRef.current = null;
      activity.setStudyActivity(null);
      return;
    }
    presenceSinceRef.current ??= Date.now();
    activity.setStudyActivity({ type: 'playing', name: presenceName, timestamps: { start: presenceSinceRef.current } });
  }, [presenceName]);

  return <StudyRadioPlayer />;
}

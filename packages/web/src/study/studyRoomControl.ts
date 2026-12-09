import { getActiveRoom } from '../hooks/useLiveKit';
import { useVoiceStore } from '../stores/voiceStore';
import { useStudyStore, timerRemainingMs } from '../stores/studyStore';
import { publishStudy, useStudyPeersStore } from './studyChannel';
import {
  encodeRoomMessage,
  pauseRoom,
  resumeRoom,
  roomElapsedMs,
  skipRoom,
  startRoom,
  type RoomSession,
} from './studyRoom';
import type { PhaseLengths, StudySettings } from './studyModel';

/**
 * The timer actions every study surface uses (the dock, the study page, the
 * always-on-top window, the call bar and the call-stage HUD). In a call they
 * act on the room session, so the whole call shares one pomodoro; alone they
 * act on your own timer.
 */

function myIdentity(): string | null {
  return getActiveRoom()?.localParticipant.identity ?? null;
}

/** Whether timer actions go to the room session: you are connected to a call. */
export function inStudyRoom(): boolean {
  const voice = useVoiceStore.getState();
  return (voice.currentVoiceChannelId !== null || voice.activeDmCall !== null) && myIdentity() !== null;
}

function lengthsOf(settings: StudySettings): PhaseLengths {
  return {
    focusMinutes: settings.focusMinutes,
    shortBreakMinutes: settings.shortBreakMinutes,
    longBreakMinutes: settings.longBreakMinutes,
    roundsBeforeLongBreak: settings.roundsBeforeLongBreak,
  };
}

const END_RETRY_MS = 600;
let endRetryTimer: ReturnType<typeof setTimeout> | null = null;

/** Cancels any pending redundant `ended` re-broadcast (e.g. on call leave or new session). */
export function clearRoomEndRetry(): void {
  if (endRetryTimer !== null) {
    clearTimeout(endRetryTimer);
    endRetryTimer = null;
  }
}

/** Holds a new revision of the session locally and sends it to the call. */
function commit(next: Omit<RoomSession, 'rev' | 'by'> | null, now: number): void {
  const me = myIdentity();
  if (!me) return;
  clearRoomEndRetry();
  const peers = useStudyPeersStore.getState();
  const rev = peers.roomRev + 1;
  const room = next ? { ...next, rev, by: me } : null;
  peers.setRoom(room, rev, me);
  publishStudy(getActiveRoom(), encodeRoomMessage(room, rev, me, now));
  if (!room) {
    // Send one redundant ended tombstone shortly after in case of transient
    // LiveKit data-channel loss so remote peers never stay stuck in group mode.
    endRetryTimer = setTimeout(() => {
      endRetryTimer = null;
      const latest = useStudyPeersStore.getState();
      if (latest.room === null && latest.roomRev === rev && inStudyRoom()) {
        publishStudy(getActiveRoom(), encodeRoomMessage(null, rev, me, Date.now()));
      }
    }, END_RETRY_MS);
  }
}

/** Sends the session (or its ended tombstone) as held, for latecomers, heartbeats and anti-entropy replies. */
export function shareRoomSession(now = Date.now()): void {
  const { room, roomRev, roomBy } = useStudyPeersStore.getState();
  if (!myIdentity()) return;
  if (!room && roomRev === 0) return;
  publishStudy(getActiveRoom(), encodeRoomMessage(room, roomRev, roomBy, now));
}

export function startStudyTimer(now = Date.now()): void {
  if (!inStudyRoom()) {
    useStudyStore.getState().start(now);
    return;
  }
  const { room } = useStudyPeersStore.getState();
  if (room) {
    if (!room.running) commit(resumeRoom(room, now), now);
    return;
  }
  // A pomodoro you already had going becomes the room's, from where it is.
  const { timer, settings } = useStudyStore.getState();
  const from = timer.mode === 'pomodoro' && timer.status !== 'idle'
    ? { phase: timer.phase, remainingMs: timerRemainingMs(timer, now) ?? 0, round: timer.completedRounds }
    : undefined;
  commit(startRoom(lengthsOf(settings), now, from), now);
}

export function pauseStudyTimer(now = Date.now()): void {
  const { room } = useStudyPeersStore.getState();
  if (inStudyRoom() && room) {
    if (room.running) commit(pauseRoom(room, now), now);
    return;
  }
  useStudyStore.getState().pause(now);
}

export function isStudyTimerRunning(): boolean {
  const { room } = useStudyPeersStore.getState();
  if (inStudyRoom() && room) return room.running;
  return useStudyStore.getState().timer.status === 'running';
}

export function toggleStudyTimer(now = Date.now()): void {
  if (isStudyTimerRunning()) pauseStudyTimer(now);
  else startStudyTimer(now);
}

export function skipStudyPhase(now = Date.now()): void {
  const { room } = useStudyPeersStore.getState();
  if (inStudyRoom() && room) {
    commit(skipRoom(room, now), now);
    return;
  }
  useStudyStore.getState().skip(now);
}

/** Alone: resets your timer. In a call: ends the room session for everyone (and always clears local room/timer state). */
export function resetStudyTimer(now = Date.now()): void {
  const peers = useStudyPeersStore.getState();
  if (peers.room) {
    if (inStudyRoom()) {
      commit(null, now);
    } else {
      // LiveKit may be transiently reconnecting or detached: still clear the
      // local room session so the user is never trapped in group study mode.
      clearRoomEndRetry();
      peers.setRoom(null, peers.roomRev + 1, peers.roomBy || 'local');
    }
    if (useStudyStore.getState().timer.status !== 'idle') {
      useStudyStore.getState().reset(now);
    }
    return;
  }
  useStudyStore.getState().reset(now);
}

/**
 * Keeps your timer on the room session (StudyController subscribes it to the
 * peers store). A session that ended while you are still in the call resets
 * your timer; leaving the call leaves your timer running on its own.
 */
export function mirrorRoomToTimer(prev: RoomSession | null, next: RoomSession | null, now = Date.now()): void {
  const study = useStudyStore.getState();
  if (!next) {
    if (prev && inStudyRoom()) study.reset(now);
    return;
  }
  // Same revision, new phase or round: the phase ran out on its own.
  const completed = !!prev && prev.rev === next.rev && (prev.phase !== next.phase || prev.round !== next.round);
  study.mirrorRoom(
    { phase: next.phase, running: next.running, targetMs: next.targetMs, elapsedMs: roomElapsedMs(next, now), round: next.round },
    completed,
    now,
  );
}

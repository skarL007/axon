import { clampMinutes, nextPhase, phaseDurationMs, type PhaseLengths, type StudyPhase } from './studyModel';

/**
 * The room session: one pomodoro the whole call shares. Anyone in the call can
 * start, pause, resume, skip or end it; every change carries a revision, and
 * the highest revision wins (ties go to the larger identity), so concurrent
 * clicks settle on one state everywhere without a leader. Phases then advance
 * on every client by the same rule (the session carries its own lengths), so
 * only actions travel, never ticks.
 *
 * Times travel as "ms remaining", not epoch values, so a peer's clock offset
 * never shifts the shared timer (the same rule as `study_status`).
 */
export interface RoomSession {
  rev: number;
  /** Identity of whoever made the change this revision holds. */
  by: string;
  phase: StudyPhase;
  running: boolean;
  targetMs: number;
  /** Running: local epoch ms the phase ends. */
  endsAt: number;
  /** Paused: ms left in the phase. */
  remainingMs: number;
  /** Focus rounds finished in this session. */
  round: number;
  lengths: PhaseLengths;
}

export interface StudyRoomMessage {
  type: 'study_room';
  v: 1;
  rev: number;
  /** Who made the change (copies sent by others keep it). */
  by: string;
  state: 'running' | 'paused' | 'ended';
  phase: StudyPhase;
  targetMs: number;
  remainingMs: number;
  round: number;
  lengths: PhaseLengths;
}

const PHASES: readonly StudyPhase[] = ['focus', 'shortBreak', 'longBreak'];
const MAX_PHASE_MS = 4 * 3_600_000;
/** Phases a client may catch up on in one go (a laptop waking from sleep). */
const MAX_CATCH_UP = 64;

export function roomRemainingMs(room: RoomSession, now: number): number {
  return room.running ? Math.max(0, room.endsAt - now) : room.remainingMs;
}

export function roomElapsedMs(room: RoomSession, now: number): number {
  return Math.max(0, room.targetMs - roomRemainingMs(room, now));
}

/** Whether a change (`rev` made by `author`) beats what this client holds. */
export function isNewerRoomRevision(rev: number, author: string, heldRev: number, heldBy: string): boolean {
  return rev > heldRev || (rev === heldRev && author > heldBy);
}

/**
 * Runs the session forward to `now`: each phase that has ended starts the
 * next one at the moment it ended. Returns the phases that ended, oldest first.
 */
export function advanceRoom(room: RoomSession, now: number): { room: RoomSession; ended: StudyPhase[] } {
  if (!room.running || now < room.endsAt) return { room, ended: [] };
  const ended: StudyPhase[] = [];
  let next = room;
  while (next.running && now >= next.endsAt && ended.length < MAX_CATCH_UP) {
    ended.push(next.phase);
    const round = next.phase === 'focus' ? next.round + 1 : next.round;
    const phase = nextPhase(next.phase, round, next.lengths);
    const targetMs = phaseDurationMs(phase, next.lengths);
    next = { ...next, phase, round, targetMs, endsAt: next.endsAt + targetMs, remainingMs: targetMs };
  }
  return { room: next, ended };
}

/** A new session: focus from the top, or from where a running timer is. */
export function startRoom(
  lengths: PhaseLengths,
  now: number,
  from?: { phase: StudyPhase; remainingMs: number; round: number },
): Omit<RoomSession, 'rev' | 'by'> {
  const phase = from?.phase ?? 'focus';
  const targetMs = phaseDurationMs(phase, lengths);
  const remainingMs = Math.max(1, Math.min(targetMs, from?.remainingMs ?? targetMs));
  return { phase, running: true, targetMs, endsAt: now + remainingMs, remainingMs, round: Math.max(0, from?.round ?? 0), lengths };
}

export function pauseRoom(room: RoomSession, now: number): Omit<RoomSession, 'rev' | 'by'> {
  return { ...room, running: false, remainingMs: roomRemainingMs(room, now) };
}

export function resumeRoom(room: RoomSession, now: number): Omit<RoomSession, 'rev' | 'by'> {
  return { ...room, running: true, endsAt: now + room.remainingMs };
}

/** Ends the phase now; skipping a focus phase still counts the round. */
export function skipRoom(room: RoomSession, now: number): Omit<RoomSession, 'rev' | 'by'> {
  const round = room.phase === 'focus' ? room.round + 1 : room.round;
  const phase = nextPhase(room.phase, round, room.lengths);
  const targetMs = phaseDurationMs(phase, room.lengths);
  return { ...room, phase, round, targetMs, running: true, endsAt: now + targetMs, remainingMs: targetMs };
}

export function encodeRoomMessage(room: RoomSession | null, rev: number, by: string, now: number): Uint8Array<ArrayBuffer> {
  const message: StudyRoomMessage = room
    ? {
      type: 'study_room',
      v: 1,
      rev,
      by,
      state: room.running ? 'running' : 'paused',
      phase: room.phase,
      targetMs: room.targetMs,
      remainingMs: roomRemainingMs(room, now),
      round: room.round,
      lengths: room.lengths,
    }
    : {
      type: 'study_room',
      v: 1,
      rev,
      by,
      state: 'ended',
      phase: 'focus',
      targetMs: 1,
      remainingMs: 0,
      round: 0,
      lengths: { focusMinutes: 25, shortBreakMinutes: 5, longBreakMinutes: 15, roundsBeforeLongBreak: 4 },
    };
  // Copied through Uint8Array.from so the buffer is a plain ArrayBuffer,
  // which LiveKit's publishData requires (see streamWatchProtocol.ts).
  return Uint8Array.from(new TextEncoder().encode(JSON.stringify(message)));
}

function wholeIn(value: unknown, min: number, max: number): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, Math.round(value))) : null;
}

/** Validates a decoded `study_room` object; anything malformed is null. */
export function parseRoomMessage(v: Record<string, unknown>): StudyRoomMessage | null {
  if (v.type !== 'study_room') return null;
  const rev = wholeIn(v.rev, 0, Number.MAX_SAFE_INTEGER);
  const state = v.state === 'running' || v.state === 'paused' || v.state === 'ended' ? v.state : null;
  const phase = PHASES.find((p) => p === v.phase);
  const targetMs = wholeIn(v.targetMs, 1, MAX_PHASE_MS);
  const remainingMs = wholeIn(v.remainingMs, 0, MAX_PHASE_MS);
  const round = wholeIn(v.round, 0, 999);
  const raw = typeof v.lengths === 'object' && v.lengths !== null ? (v.lengths as Record<string, unknown>) : null;
  if (rev === null || !state || !phase || targetMs === null || remainingMs === null || round === null || !raw) return null;
  const lengths: PhaseLengths = {
    focusMinutes: clampMinutes(Number(raw.focusMinutes)),
    shortBreakMinutes: clampMinutes(Number(raw.shortBreakMinutes), 1, 60),
    longBreakMinutes: clampMinutes(Number(raw.longBreakMinutes), 1, 90),
    roundsBeforeLongBreak: clampMinutes(Number(raw.roundsBeforeLongBreak), 1, 12),
  };
  const by = typeof v.by === 'string' ? v.by.slice(0, 256) : '';
  return { type: 'study_room', v: 1, rev, by, state, phase, targetMs, remainingMs: Math.min(remainingMs, targetMs), round, lengths };
}

/** Who made a change: the author it names, else whoever sent it. */
export function changeAuthor(by: string, sender: string): string {
  return by || sender;
}

/** The session a message describes, as seen from this client at `now`. */
export function roomFromMessage(msg: StudyRoomMessage, sender: string, now: number): RoomSession | null {
  if (msg.state === 'ended') return null;
  const running = msg.state === 'running';
  return {
    rev: msg.rev,
    by: changeAuthor(msg.by, sender),
    phase: msg.phase,
    running,
    targetMs: msg.targetMs,
    endsAt: now + msg.remainingMs,
    remainingMs: msg.remainingMs,
    round: msg.round,
    lengths: msg.lengths,
  };
}

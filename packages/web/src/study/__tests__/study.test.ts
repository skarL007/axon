import { describe, it, expect, beforeEach } from 'vitest';
import {
  DEFAULT_STUDY_SETTINGS,
  MINUTE_MS,
  addDays,
  computeStreak,
  formatClock,
  lastDays,
  nextPhase,
  type StudySession,
} from '../studyModel';
import { encodeStudyStatus, parseStudyMessage, receiveStudyMessage, useStudyPeersStore } from '../studyChannel';
import {
  advanceRoom,
  encodeRoomMessage,
  isNewerRoomRevision,
  pauseRoom,
  resumeRoom,
  roomRemainingMs,
  skipRoom,
  startRoom,
  type RoomSession,
} from '../studyRoom';
import { useStudyStore, timerRemainingMs } from '../../stores/studyStore';

const LENGTHS = { focusMinutes: 25, shortBreakMinutes: 5, longBreakMinutes: 15, roundsBeforeLongBreak: 4 };

function room(rev: number, by: string, now: number, patch: Partial<RoomSession> = {}): RoomSession {
  return { ...startRoom(LENGTHS, now), rev, by, ...patch };
}

function session(end: number, minutes: number): StudySession {
  return { id: String(end), start: end - minutes * MINUTE_MS, end, focusMs: minutes * MINUTE_MS, subject: null, mode: 'pomodoro', completed: true };
}

// Noon, so adding or removing whole days never crosses midnight by DST.
const NOW = new Date(2026, 9, 20, 12, 0, 0).getTime();
const day = (offset: number) => addDays(NOW, offset) + 12 * 3_600_000;

describe('studyModel', () => {
  it('cycles focus, short breaks and a long break every N rounds', () => {
    const s = { ...DEFAULT_STUDY_SETTINGS, roundsBeforeLongBreak: 4 };
    expect(nextPhase('focus', 1, s)).toBe('shortBreak');
    expect(nextPhase('focus', 3, s)).toBe('shortBreak');
    expect(nextPhase('focus', 4, s)).toBe('longBreak');
    expect(nextPhase('shortBreak', 1, s)).toBe('focus');
    expect(nextPhase('longBreak', 4, s)).toBe('focus');
  });

  it('formats the clock with hours only when needed', () => {
    expect(formatClock(25 * MINUTE_MS)).toBe('25:00');
    expect(formatClock(59_001)).toBe('01:00');
    expect(formatClock(90 * MINUTE_MS)).toBe('1:30:00');
    expect(formatClock(-5)).toBe('00:00');
  });

  it('totals the last days, oldest first, today last', () => {
    const days = lastDays([session(day(0), 30), session(day(-2), 50), session(day(-2), 10)], NOW, 3);
    expect(days.map((d) => d.focusMs / MINUTE_MS)).toEqual([60, 0, 30]);
  });

  it('counts a streak and forgives one missed day a week', () => {
    // Studied 5 days ago, 4, 3, missed 2 days ago, studied yesterday and today.
    const sessions = [-5, -4, -3, -1, 0].map((o) => session(day(o), 30));
    const streak = computeStreak(sessions, NOW, 25);
    expect(streak.current).toBe(5);
    expect(streak.restDaysUsed).toBe(1);
  });

  it('breaks the streak after two missed days in a row', () => {
    const sessions = [-6, -5, -2, -1].map((o) => session(day(o), 30));
    expect(computeStreak(sessions, NOW, 25).current).toBe(2);
    expect(computeStreak(sessions, NOW, 25).best).toBe(2);
  });

  it('does not count days under the minimum, and today never breaks it early', () => {
    const sessions = [session(day(-2), 30), session(day(-1), 30), session(day(0), 5)];
    expect(computeStreak(sessions, NOW, 25).current).toBe(2);
  });
});

describe('studyChannel', () => {
  beforeEach(() => useStudyPeersStore.getState().clear());

  it('round-trips a status and drops foreign or malformed payloads', () => {
    const payload = encodeStudyStatus({
      mode: 'pomodoro', phase: 'focus', status: 'running', remainingMs: 60_000,
      subject: 'Cálculo', goal: 'cap. 3', todayFocusMs: 1_800_000, away: null,
    });
    const parsed = parseStudyMessage(payload);
    expect(parsed).toMatchObject({ type: 'study_status', subject: 'Cálculo', todayFocusMs: 1_800_000 });
    expect(parseStudyMessage(new TextEncoder().encode('{"type":"deafen"}'))).toBeNull();
    expect(parseStudyMessage(new TextEncoder().encode('{"type":"study_status","mode":"x"}'))).toBeNull();
    expect(parseStudyMessage(new TextEncoder().encode('not json'))).toBeNull();
  });

  it('clamps text and rejects an unknown away reason', () => {
    const raw = { type: 'study_status', v: 1, mode: 'stopwatch', phase: 'focus', status: 'idle', remainingMs: null, subject: 'x'.repeat(500), goal: null, todayFocusMs: -4, away: 'hacked' };
    const parsed = parseStudyMessage(new TextEncoder().encode(JSON.stringify(raw)));
    expect(parsed && parsed.type === 'study_status' && parsed.subject?.length).toBe(80);
    expect(parsed && parsed.type === 'study_status' && parsed.away).toBeNull();
    expect(parsed && parsed.type === 'study_status' && parsed.todayFocusMs).toBe(0);
  });

  it('holds the newest revision of the room session and ignores stale copies', () => {
    const now = Date.now();
    expect(receiveStudyMessage(encodeRoomMessage(room(2, 'b', now), 2, 'b', now), 'b')).toBe(true);
    expect(useStudyPeersStore.getState().room?.by).toBe('b');
    // An older revision arrives late: dropped.
    receiveStudyMessage(encodeRoomMessage(room(1, 'a', now, { phase: 'shortBreak' }), 1, 'a', now), 'a');
    expect(useStudyPeersStore.getState().room?.phase).toBe('focus');
    // The session ends at revision 3; a late copy of revision 2 cannot revive it.
    receiveStudyMessage(encodeRoomMessage(null, 3, 'c', now), 'c');
    expect(useStudyPeersStore.getState().room).toBeNull();
    receiveStudyMessage(encodeRoomMessage(room(2, 'b', now), 2, 'b', now), 'b');
    expect(useStudyPeersStore.getState().room).toBeNull();
  });

  it('keeps the author of a change when someone else re-sends it', () => {
    const now = Date.now();
    receiveStudyMessage(encodeRoomMessage(room(5, 'amy', now), 5, 'amy', now), 'amy');
    // A heartbeat copy from a peer with a larger identity changes nothing.
    receiveStudyMessage(encodeRoomMessage(room(5, 'amy', now), 5, 'amy', now), 'zed');
    expect(useStudyPeersStore.getState()).toMatchObject({ roomRev: 5, roomBy: 'amy' });
    expect(useStudyPeersStore.getState().room?.by).toBe('amy');
  });

  it('shares the radio: the newest change wins, and a link carries its position', () => {
    const msg = (rev: number, by: string, station: string, extra: Record<string, unknown> = {}) =>
      new TextEncoder().encode(JSON.stringify({ type: 'study_radio', v: 1, rev, by, station, customVideoId: null, playing: true, positionSec: null, ...extra }));
    receiveStudyMessage(msg(1, 'bob', 'jazz'), 'bob');
    expect(useStudyStore.getState().radio).toMatchObject({ station: 'jazz', playing: true });
    receiveStudyMessage(msg(2, 'amy', 'custom', { customVideoId: 'dQw4w9WgXcQ', positionSec: 42 }), 'amy');
    expect(useStudyStore.getState().radio).toMatchObject({ station: 'custom', customVideoId: 'dQw4w9WgXcQ' });
    expect(useStudyPeersStore.getState().radioSeek?.positionSec).toBe(42);
    receiveStudyMessage(msg(1, 'zed', 'piano'), 'zed');
    expect(useStudyStore.getState().radio.station).toBe('custom');
    // A link without a valid id is dropped.
    expect(parseStudyMessage(msg(3, 'amy', 'custom', { customVideoId: 'not an id' }))).toBeNull();
    useStudyStore.getState().setRadio({ playing: false });
  });

  it('breaks a tie between two changes of the same revision by identity', () => {
    expect(isNewerRoomRevision(4, 'zed', 4, 'amy')).toBe(true);
    expect(isNewerRoomRevision(4, 'amy', 4, 'zed')).toBe(false);
    expect(isNewerRoomRevision(5, 'amy', 4, 'zed')).toBe(true);
  });

  it('rejects a malformed room message', () => {
    const bad = { type: 'study_room', v: 1, rev: 1, state: 'running', phase: 'nap', targetMs: 1, remainingMs: 0, round: 0, lengths: LENGTHS };
    expect(parseStudyMessage(new TextEncoder().encode(JSON.stringify(bad)))).toBeNull();
    expect(parseStudyMessage(new TextEncoder().encode(JSON.stringify({ ...bad, phase: 'focus', lengths: null })))).toBeNull();
  });
});

describe('studyRoom', () => {
  it('advances through focus, breaks and the long break by the session lengths', () => {
    const t0 = 10_000_000;
    let r: RoomSession = room(1, 'a', t0);
    let step = advanceRoom(r, t0 + 25 * MINUTE_MS);
    expect(step.ended).toEqual(['focus']);
    expect(step.room).toMatchObject({ phase: 'shortBreak', round: 1, rev: 1 });
    // Asleep through the break and the next focus: both are caught up on.
    step = advanceRoom(step.room, t0 + 55 * MINUTE_MS);
    expect(step.ended).toEqual(['shortBreak', 'focus']);
    expect(step.room).toMatchObject({ phase: 'shortBreak', round: 2 });
    r = { ...step.room, round: 3, phase: 'focus' };
    expect(skipRoom(r, t0).phase).toBe('longBreak');
  });

  it('pauses and resumes without losing time', () => {
    const t0 = 20_000_000;
    const r = room(1, 'a', t0);
    const paused = { ...pauseRoom(r, t0 + 10 * MINUTE_MS), rev: 2, by: 'a' };
    expect(roomRemainingMs(paused, t0 + 60 * MINUTE_MS)).toBe(15 * MINUTE_MS);
    expect(advanceRoom(paused, t0 + 60 * MINUTE_MS).ended).toEqual([]);
    const resumed = { ...resumeRoom(paused, t0 + 60 * MINUTE_MS), rev: 3, by: 'b' };
    expect(roomRemainingMs(resumed, t0 + 61 * MINUTE_MS)).toBe(14 * MINUTE_MS);
  });

  it('starts from a pomodoro already running', () => {
    const t0 = 30_000_000;
    const r = startRoom(LENGTHS, t0, { phase: 'focus', remainingMs: 7 * MINUTE_MS, round: 2 });
    expect(r).toMatchObject({ phase: 'focus', round: 2, targetMs: 25 * MINUTE_MS });
    expect(r.endsAt - t0).toBe(7 * MINUTE_MS);
  });
});

describe('studyStore timer', () => {
  beforeEach(() => {
    useStudyStore.setState({ sessions: [], tasks: [], currentTaskId: null });
    useStudyStore.getState().updateSettings({ ...DEFAULT_STUDY_SETTINGS, autoStartBreaks: true, autoStartFocus: false });
    useStudyStore.getState().setMode('pomodoro', 0);
  });

  it('runs a focus round to its end, logs it and starts the break', () => {
    const t0 = 1_000_000;
    const store = useStudyStore.getState();
    store.addTask('Lista 1', 2);
    store.start(t0);
    expect(timerRemainingMs(useStudyStore.getState().timer, t0 + 60_000)).toBe(24 * MINUTE_MS);
    useStudyStore.getState().completePhase(t0 + 25 * MINUTE_MS);
    const state = useStudyStore.getState();
    expect(state.sessions).toHaveLength(1);
    expect(state.sessions[0]?.focusMs).toBe(25 * MINUTE_MS);
    expect(state.timer.phase).toBe('shortBreak');
    expect(state.timer.status).toBe('running');
    expect(state.tasks[0]?.spent).toBe(1);
  });

  it('excludes paused time and suspended (hidden) time', () => {
    const t0 = 2_000_000;
    const s = useStudyStore.getState();
    s.start(t0);
    s.pause(t0 + 5 * MINUTE_MS);
    useStudyStore.getState().resume(t0 + 15 * MINUTE_MS);
    useStudyStore.getState().suspend(t0 + 20 * MINUTE_MS);
    useStudyStore.getState().unsuspend(t0 + 30 * MINUTE_MS);
    useStudyStore.getState().reset(t0 + 32 * MINUTE_MS);
    const logged = useStudyStore.getState().sessions[0];
    expect(logged?.focusMs).toBe(12 * MINUTE_MS);
    expect(logged?.completed).toBe(false);
  });

  it('mirrors a room session without logging the time before joining', () => {
    const t0 = 3_000_000;
    const mirror = (phase: 'focus' | 'shortBreak', running: boolean, elapsedMs: number, round: number, completed: boolean, now: number) =>
      useStudyStore.getState().mirrorRoom({ phase, running, targetMs: (phase === 'focus' ? 25 : 5) * MINUTE_MS, elapsedMs, round }, completed, now);
    mirror('focus', true, 15 * MINUTE_MS, 1, false, t0);
    expect(timerRemainingMs(useStudyStore.getState().timer, t0)).toBe(10 * MINUTE_MS);
    // Someone pauses for 5 minutes, then resumes: the same phase, your stretch kept.
    mirror('focus', false, 17 * MINUTE_MS, 1, false, t0 + 2 * MINUTE_MS);
    mirror('focus', true, 17 * MINUTE_MS, 1, false, t0 + 7 * MINUTE_MS);
    // The focus runs out: logged as completed, only the part you were there for.
    mirror('shortBreak', true, 0, 2, true, t0 + 15 * MINUTE_MS);
    const [logged] = useStudyStore.getState().sessions;
    expect(logged?.focusMs).toBe(10 * MINUTE_MS);
    expect(logged?.completed).toBe(true);
    expect(useStudyStore.getState().timer).toMatchObject({ phase: 'shortBreak', status: 'running', completedRounds: 2 });
  });
});

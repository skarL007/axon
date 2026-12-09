/**
 * Study mode: the pure model behind the timer, the session log and the
 * metrics. No React, no storage, no clock: every function takes `now`, so the
 * store, the controller and the tests share one definition of a day, a streak
 * and a phase.
 */

export type StudyTimerMode = 'pomodoro' | 'countdown' | 'stopwatch';
export type StudyPhase = 'focus' | 'shortBreak' | 'longBreak';
export type StudyStatus = 'idle' | 'running' | 'paused';

/**
 * How the room session shows over the call stage. Each person picks their
 * own; the time is the same for everyone (the session is shared).
 */
export const STUDY_HUD_STYLES = ['capsule', 'minimal', 'dial', 'bar', 'hidden'] as const;
export type StudyHudStyle = (typeof STUDY_HUD_STYLES)[number];
export const STUDY_HUD_POSITIONS = ['topLeft', 'top', 'topRight', 'bottomLeft', 'bottomRight'] as const;
export type StudyHudPosition = (typeof STUDY_HUD_POSITIONS)[number];

export interface StudySettings {
  focusMinutes: number;
  shortBreakMinutes: number;
  longBreakMinutes: number;
  /** A long break comes after this many focus rounds. */
  roundsBeforeLongBreak: number;
  autoStartBreaks: boolean;
  autoStartFocus: boolean;
  /** Minutes for the plain countdown timer. */
  countdownMinutes: number;
  /** Daily focus goal, in minutes. */
  dailyGoalMinutes: number;
  /** A day counts toward the streak from this many focus minutes. */
  streakMinimumMinutes: number;
  chime: boolean;
  chimeVolume: number;
  notifications: boolean;
  /** Mute the microphone during focus in a call, unmute it on breaks. */
  autoMuteInFocus: boolean;
  /**
   * "Pure study time" (순공시간): the clock stops while the window is hidden
   * during focus, so only time actually spent here counts.
   */
  pureTime: boolean;
  /** Share your study status with the people in your call. */
  shareStatus: boolean;
  /** The look of the room session over the call stage. */
  hudStyle: StudyHudStyle;
  /** Where it sits (the bar style always runs along the top). */
  hudPosition: StudyHudPosition;
}

export const DEFAULT_STUDY_SETTINGS: StudySettings = {
  focusMinutes: 25,
  shortBreakMinutes: 5,
  longBreakMinutes: 15,
  roundsBeforeLongBreak: 4,
  autoStartBreaks: true,
  autoStartFocus: false,
  countdownMinutes: 45,
  dailyGoalMinutes: 120,
  streakMinimumMinutes: 25,
  chime: true,
  chimeVolume: 60,
  notifications: true,
  autoMuteInFocus: false,
  pureTime: false,
  shareStatus: true,
  hudStyle: 'capsule',
  hudPosition: 'top',
};

/** Classic presets, from the short sprint to the long deep-work block. */
export const STUDY_PRESETS = [
  { id: 'classic', focus: 25, short: 5, long: 15, rounds: 4 },
  { id: 'deep', focus: 50, short: 10, long: 30, rounds: 3 },
  { id: 'ultradian', focus: 90, short: 20, long: 30, rounds: 2 },
  { id: 'sprint', focus: 15, short: 3, long: 10, rounds: 4 },
] as const;
export type StudyPresetId = (typeof STUDY_PRESETS)[number]['id'];

/** One finished stretch of focus, kept for the metrics. */
export interface StudySession {
  id: string;
  /** Epoch ms when the stretch began and ended. */
  start: number;
  end: number;
  /** Time actually counted (pauses and hidden time in pure mode excluded). */
  focusMs: number;
  subject: string | null;
  mode: StudyTimerMode;
  /** True when a pomodoro or countdown ran to its end. */
  completed: boolean;
}

export const MINUTE_MS = 60_000;
export const DAY_MS = 86_400_000;
/** Sessions shorter than this are noise (a start clicked by mistake). */
export const MIN_LOGGED_SESSION_MS = MINUTE_MS;
/** Older sessions are pruned so localStorage stays small. */
export const SESSION_RETENTION_DAYS = 400;

export function clampMinutes(value: number, min = 1, max = 240): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.round(value)));
}

/** The pomodoro lengths a phase needs (a shared room session carries its own). */
export type PhaseLengths = Pick<StudySettings, 'focusMinutes' | 'shortBreakMinutes' | 'longBreakMinutes' | 'roundsBeforeLongBreak'>;

export function phaseDurationMs(phase: StudyPhase, settings: PhaseLengths): number {
  const minutes = phase === 'focus'
    ? settings.focusMinutes
    : phase === 'shortBreak' ? settings.shortBreakMinutes : settings.longBreakMinutes;
  return clampMinutes(minutes) * MINUTE_MS;
}

/** The phase after `phase`, given how many focus rounds are done (including the one just finished). */
export function nextPhase(phase: StudyPhase, completedRounds: number, settings: PhaseLengths): StudyPhase {
  if (phase !== 'focus') return 'focus';
  const every = Math.max(1, settings.roundsBeforeLongBreak);
  return completedRounds > 0 && completedRounds % every === 0 ? 'longBreak' : 'shortBreak';
}

/** Local calendar day key, `YYYY-MM-DD`. */
export function dayKey(epochMs: number): string {
  const d = new Date(epochMs);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

/** Midnight (local) of the day containing `epochMs`. */
export function startOfDay(epochMs: number): number {
  const d = new Date(epochMs);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** Midnight (local) `days` days before the day of `epochMs`. DST-safe. */
export function addDays(epochMs: number, days: number): number {
  const d = new Date(startOfDay(epochMs));
  d.setDate(d.getDate() + days);
  return d.getTime();
}

/** Focus ms per local day. A session is credited to the day it ended. */
export function focusByDay(sessions: readonly StudySession[]): Map<string, number> {
  const byDay = new Map<string, number>();
  for (const s of sessions) {
    const key = dayKey(s.end);
    byDay.set(key, (byDay.get(key) ?? 0) + s.focusMs);
  }
  return byDay;
}

export interface DayTotal {
  key: string;
  start: number;
  focusMs: number;
}

/** The last `count` days, oldest first, today included. */
export function lastDays(sessions: readonly StudySession[], now: number, count: number): DayTotal[] {
  const byDay = focusByDay(sessions);
  const out: DayTotal[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const start = addDays(now, -i);
    const key = dayKey(start);
    out.push({ key, start, focusMs: byDay.get(key) ?? 0 });
  }
  return out;
}

export interface StreakInfo {
  /** Consecutive qualifying days ending today (or yesterday, if today has not qualified yet). */
  current: number;
  best: number;
  /** Rest days used inside the current streak. */
  restDaysUsed: number;
}

/**
 * A forgiving streak. Most daily-check-in streaks are abandoned after the first
 * miss, so one missed day in any 7-day stretch is a rest day and does not
 * break it; two misses in a row, or a second one within the week, do. Rest
 * days do not add to the count. Today never breaks the streak before it ends.
 */
export function computeStreak(sessions: readonly StudySession[], now: number, minimumMinutes: number): StreakInfo {
  const byDay = focusByDay(sessions);
  const minimumMs = Math.max(1, minimumMinutes) * MINUTE_MS;
  const qualifies = (start: number) => (byDay.get(dayKey(start)) ?? 0) >= minimumMs;

  const earliest = sessions.reduce((min, s) => Math.min(min, s.end), now);
  const totalDays = Math.max(1, Math.round((startOfDay(now) - startOfDay(earliest)) / DAY_MS) + 1);

  // Walk forward from the first logged day, carrying the running streak.
  let run = 0;
  let best = 0;
  let restUsed = 0;
  let lastRestIndex = -Infinity;
  let missesInARow = 0;
  for (let i = totalDays - 1; i >= 0; i--) {
    const start = addDays(now, -i);
    const index = totalDays - 1 - i;
    const isToday = i === 0;
    if (qualifies(start)) {
      run += 1;
      missesInARow = 0;
      best = Math.max(best, run);
      continue;
    }
    if (isToday) break;
    missesInARow += 1;
    const restAllowed = run > 0 && missesInARow === 1 && index - lastRestIndex >= 7;
    if (restAllowed) {
      restUsed += 1;
      lastRestIndex = index;
    } else {
      run = 0;
      restUsed = 0;
      lastRestIndex = -Infinity;
    }
  }
  // A rest day at the very end (yesterday missed, today not yet done) still
  // leaves the streak alive; it is broken only once today ends without study.
  return { current: run, best, restDaysUsed: restUsed };
}

export interface SubjectTotal {
  subject: string | null;
  focusMs: number;
  sessions: number;
}

export function focusBySubject(sessions: readonly StudySession[], since: number): SubjectTotal[] {
  const map = new Map<string | null, SubjectTotal>();
  for (const s of sessions) {
    if (s.end < since) continue;
    const entry = map.get(s.subject) ?? { subject: s.subject, focusMs: 0, sessions: 0 };
    entry.focusMs += s.focusMs;
    entry.sessions += 1;
    map.set(s.subject, entry);
  }
  return [...map.values()].sort((a, b) => b.focusMs - a.focusMs);
}

/** Focus per hour of day (0-23) since `since`, to show when you study best. */
export function focusByHour(sessions: readonly StudySession[], since: number): number[] {
  const hours = new Array<number>(24).fill(0);
  for (const s of sessions) {
    if (s.end < since) continue;
    const hour = new Date(s.start).getHours();
    hours[hour] = (hours[hour] ?? 0) + s.focusMs;
  }
  return hours;
}

export function sumFocus(sessions: readonly StudySession[], since: number, until = Infinity): number {
  let total = 0;
  for (const s of sessions) if (s.end >= since && s.end < until) total += s.focusMs;
  return total;
}

/** Minutes and seconds as `MM:SS`, or `H:MM:SS` from an hour up. */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** Whole minutes in `ms`, rounded down. */
export function wholeMinutes(ms: number): number {
  return Math.floor(Math.max(0, ms) / MINUTE_MS);
}

export function pruneSessions(sessions: readonly StudySession[], now: number): StudySession[] {
  const cutoff = now - SESSION_RETENTION_DAYS * DAY_MS;
  return sessions.filter((s) => s.end >= cutoff);
}

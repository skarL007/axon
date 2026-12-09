import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import {
  DEFAULT_STUDY_SETTINGS,
  MIN_LOGGED_SESSION_MS,
  MINUTE_MS,
  STUDY_HUD_POSITIONS,
  STUDY_HUD_STYLES,
  STUDY_PRESETS,
  clampMinutes,
  nextPhase,
  phaseDurationMs,
  pruneSessions,
  type StudyPhase,
  type StudyPresetId,
  type StudySession,
  type StudySettings,
  type StudyStatus,
  type StudyTimerMode,
} from '../study/studyModel';

export interface StudyTask {
  id: string;
  text: string;
  done: boolean;
  /** Pomodoros planned for it. */
  estimate: number;
  /** Focus rounds finished while it was the current task. */
  spent: number;
  createdAt: number;
}

export type RadioStationId = 'lofiGirl' | 'studyWithMe' | 'jazz' | 'piano' | 'asian' | 'rainy' | 'lofiSleep' | 'synthwave' | 'custom';

/**
 * The radio stations: Lofi Girl's 24/7 YouTube live streams (ids as of
 * November 2026). A live id changes when the channel restarts a stream, so
 * the player falls back to the channel's current live stream when an id stops
 * playing, and the page also takes any YouTube link as a custom station.
 */
export const RADIO_STATIONS: { id: Exclude<RadioStationId, 'custom'>; videoId: string }[] = [
  { id: 'lofiGirl', videoId: 'rFZHOHl-L8A' },
  { id: 'studyWithMe', videoId: 'qGohtGC5Rtk' },
  { id: 'jazz', videoId: 'E2vONfzoyRI' },
  { id: 'piano', videoId: 'N0snMcR6aaA' },
  { id: 'asian', videoId: '1Tl2FtV06qo' },
  { id: 'rainy', videoId: 'CwPCy1GLS38' },
  { id: 'lofiSleep', videoId: 'JD-kMIpDfnY' },
  { id: 'synthwave', videoId: '4xDzrJKXOOY' },
];

/** The timer as it runs. Elapsed time = `accumulatedMs` + time since `runningSince`. */
export interface StudyTimerState {
  mode: StudyTimerMode;
  phase: StudyPhase;
  status: StudyStatus;
  /** Phase length; null for the stopwatch. */
  targetMs: number | null;
  accumulatedMs: number;
  /** Epoch ms of the last resume; null while paused or suspended. */
  runningSince: number | null;
  /** Running but held: the window is hidden in pure-time mode. */
  suspended: boolean;
  /** When the current focus stretch began (session log start). */
  stretchStartedAt: number | null;
  /** Elapsed time that is not yours to log (a room timer joined mid-phase). */
  uncountedMs: number;
  completedRounds: number;
  /** Bumped on every phase change, so effects can react to "a phase ended". */
  phaseSerial: number;
  /** True while this timer mirrors a call's shared room session (must not auto-resurrect group study in future calls). */
  fromRoom?: boolean;
}

interface StudyState {
  settings: StudySettings;
  timer: StudyTimerState;
  sessions: StudySession[];
  subjects: string[];
  currentSubject: string | null;
  /** Check-in: what you mean to get done in this sitting. */
  sessionGoal: string;
  tasks: StudyTask[];
  currentTaskId: string | null;
  radio: { station: RadioStationId; customVideoId: string | null; volume: number; playing: boolean; duckInCalls: boolean };

  updateSettings: (patch: Partial<StudySettings>) => void;
  applyPreset: (id: StudyPresetId) => void;
  setMode: (mode: StudyTimerMode, now?: number) => void;
  start: (now?: number) => void;
  pause: (now?: number) => void;
  resume: (now?: number) => void;
  reset: (now?: number) => void;
  skip: (now?: number) => void;
  /** Called by the controller once the running phase has reached its target. */
  completePhase: (now?: number) => void;
  suspend: (now?: number) => void;
  unsuspend: (now?: number) => void;
  /**
   * Mirror the call's room session: your timer runs its phase, so your log,
   * the chime and mic-off-in-focus work as with your own pomodoro.
   * `completed` says the previous phase ran to its end (not skipped).
   */
  mirrorRoom: (room: RoomMirror, completed: boolean, now?: number) => void;
  setCurrentSubject: (subject: string | null) => void;
  addSubject: (subject: string) => void;
  removeSubject: (subject: string) => void;
  setSessionGoal: (goal: string) => void;
  addTask: (text: string, estimate: number) => void;
  toggleTask: (id: string) => void;
  removeTask: (id: string) => void;
  setCurrentTask: (id: string | null) => void;
  clearDoneTasks: () => void;
  addManualSession: (minutes: number, subject: string | null, now?: number) => void;
  deleteSession: (id: string) => void;
  setRadio: (patch: Partial<StudyState['radio']>) => void;
}

/** What the personal timer needs from a room session (see study/studyRoom.ts). */
export interface RoomMirror {
  phase: StudyPhase;
  running: boolean;
  targetMs: number;
  elapsedMs: number;
  round: number;
}

const IDLE_TIMER: StudyTimerState = {
  mode: 'pomodoro',
  phase: 'focus',
  status: 'idle',
  targetMs: null,
  accumulatedMs: 0,
  runningSince: null,
  suspended: false,
  stretchStartedAt: null,
  uncountedMs: 0,
  completedRounds: 0,
  phaseSerial: 0,
  fromRoom: false,
};

const MAX_SUBJECTS = 24;
const MAX_TASKS = 60;
const MAX_TEXT = 120;

function newId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Elapsed time of the running phase at `now`. */
export function timerElapsedMs(timer: StudyTimerState, now: number): number {
  const live = timer.runningSince !== null ? Math.max(0, now - timer.runningSince) : 0;
  return timer.accumulatedMs + live;
}

/** Remaining time at `now`, or null for the stopwatch. */
export function timerRemainingMs(timer: StudyTimerState, now: number): number | null {
  if (timer.targetMs === null) return null;
  return Math.max(0, timer.targetMs - timerElapsedMs(timer, now));
}

/**
 * The phase length to show: the running target, or, before the first start,
 * what the current mode and phase would run for. Null for the stopwatch.
 */
export function displayTargetMs(timer: StudyTimerState, settings: StudySettings): number | null {
  return timer.targetMs ?? targetFor(timer.mode, timer.phase, settings);
}

/** Whether the phase now running counts as study time. */
export function isFocusPhase(timer: StudyTimerState): boolean {
  return timer.mode !== 'pomodoro' || timer.phase === 'focus';
}

function targetFor(mode: StudyTimerMode, phase: StudyPhase, settings: StudySettings): number | null {
  if (mode === 'stopwatch') return null;
  if (mode === 'countdown') return clampMinutes(settings.countdownMinutes, 1, 600) * MINUTE_MS;
  return phaseDurationMs(phase, settings);
}

/** A style or position saved by a newer version falls back to the default. */
function sanitizeSettings(settings: StudySettings): StudySettings {
  return {
    ...settings,
    hudStyle: STUDY_HUD_STYLES.includes(settings.hudStyle) ? settings.hudStyle : DEFAULT_STUDY_SETTINGS.hudStyle,
    hudPosition: STUDY_HUD_POSITIONS.includes(settings.hudPosition) ? settings.hudPosition : DEFAULT_STUDY_SETTINGS.hudPosition,
  };
}

export const useStudyStore = create<StudyState>()(
  persist(
    (set, get) => {
      /** Logs the focus stretch that is ending, if it was long enough to count. */
      const logStretch = (now: number, completed: boolean): StudySession[] => {
        const { timer, sessions, currentSubject } = get();
        if (!isFocusPhase(timer) || timer.status === 'idle' || timer.stretchStartedAt === null) return sessions;
        const focusMs = Math.max(0, timerElapsedMs(timer, now) - timer.uncountedMs);
        if (focusMs < MIN_LOGGED_SESSION_MS) return sessions;
        const session: StudySession = {
          id: newId(),
          start: timer.stretchStartedAt,
          end: now,
          focusMs,
          subject: currentSubject,
          mode: timer.mode,
          completed,
        };
        return pruneSessions([...sessions, session], now);
      };

      /** Credits a finished focus round to the current task. */
      const creditTask = (): StudyTask[] => {
        const { tasks, currentTaskId } = get();
        if (!currentTaskId) return tasks;
        return tasks.map((task) => (task.id === currentTaskId ? { ...task, spent: task.spent + 1 } : task));
      };

      const startPhase = (phase: StudyPhase, run: boolean, now: number, extra: Partial<StudyTimerState> = {}) => {
        const { timer, settings } = get();
        set({
          timer: {
            ...timer,
            phase,
            status: run ? 'running' : 'idle',
            targetMs: targetFor(timer.mode, phase, settings),
            accumulatedMs: 0,
            runningSince: run ? now : null,
            suspended: false,
            stretchStartedAt: run ? now : null,
            uncountedMs: 0,
            phaseSerial: timer.phaseSerial + 1,
            fromRoom: false,
            ...extra,
          },
        });
      };

      return {
        settings: DEFAULT_STUDY_SETTINGS,
        timer: IDLE_TIMER,
        sessions: [],
        subjects: [],
        currentSubject: null,
        sessionGoal: '',
        tasks: [],
        currentTaskId: null,
        radio: { station: 'lofiGirl', customVideoId: null, volume: 45, playing: false, duckInCalls: true },

        updateSettings: (patch) => {
          const next = { ...get().settings, ...patch };
          next.focusMinutes = clampMinutes(next.focusMinutes);
          next.shortBreakMinutes = clampMinutes(next.shortBreakMinutes, 1, 60);
          next.longBreakMinutes = clampMinutes(next.longBreakMinutes, 1, 90);
          next.roundsBeforeLongBreak = clampMinutes(next.roundsBeforeLongBreak, 1, 12);
          next.countdownMinutes = clampMinutes(next.countdownMinutes, 1, 600);
          next.dailyGoalMinutes = clampMinutes(next.dailyGoalMinutes, 10, 960);
          next.streakMinimumMinutes = clampMinutes(next.streakMinimumMinutes, 5, 480);
          next.chimeVolume = Math.max(0, Math.min(100, Math.round(next.chimeVolume)));
          set({ settings: next });
          // An idle timer shows the new length right away.
          const { timer } = get();
          if (timer.status === 'idle') set({ timer: { ...timer, targetMs: targetFor(timer.mode, timer.phase, next) } });
        },

        applyPreset: (id) => {
          const preset = STUDY_PRESETS.find((p) => p.id === id);
          if (!preset) return;
          get().updateSettings({
            focusMinutes: preset.focus,
            shortBreakMinutes: preset.short,
            longBreakMinutes: preset.long,
            roundsBeforeLongBreak: preset.rounds,
          });
        },

        setMode: (mode, now = Date.now()) => {
          const sessions = logStretch(now, false);
          const { settings } = get();
          set({
            sessions,
            timer: { ...IDLE_TIMER, mode, targetMs: targetFor(mode, 'focus', settings), phaseSerial: get().timer.phaseSerial + 1 },
          });
        },

        start: (now = Date.now()) => {
          const { timer } = get();
          if (timer.status === 'running') return;
          if (timer.status === 'paused') {
            get().resume(now);
            return;
          }
          startPhase(timer.phase, true, now);
        },

        pause: (now = Date.now()) => {
          const { timer } = get();
          if (timer.status !== 'running') return;
          set({ timer: { ...timer, status: 'paused', accumulatedMs: timerElapsedMs(timer, now), runningSince: null, suspended: false } });
        },

        resume: (now = Date.now()) => {
          const { timer } = get();
          if (timer.status !== 'paused') return;
          set({ timer: { ...timer, status: 'running', runningSince: now, suspended: false } });
        },

        reset: (now = Date.now()) => {
          const sessions = logStretch(now, false);
          const { timer, settings } = get();
          set({
            sessions,
            timer: {
              ...IDLE_TIMER,
              mode: timer.mode,
              targetMs: targetFor(timer.mode, 'focus', settings),
              phaseSerial: timer.phaseSerial + 1,
            },
          });
        },

        skip: (now = Date.now()) => {
          const { timer, settings } = get();
          if (timer.mode !== 'pomodoro') {
            get().reset(now);
            return;
          }
          const sessions = logStretch(now, false);
          const rounds = timer.phase === 'focus' && timer.status !== 'idle' ? timer.completedRounds + 1 : timer.completedRounds;
          set({ sessions });
          startPhase(nextPhase(timer.phase, rounds, settings), false, now, { completedRounds: rounds });
        },

        completePhase: (now = Date.now()) => {
          const { timer, settings } = get();
          if (timer.status !== 'running' || timer.targetMs === null) return;
          const sessions = logStretch(now, true);
          if (timer.mode === 'countdown') {
            set({ sessions, timer: { ...IDLE_TIMER, mode: 'countdown', targetMs: timer.targetMs, phaseSerial: timer.phaseSerial + 1 } });
            return;
          }
          const finishedFocus = timer.phase === 'focus';
          const rounds = finishedFocus ? timer.completedRounds + 1 : timer.completedRounds;
          const phase = nextPhase(timer.phase, rounds, settings);
          const autoRun = phase === 'focus' ? settings.autoStartFocus : settings.autoStartBreaks;
          set({ sessions, tasks: finishedFocus ? creditTask() : get().tasks });
          startPhase(phase, autoRun, now, { completedRounds: rounds });
        },

        suspend: (now = Date.now()) => {
          const { timer } = get();
          if (timer.status !== 'running' || timer.suspended) return;
          set({ timer: { ...timer, accumulatedMs: timerElapsedMs(timer, now), runningSince: null, suspended: true } });
        },

        unsuspend: (now = Date.now()) => {
          const { timer } = get();
          if (timer.status !== 'running' || !timer.suspended) return;
          set({ timer: { ...timer, runningSince: now, suspended: false } });
        },

        mirrorRoom: (room, completed, now = Date.now()) => {
          const { timer } = get();
          const elapsed = Math.max(0, Math.min(room.targetMs, room.elapsedMs));
          const status = room.running ? 'running' : 'paused';
          if (!completed && timer.mode === 'pomodoro' && timer.phase === room.phase && timer.status !== 'idle') {
            // Same phase (a pause, a resume, a late correction): keep your
            // stretch. Room time your clock did not count (pure-time mode
            // held it, or you joined late) stays uncounted.
            const mine = timerElapsedMs(timer, now);
            set({
              timer: {
                ...timer,
                status,
                targetMs: room.targetMs,
                accumulatedMs: elapsed,
                runningSince: room.running ? now : null,
                suspended: false,
                uncountedMs: timer.uncountedMs + Math.max(0, elapsed - mine),
                completedRounds: room.round,
                fromRoom: true,
              },
            });
            return;
          }
          const finishedFocus = completed && timer.mode === 'pomodoro' && timer.phase === 'focus' && timer.status !== 'idle';
          const sessions = logStretch(now, finishedFocus);
          set({
            sessions,
            tasks: finishedFocus ? creditTask() : get().tasks,
            timer: {
              ...IDLE_TIMER,
              mode: 'pomodoro',
              phase: room.phase,
              status,
              targetMs: room.targetMs,
              accumulatedMs: elapsed,
              runningSince: room.running ? now : null,
              // The part of the phase before you joined is not yours to log.
              stretchStartedAt: now,
              uncountedMs: elapsed,
              completedRounds: room.round,
              phaseSerial: timer.phaseSerial + 1,
              fromRoom: true,
            },
          });
        },

        setCurrentSubject: (subject) => set({ currentSubject: subject }),
        addSubject: (raw) => {
          const subject = raw.trim().slice(0, 40);
          if (!subject) return;
          const { subjects } = get();
          if (subjects.some((s) => s.toLowerCase() === subject.toLowerCase())) {
            set({ currentSubject: subjects.find((s) => s.toLowerCase() === subject.toLowerCase()) ?? subject });
            return;
          }
          set({ subjects: [...subjects, subject].slice(-MAX_SUBJECTS), currentSubject: subject });
        },
        removeSubject: (subject) => set((state) => ({
          subjects: state.subjects.filter((s) => s !== subject),
          currentSubject: state.currentSubject === subject ? null : state.currentSubject,
        })),
        setSessionGoal: (goal) => set({ sessionGoal: goal.slice(0, MAX_TEXT) }),

        addTask: (raw, estimate) => {
          const text = raw.trim().slice(0, MAX_TEXT);
          if (!text) return;
          const task: StudyTask = { id: newId(), text, done: false, estimate: Math.max(1, Math.min(12, Math.round(estimate) || 1)), spent: 0, createdAt: Date.now() };
          set((state) => ({
            tasks: [...state.tasks, task].slice(-MAX_TASKS),
            currentTaskId: state.currentTaskId ?? task.id,
          }));
        },
        toggleTask: (id) => set((state) => {
          const tasks = state.tasks.map((task) => (task.id === id ? { ...task, done: !task.done } : task));
          const current = tasks.find((task) => task.id === state.currentTaskId);
          // Finishing the current task moves on to the next open one.
          const currentTaskId = current && current.done ? tasks.find((task) => !task.done)?.id ?? null : state.currentTaskId;
          return { tasks, currentTaskId };
        }),
        removeTask: (id) => set((state) => ({
          tasks: state.tasks.filter((task) => task.id !== id),
          currentTaskId: state.currentTaskId === id ? null : state.currentTaskId,
        })),
        setCurrentTask: (id) => set({ currentTaskId: id }),
        clearDoneTasks: () => set((state) => ({ tasks: state.tasks.filter((task) => !task.done) })),

        addManualSession: (minutes, subject, now = Date.now()) => {
          const m = clampMinutes(minutes, 1, 720);
          const session: StudySession = {
            id: newId(),
            start: now - m * MINUTE_MS,
            end: now,
            focusMs: m * MINUTE_MS,
            subject,
            mode: 'stopwatch',
            completed: true,
          };
          set((state) => ({ sessions: pruneSessions([...state.sessions, session], now) }));
        },
        deleteSession: (id) => set((state) => ({ sessions: state.sessions.filter((s) => s.id !== id) })),

        setRadio: (patch) => set((state) => {
          const radio = { ...state.radio, ...patch };
          radio.volume = Math.max(0, Math.min(100, Math.round(radio.volume)));
          return { radio };
        }),
      };
    },
    {
      name: 'axon-study',
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({
        settings: state.settings,
        timer: state.timer,
        sessions: state.sessions,
        subjects: state.subjects,
        currentSubject: state.currentSubject,
        sessionGoal: state.sessionGoal,
        tasks: state.tasks,
        currentTaskId: state.currentTaskId,
        // The radio never resumes by itself after a reload: autoplay with
        // sound is blocked until the user interacts, so `playing` starts off.
        radio: { ...state.radio, playing: false },
      }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<StudyState>;
        return {
          ...current,
          ...p,
          settings: sanitizeSettings({ ...DEFAULT_STUDY_SETTINGS, ...(p.settings ?? {}) }),
          timer: { ...IDLE_TIMER, ...(p.timer ?? {}) },
          radio: {
            ...current.radio,
            ...(p.radio ?? {}),
            // A station retired in an update falls back to the default one.
            station: p.radio && (p.radio.station === 'custom' || RADIO_STATIONS.some((st) => st.id === p.radio?.station))
              ? p.radio.station
              : current.radio.station,
            playing: false,
          },
        };
      },
    },
  ),
);

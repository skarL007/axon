import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useStudyStore, displayTargetMs, isFocusPhase, timerElapsedMs } from '../../stores/studyStore';
import { useStudyPeersStore } from '../../study/studyChannel';
import { resetStudyTimer, skipStudyPhase, toggleStudyTimer } from '../../study/studyRoomControl';
import { STUDY_PRESETS, formatClock, type StudyTimerMode } from '../../study/studyModel';
import { isStudyMiniWindowSupported, openStudyMiniWindow } from './StudyMiniView';

const MODES: StudyTimerMode[] = ['pomodoro', 'countdown', 'stopwatch'];
const COUNTDOWN_PICKS = [15, 30, 45, 60, 90, 120];
const RING_R = 108;
const RING_C = 2 * Math.PI * RING_R;

/** The big timer: mode tabs, the progress ring, controls and quick settings. */
export function StudyTimerCard() {
  const { t } = useTranslation('study');
  const timer = useStudyStore((s) => s.timer);
  const settings = useStudyStore((s) => s.settings);
  const setMode = useStudyStore((s) => s.setMode);
  const applyPreset = useStudyStore((s) => s.applyPreset);
  const updateSettings = useStudyStore((s) => s.updateSettings);
  const roomActive = useStudyPeersStore((s) => s.room !== null);
  const [, setTick] = useState(0);

  useEffect(() => {
    if (timer.status !== 'running') return;
    const id = window.setInterval(() => setTick((n) => (n + 1) % 1_000_000), 200);
    return () => window.clearInterval(id);
  }, [timer.status]);

  // Space toggles the timer while this page is open (not while typing).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(target.tagName))) return;
      e.preventDefault();
      toggleStudyTimer();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const now = Date.now();
  const elapsed = timerElapsedMs(timer, now);
  const target = displayTargetMs(timer, settings);
  const remaining = target === null ? null : Math.max(0, target - elapsed);
  const progress = target ? Math.min(1, elapsed / target) : (elapsed % 3_600_000) / 3_600_000;
  const focus = isFocusPhase(timer);
  const ringColor = focus ? 'rgb(var(--study-focus))' : 'rgb(var(--study-break))';
  const clock = formatClock(remaining ?? elapsed);
  const phaseLabel = timer.mode === 'pomodoro' ? t(`phase.${timer.phase}`) : t(`mode.${timer.mode}`);
  const every = Math.max(1, settings.roundsBeforeLongBreak);
  const roundInCycle = timer.completedRounds % every;

  return (
    <section className="study-panel study-hud rounded-2xl bg-surface-channel border border-white/[0.05] p-5" aria-labelledby="study-timer-title">
      <h2 id="study-timer-title" className="sr-only">{t('timer.title')}</h2>
      <div role="tablist" aria-label={t('timer.modes')} className="flex gap-1 rounded-xl bg-surface-base p-1 mb-5">
        {MODES.map((mode) => (
          <button
            key={mode}
            type="button"
            role="tab"
            aria-selected={timer.mode === mode}
            onClick={() => timer.mode !== mode && setMode(mode)}
            disabled={roomActive && mode !== 'pomodoro'}
            title={roomActive && mode !== 'pomodoro' ? t('room.modeLocked') : undefined}
            className={`flex-1 min-w-0 truncate rounded-lg px-2 py-2 min-h-[40px] text-sm font-semibold transition-colors disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary ${
              timer.mode === mode ? 'bg-accent-primary text-white' : 'text-txt-secondary hover:text-txt-primary'
            }`}
          >
            {t(`mode.${mode}`)}
          </button>
        ))}
      </div>

      <div className="flex flex-col items-center">
        <div className="relative w-[min(248px,100%)] aspect-square" role="timer" aria-live="off" aria-label={`${phaseLabel}: ${clock}`}>
          <svg viewBox="0 0 248 248" className="w-full h-full -rotate-90" aria-hidden="true">
            <circle cx="124" cy="124" r={RING_R} fill="none" stroke="rgb(var(--interactive-muted))" strokeWidth="10" opacity="0.35" pathLength={100} className="study-ring-track" />
            <circle
              cx="124"
              cy="124"
              r={RING_R}
              fill="none"
              stroke={ringColor}
              strokeWidth="10"
              strokeLinecap="round"
              strokeDasharray={RING_C}
              strokeDashoffset={RING_C * (1 - progress)}
              style={{ filter: `drop-shadow(0 0 6px ${ringColor})` }}
              className="transition-[stroke-dashoffset] duration-200 ease-linear motion-reduce:transition-none"
            />
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center">
            <span className={`study-tag text-xs font-semibold uppercase tracking-[0.14em] ${focus ? 'text-study-focus' : 'text-study-break'}`}>
              {phaseLabel}
            </span>
            <span className={`study-clock mt-1 font-display text-[52px] leading-none font-semibold text-txt-primary ${focus ? '' : 'study-on-break'}`}>{clock}</span>
            <span className="mt-2 text-xs text-txt-tertiary h-4">
              {timer.suspended
                ? t('timer.heldHidden')
                : timer.status === 'paused'
                  ? t('timer.paused')
                  : roomActive
                    ? t('room.title')
                    : ''}
            </span>
          </div>
        </div>

        {timer.mode === 'pomodoro' && (
          <div className="mt-3 flex items-center gap-1.5" aria-label={t('timer.rounds', { done: roundInCycle, total: every })}>
            {Array.from({ length: every }, (_, i) => (
              <span
                key={i}
                className={`study-dot h-2 w-2 rounded-full ${i < roundInCycle ? 'bg-study-focus' : 'bg-interactive-muted'}`}
              />
            ))}
            <span className="ml-2 text-xs text-txt-tertiary tabular-nums">{t('timer.roundsToday', { n: timer.completedRounds })}</span>
          </div>
        )}

        <div className="mt-5 flex items-center gap-3">
          <button
            type="button"
            onClick={() => resetStudyTimer()}
            disabled={timer.status === 'idle' && !roomActive}
            className={`control-btn w-11 h-11 disabled:opacity-40 ${roomActive ? 'hover:!text-txt-danger hover:!bg-notification/15' : ''}`}
            title={roomActive ? t('room.end') : t('actions.reset')}
            aria-label={roomActive ? t('room.end') : t('actions.reset')}
          >
            {roomActive ? (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M7 7h10v10H7z" />
              </svg>
            ) : (
              <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M12 5V1L7 6l5 5V7c3.31 0 6 2.69 6 6s-2.69 6-6 6-6-2.69-6-6H4c0 4.42 3.58 8 8 8s8-3.58 8-8-3.58-8-8-8z" />
              </svg>
            )}
          </button>
          <button
            type="button"
            onClick={() => toggleStudyTimer()}
            className={`h-14 min-w-[124px] px-5 rounded-full text-base font-bold text-surface-base shadow-lg transition-transform active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-surface-channel focus-visible:ring-focus ${
              focus ? 'bg-study-focus hover:brightness-110' : 'bg-study-break hover:brightness-110'
            }`}
            aria-keyshortcuts="Space"
          >
            {timer.status === 'running' ? t('actions.pause') : timer.status === 'paused' ? t('actions.resume') : t('actions.start')}
          </button>
          <button
            type="button"
            onClick={() => skipStudyPhase()}
            className="control-btn w-11 h-11"
            title={timer.mode === 'pomodoro' ? t('actions.skip') : t('actions.finish')}
            aria-label={timer.mode === 'pomodoro' ? t('actions.skip') : t('actions.finish')}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z" />
            </svg>
          </button>
        </div>
        {roomActive && (
          <button
            type="button"
            onClick={() => resetStudyTimer()}
            className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-notification/15 px-3.5 py-1.5 text-xs font-semibold text-txt-danger hover:bg-notification hover:text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M7 7h10v10H7z" />
            </svg>
            <span>{t('room.end')}</span>
          </button>
        )}
        <p className="mt-2 text-[11px] text-txt-tertiary">{t('timer.spaceHint')}</p>
        {isStudyMiniWindowSupported() && (
          <button
            type="button"
            onClick={() => void openStudyMiniWindow()}
            className="mt-3 inline-flex items-center gap-2 rounded-full bg-surface-base px-4 py-2 text-sm text-txt-primary hover:bg-interactive-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M19 11h-8v6h8v-6zm4 8V4.98C23 3.88 22.1 3 21 3H3c-1.1 0-2 .88-2 1.98V19c0 1.1.9 2 2 2h18c1.1 0 2-.9 2-2zm-2 .02H3V4.97h18v14.05z" />
            </svg>
            {t('timer.popOut')}
          </button>
        )}
      </div>

      {timer.mode === 'pomodoro' && (
        <div className="mt-5">
          <div className="label-caps text-txt-tertiary mb-2">{t('timer.presets')}</div>
          <div className="grid grid-cols-2 wide:grid-cols-4 gap-2">
            {STUDY_PRESETS.map((preset) => {
              const active = settings.focusMinutes === preset.focus && settings.shortBreakMinutes === preset.short
                && settings.longBreakMinutes === preset.long && settings.roundsBeforeLongBreak === preset.rounds;
              return (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => applyPreset(preset.id)}
                  className={`min-w-0 min-h-[44px] rounded-xl px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary ${
                    active ? 'bg-accent-primary/20 ring-1 ring-accent-primary/60' : 'bg-surface-base hover:bg-interactive-hover'
                  }`}
                >
                  <div className="text-sm font-semibold text-txt-primary truncate">{t(`preset.${preset.id}`)}</div>
                  <div className="text-[11px] text-txt-tertiary tabular-nums truncate">{t('preset.detail', { focus: preset.focus, short: preset.short })}</div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {timer.mode === 'countdown' && (
        <div className="mt-5">
          <div className="label-caps text-txt-tertiary mb-2">{t('timer.duration')}</div>
          <div className="flex flex-wrap gap-2">
            {COUNTDOWN_PICKS.map((minutes) => (
              <button
                key={minutes}
                type="button"
                aria-pressed={settings.countdownMinutes === minutes}
                disabled={timer.status !== 'idle'}
                onClick={() => updateSettings({ countdownMinutes: minutes })}
                className={`rounded-full px-3 py-1.5 text-sm tabular-nums transition-colors disabled:opacity-40 ${
                  settings.countdownMinutes === minutes ? 'bg-accent-primary text-white' : 'bg-surface-base text-txt-secondary hover:text-txt-primary'
                }`}
              >
                {t('units.minutesShort', { n: minutes })}
              </button>
            ))}
            <label className="flex items-center gap-1.5 rounded-full bg-surface-base pl-3 pr-1 text-sm text-txt-secondary">
              <span className="sr-only">{t('timer.customMinutes')}</span>
              <input
                type="number"
                min={1}
                max={600}
                disabled={timer.status !== 'idle'}
                value={settings.countdownMinutes}
                onChange={(e) => updateSettings({ countdownMinutes: Number(e.target.value) })}
                className="input-embedded w-14 bg-transparent py-1.5 tabular-nums"
              />
              <span className="pr-2">{t('units.min')}</span>
            </label>
          </div>
        </div>
      )}
    </section>
  );
}

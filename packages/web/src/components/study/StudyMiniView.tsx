import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useStudyStore, displayTargetMs, isFocusPhase, timerElapsedMs } from '../../stores/studyStore';
import { useVoiceStore } from '../../stores/voiceStore';
import { closeCallMiniWindow, focusMainWindow, isCallMiniWindowSupported, openCallMiniWindow, useCallMiniWindowStore } from '../../utils/callMiniWindow';
import { advanceStudyTimer } from '../../study/studyTick';
import { formatClock } from '../../study/studyModel';
import { EqualizerBars, StudyRing, StudyRoundDots } from './StudyRing';
import { resetStudyTimer, skipStudyPhase, toggleStudyTimer } from '../../study/studyRoomControl';
import { useStudyPeersStore } from '../../study/studyChannel';
import { changeRadio } from '../../study/studyRadioSync';

/**
 * Re-renders every `ms` on the timers of the window `ref` lives in. The
 * always-on-top window stays visible while the main tab is hidden, so its
 * timers are not throttled the way the main page's are; it also advances the
 * phase, so the bell rings on time even when the app is in the background.
 */
function useWindowTicker(ref: React.RefObject<HTMLElement>, ms: number, running: boolean): void {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!running) return;
    const win = ref.current?.ownerDocument.defaultView ?? window;
    const id = win.setInterval(() => {
      advanceStudyTimer();
      setTick((n) => (n + 1) % 1_000_000);
    }, ms);
    return () => win.clearInterval(id);
  }, [ref, ms, running]);
}

function useClock() {
  const timer = useStudyStore((s) => s.timer);
  const settings = useStudyStore((s) => s.settings);
  const elapsed = timerElapsedMs(timer, Date.now());
  const target = displayTargetMs(timer, settings);
  const remaining = target === null ? null : Math.max(0, target - elapsed);
  return {
    timer,
    clock: formatClock(remaining ?? elapsed),
    progress: target ? Math.min(1, elapsed / target) : 0,
    focus: isFocusPhase(timer),
  };
}

/** Opens the study timer in the always-on-top window. Returns false where unsupported. */
export function openStudyMiniWindow(): Promise<boolean> {
  return openCallMiniWindow('manual', 'study');
}

export function isStudyMiniWindowSupported(): boolean {
  return isCallMiniWindowSupported();
}

/**
 * The pomodoro in the always-on-top window, over whatever else is open: the
 * clock, the phase, start/pause, skip, and the radio.
 */
export function StudyMiniView() {
  const { t } = useTranslation('study');
  const rootRef = useRef<HTMLDivElement>(null);
  const { timer, clock, progress, focus } = useClock();
  const subject = useStudyStore((s) => s.currentSubject);
  const settings = useStudyStore((s) => s.settings);
  const radio = useStudyStore((s) => s.radio);
  const roomActive = useStudyPeersStore((s) => s.room !== null);
  const inCall = useVoiceStore((s) => s.currentVoiceChannelId !== null || s.activeDmCall !== null);
  const setContent = useCallMiniWindowStore((s) => s.setContent);
  useWindowTicker(rootRef, 250, timer.status === 'running');

  const phaseLabel = timer.mode === 'pomodoro' ? t(`phase.${timer.phase}`) : t(`mode.${timer.mode}`);
  const accent = focus ? 'rgb(var(--study-focus))' : 'rgb(var(--study-break))';

  const every = Math.max(1, settings.roundsBeforeLongBreak);
  const running = timer.status === 'running';
  const toggleLabel = running ? t('actions.pause') : timer.status === 'paused' ? t('actions.resume') : t('actions.start');
  const quietBtn = 'w-7 h-7 rounded-full flex items-center justify-center text-txt-tertiary hover:text-txt-primary hover:bg-white/[0.07] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary';
  const roundBtn = 'w-10 h-10 rounded-full flex items-center justify-center bg-white/[0.05] text-txt-secondary hover:text-txt-primary hover:bg-white/[0.1] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary';

  return (
    <div ref={rootRef} className={`study-hud ${focus ? '' : 'study-on-break'} relative w-full h-[calc(100*var(--app-vh))] min-h-[180px] overflow-hidden bg-surface-channel text-txt-primary select-none flex flex-col`}>
      {/* A soft wash of the phase colour behind everything. */}
      <div
        className="pointer-events-none absolute inset-0 transition-[background] duration-700"
        style={{ background: 'radial-gradient(120% 90% at 30% 50%, rgb(var(--study-phase) / 0.14), transparent 70%)' }}
        aria-hidden="true"
      />
      <div className="relative flex items-center justify-end gap-0.5 px-2 pt-2">
        {inCall && (
          <button type="button" onClick={() => setContent('call')} className={quietBtn} title={t('mini.showCall')} aria-label={t('mini.showCall')}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M17 10.5V7c0-.55-.45-1-1-1H4c-.55 0-1 .45-1 1v10c0 .55.45 1 1 1h12c.55 0 1-.45 1-1v-3.5l4 4v-11l-4 4z" />
            </svg>
          </button>
        )}
        <button type="button" onClick={focusMainWindow} className={quietBtn} title={t('mini.openApp')} aria-label={t('mini.openApp')}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M19 19H5V5h7V3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14c1.1 0 2-.9 2-2v-7h-2v7zM14 3v2h3.59l-9.83 9.83 1.41 1.41L19 6.41V10h2V3h-7z" />
          </svg>
        </button>
        <button type="button" onClick={closeCallMiniWindow} className={quietBtn} title={t('mini.close')} aria-label={t('mini.close')}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z" />
          </svg>
        </button>
      </div>

      <div className="relative flex-1 min-h-0 flex items-center justify-center gap-5 px-4 pb-3">
        <button
          type="button"
          onClick={() => toggleStudyTimer()}
          className="rounded-full transition-transform active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
          aria-label={`${phaseLabel} ${clock}. ${toggleLabel}`}
          title={toggleLabel}
        >
          <StudyRing progress={progress} size={112} stroke={6} focus={focus}>
            <span className={`flex h-16 w-16 items-center justify-center rounded-full ${focus ? 'bg-study-focus/15 text-study-focus' : 'bg-study-break/15 text-study-break'}`}>
              <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                {running ? <path d="M7 5h3.5v14H7zm6.5 0H17v14h-3.5z" /> : <path d="M8 5.5v13l10.5-6.5z" />}
              </svg>
            </span>
          </StudyRing>
        </button>

        <div className="min-w-0 flex flex-col">
          <span className="study-tag text-[11px] font-bold uppercase tracking-[0.16em]" style={{ color: accent }}>{phaseLabel}</span>
          <span className="study-clock font-display text-[48px] leading-[1.05] font-semibold tracking-tight" role="timer" aria-label={`${phaseLabel}: ${clock}`}>{clock}</span>
          <div className="mt-1 flex items-center gap-2 min-w-0">
            {timer.mode === 'pomodoro' && <StudyRoundDots done={timer.completedRounds % every} total={every} focus={focus} />}
            {subject && <span className="truncate text-xs text-txt-tertiary">{subject}</span>}
          </div>
          <div className="mt-2.5 flex items-center gap-2">
            <button type="button" onClick={() => skipStudyPhase()} className={roundBtn} title={timer.mode === 'pomodoro' ? t('actions.skip') : t('actions.finish')} aria-label={timer.mode === 'pomodoro' ? t('actions.skip') : t('actions.finish')}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z" />
              </svg>
            </button>
            {(timer.status !== 'idle' || roomActive) && (
              <button
                type="button"
                onClick={() => resetStudyTimer()}
                className={`${roundBtn} hover:!text-txt-danger hover:!bg-notification/15`}
                title={roomActive ? t('room.end') : t('actions.reset')}
                aria-label={roomActive ? t('room.end') : t('actions.reset')}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M7 7h10v10H7z" />
                </svg>
              </button>
            )}
            <button
              type="button"
              onClick={() => changeRadio({ playing: !radio.playing })}
              className={`${roundBtn} ${radio.playing ? '!bg-study-focus/15 !text-study-focus' : ''}`}
              title={radio.playing ? t('radio.pause') : t('radio.play')}
              aria-label={radio.playing ? t('radio.pause') : t('radio.play')}
              aria-pressed={radio.playing}
            >
              {radio.playing ? (
                <EqualizerBars active />
              ) : (
                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z" />
                </svg>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** The study timer as a pill over the call mini window, while one is running. */
export function StudyMiniStrip() {
  const { t } = useTranslation('study');
  const rootRef = useRef<HTMLButtonElement>(null);
  const { timer, clock, focus } = useClock();
  const setContent = useCallMiniWindowStore((s) => s.setContent);
  useWindowTicker(rootRef, 500, timer.status === 'running');
  if (timer.status === 'idle') return null;
  const phaseLabel = timer.mode === 'pomodoro' ? t(`phase.${timer.phase}`) : t(`mode.${timer.mode}`);
  return (
    <button
      ref={rootRef}
      type="button"
      onClick={() => setContent('study')}
      className={`fixed top-2 left-2 z-20 h-7 px-2.5 rounded-full flex items-center gap-1.5 text-xs font-semibold tabular-nums bg-black/70 backdrop-blur ring-1 ring-white/10 shadow-lg ${focus ? 'text-study-focus' : 'text-study-break'}`}
      title={t('mini.showTimer')}
      aria-label={`${phaseLabel} ${clock}. ${t('mini.showTimer')}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full bg-current ${timer.status === 'running' ? 'animate-pulse motion-reduce:animate-none' : ''}`} aria-hidden="true" />
      {clock}
    </button>
  );
}

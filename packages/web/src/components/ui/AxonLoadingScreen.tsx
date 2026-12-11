import React, { type JSX, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMotionStore } from '../../stores/motionStore';
import { isElectron } from '../../platform/platform';
import { CyberpunkBackdrop } from '../auth/CyberpunkBackdrop';
import { Mascot } from './Mascot';

export interface AxonLoadingScreenProps {
  /** Session authentication check completed. */
  authReady?: boolean;
  /** User spaces/servers state synchronized. */
  serversReady?: boolean;
  /** LiveKit / voice runtime warm-up ready. */
  voiceReady?: boolean;
  /** Optional explicit progress override in 0..100. */
  progress?: number;
  /** Optional starting floor for eased progress (e.g. 86 when continuing from desktop splash). */
  initialProgress?: number;
  /** True while fading out the ceremony overlay smoothly. */
  exiting?: boolean;
  /** Smoothly ease progress at 60fps when no explicit `progress` prop is passed. */
  animateProgress?: boolean;
  className?: string;
}

function isJsdomEnv(): boolean {
  return typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent);
}

/**
 * Variation C — Glass Capsule loading screen ("Cápsula de Vidro") featuring
 * live 2.5D Axo with dedicated neural-charge choreography, Logo 1 emblem +
 * uppercase AXON wordmark, cyan-to-violet progress bar, and three connection
 * stage pills over the clean 08/12 architectural backdrop.
 */
export function AxonLoadingScreen({
  authReady = false,
  serversReady = false,
  voiceReady = false,
  progress,
  initialProgress: initialProgressProp,
  exiting = false,
  animateProgress = true,
  className,
}: AxonLoadingScreenProps): JSX.Element {
  const { t } = useTranslation(['common']);
  const reducedMotion = useMotionStore((s) => s.reducedMotion);

  const stageProgress =
    typeof progress === 'number'
      ? Math.max(0, Math.min(100, Math.round(progress)))
      : authReady && serversReady && voiceReady
        ? 100
        : authReady && serversReady
          ? 86
          : authReady
            ? 64
            : 28;
  const computedProgress =
    typeof initialProgressProp === 'number' && typeof progress !== 'number'
      ? Math.max(Math.min(100, Math.round(initialProgressProp)), stageProgress)
      : stageProgress;

  const shouldEaseProgress =
    animateProgress && !reducedMotion && !isJsdomEnv() && typeof progress !== 'number';

  const startFloor =
    typeof initialProgressProp === 'number'
      ? Math.max(0, Math.min(100, initialProgressProp))
      : 28;
  const initialProgress = shouldEaseProgress ? Math.min(startFloor, computedProgress) : computedProgress;
  // Coarse state only for React color thresholds & Mascot sync; per-frame DOM
  // animation drives the bar, halo ring, and percentage text with zero re-renders.
  const [mascotProgress, setMascotProgress] = useState<number>(initialProgress);
  const easedProgressRef = useRef<number>(initialProgress);
  const targetProgressRef = useRef<number>(computedProgress);
  targetProgressRef.current = Math.max(targetProgressRef.current, computedProgress);
  const tRef = useRef(t);
  tRef.current = t;

  const rootRef = useRef<HTMLDivElement>(null);
  const progressbarRef = useRef<HTMLDivElement>(null);
  const barFillRef = useRef<HTMLDivElement>(null);
  const haloArcRef = useRef<SVGCircleElement>(null);
  const pctRef = useRef<HTMLSpanElement>(null);
  const haloCircumference = 2 * Math.PI * 91;

  // Non-eased / reduced-motion / explicit-progress direct sync
  useEffect(() => {
    if (shouldEaseProgress) return;
    easedProgressRef.current = computedProgress;
    setMascotProgress(computedProgress);
    const clamped = Math.max(0, Math.min(100, computedProgress));
    const rounded = Math.round(clamped);
    if (rootRef.current) rootRef.current.dataset.loadingProgress = String(rounded);
    if (progressbarRef.current) progressbarRef.current.setAttribute('aria-valuenow', String(rounded));
    if (barFillRef.current) barFillRef.current.style.width = `${clamped.toFixed(2)}%`;
    if (haloArcRef.current) {
      haloArcRef.current.setAttribute('stroke-dashoffset', String(haloCircumference * (1 - clamped / 100)));
    }
    if (pctRef.current) {
      pctRef.current.textContent = tRef.current('common:units.percent', { value: rounded });
    }
  }, [shouldEaseProgress, computedProgress, haloCircumference, t]);

  // Single uninterrupted 60fps rAF loop — never torn down when stages advance.
  useEffect(() => {
    if (!shouldEaseProgress) return;

    const syncDom = (val: number) => {
      const clamped = Math.max(0, Math.min(100, val));
      const rounded = Math.round(clamped);
      if (rootRef.current) rootRef.current.dataset.loadingProgress = String(rounded);
      if (progressbarRef.current) progressbarRef.current.setAttribute('aria-valuenow', String(rounded));
      if (barFillRef.current) barFillRef.current.style.width = `${clamped.toFixed(2)}%`;
      if (haloArcRef.current) {
        haloArcRef.current.setAttribute('stroke-dashoffset', String(haloCircumference * (1 - clamped / 100)));
      }
      if (pctRef.current) {
        pctRef.current.textContent = tRef.current('common:units.percent', { value: rounded });
      }
    };

    let rafId = 0;
    let lastNow = performance.now();
    let lastCommitted = Math.round(easedProgressRef.current);

    const onVisibilityChange = () => {
      lastNow = performance.now();
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastNow) * 0.001));
      lastNow = now;
      const target = targetProgressRef.current;
      const prev = easedProgressRef.current;
      const delta = target - prev;

      if (delta > 0) {
        const next = delta <= 0.35
          ? target
          : Math.min(target, prev + Math.max(30 * dt, delta * (1 - Math.exp(-4.6 * dt))));
        easedProgressRef.current = Math.max(prev, next);
        syncDom(easedProgressRef.current);
        const rounded = Math.round(easedProgressRef.current);
        const crossedPeak = (rounded >= 90) !== (lastCommitted >= 90) || (rounded >= 55) !== (lastCommitted >= 55);
        if (crossedPeak || Math.abs(rounded - lastCommitted) >= 4 || rounded === target) {
          lastCommitted = rounded;
          setMascotProgress(rounded);
        }
      }

      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    syncDom(easedProgressRef.current);
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      rafId = window.requestAnimationFrame(tick);
    }

    return () => {
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      if (rafId && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [shouldEaseProgress, haloCircumference]);

  const displayProgress = shouldEaseProgress ? easedProgressRef.current : computedProgress;
  // Use monotonic live displayProgress for text/ARIA so stage re-renders never rewind the displayed % backwards
  const roundedProgress = Math.max(0, Math.min(100, Math.round(displayProgress)));
  const isReadyPeak = Math.max(roundedProgress, mascotProgress) >= 90;
  const haloOffset = haloCircumference * (1 - displayProgress / 100);

  const stages = [
    {
      key: 'auth',
      done: authReady,
      label: authReady
        ? t('common:app.loadingStages.authDone')
        : t('common:app.loadingStages.authPending'),
    },
    {
      key: 'servers',
      done: serversReady,
      label: serversReady
        ? t('common:app.loadingStages.serversDone')
        : t('common:app.loadingStages.serversPending'),
    },
    {
      key: 'voice',
      done: voiceReady,
      label: voiceReady
        ? t('common:app.loadingStages.voiceDone')
        : t('common:app.loadingStages.voicePending'),
    },
  ];

  const firstPendingIdx = stages.findIndex((s) => !s.done);

  const inLauncher = isElectron();

  return (
    <div
      ref={rootRef}
      role="status"
      aria-label={t('common:app.loading')}
      data-axon-loading-screen="capsule-c"
      data-loading-progress={roundedProgress}
      data-loading-exiting={exiting ? 'true' : 'false'}
      className={`h-full w-full lounge-stage-0812 relative flex items-center justify-center p-4 overflow-hidden select-none ${
        !reducedMotion
          ? `transition-[opacity,transform] duration-300 ease-out ${
              exiting ? 'opacity-0 scale-[0.985] pointer-events-none' : 'opacity-100 scale-100'
            }`
          : exiting
            ? 'opacity-0 pointer-events-none'
            : ''
      } ${className ?? ''}`}
    >
      <CyberpunkBackdrop contained />

      {inLauncher && (
        <>
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-0 left-[10%] right-[10%] h-px z-40 bg-gradient-to-r from-transparent via-sky-400/75 to-transparent opacity-80"
          />
          <div
            aria-hidden="true"
            className="absolute top-0 left-0 right-0 h-8 z-30 titlebar-drag"
          />
        </>
      )}

      <div className="auth-card relative z-10 w-full max-w-[436px] px-8 py-9 flex flex-col items-center text-center">
        {/* Refined orbital synaptic stage framing Axo's 3-act loading choreography */}
        <div
          data-loading-halo="true"
          className="relative w-52 h-52 flex items-center justify-center mb-3"
        >
          <div
            aria-hidden="true"
            className={`pointer-events-none absolute inset-6 rounded-full blur-2xl transition-colors duration-500 ${
              isReadyPeak
                ? 'bg-emerald-400/20'
                : roundedProgress >= 55
                  ? 'bg-violet-400/18'
                  : 'bg-sky-400/16'
            }`}
          />
          <svg
            viewBox="0 0 208 208"
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 w-full h-full"
          >
            <defs>
              <linearGradient id="axonLoadingHaloGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor={isReadyPeak ? '#5eeab4' : '#38bdf8'} />
                <stop offset="55%" stopColor={isReadyPeak ? '#22d3ee' : '#818cf8'} />
                <stop offset="100%" stopColor={isReadyPeak ? '#38bdf8' : '#a78bfa'} />
              </linearGradient>
            </defs>
            <circle
              cx="104"
              cy="104"
              r="98"
              fill="none"
              stroke="rgba(56,189,248,0.16)"
              strokeWidth="1"
              strokeDasharray="5 11"
              className={!reducedMotion ? 'axon-orbit-cw' : undefined}
            />
            <circle
              cx="104"
              cy="104"
              r="91"
              fill="none"
              stroke="rgba(255,255,255,0.06)"
              strokeWidth="2.2"
            />
            <circle
              ref={haloArcRef}
              cx="104"
              cy="104"
              r="91"
              fill="none"
              stroke="url(#axonLoadingHaloGrad)"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeDasharray={haloCircumference}
              strokeDashoffset={haloOffset}
              transform="rotate(-90 104 104)"
              style={{
                filter: isReadyPeak
                  ? 'drop-shadow(0 0 8px rgba(94,234,180,0.72))'
                  : 'drop-shadow(0 0 8px rgba(56,189,248,0.62))',
              }}
            />
          </svg>
          <Mascot
            state={isReadyPeak ? 'excited' : 'idle'}
            formMood="loading"
            loadingProgress={mascotProgress / 100}
            interactive={false}
            className="w-44 h-44 relative z-10"
          />
        </div>

        <div className="flex items-center justify-center gap-2.5">
          <img
            src="/brand/axon-emblem.webp?v=1"
            alt=""
            aria-hidden="true"
            decoding="sync"
            data-axon-emblem="true"
            className="w-8 h-8 object-contain drop-shadow-[0_0_12px_rgba(56,189,248,0.45)]"
          />
          <span className="font-display text-[1.35rem] font-bold tracking-[0.16em] uppercase text-txt-primary">
            {t('common:appName')}
          </span>
        </div>

        <div className="mt-5 w-full flex items-center gap-3">
          <div
            ref={progressbarRef}
            role="progressbar"
            aria-valuenow={roundedProgress}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={t('common:app.loading')}
            className="flex-1 h-1.5 rounded-full bg-white/[0.08] overflow-hidden"
          >
            <div
              ref={barFillRef}
              className={`relative h-full rounded-full overflow-hidden ${
                isReadyPeak
                  ? 'bg-gradient-to-r from-sky-400 via-cyan-300 to-emerald-400 shadow-[0_0_14px_rgba(94,234,180,0.7)]'
                  : 'bg-gradient-to-r from-sky-400 via-cyan-400 to-violet-400 shadow-[0_0_12px_rgba(56,189,248,0.65)]'
              } ${!reducedMotion ? 'transition-colors duration-300' : ''}`}
              style={{ width: `${displayProgress}%` }}
            >
              {!reducedMotion && (
                <span aria-hidden="true" className="axon-bar-shimmer" />
              )}
              <span
                aria-hidden="true"
                className="absolute right-0 top-0 bottom-0 w-5 rounded-full bg-gradient-to-r from-transparent to-white/75 opacity-85"
              />
            </div>
          </div>
          <span
            ref={pctRef}
            data-loading-percent="true"
            className={`w-10 text-right font-mono text-[11px] font-semibold tabular-nums ${
              isReadyPeak ? 'text-emerald-300' : 'text-sky-200/90'
            }`}
          >
            {t('common:units.percent', { value: roundedProgress })}
          </span>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          {stages.map((stage, idx) => {
            const isActive = !stage.done && idx === firstPendingIdx;
            const pillClass = stage.done
              ? 'border-emerald-400/35 bg-emerald-500/10 text-emerald-300'
              : isActive
                ? 'border-sky-400/45 bg-sky-500/10 text-sky-200'
                : 'border-white/[0.1] bg-white/[0.03] text-txt-tertiary';
            return (
              <span
                key={stage.key}
                data-loading-stage={stage.key}
                data-loading-done={stage.done ? 'true' : 'false'}
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-[11px] font-medium tracking-wide transition-colors duration-200 ${pillClass}`}
              >
                {stage.done ? (
                  <svg
                    className="w-3 h-3 text-emerald-400 shrink-0"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    aria-hidden="true"
                  >
                    <path strokeLinecap="round" strokeLinejoin="round" d="M3.5 8.5 6.5 11.5 12.5 5" />
                  </svg>
                ) : (
                  <span
                    aria-hidden="true"
                    className={`w-1.5 h-1.5 rounded-full ${
                      isActive
                        ? 'bg-sky-400 shadow-[0_0_6px_rgba(56,189,248,0.85)] animate-pulse'
                        : 'bg-white/25'
                    }`}
                  />
                )}
                <span>{stage.label}</span>
              </span>
            );
          })}
        </div>
      </div>
    </div>
  );
}

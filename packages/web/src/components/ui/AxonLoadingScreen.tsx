import React, { type JSX, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMotionStore } from '../../stores/motionStore';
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
  exiting = false,
  animateProgress = true,
  className,
}: AxonLoadingScreenProps): JSX.Element {
  const { t } = useTranslation(['common']);
  const reducedMotion = useMotionStore((s) => s.reducedMotion);

  const computedProgress =
    typeof progress === 'number'
      ? Math.max(0, Math.min(100, Math.round(progress)))
      : authReady && serversReady && voiceReady
        ? 100
        : authReady && serversReady
          ? 86
          : authReady
            ? 64
            : 28;

  const shouldEaseProgress =
    animateProgress && !reducedMotion && !isJsdomEnv() && typeof progress !== 'number';

  const [easedProgress, setEasedProgress] = useState<number>(() =>
    shouldEaseProgress ? Math.min(12, computedProgress) : computedProgress,
  );
  const targetProgressRef = useRef<number>(computedProgress);
  targetProgressRef.current = computedProgress;

  useEffect(() => {
    if (!shouldEaseProgress) {
      setEasedProgress(computedProgress);
      return;
    }

    let rafId = 0;
    let lastNow = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastNow) * 0.001));
      lastNow = now;
      const target = targetProgressRef.current;

      setEasedProgress((prev) => {
        if (Math.abs(target - prev) <= 0.35) {
          return target;
        }
        const delta = target - prev;
        if (delta < 0) {
          return target;
        }
        const step = Math.max(26 * dt, delta * (1 - Math.exp(-3.4 * dt)));
        return Math.min(target, prev + step);
      });

      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      rafId = window.requestAnimationFrame(tick);
    }

    return () => {
      if (rafId && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [shouldEaseProgress, computedProgress]);

  const displayProgress = shouldEaseProgress ? easedProgress : computedProgress;
  const roundedProgress = Math.max(0, Math.min(100, Math.round(displayProgress)));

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

  return (
    <div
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

      <div className="auth-card relative z-10 w-full max-w-[440px] px-8 py-9 flex flex-col items-center text-center">
        <Mascot
          state={roundedProgress >= 92 ? 'excited' : 'idle'}
          formMood="loading"
          loadingProgress={displayProgress / 100}
          interactive={false}
          className="w-40 h-40 mb-3"
        />

        <div className="flex items-center justify-center gap-3">
          <img
            src="/brand/axon-emblem.webp?v=1"
            alt=""
            aria-hidden="true"
            data-axon-emblem="true"
            className="w-9 h-9 object-contain drop-shadow-[0_0_12px_rgba(56,189,248,0.45)]"
          />
          <span className="font-display text-2xl font-bold tracking-[0.16em] uppercase text-txt-primary">
            {t('common:appName')}
          </span>
        </div>

        <div
          role="progressbar"
          aria-valuenow={roundedProgress}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label={t('common:app.loading')}
          className="mt-5 w-full h-1.5 rounded-full bg-white/[0.08] overflow-hidden"
        >
          <div
            className={`relative h-full rounded-full bg-gradient-to-r from-sky-400 via-cyan-400 to-violet-400 shadow-[0_0_12px_rgba(56,189,248,0.65)] ${
              !reducedMotion ? 'transition-[width] duration-200 ease-out' : ''
            }`}
            style={{ width: `${displayProgress}%` }}
          >
            <span
              aria-hidden="true"
              className="absolute right-0 top-0 bottom-0 w-6 rounded-full bg-gradient-to-r from-transparent to-white/70 opacity-80"
            />
          </div>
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
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-[11px] font-medium tracking-wide ${pillClass}`}
              >
                <span
                  aria-hidden="true"
                  className={`w-1.5 h-1.5 rounded-full ${
                    stage.done
                      ? 'bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.85)]'
                      : isActive
                        ? 'bg-sky-400 shadow-[0_0_6px_rgba(56,189,248,0.85)]'
                        : 'bg-white/25'
                  }`}
                />
                <span>{stage.label}</span>
              </span>
            );
          })}
        </div>
      </div>
    </div>
  );
}

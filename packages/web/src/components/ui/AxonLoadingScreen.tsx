import React, { type JSX } from 'react';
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
  className?: string;
}

/**
 * Variation C — Glass Capsule loading screen ("Cápsula de Vidro") featuring
 * live 2.5D Axo, Logo 1 emblem + uppercase AXON wordmark, cyan-to-violet progress bar,
 * and three connection stage pills over the clean 08/12 architectural backdrop.
 */
export function AxonLoadingScreen({
  authReady = false,
  serversReady = false,
  voiceReady = false,
  progress,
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
      className={`h-full w-full lounge-stage-0812 relative flex items-center justify-center p-4 overflow-hidden select-none ${
        className ?? ''
      }`}
    >
      <CyberpunkBackdrop contained />

      <div className="auth-card relative z-10 w-full max-w-[440px] px-8 py-9 flex flex-col items-center text-center">
        <Mascot
          state={authReady && serversReady ? 'excited' : 'idle'}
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
          aria-valuenow={computedProgress}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label={t('common:app.loading')}
          className="mt-5 w-full h-1.5 rounded-full bg-white/[0.08] overflow-hidden"
        >
          <div
            className={`h-full rounded-full bg-gradient-to-r from-sky-400 via-cyan-400 to-violet-400 ${
              !reducedMotion ? 'transition-[width] duration-500 ease-out' : ''
            }`}
            style={{ width: `${computedProgress}%` }}
          />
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

import React, { type JSX } from 'react';
import { useTranslation } from 'react-i18next';
import { useMotionStore } from '../../stores/motionStore';
import { AxonMark } from './AxonMark';

export interface AxonBrandLockupProps {
  /** Visual scale: 'hero' for auth headers, 'compact' for ambient lounges. */
  size?: 'hero' | 'compact';
  /** Optional subtitle displayed below the lockup in 'hero' mode. */
  tagline?: string;
  /** Render the subtle glowing neural filament hairline beneath the lockup. */
  showFilament?: boolean;
  className?: string;
}

/**
 * Animated Axon brand signature: combines the neural `AxonMark`, synchronized
 * shimmer wordmark (`common:appName`), an optional sliding-spark synaptic
 * filament, and optional hero tagline. Respects reduced motion cleanly.
 */
export function AxonBrandLockup({
  size = 'hero',
  tagline,
  showFilament = true,
  className,
}: AxonBrandLockupProps): JSX.Element {
  const { t } = useTranslation(['common']);
  const reducedMotion = useMotionStore((s) => s.reducedMotion);
  const isHero = size === 'hero';

  return (
    <div
      data-axon-lockup={size}
      className={`flex flex-col items-center select-none ${isHero ? 'gap-2.5' : 'gap-1.5'} ${className ?? ''}`}
    >
      <div
        className={
          isHero
            ? 'auth-mark flex items-center gap-3'
            : 'inline-flex items-center gap-2 text-sky-300/90'
        }
      >
        <AxonMark height={isHero ? 28 : 18} animated />
        <span
          className={[
            'font-display leading-none font-semibold',
            isHero
              ? 'text-[1.625rem] tracking-[-0.02em]'
              : 'text-[13px] tracking-[0.04em] uppercase',
            reducedMotion ? 'text-txt-primary' : 'axon-wordmark-shimmer text-txt-primary',
          ].join(' ')}
        >
          {t('common:appName')}
        </span>
      </div>

      {showFilament && (
        <div
          aria-hidden="true"
          data-axon-filament="true"
          className={`axon-brand-filament ${isHero ? 'w-36' : 'w-24'}`}
        />
      )}

      {isHero && tagline && (
        <p className="label-caps text-txt-category">{tagline}</p>
      )}
    </div>
  );
}

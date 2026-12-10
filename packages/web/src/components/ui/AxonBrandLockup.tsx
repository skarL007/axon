import React, { useCallback, useEffect, useRef, useState, type JSX } from 'react';
import { useTranslation } from 'react-i18next';
import { useMotionStore } from '../../stores/motionStore';
import { AxonMark } from './AxonMark';

export interface AxonBrandPulseOrigin {
  /** Normalized horizontal coordinate (0..1) in the viewport. */
  x: number;
  /** Normalized vertical coordinate (0..1) in the viewport. */
  y: number;
}

export interface AxonBrandLockupProps {
  /** Visual scale: 'hero' for auth headers, 'compact' for ambient lounges. */
  size?: 'hero' | 'compact';
  /** Optional subtitle displayed below the lockup in 'hero' mode. */
  tagline?: string;
  /** Render the subtle glowing neural filament hairline beneath the lockup. */
  showFilament?: boolean;
  /** Invoked when the user hovers or clicks the lockup to trigger a kinetic brand surge. */
  onBrandPulse?: (origin?: AxonBrandPulseOrigin) => void;
  className?: string;
}

const BRAND_SURGE_MS = 680;
const HOVER_COOLDOWN_MS = 420;

/**
 * Animated Axon brand signature: combines the neural `AxonMark`, synchronized
 * shimmer wordmark (`common:appName`), an optional sliding-spark synaptic
 * filament, and optional hero tagline. Hovering or clicking fires an instant
 * neural surge + optional `onBrandPulse` callback. Respects reduced motion cleanly.
 */
export function AxonBrandLockup({
  size = 'hero',
  tagline,
  showFilament = true,
  onBrandPulse,
  className,
}: AxonBrandLockupProps): JSX.Element {
  const { t } = useTranslation(['common']);
  const reducedMotion = useMotionStore((s) => s.reducedMotion);
  const [surgeId, setSurgeId] = useState(0);
  const [isSurging, setIsSurging] = useState(false);

  const lockupRef = useRef<HTMLDivElement>(null);
  const surgeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastHoverAtRef = useRef<number>(-Infinity);

  useEffect(() => {
    return () => {
      if (surgeTimerRef.current !== null) clearTimeout(surgeTimerRef.current);
    };
  }, []);

  const computeOrigin = useCallback((): AxonBrandPulseOrigin | undefined => {
    const el = lockupRef.current;
    if (!el || typeof window === 'undefined') return undefined;
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (rect.width <= 0 || rect.height <= 0 || vw <= 0 || vh <= 0) return undefined;
    return {
      x: Math.max(0, Math.min(1, (rect.left + rect.width / 2) / vw)),
      y: Math.max(0, Math.min(1, (rect.top + rect.height / 2) / vh)),
    };
  }, []);

  const fireBrandSurge = useCallback(
    (source: 'hover' | 'click') => {
      if (source === 'hover') {
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
        if (now - lastHoverAtRef.current < HOVER_COOLDOWN_MS) return;
        lastHoverAtRef.current = now;
      }

      const origin = computeOrigin();
      onBrandPulse?.(origin);

      if (reducedMotion) return;
      setSurgeId((prev) => prev + 1);
      setIsSurging(true);
      if (surgeTimerRef.current !== null) clearTimeout(surgeTimerRef.current);
      surgeTimerRef.current = setTimeout(() => {
        setIsSurging(false);
        surgeTimerRef.current = null;
      }, BRAND_SURGE_MS);
    },
    [computeOrigin, onBrandPulse, reducedMotion],
  );

  const handleMouseEnter = useCallback(() => {
    fireBrandSurge('hover');
  }, [fireBrandSurge]);

  const handleClick = useCallback(() => {
    fireBrandSurge('click');
  }, [fireBrandSurge]);

  const isHero = size === 'hero';
  const showSurgeFx = isSurging && !reducedMotion;

  return (
    <div
      ref={lockupRef}
      data-axon-lockup={size}
      data-axon-lockup-surging={showSurgeFx ? 'true' : 'false'}
      onMouseEnter={handleMouseEnter}
      onClick={handleClick}
      className={`flex flex-col items-center select-none transition-transform duration-200 ${
        onBrandPulse ? 'cursor-pointer hover:scale-[1.03]' : ''
      } ${isHero ? 'gap-2.5' : 'gap-1.5'} ${className ?? ''}`}
    >
      <div
        className={
          isHero
            ? 'auth-mark flex items-center gap-3'
            : 'inline-flex items-center gap-2 text-sky-300/90'
        }
      >
        <AxonMark height={isHero ? 28 : 18} animated surgeId={surgeId} />
        <span
          className={[
            'font-display leading-none font-semibold',
            isHero
              ? 'text-[1.625rem] tracking-[-0.02em]'
              : 'text-[13px] tracking-[0.04em] uppercase',
            reducedMotion ? 'text-txt-primary' : 'axon-wordmark-shimmer text-txt-primary',
            showSurgeFx ? 'axon-wordmark-surge' : '',
          ]
            .filter(Boolean)
            .join(' ')}
        >
          {t('common:appName')}
        </span>
      </div>

      {showFilament && (
        <div
          aria-hidden="true"
          data-axon-filament="true"
          className={`axon-brand-filament ${showSurgeFx ? 'axon-brand-filament-surge' : ''} ${
            isHero ? 'w-36' : 'w-24'
          }`}
        />
      )}

      {isHero && tagline && (
        <p className="label-caps text-txt-category">{tagline}</p>
      )}
    </div>
  );
}

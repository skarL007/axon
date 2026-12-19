import React, { useEffect, useId, useRef, useState, type JSX } from 'react';
import { useMotionStore } from '../../stores/motionStore';

function readSystemReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

const SURGE_DURATION_MS = 680;

export interface AxonMarkProps {
  height?: number;
  className?: string;
  /** Enable the looping left-to-right neural action-potential animation. Defaults to false. */
  animated?: boolean;
  /** Increment to fire an immediate cyan-to-mint neural overload without interrupting the continuous loop. */
  surgeId?: number;
}

/**
 * Static surfaces use the Axo silhouette. Keep the neural animation for
 * existing interactive uses, and switch to Axo under reduced motion.
 */
export function AxonMark(props: AxonMarkProps): JSX.Element {
  const { height = 24, className, animated = false, surgeId = 0 } = props;
  const storeReducedMotion = useMotionStore((s) => s.reducedMotion);
  const [systemReducedMotion, setSystemReducedMotion] = useState<boolean>(readSystemReducedMotion);
  const [activeSurgeKey, setActiveSurgeKey] = useState<number>(0);
  const lastSurgeIdRef = useRef<number>(surgeId);
  const surgeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const uid = useId();

  useEffect(() => {
    if (!animated) return;
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    let mql: MediaQueryList;
    try {
      mql = window.matchMedia('(prefers-reduced-motion: reduce)');
    } catch {
      return;
    }
    setSystemReducedMotion(mql.matches);
    const onChange = (e: MediaQueryListEvent) => setSystemReducedMotion(e.matches);
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', onChange);
      return () => mql.removeEventListener('change', onChange);
    }
    return undefined;
  }, [animated]);

  useEffect(() => {
    return () => {
      if (surgeTimerRef.current !== null) clearTimeout(surgeTimerRef.current);
    };
  }, []);

  const isAnimated = Boolean(animated && !storeReducedMotion && !systemReducedMotion);

  useEffect(() => {
    if (!isAnimated) {
      if (surgeTimerRef.current !== null) {
        clearTimeout(surgeTimerRef.current);
        surgeTimerRef.current = null;
      }
      setActiveSurgeKey(0);
      lastSurgeIdRef.current = surgeId;
      return;
    }
    if (surgeId > 0 && surgeId !== lastSurgeIdRef.current) {
      lastSurgeIdRef.current = surgeId;
      setActiveSurgeKey(surgeId);
      if (surgeTimerRef.current !== null) clearTimeout(surgeTimerRef.current);
      surgeTimerRef.current = setTimeout(() => {
        setActiveSurgeKey(0);
        surgeTimerRef.current = null;
      }, SURGE_DURATION_MS);
    }
  }, [isAnimated, surgeId]);

  const isSurging = isAnimated && activeSurgeKey > 0;
  // The artwork spans 236 x 156 units of the 256 master.
  const width = Math.round((height * 236) / 156);
  const svgClassName = [
    isAnimated ? 'axon-mark-animated' : '',
    isSurging ? 'axon-mark-surge' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ') || undefined;

  if (!isAnimated) return (
    <svg width={width} height={height} viewBox="0 42 256 158" aria-hidden="true"
      data-axon-animated="false" data-axon-surging="false" className={svgClassName}>
      <defs>
        <mask id={`axo-${uid}`} maskUnits="userSpaceOnUse" x="0" y="0" width="256" height="256">
          <image href="/icons/logo-mark.svg" width="256" height="256" />
        </mask>
      </defs>
      <rect width="256" height="256" fill="currentColor" mask={`url(#axo-${uid})`} />
    </svg>
  );

  const somaGlowId = `axon-soma-glow-${uid}`;
  const impulseGradId = `axon-impulse-grad-${uid}`;
  const dendriteGradId = `axon-dendrite-grad-${uid}`;

  return (
    <svg
      width={width}
      height={height}
      viewBox="10 50 236 156"
      fill="none"
      aria-hidden="true"
      data-axon-animated={isAnimated ? 'true' : 'false'}
      data-axon-surging={isSurging ? 'true' : 'false'}
      className={svgClassName}
    >
      {isAnimated && (
        <defs>
          <radialGradient id={somaGlowId} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="rgb(var(--accent-sky))" stopOpacity="0.92" />
            <stop offset="48%" stopColor="rgb(var(--accent-lavender))" stopOpacity="0.42" />
            <stop offset="100%" stopColor="rgb(var(--accent-sky))" stopOpacity="0" />
          </radialGradient>
          <linearGradient id={dendriteGradId} x1="0%" y1="50%" x2="100%" y2="50%">
            <stop offset="0%" stopColor="rgb(var(--accent-lavender))" />
            <stop offset="100%" stopColor="rgb(var(--accent-sky))" />
          </linearGradient>
          <linearGradient id={impulseGradId} x1="0%" y1="50%" x2="100%" y2="50%">
            <stop offset="0%" stopColor="rgb(var(--accent-sky))" />
            <stop offset="52%" stopColor="rgb(var(--accent-lavender))" />
            <stop offset="100%" stopColor="rgb(var(--accent-mint))" />
          </linearGradient>
        </defs>
      )}

      {isAnimated && (
        <>
          <circle
            cx="84"
            cy="128"
            r="44"
            fill={`url(#${somaGlowId})`}
            className="axon-soma-halo"
          />
          <circle
            cx="84"
            cy="128"
            r="34"
            stroke="rgb(var(--accent-sky))"
            strokeWidth="3.5"
            fill="none"
            className="axon-soma-ring"
          />
        </>
      )}

      <path
        fillRule="evenodd"
        d="M52 128a32 32 0 1 0 64 0a32 32 0 1 0 -64 0ZM74 128a10 10 0 1 0 20 0a10 10 0 1 0 -20 0Z"
        fill="currentColor"
        className={isAnimated ? 'axon-soma' : undefined}
      />

      {isAnimated && (
        <circle
          cx="84"
          cy="128"
          r="8"
          fill="rgb(var(--accent-sky))"
          className="axon-nucleus-core"
        />
      )}

      <g stroke="currentColor" strokeWidth="12" strokeLinecap="round">
        <path d="M64 104C54 92 46 80 40 62" className={isAnimated ? 'axon-dendrite-path' : undefined} />
        <path d="M50 85L28 80" strokeWidth="8" className={isAnimated ? 'axon-dendrite-path' : undefined} />
        <path d="M54 128H22" className={isAnimated ? 'axon-dendrite-path' : undefined} />
        <path d="M64 152C54 164 46 176 40 194" className={isAnimated ? 'axon-dendrite-path' : undefined} />
        <path d="M50 171L28 176" strokeWidth="8" className={isAnimated ? 'axon-dendrite-path' : undefined} />
        <path d="M116 128H190" strokeWidth="8" className={isAnimated ? 'axon-terminal-path' : undefined} />
        <path d="M186 128C202 128 210 108 224 98" className={isAnimated ? 'axon-terminal-path' : undefined} />
        <path d="M186 128H230" className={isAnimated ? 'axon-terminal-path' : undefined} />
        <path d="M186 128C202 128 210 148 224 158" className={isAnimated ? 'axon-terminal-path' : undefined} />
      </g>

      {isAnimated && (
        <>
          {/* Electric pulses streaming inward along the dendrites toward the soma */}
          <g stroke={`url(#${dendriteGradId})`} strokeLinecap="round" fill="none">
            <path d="M40 62C46 80 54 92 64 104" strokeWidth="5.5" className="axon-dendrite-flow" />
            <path d="M28 80L50 85" strokeWidth="4.5" className="axon-dendrite-flow" />
            <path d="M22 128H54" strokeWidth="5.5" className="axon-dendrite-flow" />
            <path d="M40 194C46 176 54 164 64 152" strokeWidth="5.5" className="axon-dendrite-flow" />
            <path d="M28 176L50 171" strokeWidth="4.5" className="axon-dendrite-flow" />
          </g>

          {/* Main axon & terminal branch action-potential stream */}
          <g stroke={`url(#${impulseGradId})`} strokeLinecap="round" fill="none">
            <path d="M116 128H190" strokeWidth="6.5" className="axon-impulse-glow" />
            <path d="M186 128C202 128 210 108 224 98" strokeWidth="5" className="axon-impulse-branch" />
            <path d="M186 128H230" strokeWidth="5" className="axon-impulse-branch" />
            <path d="M186 128C202 128 210 148 224 158" strokeWidth="5" className="axon-impulse-branch" />
          </g>

          {/* Expanding synaptic burst ripples on the 3 terminal boutons */}
          <g fill="none" stroke="rgb(var(--accent-mint))" strokeWidth="3.2">
            <circle cx="226" cy="97" r="12" className="axon-bouton-ripple axon-bouton-ripple-1" />
            <circle cx="233" cy="128" r="12" className="axon-bouton-ripple axon-bouton-ripple-2" />
            <circle cx="226" cy="159" r="12" className="axon-bouton-ripple axon-bouton-ripple-3" />
          </g>
        </>
      )}

      {/* Immediate overload flash overlay when surgeId increments (does not restart loop) */}
      {isSurging && (
        <g key={activeSurgeKey} data-axon-surge="true" fill="none" strokeLinecap="round">
          <circle
            cx="84"
            cy="128"
            r="34"
            stroke="rgb(var(--accent-mint))"
            strokeWidth="4.5"
            className="axon-surge-ring"
          />
          <path
            d="M116 128H230"
            stroke="rgb(var(--accent-mint))"
            strokeWidth="7.5"
            className="axon-surge-bolt"
          />
          <circle cx="226" cy="97" r="14" stroke="rgb(var(--accent-sky))" strokeWidth="3.5" className="axon-surge-ring" />
          <circle cx="233" cy="128" r="14" stroke="rgb(var(--accent-mint))" strokeWidth="3.5" className="axon-surge-ring" />
          <circle cx="226" cy="159" r="14" stroke="rgb(var(--accent-sky))" strokeWidth="3.5" className="axon-surge-ring" />
        </g>
      )}

      <g fill="currentColor">
        <circle cx="40" cy="62" r="10" className={isAnimated ? 'axon-dendrite-tip' : undefined} />
        <circle cx="20" cy="128" r="9" className={isAnimated ? 'axon-dendrite-tip' : undefined} />
        <circle cx="40" cy="194" r="10" className={isAnimated ? 'axon-dendrite-tip' : undefined} />
        <circle cx="26" cy="80" r="7" className={isAnimated ? 'axon-dendrite-tip' : undefined} />
        <circle cx="26" cy="176" r="7" className={isAnimated ? 'axon-dendrite-tip' : undefined} />
        <rect x="124" y="117" width="26" height="22" rx="11" className={isAnimated ? 'axon-myelin-1' : undefined} />
        <rect x="158" y="117" width="26" height="22" rx="11" className={isAnimated ? 'axon-myelin-2' : undefined} />
        <circle cx="226" cy="97" r="11" className={isAnimated ? 'axon-bouton-1' : undefined} />
        <circle cx="233" cy="128" r="11" className={isAnimated ? 'axon-bouton-2' : undefined} />
        <circle cx="226" cy="159" r="11" className={isAnimated ? 'axon-bouton-3' : undefined} />
      </g>
    </svg>
  );
}

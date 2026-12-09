import React, { useEffect, useId, useState, type JSX } from 'react';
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

export interface AxonMarkProps {
  height?: number;
  className?: string;
  /** Enable the looping left-to-right neural action-potential animation. Defaults to false. */
  animated?: boolean;
}

/**
 * The Axon mark (a neuron: soma and nucleus, branching dendrites, a
 * myelinated axon and its terminal boutons) as an inline icon that takes the
 * text colour. Geometry is `assets/brand/mark.svg`, cropped to the artwork so
 * the mark sits on the text baseline in a lockup. Decorative: the wordmark or
 * label next to it names the product.
 */
export function AxonMark(props: AxonMarkProps): JSX.Element {
  const { height = 24, className, animated = false } = props;
  const storeReducedMotion = useMotionStore((s) => s.reducedMotion);
  const [systemReducedMotion, setSystemReducedMotion] = useState<boolean>(readSystemReducedMotion);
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

  const isAnimated = Boolean(animated && !storeReducedMotion && !systemReducedMotion);
  // The artwork spans 236 x 156 units of the 256 master.
  const width = Math.round((height * 236) / 156);
  const svgClassName = [isAnimated ? 'axon-mark-animated' : '', className ?? '']
    .filter(Boolean)
    .join(' ') || undefined;

  const somaGlowId = `axon-soma-glow-${uid}`;
  const impulseGradId = `axon-impulse-grad-${uid}`;

  return (
    <svg
      width={width}
      height={height}
      viewBox="10 50 236 156"
      fill="none"
      aria-hidden="true"
      data-axon-animated={isAnimated ? 'true' : 'false'}
      className={svgClassName}
    >
      {isAnimated && (
        <defs>
          <radialGradient id={somaGlowId} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="rgb(var(--accent-sky))" stopOpacity="0.82" />
            <stop offset="52%" stopColor="rgb(var(--accent-lavender))" stopOpacity="0.34" />
            <stop offset="100%" stopColor="rgb(var(--accent-sky))" stopOpacity="0" />
          </radialGradient>
          <linearGradient id={impulseGradId} x1="0%" y1="50%" x2="100%" y2="50%">
            <stop offset="0%" stopColor="rgb(var(--accent-sky))" />
            <stop offset="55%" stopColor="rgb(var(--accent-lavender))" />
            <stop offset="100%" stopColor="rgb(var(--accent-mint))" />
          </linearGradient>
        </defs>
      )}

      {isAnimated && (
        <circle
          cx="84"
          cy="128"
          r="42"
          fill={`url(#${somaGlowId})`}
          className="axon-soma-halo"
        />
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
          r="7.5"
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
        <g stroke={`url(#${impulseGradId})`} strokeLinecap="round" fill="none">
          <path
            d="M116 128H190"
            strokeWidth="6"
            className="axon-impulse-glow"
          />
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

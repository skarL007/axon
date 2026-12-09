import { useEffect, useState } from 'react';
import { useMotionStore } from '../stores/motionStore';

/**
 * True when the system or the app's own setting asks for less motion. The
 * app's setting is mirrored onto `<html data-motion>` by `initializeMotion`
 * (stores/motionStore.ts); the system's is the `prefers-reduced-motion` query.
 */
export function isMotionReduced(): boolean {
  if (document.documentElement.dataset.motion === 'reduced') return true;
  return typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

function systemPrefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia(REDUCED_MOTION_QUERY).matches;
}

/**
 * `isMotionReduced` as React state: true when the app setting
 * (`motionStore`) or the system asks for less motion, and re-renders when
 * either changes. For components that switch what they draw, not only how
 * CSS animates it.
 */
export function useMotionReduced(): boolean {
  const appReduced = useMotionStore(s => s.reducedMotion);
  const [systemReduced, setSystemReduced] = useState(systemPrefersReducedMotion);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia(REDUCED_MOTION_QUERY);
    const onChange = () => setSystemReduced(query.matches);
    onChange();
    query.addEventListener?.('change', onChange);
    return () => query.removeEventListener?.('change', onChange);
  }, []);
  return appReduced || systemReduced;
}

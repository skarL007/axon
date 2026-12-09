import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMotionStore } from '../../stores/motionStore';

/**
 * Legacy palette map kept exported for downstream tests and accent compatibility.
 */
export const MASCOT_PALETTES = {
  idle:     { from: '#38bdf8', to: '#a78bfa', shadow: 'rgba(56,189,248,0.26)', blush: '#7dd3fc' },
  sleeping: { from: '#c4b5fd', to: '#8b5cf6', shadow: 'rgba(167,139,250,0.22)', blush: '#d8b4fe' },
  excited:  { from: '#5eeab4', to: '#38bdf8', shadow: 'rgba(94,234,180,0.30)', blush: '#6ee7b7' },
  lonely:   { from: '#7dd3fc', to: '#60a5fa', shadow: 'rgba(96,165,250,0.22)', blush: '#93c5fd' },
} as const;

export type MascotState = keyof typeof MASCOT_PALETTES;

export interface MascotPointerNorm {
  /** Normalized horizontal offset from center (-1..1). */
  x: number;
  /** Normalized vertical offset from center (-1..1). */
  y: number;
}

export interface MascotPulseMeta {
  source: 'click' | 'beat';
}

export interface MascotProps {
  state: MascotState;
  className?: string;
  interactive?: boolean;
  /** Optional page/container-wide normalized pointer (-1..1). Falls back to local hover when omitted. */
  pointerNorm?: MascotPointerNorm | null;
  /** Emitted when the user clicks/taps Axo or when the loop hits its smile/chest-glow beat (3.25s). */
  onPulse?: (meta: MascotPulseMeta) => void;
}

const STATE_AURA: Record<MascotState, { glow: string; filter: string; ring: string }> = {
  idle: {
    glow: 'radial-gradient(circle at 50% 48%, rgba(56,189,248,0.28) 0%, rgba(167,139,250,0.18) 42%, transparent 72%)',
    filter: 'drop-shadow(0 14px 26px rgba(56,189,248,0.20))',
    ring: 'rgba(56,189,248,0.68)',
  },
  sleeping: {
    glow: 'radial-gradient(circle at 50% 50%, rgba(182,150,255,0.25) 0%, rgba(124,92,210,0.14) 44%, transparent 72%)',
    filter: 'brightness(0.92) saturate(0.88) drop-shadow(0 12px 22px rgba(167,139,250,0.18))',
    ring: 'rgba(182,150,255,0.62)',
  },
  lonely: {
    glow: 'radial-gradient(circle at 50% 50%, rgba(96,165,250,0.24) 0%, rgba(56,189,248,0.12) 44%, transparent 72%)',
    filter: 'brightness(0.95) saturate(0.92) drop-shadow(0 12px 22px rgba(96,165,250,0.18))',
    ring: 'rgba(96,165,250,0.62)',
  },
  excited: {
    glow: 'radial-gradient(circle at 50% 48%, rgba(94,234,180,0.32) 0%, rgba(56,189,248,0.22) 44%, transparent 72%)',
    filter: 'brightness(1.06) saturate(1.12) drop-shadow(0 16px 28px rgba(94,234,180,0.24))',
    ring: 'rgba(94,234,180,0.72)',
  },
};

const RADIAL_MASK_STYLE: React.CSSProperties = {
  maskImage:
    'radial-gradient(circle at 50% 50%, black 46%, rgba(0, 0, 0, 0.88) 58%, rgba(0, 0, 0, 0.34) 69%, transparent 78%)',
  WebkitMaskImage:
    'radial-gradient(circle at 50% 50%, black 46%, rgba(0, 0, 0, 0.88) 58%, rgba(0, 0, 0, 0.34) 69%, transparent 78%)',
};

const BEAT_TRIGGER_SECONDS = 3.25;
const BEAT_RESET_SECONDS = 1.0;
const CLICK_BOUNCE_MS = 550;
const PULSE_RING_MS = 700;

interface TiltState {
  rx: number;
  ry: number;
  tx: number;
  ty: number;
}

const NEUTRAL_TILT: TiltState = { rx: 0, ry: 0, tx: 0, ty: 0 };

function tiltFromNorm(nx: number, ny: number): TiltState {
  const cx = Math.max(-1, Math.min(1, nx));
  const cy = Math.max(-1, Math.min(1, ny));
  return {
    rx: Number((-cy * 8.5).toFixed(2)),
    ry: Number((cx * 8.5).toFixed(2)),
    tx: Number((cx * 3.5).toFixed(2)),
    ty: Number((cy * 3.5).toFixed(2)),
  };
}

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

export function Mascot({
  state,
  className,
  interactive = true,
  pointerNorm,
  onPulse,
}: MascotProps) {
  const storeReducedMotion = useMotionStore((s) => s.reducedMotion);
  const [systemReducedMotion, setSystemReducedMotion] = useState<boolean>(readSystemReducedMotion);
  const [videoFailed, setVideoFailed] = useState(false);
  const [localTilt, setLocalTilt] = useState<TiltState>(NEUTRAL_TILT);
  const [isBouncing, setIsBouncing] = useState(false);
  const [pulseRingSeq, setPulseRingSeq] = useState(0);

  const containerRef = useRef<HTMLDivElement>(null);
  const bounceRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const beatFiredRef = useRef(false);
  const bounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const ringTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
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
  }, []);

  useEffect(() => {
    return () => {
      if (bounceTimerRef.current !== null) clearTimeout(bounceTimerRef.current);
      if (ringTimerRef.current !== null) clearTimeout(ringTimerRef.current);
    };
  }, []);

  useEffect(() => {
    beatFiredRef.current = false;
  }, [state]);

  const reducedMotion = storeReducedMotion || systemReducedMotion;
  const showStatic = reducedMotion || videoFailed;
  const canParallax = interactive && !reducedMotion;
  const usesExternalPointer = pointerNorm !== undefined;

  useEffect(() => {
    if (showStatic) return;
    if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent)) return;
    const el = videoRef.current;
    if (!el || typeof el.play !== 'function') return;
    try {
      const maybePromise = el.play();
      if (maybePromise && typeof maybePromise.catch === 'function') {
        maybePromise.catch(() => {});
      }
    } catch {
      // Ignore autoplay rejections in headless/jsdom or locked browser tabs
    }
  }, [showStatic, state]);

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!canParallax || usesExternalPointer) return;
      const el = containerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const nx = ((e.clientX - rect.left) / rect.width - 0.5) * 2;
      const ny = ((e.clientY - rect.top) / rect.height - 0.5) * 2;
      setLocalTilt(tiltFromNorm(nx, ny));
    },
    [canParallax, usesExternalPointer],
  );

  const handlePointerLeave = useCallback(() => {
    if (usesExternalPointer) return;
    setLocalTilt(NEUTRAL_TILT);
  }, [usesExternalPointer]);

  const handleClick = useCallback(() => {
    if (!interactive) return;
    onPulse?.({ source: 'click' });

    if (reducedMotion) return;

    if (bounceTimerRef.current !== null) clearTimeout(bounceTimerRef.current);
    if (isBouncing && bounceRef.current) {
      bounceRef.current.classList.remove('mascot-click-bounce');
      void bounceRef.current.offsetWidth;
      bounceRef.current.classList.add('mascot-click-bounce');
    } else {
      setIsBouncing(true);
    }
    bounceTimerRef.current = setTimeout(() => {
      setIsBouncing(false);
      bounceTimerRef.current = null;
    }, CLICK_BOUNCE_MS);

    if (ringTimerRef.current !== null) clearTimeout(ringTimerRef.current);
    setPulseRingSeq((prev) => prev + 1);
    ringTimerRef.current = setTimeout(() => {
      setPulseRingSeq(0);
      ringTimerRef.current = null;
    }, PULSE_RING_MS);
  }, [interactive, isBouncing, onPulse, reducedMotion]);

  const handleTimeUpdate = useCallback(
    (e: React.SyntheticEvent<HTMLVideoElement>) => {
      const t = e.currentTarget.currentTime;
      if (t < BEAT_RESET_SECONDS) {
        beatFiredRef.current = false;
      } else if (t >= BEAT_TRIGGER_SECONDS && !beatFiredRef.current) {
        beatFiredRef.current = true;
        onPulse?.({ source: 'beat' });
      }
    },
    [onPulse],
  );

  const effectiveTilt = useMemo<TiltState>(() => {
    if (!canParallax) return NEUTRAL_TILT;
    if (usesExternalPointer) {
      return pointerNorm ? tiltFromNorm(pointerNorm.x, pointerNorm.y) : NEUTRAL_TILT;
    }
    return localTilt;
  }, [canParallax, usesExternalPointer, pointerNorm, localTilt]);

  const aura = STATE_AURA[state];
  const palette = MASCOT_PALETTES[state];
  const stageTransform = canParallax
    ? `perspective(700px) rotateX(${effectiveTilt.rx}deg) rotateY(${effectiveTilt.ry}deg) translate3d(${effectiveTilt.tx}px, ${effectiveTilt.ty}px, 0)`
    : undefined;

  return (
    <div
      ref={containerRef}
      role="presentation"
      data-mascot-state={state}
      onPointerMove={canParallax && !usesExternalPointer ? handlePointerMove : undefined}
      onPointerLeave={canParallax && !usesExternalPointer ? handlePointerLeave : undefined}
      onClick={interactive ? handleClick : undefined}
      className={`relative select-none flex items-center justify-center ${interactive ? 'cursor-pointer' : ''} ${className ?? 'w-32 h-32'}`}
    >
      {/* Bioluminescent radial aura behind Axo */}
      <div
        aria-hidden="true"
        data-mascot="aura"
        className="pointer-events-none absolute -inset-4 rounded-full blur-xl opacity-90 transition-opacity duration-500"
        style={{ background: aura.glow }}
      />

      {/* Expanding bioluminescent ring on click/tap */}
      {pulseRingSeq > 0 && !reducedMotion && (
        <div
          key={pulseRingSeq}
          aria-hidden="true"
          data-mascot="pulse-ring"
          className="mascot-pulse-ring pointer-events-none absolute inset-2 rounded-full"
          style={{ borderColor: aura.ring }}
        />
      )}

      {/* Soft ground shadow */}
      <div
        aria-hidden="true"
        data-mascot="shadow"
        className="pointer-events-none absolute bottom-[4%] left-1/2 -translate-x-1/2 w-[54%] h-[10%] rounded-full blur-md"
        style={{ background: palette.shadow }}
      />

      {/* 3D Parallax stage */}
      <div
        data-mascot="stage"
        className={`relative w-full h-full ${!reducedMotion && state === 'idle' ? 'mascot-float' : ''}`}
        style={{
          transform: stageTransform,
          transition: 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)',
          willChange: canParallax ? 'transform' : undefined,
        }}
      >
        <div
          ref={bounceRef}
          data-mascot="bounce"
          className={`w-full h-full ${isBouncing && !reducedMotion ? 'mascot-click-bounce' : ''}`}
        >
          {showStatic ? (
            <img
              src="/mascot/axo-poster.webp?v=3"
              alt=""
              aria-hidden="true"
              draggable={false}
              data-mascot="poster"
              className="w-full h-full object-contain block pointer-events-none"
              style={{
                ...RADIAL_MASK_STYLE,
                filter: aura.filter,
              }}
            />
          ) : (
            <video
              ref={videoRef}
              autoPlay
              loop
              muted
              playsInline
              preload="auto"
              poster="/mascot/axo-poster.webp?v=3"
              aria-hidden="true"
              data-mascot="video"
              onTimeUpdate={handleTimeUpdate}
              onError={() => setVideoFailed(true)}
              className="w-full h-full object-contain block pointer-events-none"
              style={{
                ...RADIAL_MASK_STYLE,
                filter: aura.filter,
              }}
            >
              <source src="/mascot/axo-loop.webm?v=3" type="video/webm" />
              <source src="/mascot/axo-loop.mp4?v=3" type="video/mp4" />
            </video>
          )}
        </div>
      </div>

      {/* Subtle floating sleep Zs when sleeping */}
      {state === 'sleeping' && (
        <div
          aria-hidden="true"
          data-mascot="z-container"
          className="pointer-events-none absolute -top-1 right-1 flex flex-col items-end font-display font-bold text-violet-300/80 leading-none select-none"
        >
          <span className={`text-[13px] ${!reducedMotion ? 'mascot-zzz-lg' : ''}`}>Z</span>
          <span className={`text-[10px] mr-2 opacity-80 ${!reducedMotion ? 'mascot-zzz-md' : ''}`}>z</span>
          <span className={`text-[8px] mr-3.5 opacity-60 ${!reducedMotion ? 'mascot-zzz-sm' : ''}`}>z</span>
        </div>
      )}
    </div>
  );
}

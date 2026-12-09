import React, { useCallback, useEffect, useRef, useState } from 'react';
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

export interface MascotProps {
  state: MascotState;
  className?: string;
  interactive?: boolean;
}

const STATE_AURA: Record<MascotState, { glow: string; filter: string }> = {
  idle: {
    glow: 'radial-gradient(circle at 50% 48%, rgba(56,189,248,0.28) 0%, rgba(167,139,250,0.18) 42%, transparent 72%)',
    filter: 'drop-shadow(0 14px 26px rgba(56,189,248,0.20))',
  },
  sleeping: {
    glow: 'radial-gradient(circle at 50% 50%, rgba(182,150,255,0.25) 0%, rgba(124,92,210,0.14) 44%, transparent 72%)',
    filter: 'brightness(0.92) saturate(0.88) drop-shadow(0 12px 22px rgba(167,139,250,0.18))',
  },
  lonely: {
    glow: 'radial-gradient(circle at 50% 50%, rgba(96,165,250,0.24) 0%, rgba(56,189,248,0.12) 44%, transparent 72%)',
    filter: 'brightness(0.95) saturate(0.92) drop-shadow(0 12px 22px rgba(96,165,250,0.18))',
  },
  excited: {
    glow: 'radial-gradient(circle at 50% 48%, rgba(94,234,180,0.32) 0%, rgba(56,189,248,0.22) 44%, transparent 72%)',
    filter: 'brightness(1.06) saturate(1.12) drop-shadow(0 16px 28px rgba(94,234,180,0.24))',
  },
};

const RADIAL_MASK_STYLE: React.CSSProperties = {
  maskImage: 'radial-gradient(circle at center, black 54%, transparent 78%)',
  WebkitMaskImage: 'radial-gradient(circle at center, black 54%, transparent 78%)',
};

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

export function Mascot({ state, className, interactive = true }: MascotProps) {
  const storeReducedMotion = useMotionStore((s) => s.reducedMotion);
  const [systemReducedMotion, setSystemReducedMotion] = useState<boolean>(readSystemReducedMotion);
  const [videoFailed, setVideoFailed] = useState(false);
  const [tilt, setTilt] = useState<{ rx: number; ry: number; tx: number; ty: number }>({
    rx: 0,
    ry: 0,
    tx: 0,
    ty: 0,
  });

  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);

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

  const reducedMotion = storeReducedMotion || systemReducedMotion;
  const showStatic = reducedMotion || videoFailed;
  const canParallax = interactive && !reducedMotion;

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
      if (!canParallax) return;
      const el = containerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const nx = Math.max(-1, Math.min(1, ((e.clientX - rect.left) / rect.width - 0.5) * 2));
      const ny = Math.max(-1, Math.min(1, ((e.clientY - rect.top) / rect.height - 0.5) * 2));
      setTilt({
        rx: Number((-ny * 8.5).toFixed(2)),
        ry: Number((nx * 8.5).toFixed(2)),
        tx: Number((nx * 3.5).toFixed(2)),
        ty: Number((ny * 3.5).toFixed(2)),
      });
    },
    [canParallax],
  );

  const handlePointerLeave = useCallback(() => {
    setTilt({ rx: 0, ry: 0, tx: 0, ty: 0 });
  }, []);

  const aura = STATE_AURA[state];
  const palette = MASCOT_PALETTES[state];
  const stageTransform = canParallax
    ? `perspective(700px) rotateX(${tilt.rx}deg) rotateY(${tilt.ry}deg) translate3d(${tilt.tx}px, ${tilt.ty}px, 0)`
    : undefined;

  return (
    <div
      ref={containerRef}
      role="presentation"
      data-mascot-state={state}
      onPointerMove={canParallax ? handlePointerMove : undefined}
      onPointerLeave={canParallax ? handlePointerLeave : undefined}
      className={`relative select-none flex items-center justify-center ${className ?? 'w-32 h-32'}`}
    >
      {/* Bioluminescent radial aura behind Axo */}
      <div
        aria-hidden="true"
        data-mascot="aura"
        className="pointer-events-none absolute -inset-4 rounded-full blur-xl opacity-90 transition-opacity duration-500"
        style={{ background: aura.glow }}
      />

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
        {showStatic ? (
          <img
            src="/mascot/axo-poster.webp?v=2"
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
            poster="/mascot/axo-poster.webp?v=2"
            aria-hidden="true"
            data-mascot="video"
            onError={() => setVideoFailed(true)}
            className="w-full h-full object-contain block pointer-events-none"
            style={{
              ...RADIAL_MASK_STYLE,
              filter: aura.filter,
            }}
          >
            <source src="/mascot/axo-loop.webm?v=2" type="video/webm" />
            <source src="/mascot/axo-loop.mp4?v=2" type="video/mp4" />
          </video>
        )}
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

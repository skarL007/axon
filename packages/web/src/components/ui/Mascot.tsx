import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMotionStore } from '../../stores/motionStore';

const LazyMascot3DCanvas = lazy(() => import('./Mascot3DCanvas'));

function hasWebGLSupport(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent)) return false;
  return typeof WebGLRenderingContext !== 'undefined';
}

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

export type MascotFormMood = 'idle' | 'watching' | 'privacy' | 'success';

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
  /** Optional form interaction state (e.g. login username/password focus or submission). */
  formMood?: MascotFormMood;
  /** Optional page/container-wide normalized pointer (-1..1). Falls back to local hover when omitted. */
  pointerNorm?: MascotPointerNorm | null;
  /** Emitted when the user clicks/taps/drags Axo or when the loop hits its 3D brand-ignition beat (3.73s). */
  onPulse?: (meta: MascotPulseMeta) => void;
}

const STATE_AURA: Record<MascotState, { glow: string; filter: string; ring: string; rim: string; spark: string }> = {
  idle: {
    glow: 'radial-gradient(circle at 50% 48%, rgba(56,189,248,0.30) 0%, rgba(167,139,250,0.20) 44%, transparent 74%)',
    filter: 'drop-shadow(0 16px 28px rgba(56,189,248,0.24))',
    ring: 'rgba(56,189,248,0.78)',
    rim: 'rgba(120,224,250,0.52)',
    spark: '#7dd3fc',
  },
  sleeping: {
    glow: 'radial-gradient(circle at 50% 50%, rgba(182,150,255,0.26) 0%, rgba(124,92,210,0.15) 45%, transparent 74%)',
    filter: 'brightness(0.92) saturate(0.88) drop-shadow(0 12px 22px rgba(167,139,250,0.20))',
    ring: 'rgba(182,150,255,0.68)',
    rim: 'rgba(196,181,253,0.44)',
    spark: '#c4b5fd',
  },
  lonely: {
    glow: 'radial-gradient(circle at 50% 50%, rgba(96,165,250,0.25) 0%, rgba(56,189,248,0.13) 45%, transparent 74%)',
    filter: 'brightness(0.95) saturate(0.92) drop-shadow(0 12px 22px rgba(96,165,250,0.20))',
    ring: 'rgba(96,165,250,0.68)',
    rim: 'rgba(147,197,253,0.44)',
    spark: '#93c5fd',
  },
  excited: {
    glow: 'radial-gradient(circle at 50% 48%, rgba(94,234,180,0.34) 0%, rgba(56,189,248,0.24) 45%, transparent 74%)',
    filter: 'brightness(1.06) saturate(1.12) drop-shadow(0 16px 28px rgba(94,234,180,0.26))',
    ring: 'rgba(94,234,180,0.82)',
    rim: 'rgba(94,234,180,0.56)',
    spark: '#5eeab4',
  },
};

/**
 * Wide soft radial mask + lighten blend applied ONLY when a browser (such as
 * Safari without VP9 alpha) falls back to the opaque H.264 `.mp4` track.
 * Native VP9 `yuva420p` `.webm?v=5` and RGBA `.webp?v=5` render unmasked with
 * genuine alpha transparency so Axo's full 3D silhouette & glow never clip.
 */
const MP4_FALLBACK_STYLE: React.CSSProperties = {
  mixBlendMode: 'lighten',
  maskImage:
    'radial-gradient(circle at 50% 50%, black 58%, rgba(0, 0, 0, 0.85) 72%, transparent 88%)',
  WebkitMaskImage:
    'radial-gradient(circle at 50% 50%, black 58%, rgba(0, 0, 0, 0.85) 72%, transparent 88%)',
};

const MASCOT_WEBM_SRC = '/mascot/axo-loop.webm?v=5';
const MASCOT_MP4_SRC = '/mascot/axo-loop.mp4?v=5';
const MASCOT_POSTER_SRC = '/mascot/axo-poster.webp?v=5';
const MASCOT_CANVAS_SIZE = 512;

const BEAT_TRIGGER_SECONDS = 3.73;
const BEAT_RESET_SECONDS = 1.0;
const CLICK_BOUNCE_MS = 550;
const PULSE_RING_MS = 720;
const CLICK_SPEED_BOOST_RATE = 1.65;
const CLICK_SPEED_BOOST_MS = 700;
const DRAG_THRESHOLD_PX = 6;
const SPRING_RETURN_MS = 600;

const SPARK_ANGLES_DEG = [0, 45, 90, 135, 180, 225, 270, 315] as const;

type VideoWithFrameCallback = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: () => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

interface TiltState {
  rx: number;
  ry: number;
  tx: number;
  ty: number;
}

const NEUTRAL_TILT: TiltState = { rx: 0, ry: 0, tx: 0, ty: 0 };

const FORM_MOOD_VISUALS: Record<
  MascotFormMood,
  {
    tiltBias: TiltState;
    scale: number;
    glowOverride?: string;
    filterOverride?: string;
  }
> = {
  idle: {
    tiltBias: NEUTRAL_TILT,
    scale: 1,
  },
  watching: {
    tiltBias: { rx: 2, ry: -7, tx: -4, ty: 0 },
    scale: 1.02,
    glowOverride:
      'radial-gradient(circle at 44% 48%, rgba(56,189,248,0.38) 0%, rgba(120,224,250,0.22) 44%, transparent 74%)',
    filterOverride: 'brightness(1.03) saturate(1.06) drop-shadow(0 16px 30px rgba(56,189,248,0.30))',
  },
  privacy: {
    tiltBias: { rx: -5, ry: 15, tx: 6, ty: 2 },
    scale: 0.96,
    glowOverride:
      'radial-gradient(circle at 56% 50%, rgba(167,139,250,0.30) 0%, rgba(124,92,210,0.18) 46%, transparent 74%)',
    filterOverride: 'brightness(0.88) saturate(0.85) drop-shadow(0 12px 24px rgba(167,139,250,0.26))',
  },
  success: {
    tiltBias: { rx: 4, ry: 0, tx: 0, ty: -4 },
    scale: 1.04,
    glowOverride:
      'radial-gradient(circle at 50% 46%, rgba(94,234,180,0.40) 0%, rgba(56,189,248,0.26) 46%, transparent 76%)',
    filterOverride: 'brightness(1.08) saturate(1.15) drop-shadow(0 16px 32px rgba(94,234,180,0.34))',
  },
};

function clampNorm(v: number): number {
  return Math.max(-1, Math.min(1, v));
}

function tiltFromNorm(nx: number, ny: number): TiltState {
  const cx = clampNorm(nx);
  const cy = clampNorm(ny);
  return {
    rx: Number((-cy * 12).toFixed(2)),
    ry: Number((cx * 18).toFixed(2)),
    tx: Number((cx * 16).toFixed(2)),
    ty: Number((cy * 16).toFixed(2)),
  };
}

function dragTiltFromNorm(nx: number, ny: number): TiltState {
  const cx = clampNorm(nx);
  const cy = clampNorm(ny);
  return {
    rx: Number((-cy * 26).toFixed(2)),
    ry: Number((cx * 36).toFixed(2)),
    tx: Number((cx * 20).toFixed(2)),
    ty: Number((cy * 16).toFixed(2)),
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
  formMood = 'idle',
  pointerNorm,
  onPulse,
}: MascotProps) {
  const storeReducedMotion = useMotionStore((s) => s.reducedMotion);
  const [systemReducedMotion, setSystemReducedMotion] = useState<boolean>(readSystemReducedMotion);
  const [webglFailed, setWebglFailed] = useState<boolean>(() => !hasWebGLSupport());
  const [videoFailed, setVideoFailed] = useState(false);
  const [isOpaqueMp4Fallback, setIsOpaqueMp4Fallback] = useState(false);
  const [localNorm, setLocalNorm] = useState<MascotPointerNorm | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [dragNorm, setDragNorm] = useState<MascotPointerNorm | null>(null);
  const [isSpringReturning, setIsSpringReturning] = useState(false);
  const [isBouncing, setIsBouncing] = useState(false);
  const [pulseRingSeq, setPulseRingSeq] = useState(0);

  const containerRef = useRef<HTMLDivElement>(null);
  const bounceRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const beatFiredRef = useRef(false);
  const bounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const ringTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const speedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const springTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suppressClickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suppressNextClickRef = useRef(false);
  const dragSessionRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    moved: boolean;
  } | null>(null);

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
      if (speedTimerRef.current !== null) clearTimeout(speedTimerRef.current);
      if (springTimerRef.current !== null) clearTimeout(springTimerRef.current);
      if (suppressClickTimerRef.current !== null) clearTimeout(suppressClickTimerRef.current);
    };
  }, []);

  useEffect(() => {
    beatFiredRef.current = false;
  }, [state]);

  const reducedMotion = storeReducedMotion || systemReducedMotion;
  const useWebGL3D = interactive && !reducedMotion && !webglFailed;
  const showStatic = reducedMotion || videoFailed;
  const canParallax = interactive && !reducedMotion && !useWebGL3D;
  const usesExternalPointer = pointerNorm !== undefined;

  const handleWebGLFallback = useCallback(() => {
    setWebglFailed(true);
  }, []);

  const handleWebGLDragChange = useCallback((dragging: boolean) => {
    setIsDragging(dragging);
  }, []);

  // Offscreen <video> decoded into <canvas> at 60fps for 2D fallback (skipped when WebGL 3D is active)
  useEffect(() => {
    if (showStatic || useWebGL3D) return;
    const video = videoRef.current as VideoWithFrameCallback | null;
    const canvas = canvasRef.current;
    if (!video) return;

    // Reinforce PiP / remote-playback opt-out via both HTML attributes (JSX) and IDL properties
    try {
      video.disablePictureInPicture = true;
      (video as HTMLVideoElement & { disableRemotePlayback?: boolean }).disableRemotePlayback = true;
    } catch {
      // ignore if read-only in a constrained runtime
    }

    const isJsdom = typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent);

    const safePlay = () => {
      if (isJsdom || typeof video.play !== 'function') return;
      try {
        const maybePromise = video.play();
        if (maybePromise && typeof maybePromise.catch === 'function') {
          maybePromise.catch(() => {});
        }
      } catch {
        // Ignore autoplay rejections in headless/jsdom or locked browser tabs
      }
    };

    const safePause = () => {
      if (isJsdom || typeof video.pause !== 'function') return;
      try {
        video.pause();
      } catch {
        // Ignore pause errors
      }
    };

    if (typeof document === 'undefined' || !document.hidden) {
      safePlay();
    }

    if (!canvas) return;

    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext('2d');
    } catch {
      ctx = null;
    }
    if (!ctx) return;
    const context = ctx;

    let disposed = false;
    let hasVideoFrame = false;
    let lastFrameDrawnAt = 0;
    let rvfcHandle: number | null = null;
    let rafHandle: number | null = null;
    let useRafFallback = typeof video.requestVideoFrameCallback !== 'function';

    const drawPoster = (img: HTMLImageElement) => {
      if (disposed || hasVideoFrame) return;
      if (img.naturalWidth <= 0 || img.naturalHeight <= 0) return;
      context.clearRect(0, 0, MASCOT_CANVAS_SIZE, MASCOT_CANVAS_SIZE);
      context.drawImage(img, 0, 0, MASCOT_CANVAS_SIZE, MASCOT_CANVAS_SIZE);
    };

    const posterImg = typeof Image === 'function' ? new Image() : null;
    if (posterImg) {
      posterImg.decoding = 'async';
      posterImg.onload = () => drawPoster(posterImg);
      posterImg.src = MASCOT_POSTER_SRC;
      if (posterImg.complete && posterImg.naturalWidth > 0) {
        drawPoster(posterImg);
      }
    }

    const drawVideoFrame = (): boolean => {
      if (disposed) return false;
      if (video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
        return false;
      }
      context.clearRect(0, 0, MASCOT_CANVAS_SIZE, MASCOT_CANVAS_SIZE);
      context.drawImage(video, 0, 0, MASCOT_CANVAS_SIZE, MASCOT_CANVAS_SIZE);
      hasVideoFrame = true;
      lastFrameDrawnAt = Date.now();
      return true;
    };

    const cancelLoop = () => {
      if (rvfcHandle !== null && typeof video.cancelVideoFrameCallback === 'function') {
        try {
          video.cancelVideoFrameCallback(rvfcHandle);
        } catch {
          // ignore
        }
        rvfcHandle = null;
      }
      if (
        rafHandle !== null &&
        typeof window !== 'undefined' &&
        typeof window.cancelAnimationFrame === 'function'
      ) {
        window.cancelAnimationFrame(rafHandle);
        rafHandle = null;
      }
    };

    const onVideoFrame = () => {
      rvfcHandle = null;
      if (disposed || (typeof document !== 'undefined' && document.hidden)) return;
      drawVideoFrame();
      scheduleNext();
    };

    const onAnimationFrame = () => {
      rafHandle = null;
      if (disposed || (typeof document !== 'undefined' && document.hidden)) return;
      drawVideoFrame();
      scheduleNext();
    };

    const scheduleNext = () => {
      if (disposed || (typeof document !== 'undefined' && document.hidden)) return;
      if (!useRafFallback && typeof video.requestVideoFrameCallback === 'function') {
        if (rvfcHandle === null) {
          rvfcHandle = video.requestVideoFrameCallback(onVideoFrame);
        }
      } else if (
        rafHandle === null &&
        typeof window !== 'undefined' &&
        typeof window.requestAnimationFrame === 'function'
      ) {
        rafHandle = window.requestAnimationFrame(onAnimationFrame);
      }
    };

    const onVideoReady = () => {
      if (disposed || (typeof document !== 'undefined' && document.hidden)) return;
      drawVideoFrame();
      scheduleNext();
    };

    // Self-heal if a browser throttles requestVideoFrameCallback on offscreen <video>
    const onVideoTimeUpdate = () => {
      if (disposed || (typeof document !== 'undefined' && document.hidden)) return;
      if (!useRafFallback && !video.paused && video.readyState >= 2 && Date.now() - lastFrameDrawnAt > 450) {
        useRafFallback = true;
        cancelLoop();
        drawVideoFrame();
        scheduleNext();
      }
    };

    const onVisibilityChange = () => {
      if (disposed) return;
      if (document.hidden) {
        cancelLoop();
        safePause();
      } else {
        safePlay();
        drawVideoFrame();
        scheduleNext();
      }
    };

    video.addEventListener('loadeddata', onVideoReady);
    video.addEventListener('canplay', onVideoReady);
    video.addEventListener('playing', onVideoReady);
    video.addEventListener('timeupdate', onVideoTimeUpdate);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    if (typeof document === 'undefined' || !document.hidden) {
      drawVideoFrame();
      scheduleNext();
    }

    return () => {
      disposed = true;
      if (posterImg) posterImg.onload = null;
      cancelLoop();
      video.removeEventListener('loadeddata', onVideoReady);
      video.removeEventListener('canplay', onVideoReady);
      video.removeEventListener('playing', onVideoReady);
      video.removeEventListener('timeupdate', onVideoTimeUpdate);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [showStatic, useWebGL3D, state]);

  const triggerJoyBurst = useCallback(() => {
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

    const video = videoRef.current;
    if (video) {
      if (speedTimerRef.current !== null) clearTimeout(speedTimerRef.current);
      try {
        video.playbackRate = CLICK_SPEED_BOOST_RATE;
      } catch {
        // ignore if playbackRate cannot be mutated in this environment
      }
      speedTimerRef.current = setTimeout(() => {
        if (videoRef.current) {
          try {
            videoRef.current.playbackRate = 1.0;
          } catch {
            // ignore
          }
        }
        speedTimerRef.current = null;
      }, CLICK_SPEED_BOOST_MS);
    }
  }, [interactive, isBouncing, onPulse, reducedMotion]);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!canParallax) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.stopPropagation();

      if (springTimerRef.current !== null) {
        clearTimeout(springTimerRef.current);
        springTimerRef.current = null;
      }
      setIsSpringReturning(false);

      dragSessionRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        moved: false,
      };
      setIsDragging(true);

      try {
        e.currentTarget.setPointerCapture?.(e.pointerId);
      } catch {
        // jsdom / synthetic events may not support pointer capture
      }
    },
    [canParallax],
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!canParallax) return;

      const drag = dragSessionRef.current;
      if (drag && drag.pointerId === e.pointerId) {
        const dx = e.clientX - drag.startX;
        const dy = e.clientY - drag.startY;
        if (!drag.moved && Math.hypot(dx, dy) > DRAG_THRESHOLD_PX) {
          drag.moved = true;
        }
        const rect = containerRef.current?.getBoundingClientRect();
        const span = rect && rect.width > 0 ? Math.max(80, rect.width * 0.65) : 120;
        const nx = clampNorm(dx / span);
        const ny = clampNorm(dy / span);
        setDragNorm({ x: nx, y: ny });
        return;
      }

      if (usesExternalPointer) return;
      const el = containerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const nx = clampNorm(((e.clientX - rect.left) / rect.width - 0.5) * 2);
      const ny = clampNorm(((e.clientY - rect.top) / rect.height - 0.5) * 2);
      setLocalNorm({ x: nx, y: ny });
    },
    [canParallax, usesExternalPointer],
  );

  const finishDrag = useCallback(
    (e: React.PointerEvent<HTMLDivElement>, emitPulseIfDragged: boolean) => {
      const drag = dragSessionRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      const wasDrag = drag.moved;
      dragSessionRef.current = null;

      try {
        if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // ignore pointer capture release failures in jsdom
      }

      setIsDragging(false);
      setDragNorm(null);

      if (wasDrag) {
        setIsSpringReturning(true);
        if (springTimerRef.current !== null) clearTimeout(springTimerRef.current);
        springTimerRef.current = setTimeout(() => {
          setIsSpringReturning(false);
          springTimerRef.current = null;
        }, SPRING_RETURN_MS);

        if (emitPulseIfDragged) {
          suppressNextClickRef.current = true;
          if (suppressClickTimerRef.current !== null) clearTimeout(suppressClickTimerRef.current);
          suppressClickTimerRef.current = setTimeout(() => {
            suppressNextClickRef.current = false;
            suppressClickTimerRef.current = null;
          }, 50);
          triggerJoyBurst();
        }
      }
    },
    [triggerJoyBurst],
  );

  const handlePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      finishDrag(e, true);
    },
    [finishDrag],
  );

  const handlePointerCancel = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      finishDrag(e, false);
    },
    [finishDrag],
  );

  const handlePointerLeave = useCallback(() => {
    if (usesExternalPointer) return;
    setLocalNorm(null);
  }, [usesExternalPointer]);

  const handleClick = useCallback(() => {
    if (!interactive) return;
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      if (suppressClickTimerRef.current !== null) {
        clearTimeout(suppressClickTimerRef.current);
        suppressClickTimerRef.current = null;
      }
      return;
    }
    triggerJoyBurst();
  }, [interactive, triggerJoyBurst]);

  const handleVideoMetadata = useCallback((e: React.SyntheticEvent<HTMLVideoElement>) => {
    const src = e.currentTarget.currentSrc || '';
    setIsOpaqueMp4Fallback(src.includes('.mp4'));
  }, []);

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

  const activeNorm = useMemo<MascotPointerNorm | null>(() => {
    if (!canParallax) return null;
    if (isDragging && dragNorm) return dragNorm;
    if (usesExternalPointer) {
      return pointerNorm ? { x: clampNorm(pointerNorm.x), y: clampNorm(pointerNorm.y) } : null;
    }
    return localNorm;
  }, [canParallax, isDragging, dragNorm, usesExternalPointer, pointerNorm, localNorm]);

  const moodVisual = FORM_MOOD_VISUALS[formMood];

  const effectiveTilt = useMemo<TiltState>(() => {
    if (!canParallax) return NEUTRAL_TILT;
    if (isDragging && dragNorm) return dragTiltFromNorm(dragNorm.x, dragNorm.y);
    const baseTilt = activeNorm ? tiltFromNorm(activeNorm.x, activeNorm.y) : NEUTRAL_TILT;
    if (formMood === 'idle') return baseTilt;
    const bias = moodVisual.tiltBias;
    if (!activeNorm) return bias;
    return {
      rx: Number(Math.max(-22, Math.min(22, baseTilt.rx + bias.rx * 0.45)).toFixed(2)),
      ry: Number(Math.max(-26, Math.min(26, baseTilt.ry + bias.ry * 0.45)).toFixed(2)),
      tx: Number(Math.max(-20, Math.min(20, baseTilt.tx + bias.tx * 0.5)).toFixed(2)),
      ty: Number(Math.max(-20, Math.min(20, baseTilt.ty + bias.ty * 0.5)).toFixed(2)),
    };
  }, [canParallax, isDragging, dragNorm, activeNorm, formMood, moodVisual.tiltBias]);

  const aura = STATE_AURA[state];
  const effectiveGlow = moodVisual.glowOverride ?? aura.glow;
  const effectiveFilter = moodVisual.filterOverride ?? aura.filter;
  const palette = MASCOT_PALETTES[state];
  const scaleSuffix = !isDragging && moodVisual.scale !== 1 ? ` scale3d(${moodVisual.scale}, ${moodVisual.scale}, 1)` : '';
  const stageTransform = canParallax
    ? `perspective(700px) rotateX(${effectiveTilt.rx}deg) rotateY(${effectiveTilt.ry}deg) translate3d(${effectiveTilt.tx}px, ${effectiveTilt.ty}px, 0)${scaleSuffix}`
    : undefined;

  const stageTransition = isDragging
    ? 'none'
    : isSpringReturning
      ? 'transform 560ms cubic-bezier(0.34, 1.56, 0.64, 1)'
      : 'transform 190ms cubic-bezier(0.22, 1, 0.36, 1)';

  const rimSpotlightStyle = useMemo<React.CSSProperties>(() => {
    const nx = activeNorm?.x ?? 0;
    const ny = activeNorm?.y ?? 0;
    const cx = (50 + nx * 38).toFixed(1);
    const cy = (50 + ny * 38).toFixed(1);
    const dist = activeNorm ? Math.min(1.42, Math.hypot(nx, ny)) : 1.42;
    const proximity = activeNorm ? Math.max(0, 1 - dist / 1.42) : 0;
    const opacity = activeNorm ? Number((0.36 + proximity * 0.54).toFixed(2)) : 0;
    return {
      background: `radial-gradient(circle at ${cx}% ${cy}%, ${aura.rim} 0%, rgba(167,139,250,0.22) 34%, transparent 68%)`,
      opacity,
    };
  }, [activeNorm, aura.rim]);

  const canvasStyle = useMemo<React.CSSProperties>(() => {
    if (isOpaqueMp4Fallback) {
      return {
        ...MP4_FALLBACK_STYLE,
        filter: effectiveFilter,
      };
    }
    return { filter: effectiveFilter };
  }, [effectiveFilter, isOpaqueMp4Fallback]);

  if (useWebGL3D) {
    return (
      <div
        ref={containerRef}
        role="presentation"
        data-mascot-state={state}
        data-mascot-focus={formMood}
        data-mascot-dragging={isDragging ? 'true' : 'false'}
        className={`relative select-none flex items-center justify-center ${className ?? 'w-32 h-32'}`}
      >
        {/* Subtle ambient aura matching state/formMood behind the transparent WebGL canvas */}
        <div
          aria-hidden="true"
          data-mascot="aura"
          className="pointer-events-none absolute -inset-4 rounded-full blur-xl opacity-80 transition-opacity duration-500"
          style={{ background: effectiveGlow }}
        />

        {/* Soft ground shadow */}
        <div
          aria-hidden="true"
          data-mascot="shadow"
          className="pointer-events-none absolute bottom-[4%] left-1/2 -translate-x-1/2 w-[54%] h-[10%] rounded-full blur-md"
          style={{ background: palette.shadow }}
        />

        <div className="relative z-10 w-full h-full">
          <Suspense
            fallback={
              <img
                src={MASCOT_POSTER_SRC}
                alt=""
                aria-hidden="true"
                draggable={false}
                data-mascot="poster"
                className="w-full h-full object-contain block pointer-events-none"
                style={{ filter: effectiveFilter }}
              />
            }
          >
            <LazyMascot3DCanvas
              state={state}
              formMood={formMood}
              interactive={interactive}
              pointerNorm={pointerNorm}
              onPulse={onPulse}
              onFallback={handleWebGLFallback}
              onDragChange={handleWebGLDragChange}
            />
          </Suspense>
        </div>

        {/* Subtle floating sleep Zs when sleeping */}
        {state === 'sleeping' && (
          <div
            aria-hidden="true"
            data-mascot="z-container"
            className="pointer-events-none absolute -top-1 right-1 z-20 flex flex-col items-end font-display font-bold text-violet-300/80 leading-none select-none"
          >
            <span className="text-[13px] mascot-zzz-lg">Z</span>
            <span className="text-[10px] mr-2 opacity-80 mascot-zzz-md">z</span>
            <span className="text-[8px] mr-3.5 opacity-60 mascot-zzz-sm">z</span>
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      role="presentation"
      data-mascot-state={state}
      data-mascot-focus={formMood}
      data-mascot-dragging={isDragging ? 'true' : 'false'}
      onPointerDown={canParallax ? handlePointerDown : undefined}
      onPointerMove={canParallax ? handlePointerMove : undefined}
      onPointerUp={canParallax ? handlePointerUp : undefined}
      onPointerCancel={canParallax ? handlePointerCancel : undefined}
      onPointerLeave={canParallax && !usesExternalPointer ? handlePointerLeave : undefined}
      onClick={interactive ? handleClick : undefined}
      className={`relative select-none flex items-center justify-center ${
        canParallax ? 'touch-none' : ''
      } ${interactive ? (isDragging ? 'cursor-grabbing' : 'cursor-grab') : ''} ${className ?? 'w-32 h-32'}`}
    >
      {/* Hidden offscreen decoder video: prevents Opera/Edge floating PiP & Lucid overlays */}
      {!showStatic && (
        <video
          ref={videoRef}
          autoPlay
          loop
          muted
          playsInline
          preload="auto"
          disablePictureInPicture
          disableRemotePlayback
          controlsList="nodownload noplaybackrate noremoteplayback"
          poster={MASCOT_POSTER_SRC}
          aria-hidden="true"
          tabIndex={-1}
          data-mascot="video"
          data-mascot-mp4-fallback={isOpaqueMp4Fallback ? 'true' : 'false'}
          onLoadedMetadata={handleVideoMetadata}
          onLoadedData={handleVideoMetadata}
          onTimeUpdate={handleTimeUpdate}
          onError={() => setVideoFailed(true)}
          className="pointer-events-none fixed -top-[9999px] -left-[9999px] w-px h-px opacity-0"
        >
          <source src={MASCOT_WEBM_SRC} type="video/webm" />
          <source src={MASCOT_MP4_SRC} type="video/mp4" />
        </video>
      )}

      {/* Bioluminescent radial aura behind Axo */}
      <div
        aria-hidden="true"
        data-mascot="aura"
        className="pointer-events-none absolute -inset-4 rounded-full blur-xl opacity-90 transition-opacity duration-500"
        style={{ background: effectiveGlow }}
      />

      {/* Directional rim spotlight tracking cursor proximity & drag angle */}
      <div
        aria-hidden="true"
        data-mascot="rim-spotlight"
        className="pointer-events-none absolute -inset-3 rounded-full blur-lg transition-opacity duration-200"
        style={rimSpotlightStyle}
      />

      {/* Click joy-burst: double expanding rings + 8 radial CSS spark motes */}
      {pulseRingSeq > 0 && !reducedMotion && (
        <div key={pulseRingSeq} aria-hidden="true" className="pointer-events-none absolute inset-0">
          <div
            data-mascot="pulse-ring"
            className="mascot-pulse-ring pointer-events-none absolute inset-2 rounded-full"
            style={{ borderColor: aura.ring }}
          />
          <div
            data-mascot="pulse-ring-echo"
            className="mascot-pulse-ring mascot-pulse-ring-echo pointer-events-none absolute inset-4 rounded-full"
            style={{ borderColor: aura.rim }}
          />
          {SPARK_ANGLES_DEG.map((deg, idx) => {
            const rad = (deg * Math.PI) / 180;
            const reach = idx % 2 === 0 ? 78 : 64;
            const sx = `${Math.round(Math.cos(rad) * reach)}px`;
            const sy = `${Math.round(Math.sin(rad) * reach)}px`;
            const sparkStyle = {
              '--spark-x': sx,
              '--spark-y': sy,
              backgroundColor: idx % 2 === 0 ? aura.spark : '#a78bfa',
              boxShadow: `0 0 8px ${idx % 2 === 0 ? aura.spark : '#a78bfa'}`,
            } as React.CSSProperties;
            return (
              <span
                key={deg}
                data-mascot="spark-mote"
                className="mascot-spark-mote"
                style={sparkStyle}
              />
            );
          })}
        </div>
      )}

      {/* Soft ground shadow */}
      <div
        aria-hidden="true"
        data-mascot="shadow"
        className="pointer-events-none absolute bottom-[4%] left-1/2 -translate-x-1/2 w-[54%] h-[10%] rounded-full blur-md"
        style={{ background: palette.shadow }}
      />

      {/* Separate float layer so CSS float keyframes never override 3D stage transform */}
      <div
        className={`relative w-full h-full ${
          !reducedMotion && state === 'idle' && !isDragging ? 'mascot-float' : ''
        }`}
      >
        {/* 3D Parallax & Drag-Orbit stage */}
        <div
          data-mascot="stage"
          className="relative w-full h-full"
          style={{
            transform: stageTransform,
            transformStyle: 'preserve-3d',
            transition: stageTransition,
            willChange: canParallax ? 'transform' : undefined,
          }}
        >
          <div
            ref={bounceRef}
            data-mascot="bounce"
            className={`relative w-full h-full ${isBouncing && !reducedMotion ? 'mascot-click-bounce' : ''}`}
            style={{ transform: 'translateZ(0px)' }}
          >
            {showStatic ? (
              <img
                src={MASCOT_POSTER_SRC}
                alt=""
                aria-hidden="true"
                draggable={false}
                data-mascot="poster"
                className="w-full h-full object-contain block pointer-events-none"
                style={{ filter: effectiveFilter }}
              />
            ) : (
              <canvas
                ref={canvasRef}
                width={MASCOT_CANVAS_SIZE}
                height={MASCOT_CANVAS_SIZE}
                aria-hidden="true"
                data-mascot="canvas"
                data-mascot-mp4-fallback={isOpaqueMp4Fallback ? 'true' : 'false'}
                className="w-full h-full object-contain block pointer-events-none"
                style={canvasStyle}
              />
            )}
          </div>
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

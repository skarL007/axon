import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useMotionStore } from '../../stores/motionStore';
import {
  createWebGLContext,
  evaluatePixarBlinkEnvelope,
  getCachedLive25DAssets,
  Live25DRenderer,
  preloadLive25DAssets,
  type RingPulse,
  type SparkParticle,
} from './mascot25dEngine';

/**
 * Palette map kept exported for downstream tests and accent compatibility.
 */
export const MASCOT_PALETTES = {
  idle:     { from: '#38bdf8', to: '#a78bfa', shadow: 'rgba(56,189,248,0.22)', blush: '#7dd3fc' },
  sleeping: { from: '#c4b5fd', to: '#8b5cf6', shadow: 'rgba(167,139,250,0.18)', blush: '#d8b4fe' },
  excited:  { from: '#5eeab4', to: '#38bdf8', shadow: 'rgba(94,234,180,0.24)', blush: '#6ee7b7' },
  lonely:   { from: '#7dd3fc', to: '#60a5fa', shadow: 'rgba(96,165,250,0.18)', blush: '#93c5fd' },
} as const;

export type MascotState = keyof typeof MASCOT_PALETTES;

export type MascotFormMood = 'idle' | 'watching' | 'privacy' | 'success';

export type MascotClipName = 'idle' | 'blink' | 'wave' | 'privacy';

export interface MascotPointerNorm {
  /** Normalized horizontal offset from center (-1..1, negative = left, positive = right). */
  x: number;
  /** Normalized vertical offset from center (-1..1, negative = top, positive = bottom). */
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
  /** Optional normalized pointer (-1..1) primarily for deterministic tests or explicit control. */
  pointerNorm?: MascotPointerNorm | null;
  /** Emitted when the user clicks/taps Axo. */
  onPulse?: (meta: MascotPulseMeta) => void;
}

const MASCOT_POSTER_SRC = '/mascot/axo-poster.webp?v=5';
const MASCOT_BASE_CANVAS_SIZE = 512;
const MASCOT_MAX_CANVAS_SIZE = 1024;

const TELEMETRY_COLS = 9;
const TELEMETRY_ROWS = 7;
const NEUTRAL_COL = 4;
const NEUTRAL_ROW = 3;

const SPRING_STIFFNESS = 135;
const SPRING_DAMPING = 15.5;
const DRAG_THRESHOLD_PX = 6;
const IDLE_CURIOSITY_DELAY_MS = 3500;
const WAVE_DURATION_SEC = 1.15;
const BLINK_SINGLE_DURATION_SEC = 0.255;
const BLINK_DOUBLE_DURATION_SEC = 0.21;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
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

function isJsdomEnv(): boolean {
  return typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent);
}

function gridIndicesFromNorm(
  nx: number,
  ny: number,
  cols: number,
  rows: number,
): { col: number; row: number } {
  const cx = clamp(nx, -1, 1);
  const cy = clamp(ny, -1, 1);
  return {
    col: Math.max(0, Math.min(cols - 1, Math.round(((cx + 1) * 0.5) * (cols - 1)))),
    row: Math.max(0, Math.min(rows - 1, Math.round(((cy + 1) * 0.5) * (rows - 1)))),
  };
}

function targetFromNorm(nx: number, ny: number): { x: number; y: number } {
  return {
    x: Math.tanh(clamp(nx, -1, 1) * 1.65),
    y: Math.tanh(clamp(ny, -1, 1) * 1.65),
  };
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

  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fallbackImgRef = useRef<HTMLImageElement>(null);

  // Live prop refs so the 60-144fps WebGL loop never restarts or causes React re-renders
  const stateRef = useRef<MascotState>(state);
  const formMoodRef = useRef<MascotFormMood>(formMood);
  const interactiveRef = useRef<boolean>(interactive);
  const pointerNormRef = useRef<MascotPointerNorm | null | undefined>(pointerNorm);
  const onPulseRef = useRef(onPulse);

  // Imperative bridge into the RAF engine (zero React setState on pointer/animation)
  const engineRef = useRef<{
    triggerWave: (emitPulse: boolean) => void;
    onFormMoodChange: (next: MascotFormMood, prev: MascotFormMood) => void;
    onPointerNormChange: (next: MascotPointerNorm | null | undefined) => void;
    setHovered: (hovered: boolean) => void;
    addPetMotion: (distPx: number) => void;
    beginDrag: (pointerId: number, x: number, y: number) => void;
    moveDrag: (pointerId: number, x: number, y: number) => boolean;
    endDrag: (pointerId: number, emitClickIfStationary: boolean) => void;
    syncTelemetryNow: () => void;
  } | null>(null);

  const dragSuppressClickRef = useRef(false);
  const suppressClickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastHoverPosRef = useRef<{ x: number; y: number } | null>(null);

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
      if (suppressClickTimerRef.current !== null) clearTimeout(suppressClickTimerRef.current);
    };
  }, []);

  useEffect(() => {
    stateRef.current = state;
    engineRef.current?.syncTelemetryNow();
  }, [state]);

  useEffect(() => {
    interactiveRef.current = interactive;
  }, [interactive]);

  useEffect(() => {
    onPulseRef.current = onPulse;
  }, [onPulse]);

  const prevFormMoodRef = useRef<MascotFormMood>(formMood);
  useEffect(() => {
    const prev = prevFormMoodRef.current;
    formMoodRef.current = formMood;
    prevFormMoodRef.current = formMood;
    engineRef.current?.onFormMoodChange(formMood, prev);
  }, [formMood]);

  useEffect(() => {
    pointerNormRef.current = pointerNorm;
    engineRef.current?.onPointerNormChange(pointerNorm);
  }, [pointerNorm]);

  const reducedMotion = storeReducedMotion || systemReducedMotion;
  const palette = MASCOT_PALETTES[state];

  // Main Live25D 60-144fps WebGL skeletal engine (zero React setState on pointermove or frame tick)
  useEffect(() => {
    const wrapper = containerRef.current;
    if (!wrapper) return;

    if (reducedMotion) {
      wrapper.dataset.mascotPoseCol = String(NEUTRAL_COL);
      wrapper.dataset.mascotPoseRow = String(NEUTRAL_ROW);
      wrapper.dataset.mascotClip = 'idle';
      wrapper.dataset.mascotWebgl = 'reduced-motion';
      return;
    }

    const canvas = canvasRef.current;
    if (!canvas) return;

    const inJsdom = isJsdomEnv();
    const gl = !inJsdom ? createWebGLContext(canvas) : null;
    let renderer: Live25DRenderer | null = null;
    let disposed = false;

    const showFallbackPoster = () => {
      if (fallbackImgRef.current) {
        fallbackImgRef.current.style.display = 'block';
      }
      canvas.style.opacity = '0';
    };

    const showLiveWebGL = () => {
      if (fallbackImgRef.current) {
        fallbackImgRef.current.style.display = 'none';
      }
      canvas.style.opacity = '1';
      wrapper.dataset.mascotWebgl = 'ready';
    };

    if (!gl) {
      wrapper.dataset.mascotWebgl = 'fallback';
      showFallbackPoster();
    } else {
      wrapper.dataset.mascotWebgl = 'pending';
      canvas.style.opacity = '0';
    }

    // Cached bounding rect & HiDPI buffer size (updated only on ResizeObserver/resize/scroll)
    let boxLeft = 0;
    let boxTop = 0;
    let boxWidth = 0;
    let boxHeight = 0;

    const refreshRect = () => {
      const rect = wrapper.getBoundingClientRect();
      boxLeft = rect.left;
      boxTop = rect.top;
      boxWidth = rect.width;
      boxHeight = rect.height;

      if (gl && rect.width > 0) {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const targetSize = Math.max(
          MASCOT_BASE_CANVAS_SIZE,
          Math.min(MASCOT_MAX_CANVAS_SIZE, Math.round(rect.width * dpr)),
        );
        if (canvas.width !== targetSize || canvas.height !== targetSize) {
          canvas.width = targetSize;
          canvas.height = targetSize;
        }
      }
    };
    refreshRect();

    const initRendererWithAssets = () => {
      if (!gl || disposed) return;
      const cached = getCachedLive25DAssets();
      if (cached) {
        try {
          renderer = new Live25DRenderer(gl, cached);
        } catch {
          wrapper.dataset.mascotWebgl = 'fallback';
          showFallbackPoster();
        }
        return;
      }
      void preloadLive25DAssets()
        .then((assets) => {
          if (disposed || !gl || gl.isContextLost()) return;
          renderer = new Live25DRenderer(gl, assets);
        })
        .catch(() => {
          if (disposed) return;
          wrapper.dataset.mascotWebgl = 'fallback';
          showFallbackPoster();
        });
    };

    initRendererWithAssets();

    // Spring & interactive choreography state (zero React state allocations inside RAF)
    let targetX = 0;
    let targetY = 0;
    let posX = 0;
    let posY = 0;
    let velX = 0;
    let velY = 0;
    let lastPointerMoveAt = performance.now();
    let hasUserPointer = false;
    let watchingFollowsPointer = false;

    let isHovered = false;
    let hoverEnergy = 0;
    let petEnergy = 0;
    let curiousEnergy = 0;
    let dragPointerId: number | null = null;
    let dragStartX = 0;
    let dragStartY = 0;
    let dragMoved = false;

    let waveActive = false;
    let waveElapsed = 0;
    let privacyPhase: 'none' | 'entering' | 'holding' | 'exiting' =
      formMoodRef.current === 'privacy' ? 'entering' : 'none';
    let privacyBlend = formMoodRef.current === 'privacy' ? 1 : 0;

    // Blink scheduler (2.6–4.8s + occasional cute double-blink)
    let blinkCooldown = 2.4 + Math.random() * 1.6;
    let blinkTimer = 0;
    let blinkDuration = BLINK_SINGLE_DURATION_SEC;
    let pendingDoubleBlink = false;
    let doubleBlinkGap = 0;

    // Ephemeral GPU sparkles & soft ring pulses (0 vertices at rest)
    const sparks: SparkParticle[] = [];
    const rings: RingPulse[] = [];

    const spawnClickFx = (excited: boolean) => {
      const primary: [number, number, number] = excited ? [0.37, 0.92, 0.71] : [0.49, 0.83, 0.99];
      const secondary: [number, number, number] = [0.77, 0.71, 0.99];
      rings.push({ age: 0, life: 0.62, color: primary });
      const count = 12;
      for (let i = 0; i < count; i++) {
        const angle = (i / count) * Math.PI * 2 + (i % 2) * 0.16;
        const speed = 0.24 + (i % 3) * 0.085;
        sparks.push({
          x: 0.5 + Math.cos(angle) * 0.06,
          y: 0.48 + Math.sin(angle) * 0.06,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 0.035,
          size: i % 2 === 0 ? 1.0 : 0.75,
          color: i % 2 === 0 ? primary : secondary,
          age: 0,
          life: 0.48 + (i % 3) * 0.08,
        });
      }
    };

    let lastColStr = '';
    let lastRowStr = '';
    let lastClipStr = '';

    const writeTelemetry = (col: number, row: number, clip: MascotClipName) => {
      const colStr = String(col);
      const rowStr = String(row);
      if (colStr !== lastColStr) {
        wrapper.dataset.mascotPoseCol = colStr;
        lastColStr = colStr;
      }
      if (rowStr !== lastRowStr) {
        wrapper.dataset.mascotPoseRow = rowStr;
        lastRowStr = rowStr;
      }
      if (clip !== lastClipStr) {
        wrapper.dataset.mascotClip = clip;
        lastClipStr = clip;
      }
    };

    const computeImmediateGoal = (): { x: number; y: number } => {
      const curMood = formMoodRef.current;
      const extPtr = pointerNormRef.current;
      if (curMood === 'watching') {
        if (extPtr) {
          const t = targetFromNorm(extPtr.x, extPtr.y);
          return { x: clamp(-0.68 + t.x * 0.25, -1, 1), y: clamp(0.08 + t.y * 0.25, -1, 1) };
        }
        if (watchingFollowsPointer && hasUserPointer) {
          return { x: targetX, y: targetY };
        }
        return { x: -0.68, y: 0.08 };
      }
      if (extPtr) {
        return targetFromNorm(extPtr.x, extPtr.y);
      }
      if (hasUserPointer) {
        return { x: targetX, y: targetY };
      }
      return { x: 0, y: 0 };
    };

    const syncTelemetryNow = () => {
      const goal = computeImmediateGoal();
      const activeClip: MascotClipName =
        privacyPhase !== 'none'
          ? 'privacy'
          : waveActive
            ? 'wave'
            : stateRef.current === 'sleeping' || blinkTimer > 0
              ? 'blink'
              : 'idle';
      const srcX = inJsdom ? goal.x : posX;
      const srcY = inJsdom ? goal.y : posY;
      const { col, row } = gridIndicesFromNorm(srcX, srcY, TELEMETRY_COLS, TELEMETRY_ROWS);
      writeTelemetry(col, row, activeClip);
    };

    if (pointerNormRef.current) {
      const initGoal = targetFromNorm(pointerNormRef.current.x, pointerNormRef.current.y);
      posX = initGoal.x;
      posY = initGoal.y;
      targetX = initGoal.x;
      targetY = initGoal.y;
    } else if (formMoodRef.current === 'watching') {
      posX = -0.68;
      posY = 0.08;
    }
    syncTelemetryNow();

    const updateTargetFromClientXY = (clientX: number, clientY: number) => {
      if (boxWidth <= 0 || boxHeight <= 0) refreshRect();
      const vw = typeof window !== 'undefined' ? window.innerWidth || 1280 : 1280;
      const vh = typeof window !== 'undefined' ? window.innerHeight || 800 : 800;
      const cx = boxWidth > 0 ? boxLeft + boxWidth * 0.5 : vw * 0.5;
      const cy = boxHeight > 0 ? boxTop + boxHeight * 0.5 : vh * 0.5;
      const spanX = Math.max(220, vw * 0.34);
      const spanY = Math.max(180, vh * 0.34);
      targetX = Math.tanh(((clientX - cx) / spanX) * 1.35);
      targetY = Math.tanh(((clientY - cy) / spanY) * 1.35);
      hasUserPointer = true;
      lastPointerMoveAt = performance.now();
    };

    const handleWindowPointerMove = (e: PointerEvent) => {
      if (disposed || !interactiveRef.current) return;
      if (pointerNormRef.current !== undefined) return;
      watchingFollowsPointer = true;
      updateTargetFromClientXY(e.clientX, e.clientY);
      if (inJsdom) {
        posX = targetX;
        posY = targetY;
        syncTelemetryNow();
      }
    };

    const handleWindowKeyDown = () => {
      if (disposed || !interactiveRef.current) return;
      if (formMoodRef.current === 'watching' && pointerNormRef.current === undefined) {
        watchingFollowsPointer = false;
        if (inJsdom) {
          posX = -0.68;
          posY = 0.08;
        }
        syncTelemetryNow();
      }
    };

    const startWaveClip = (emitPulse: boolean) => {
      if (emitPulse) {
        onPulseRef.current?.({ source: 'click' });
      }
      if (privacyPhase === 'entering' || privacyPhase === 'holding') return;
      if (privacyPhase === 'exiting') {
        privacyPhase = 'none';
        privacyBlend = 0;
      }
      waveActive = true;
      waveElapsed = 0;
      const isExcited = formMoodRef.current === 'success' || stateRef.current === 'excited';
      spawnClickFx(isExcited);
      syncTelemetryNow();
    };

    engineRef.current = {
      triggerWave: startWaveClip,
      onFormMoodChange(next, prev) {
        if (next === 'watching') {
          watchingFollowsPointer = false;
        }
        if (next === 'privacy') {
          waveActive = false;
          privacyPhase = 'entering';
        } else if (prev === 'privacy' && privacyPhase !== 'none') {
          if (inJsdom) {
            privacyPhase = 'none';
            privacyBlend = 0;
          } else {
            privacyPhase = 'exiting';
          }
        }
        if (next === 'success' && prev !== 'success') {
          privacyPhase = 'none';
          privacyBlend = 0;
          startWaveClip(false);
        }
        if (inJsdom) {
          const g = computeImmediateGoal();
          posX = g.x;
          posY = g.y;
        }
        syncTelemetryNow();
      },
      onPointerNormChange(next) {
        if (next) {
          const g = targetFromNorm(next.x, next.y);
          targetX = g.x;
          targetY = g.y;
          hasUserPointer = true;
          lastPointerMoveAt = performance.now();
          if (inJsdom) {
            posX = g.x;
            posY = g.y;
          }
        } else {
          targetX = 0;
          targetY = 0;
          hasUserPointer = false;
          if (inJsdom) {
            posX = 0;
            posY = 0;
          }
        }
        syncTelemetryNow();
      },
      setHovered(next) {
        isHovered = next;
      },
      addPetMotion(distPx) {
        if (distPx > 12) {
          petEnergy = Math.min(1, petEnergy + Math.min(0.24, distPx * 0.0045));
        }
      },
      beginDrag(pointerId, x, y) {
        dragPointerId = pointerId;
        dragStartX = x;
        dragStartY = y;
        dragMoved = false;
      },
      moveDrag(pointerId, x, y) {
        if (dragPointerId !== pointerId) return false;
        if (!dragMoved && Math.hypot(x - dragStartX, y - dragStartY) >= DRAG_THRESHOLD_PX) {
          dragMoved = true;
        }
        if (dragMoved) {
          watchingFollowsPointer = true;
          updateTargetFromClientXY(x, y);
          if (inJsdom) {
            posX = targetX;
            posY = targetY;
            syncTelemetryNow();
          }
        }
        return dragMoved;
      },
      endDrag(pointerId, emitClickIfStationary) {
        if (dragPointerId !== pointerId) return;
        const wasDrag = dragMoved;
        dragPointerId = null;
        dragMoved = false;
        if (wasDrag) {
          dragSuppressClickRef.current = true;
          if (suppressClickTimerRef.current !== null) clearTimeout(suppressClickTimerRef.current);
          suppressClickTimerRef.current = setTimeout(() => {
            dragSuppressClickRef.current = false;
            suppressClickTimerRef.current = null;
          }, 60);
        } else if (emitClickIfStationary) {
          dragSuppressClickRef.current = true;
          if (suppressClickTimerRef.current !== null) clearTimeout(suppressClickTimerRef.current);
          suppressClickTimerRef.current = setTimeout(() => {
            dragSuppressClickRef.current = false;
            suppressClickTimerRef.current = null;
          }, 60);
          startWaveClip(true);
        }
      },
      syncTelemetryNow,
    };

    const handleContextLost = (ev: Event) => {
      ev.preventDefault();
      wrapper.dataset.mascotWebgl = 'fallback';
      showFallbackPoster();
    };
    const handleContextRestored = () => {
      if (disposed || !gl) return;
      renderer?.dispose();
      renderer = null;
      wrapper.dataset.mascotWebgl = 'pending';
      initRendererWithAssets();
    };

    canvas.addEventListener('webglcontextlost', handleContextLost);
    canvas.addEventListener('webglcontextrestored', handleContextRestored);

    let rafId = 0;
    let isIntersecting = true;
    let lastNow = performance.now();
    let hasPaintedFirstWebGL = false;

    const renderFrame = (now: number) => {
      rafId = 0;
      if (disposed || !isIntersecting || (typeof document !== 'undefined' && document.hidden)) {
        return;
      }

      const rawDt = (now - lastNow) * 0.001;
      lastNow = now;
      const dt = Math.min(0.05, Math.max(0.001, rawDt));
      const t = now * 0.001;

      const curState = stateRef.current;
      const curMood = formMoodRef.current;
      const extPtr = pointerNormRef.current;

      const inIdleCuriosity =
        curMood === 'idle' &&
        curState !== 'sleeping' &&
        extPtr === undefined &&
        dragPointerId === null &&
        (!hasUserPointer || now - lastPointerMoveAt > IDLE_CURIOSITY_DELAY_MS);

      let goalX = 0;
      let goalY = 0;
      if (curMood === 'watching') {
        if (extPtr) {
          const g = targetFromNorm(extPtr.x, extPtr.y);
          goalX = clamp(-0.68 + g.x * 0.24, -1, 1);
          goalY = clamp(0.08 + g.y * 0.24, -1, 1);
        } else if (watchingFollowsPointer && hasUserPointer) {
          goalX = targetX;
          goalY = targetY;
        } else {
          goalX = -0.68;
          goalY = 0.08;
        }
      } else if (extPtr !== undefined) {
        if (extPtr) {
          const g = targetFromNorm(extPtr.x, extPtr.y);
          goalX = g.x;
          goalY = g.y;
        }
      } else if (curState === 'sleeping') {
        goalX = Math.sin(t * 0.35) * 0.12;
        goalY = 0.22;
      } else if (inIdleCuriosity) {
        goalX = Math.sin(t * 0.52) * 0.44 + Math.sin(t * 1.12) * 0.14;
        goalY = Math.cos(t * 0.41) * 0.26 - 0.05;
      } else if (hasUserPointer) {
        goalX = targetX;
        goalY = targetY;
      }

      // Underdamped spring integration (substepped for stability across 30-144Hz monitors)
      const subSteps = dt > 0.02 ? 2 : 1;
      const stepDt = dt / subSteps;
      for (let s = 0; s < subSteps; s++) {
        const ax = SPRING_STIFFNESS * (goalX - posX) - SPRING_DAMPING * velX;
        const ay = SPRING_STIFFNESS * (goalY - posY) - SPRING_DAMPING * velY;
        velX += ax * stepDt;
        velY += ay * stepDt;
        posX += velX * stepDt;
        posY += velY * stepDt;
      }
      posX = clamp(posX, -1.15, 1.15);
      posY = clamp(posY, -1.15, 1.15);

      hoverEnergy += ((isHovered ? 1 : 0) - hoverEnergy) * (1 - Math.exp(-dt * 8));
      petEnergy = Math.max(0, petEnergy - dt * 1.05);
      curiousEnergy += ((inIdleCuriosity ? 0.85 : 0) - curiousEnergy) * (1 - Math.exp(-dt * 2.8));

      // Smooth privacy envelope (0 -> 1 over 0.32s, smooth reverse on exit)
      if (privacyPhase === 'entering') {
        privacyBlend = Math.min(1, privacyBlend + dt / 0.32);
        if (privacyBlend >= 1) privacyPhase = 'holding';
      } else if (privacyPhase === 'exiting') {
        privacyBlend = Math.max(0, privacyBlend - dt / 0.34);
        if (privacyBlend <= 0) privacyPhase = 'none';
      }

      // Continuous 60-144fps wave progression
      let waveProgress = -1;
      if (waveActive && privacyPhase === 'none') {
        waveElapsed += dt;
        if (waveElapsed >= WAVE_DURATION_SEC) {
          waveActive = false;
          waveElapsed = 0;
        } else {
          waveProgress = waveElapsed / WAVE_DURATION_SEC;
        }
      }

      // Continuous asymmetric Pixar blink scheduler
      let blinkAmount = 0;
      if (curState === 'sleeping') {
        blinkTimer = 0.1;
        blinkAmount = 1;
      } else if (privacyPhase === 'none' && !waveActive) {
        if (blinkTimer > 0) {
          blinkTimer -= dt;
          if (blinkTimer <= 0) {
            blinkTimer = 0;
            if (pendingDoubleBlink) {
              pendingDoubleBlink = false;
              doubleBlinkGap = 0.13;
            } else {
              blinkCooldown = 2.6 + Math.random() * 2.2;
            }
          } else {
            const p = 1 - blinkTimer / blinkDuration;
            blinkAmount = evaluatePixarBlinkEnvelope(p);
          }
        } else if (doubleBlinkGap > 0) {
          doubleBlinkGap -= dt;
          if (doubleBlinkGap <= 0) {
            doubleBlinkGap = 0;
            blinkDuration = BLINK_DOUBLE_DURATION_SEC;
            blinkTimer = blinkDuration;
          }
        } else {
          blinkCooldown -= dt;
          if (blinkCooldown <= 0) {
            blinkDuration = BLINK_SINGLE_DURATION_SEC;
            blinkTimer = blinkDuration;
            pendingDoubleBlink = Math.random() < 0.22;
          }
        }
      } else {
        blinkTimer = 0;
      }

      // Advance ephemeral GPU click sparks & expanding ring
      for (let i = rings.length - 1; i >= 0; i--) {
        const r = rings[i]!;
        r.age += dt;
        if (r.age >= r.life) rings.splice(i, 1);
      }
      for (let i = sparks.length - 1; i >= 0; i--) {
        const sp = sparks[i]!;
        sp.age += dt;
        if (sp.age >= sp.life) {
          sparks.splice(i, 1);
          continue;
        }
        sp.x += sp.vx * dt;
        sp.y += sp.vy * dt;
        const damp = Math.pow(0.92, dt * 60);
        sp.vx *= damp;
        sp.vy *= damp;
      }

      const { col: poseCol, row: poseRow } = gridIndicesFromNorm(
        posX,
        posY,
        TELEMETRY_COLS,
        TELEMETRY_ROWS,
      );

      let activeClip: MascotClipName = 'idle';
      if (privacyPhase !== 'none') {
        activeClip = 'privacy';
      } else if (waveActive) {
        activeClip = 'wave';
      } else if (curState === 'sleeping' || blinkTimer > 0) {
        activeClip = 'blink';
      }

      writeTelemetry(poseCol, poseRow, activeClip);

      if (renderer && gl && !gl.isContextLost()) {
        renderer.render(
          canvas.width,
          canvas.height,
          {
            t,
            dt,
            posX,
            posY,
            velX,
            velY,
            hoverEnergy,
            petEnergy,
            blink: blinkAmount,
            waveProgress,
            privacyBlend,
            curiousEnergy,
            state: curState,
            mood: curMood,
          },
          sparks,
          rings,
        );
        if (!hasPaintedFirstWebGL) {
          hasPaintedFirstWebGL = true;
          showLiveWebGL();
        }
      }

      if (!inJsdom && typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        rafId = window.requestAnimationFrame(renderFrame);
      }
    };

    const startLoop = () => {
      if (disposed || !isIntersecting || (typeof document !== 'undefined' && document.hidden) || rafId) {
        return;
      }
      if (inJsdom || typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
        return;
      }
      lastNow = performance.now();
      rafId = window.requestAnimationFrame(renderFrame);
    };

    const stopLoop = () => {
      if (rafId && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
      }
      rafId = 0;
    };

    const onVisibilityChange = () => {
      if (document.hidden) stopLoop();
      else startLoop();
    };

    window.addEventListener('pointermove', handleWindowPointerMove, { passive: true });
    window.addEventListener('keydown', handleWindowKeyDown, { passive: true });
    window.addEventListener('resize', refreshRect, { passive: true });
    window.addEventListener('scroll', refreshRect, { passive: true, capture: true });
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => refreshRect());
      resizeObserver.observe(wrapper);
    }

    let intersectionObserver: IntersectionObserver | null = null;
    if (!inJsdom && typeof IntersectionObserver !== 'undefined') {
      intersectionObserver = new IntersectionObserver(
        (entries) => {
          isIntersecting = entries.some((entry) => entry.isIntersecting);
          if (isIntersecting) startLoop();
          else stopLoop();
        },
        { threshold: 0.01 },
      );
      intersectionObserver.observe(wrapper);
    }

    startLoop();

    return () => {
      disposed = true;
      engineRef.current = null;
      stopLoop();
      canvas.removeEventListener('webglcontextlost', handleContextLost);
      canvas.removeEventListener('webglcontextrestored', handleContextRestored);
      renderer?.dispose();
      renderer = null;
      window.removeEventListener('pointermove', handleWindowPointerMove);
      window.removeEventListener('keydown', handleWindowKeyDown);
      window.removeEventListener('resize', refreshRect);
      window.removeEventListener('scroll', refreshRect, true);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      resizeObserver?.disconnect();
      intersectionObserver?.disconnect();
    };
  }, [reducedMotion]);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!interactive || reducedMotion) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.stopPropagation();
      try {
        e.currentTarget.setPointerCapture?.(e.pointerId);
      } catch {
        // ignore in synthetic environments
      }
      engineRef.current?.beginDrag(e.pointerId, e.clientX, e.clientY);
    },
    [interactive, reducedMotion],
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!interactive || reducedMotion) return;
      const handledDrag = engineRef.current?.moveDrag(e.pointerId, e.clientX, e.clientY);
      if (handledDrag) return;
      const prev = lastHoverPosRef.current;
      if (prev) {
        const dist = Math.hypot(e.clientX - prev.x, e.clientY - prev.y);
        engineRef.current?.addPetMotion(dist);
      }
      lastHoverPosRef.current = { x: e.clientX, y: e.clientY };
    },
    [interactive, reducedMotion],
  );

  const handlePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      try {
        if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // ignore
      }
      engineRef.current?.endDrag(e.pointerId, true);
    },
    [],
  );

  const handlePointerCancel = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    try {
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    engineRef.current?.endDrag(e.pointerId, false);
  }, []);

  const handlePointerEnter = useCallback(() => {
    lastHoverPosRef.current = null;
    engineRef.current?.setHovered(true);
  }, []);

  const handlePointerLeave = useCallback(() => {
    lastHoverPosRef.current = null;
    engineRef.current?.setHovered(false);
  }, []);

  const handleClick = useCallback(() => {
    if (!interactive) return;
    if (dragSuppressClickRef.current) {
      dragSuppressClickRef.current = false;
      if (suppressClickTimerRef.current !== null) {
        clearTimeout(suppressClickTimerRef.current);
        suppressClickTimerRef.current = null;
      }
      return;
    }
    if (reducedMotion) {
      onPulse?.({ source: 'click' });
      return;
    }
    engineRef.current?.triggerWave(true);
  }, [interactive, onPulse, reducedMotion]);

  return (
    <div
      ref={containerRef}
      role="presentation"
      data-mascot-engine="live25d"
      data-mascot-webgl={reducedMotion ? 'reduced-motion' : 'pending'}
      data-mascot-state={state}
      data-mascot-focus={formMood}
      data-mascot-pose-col="4"
      data-mascot-pose-row="3"
      data-mascot-clip="idle"
      onPointerDown={interactive && !reducedMotion ? handlePointerDown : undefined}
      onPointerMove={interactive && !reducedMotion ? handlePointerMove : undefined}
      onPointerUp={interactive && !reducedMotion ? handlePointerUp : undefined}
      onPointerCancel={interactive && !reducedMotion ? handlePointerCancel : undefined}
      onPointerEnter={interactive && !reducedMotion ? handlePointerEnter : undefined}
      onPointerLeave={interactive && !reducedMotion ? handlePointerLeave : undefined}
      onClick={interactive ? handleClick : undefined}
      className={`relative select-none flex items-center justify-center ${
        interactive ? 'cursor-pointer' : ''
      } ${className ?? 'w-32 h-32'}`}
    >
      {/* Subtle ground shadow beneath Axo's feet — zero CSS aura/rim blobs polluting 08/12 backdrop */}
      <div
        aria-hidden="true"
        data-mascot="shadow"
        className="pointer-events-none absolute bottom-[4%] left-1/2 -translate-x-1/2 w-[54%] h-[10%] rounded-full blur-md"
        style={{ background: palette.shadow }}
      />

      {reducedMotion ? (
        <img
          src={MASCOT_POSTER_SRC}
          alt=""
          aria-hidden="true"
          draggable={false}
          data-mascot="poster"
          className="relative z-10 w-full h-full object-contain block pointer-events-none"
        />
      ) : (
        <>
          <img
            ref={fallbackImgRef}
            src={MASCOT_POSTER_SRC}
            alt=""
            aria-hidden="true"
            draggable={false}
            data-mascot="poster-fallback"
            className="absolute inset-0 z-10 w-full h-full object-contain block pointer-events-none"
          />
          <canvas
            ref={canvasRef}
            width={MASCOT_BASE_CANVAS_SIZE}
            height={MASCOT_BASE_CANVAS_SIZE}
            aria-hidden="true"
            data-mascot="canvas"
            className="relative z-10 w-full h-full object-contain block pointer-events-none"
          />
        </>
      )}

      {/* Subtle floating sleep Zs when sleeping */}
      {state === 'sleeping' && (
        <div
          aria-hidden="true"
          data-mascot="z-container"
          className="pointer-events-none absolute -top-1 right-1 z-20 flex flex-col items-end font-display font-bold text-violet-300/80 leading-none select-none"
        >
          <span className={`text-[13px] ${!reducedMotion ? 'mascot-zzz-lg' : ''}`}>Z</span>
          <span className={`text-[10px] mr-2 opacity-80 ${!reducedMotion ? 'mascot-zzz-md' : ''}`}>z</span>
          <span className={`text-[8px] mr-3.5 opacity-60 ${!reducedMotion ? 'mascot-zzz-sm' : ''}`}>z</span>
        </div>
      )}
    </div>
  );
}

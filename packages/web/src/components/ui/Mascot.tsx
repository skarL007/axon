import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useMotionStore } from '../../stores/motionStore';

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

interface RigGridSpec {
  src: string;
  cols: number;
  rows: number;
  yawSteps: number[];
  pitchSteps: number[];
  neutralCol: number;
  neutralRow: number;
}

interface RigClipSpec {
  src: string;
  cols: number;
  rows: number;
  frames: number;
  fps: number;
  holdLastFrame?: boolean;
  reverseOnExit?: boolean;
}

interface CursorRigManifest {
  version: number;
  cellSize: number;
  poseGrid: RigGridSpec;
  blinkGrid: RigGridSpec;
  clips: {
    wave: RigClipSpec;
    privacy: RigClipSpec;
  };
}

interface CanvasSpark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  color: string;
  age: number;
  life: number;
}

interface CanvasPulseRing {
  age: number;
  life: number;
  color: string;
}

const RIG_BASE_URL = '/mascot/rig';
const RIG_CACHE_QUERY = '?v=8';
const MASCOT_POSTER_SRC = '/mascot/axo-poster.webp?v=5';
const MASCOT_CANVAS_SIZE = 512;

const SPRING_STIFFNESS = 140;
const SPRING_DAMPING = 15;
const DRAG_THRESHOLD_PX = 6;
const IDLE_CURIOSITY_DELAY_MS = 3500;

const DEFAULT_RIG_MANIFEST: CursorRigManifest = {
  version: 8,
  cellSize: 384,
  poseGrid: {
    src: 'pose_grid.webp',
    cols: 9,
    rows: 7,
    yawSteps: [-24, -18, -12, -6, 0, 6, 12, 18, 24],
    pitchSteps: [-18, -12, -6, 0, 6, 12, 18],
    neutralCol: 4,
    neutralRow: 3,
  },
  blinkGrid: {
    src: 'blink_grid.webp',
    cols: 3,
    rows: 3,
    yawSteps: [-20, 0, 20],
    pitchSteps: [-15, 0, 15],
    neutralCol: 1,
    neutralRow: 1,
  },
  clips: {
    wave: {
      src: 'wave_strip.webp',
      cols: 6,
      rows: 4,
      frames: 24,
      fps: 30,
      holdLastFrame: false,
    },
    privacy: {
      src: 'privacy_strip.webp',
      cols: 5,
      rows: 2,
      frames: 10,
      fps: 24,
      holdLastFrame: true,
      reverseOnExit: true,
    },
  },
};

// Shared module-level decoded image cache so switching tabs/routes reuses loaded WebP atlases.
const sharedImageCache = new Map<string, HTMLImageElement>();
let sharedManifestPromise: Promise<CursorRigManifest> | null = null;
let sharedManifestCache: CursorRigManifest = DEFAULT_RIG_MANIFEST;

function loadCachedImage(url: string): HTMLImageElement | null {
  if (typeof Image !== 'function') return null;
  const existing = sharedImageCache.get(url);
  if (existing) return existing;
  const img = new Image();
  img.decoding = 'async';
  img.src = url;
  sharedImageCache.set(url, img);
  return img;
}

function isImageReady(img: HTMLImageElement | null | undefined): img is HTMLImageElement {
  return Boolean(img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0);
}

function loadRigManifest(): Promise<CursorRigManifest> {
  if (sharedManifestPromise) return sharedManifestPromise;
  if (typeof fetch !== 'function') {
    return Promise.resolve(DEFAULT_RIG_MANIFEST);
  }
  sharedManifestPromise = fetch(`${RIG_BASE_URL}/rig.json${RIG_CACHE_QUERY}`, {
    credentials: 'same-origin',
  })
    .then((res) => (res.ok ? res.json() : null))
    .then((data: unknown) => {
      if (
        data &&
        typeof data === 'object' &&
        'cellSize' in data &&
        'poseGrid' in data &&
        'blinkGrid' in data &&
        'clips' in data
      ) {
        const parsed = data as CursorRigManifest;
        if (
          typeof parsed.cellSize === 'number' &&
          parsed.poseGrid?.cols > 0 &&
          parsed.poseGrid?.rows > 0 &&
          parsed.blinkGrid?.cols > 0 &&
          parsed.blinkGrid?.rows > 0 &&
          parsed.clips?.wave?.frames > 0 &&
          parsed.clips?.privacy?.frames > 0
        ) {
          sharedManifestCache = parsed;
          return parsed;
        }
      }
      return DEFAULT_RIG_MANIFEST;
    })
    .catch(() => DEFAULT_RIG_MANIFEST);
  return sharedManifestPromise;
}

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

function nearestStepIndex(value: number, steps: number[]): number {
  let bestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < steps.length; i++) {
    const dist = Math.abs(value - (steps[i] ?? 0));
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function targetFromNorm(nx: number, ny: number): { x: number; y: number } {
  // Smooth tanh saturation tuned so full [-1, 1] reaches outer grid cells cleanly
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

  // Live prop refs so the 60-144fps canvas loop never restarts or causes React re-renders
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

  // Main Cursor-Rig v8 60-144fps Canvas engine (zero React setState on pointermove or frame tick)
  useEffect(() => {
    const wrapper = containerRef.current;
    if (!wrapper) return;

    if (reducedMotion) {
      wrapper.dataset.mascotPoseCol = String(DEFAULT_RIG_MANIFEST.poseGrid.neutralCol);
      wrapper.dataset.mascotPoseRow = String(DEFAULT_RIG_MANIFEST.poseGrid.neutralRow);
      wrapper.dataset.mascotClip = 'idle';
      return;
    }

    const canvas = canvasRef.current;
    if (!canvas) return;

    const inJsdom = isJsdomEnv();
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext('2d');
    } catch {
      ctx = null;
    }

    let disposed = false;
    let manifest: CursorRigManifest = sharedManifestCache;

    // Preload poster for instant Frame-0 paint + 4 WebP atlases
    const posterImg = !inJsdom ? loadCachedImage(MASCOT_POSTER_SRC) : null;
    let poseImg: HTMLImageElement | null = null;
    let blinkImg: HTMLImageElement | null = null;
    let waveImg: HTMLImageElement | null = null;
    let privacyImg: HTMLImageElement | null = null;

    const bindAtlasImages = (m: CursorRigManifest) => {
      if (inJsdom) return;
      poseImg = loadCachedImage(`${RIG_BASE_URL}/${m.poseGrid.src}${RIG_CACHE_QUERY}`);
      blinkImg = loadCachedImage(`${RIG_BASE_URL}/${m.blinkGrid.src}${RIG_CACHE_QUERY}`);
      waveImg = loadCachedImage(`${RIG_BASE_URL}/${m.clips.wave.src}${RIG_CACHE_QUERY}`);
      privacyImg = loadCachedImage(`${RIG_BASE_URL}/${m.clips.privacy.src}${RIG_CACHE_QUERY}`);
    };
    bindAtlasImages(manifest);

    if (!inJsdom) {
      void loadRigManifest().then((loaded) => {
        if (disposed) return;
        manifest = loaded;
        bindAtlasImages(loaded);
      });
    }

    // Cached bounding rect updated via ResizeObserver + resize + scroll (zero layout thrash in RAF)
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
    };
    refreshRect();

    // Spring state for smooth cursor tracking
    let targetX = 0;
    let targetY = 0;
    let posX = 0;
    let posY = 0;
    let velX = 0;
    let velY = 0;
    let lastPointerMoveAt = performance.now();
    let hasUserPointer = false;

    // Interactive state (all mutable refs inside closure — zero React re-renders)
    let isHovered = false;
    let hoverEnergy = 0;
    let petEnergy = 0;
    let dragPointerId: number | null = null;
    let dragStartX = 0;
    let dragStartY = 0;
    let dragMoved = false;

    // Clip playback state
    let waveActive = false;
    let waveElapsed = 0;
    let privacyPhase: 'none' | 'entering' | 'holding' | 'exiting' =
      formMoodRef.current === 'privacy' ? 'entering' : 'none';
    let privacyFrameFloat = 0;

    // Blink scheduler (2.8–4.8s + occasional double-blink)
    let blinkCooldown = 2.6 + Math.random() * 1.4;
    let blinkTimer = 0;
    let blinkDuration = 0.135;
    let pendingDoubleBlink = false;
    let doubleBlinkGap = 0;

    // Ephemeral click sparks & ring drawn on canvas (0 particles at rest)
    const sparks: CanvasSpark[] = [];
    const pulseRings: CanvasPulseRing[] = [];

    const spawnClickFx = (accentColor: string) => {
      const cx = MASCOT_CANVAS_SIZE * 0.5;
      const cy = MASCOT_CANVAS_SIZE * 0.48;
      pulseRings.push({ age: 0, life: 0.56, color: accentColor });
      const count = 10;
      for (let i = 0; i < count; i++) {
        const angle = (i / count) * Math.PI * 2 + (i % 2) * 0.16;
        const speed = 125 + (i % 3) * 42;
        sparks.push({
          x: cx + Math.cos(angle) * 28,
          y: cy + Math.sin(angle) * 28,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 18,
          radius: i % 2 === 0 ? 4.2 : 3.2,
          color: i % 2 === 0 ? accentColor : '#c4b5fd',
          age: 0,
          life: 0.46 + (i % 3) * 0.08,
        });
      }
    };

    // Telemetry DOM write guard (writes dataset ONLY when discrete value changes)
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
      const { col, row } = gridIndicesFromNorm(
        srcX,
        srcY,
        manifest.poseGrid.cols,
        manifest.poseGrid.rows,
      );
      writeTelemetry(col, row, activeClip);
    };

    // Initialize telemetry immediately on mount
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

    // Update target from a viewport pointer coordinate using smooth Math.tanh saturation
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
      updateTargetFromClientXY(e.clientX, e.clientY);
      if (inJsdom) {
        posX = targetX;
        posY = targetY;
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
        privacyFrameFloat = 0;
      }
      waveActive = true;
      waveElapsed = 0;
      const curState = stateRef.current;
      const fxColor =
        formMoodRef.current === 'success' || curState === 'excited'
          ? '#5eeab4'
          : '#7dd3fc';
      spawnClickFx(fxColor);
      syncTelemetryNow();
    };

    engineRef.current = {
      triggerWave: startWaveClip,
      onFormMoodChange(next, prev) {
        if (next === 'privacy') {
          waveActive = false;
          privacyPhase = 'entering';
        } else if (prev === 'privacy' && privacyPhase !== 'none') {
          if (inJsdom) {
            privacyPhase = 'none';
            privacyFrameFloat = 0;
          } else {
            privacyPhase = 'exiting';
          }
        }
        if (next === 'success' && prev !== 'success') {
          privacyPhase = 'none';
          privacyFrameFloat = 0;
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
          // Suppress browser-synthesized click following a drag gesture (>= 6px)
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

    const drawCell = (
      context: CanvasRenderingContext2D,
      atlas: HTMLImageElement,
      col: number,
      row: number,
      cellSize: number,
    ) => {
      const sx = col * cellSize;
      const sy = row * cellSize;
      const drawSize = MASCOT_CANVAS_SIZE * 0.96;
      const offset = -drawSize * 0.5;
      context.drawImage(atlas, sx, sy, cellSize, cellSize, offset, offset, drawSize, drawSize);
    };

    let rafId = 0;
    let isIntersecting = true;
    let lastNow = performance.now();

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

      // Determine spring goal (watching bias, external pointerNorm, user mouse, or autonomous idle curiosity)
      let goalX = 0;
      let goalY = 0;
      if (curMood === 'watching') {
        const ptrX = extPtr ? targetFromNorm(extPtr.x, extPtr.y).x : hasUserPointer ? targetX : 0;
        const ptrY = extPtr ? targetFromNorm(extPtr.x, extPtr.y).y : hasUserPointer ? targetY : 0;
        goalX = clamp(-0.68 + ptrX * 0.24, -1, 1);
        goalY = clamp(0.08 + ptrY * 0.24, -1, 1);
      } else if (extPtr !== undefined) {
        if (extPtr) {
          const g = targetFromNorm(extPtr.x, extPtr.y);
          goalX = g.x;
          goalY = g.y;
        }
      } else if (curState === 'sleeping') {
        goalX = Math.sin(t * 0.35) * 0.12;
        goalY = 0.22;
      } else if (
        curMood === 'idle' &&
        dragPointerId === null &&
        (!hasUserPointer || now - lastPointerMoveAt > IDLE_CURIOSITY_DELAY_MS)
      ) {
        // Gentle autonomous curious gaze after 3.5s without mouse movement
        goalX = Math.sin(t * 0.52) * 0.44 + Math.sin(t * 1.12) * 0.14;
        goalY = Math.cos(t * 0.41) * 0.26 - 0.05;
      } else if (hasUserPointer) {
        goalX = targetX;
        goalY = targetY;
      }

      // Underdamped spring integration (substepped for stability at all refresh rates 30-144Hz)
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

      // Hover liveliness & petting energy decay
      hoverEnergy += ((isHovered ? 1 : 0) - hoverEnergy) * (1 - Math.exp(-dt * 8));
      petEnergy = Math.max(0, petEnergy - dt * 1.05);

      // Advance privacy clip (forward to hold last frame; smooth reverse on exit)
      const privacySpec = manifest.clips.privacy;
      const privacyMaxIdx = Math.max(0, privacySpec.frames - 1);
      if (privacyPhase === 'entering') {
        privacyFrameFloat += dt * privacySpec.fps;
        if (privacyFrameFloat >= privacyMaxIdx) {
          privacyFrameFloat = privacyMaxIdx;
          privacyPhase = 'holding';
        }
      } else if (privacyPhase === 'exiting') {
        privacyFrameFloat -= dt * privacySpec.fps;
        if (privacyFrameFloat <= 0) {
          privacyFrameFloat = 0;
          privacyPhase = 'none';
        }
      }

      // Advance click wave clip (24f @ 30fps)
      const waveSpec = manifest.clips.wave;
      let waveFrameIdx = 0;
      let waveProgress = 0;
      if (waveActive && privacyPhase === 'none') {
        waveElapsed += dt;
        const exactFrame = waveElapsed * waveSpec.fps;
        if (exactFrame >= waveSpec.frames) {
          waveActive = false;
          waveElapsed = 0;
        } else {
          waveFrameIdx = Math.min(waveSpec.frames - 1, Math.floor(exactFrame));
          waveProgress = exactFrame / waveSpec.frames;
        }
      }

      // Organic blink scheduler (2.8–4.8s + occasional double blink)
      if (curState === 'sleeping') {
        blinkTimer = 0.1;
      } else if (privacyPhase === 'none' && !waveActive) {
        if (blinkTimer > 0) {
          blinkTimer -= dt;
          if (blinkTimer <= 0) {
            blinkTimer = 0;
            if (pendingDoubleBlink) {
              pendingDoubleBlink = false;
              doubleBlinkGap = 0.13;
            } else {
              blinkCooldown = 2.8 + Math.random() * 2.0;
            }
          }
        } else if (doubleBlinkGap > 0) {
          doubleBlinkGap -= dt;
          if (doubleBlinkGap <= 0) {
            doubleBlinkGap = 0;
            blinkDuration = 0.115;
            blinkTimer = blinkDuration;
          }
        } else {
          blinkCooldown -= dt;
          if (blinkCooldown <= 0) {
            blinkDuration = 0.135;
            blinkTimer = blinkDuration;
            pendingDoubleBlink = Math.random() < 0.22;
          }
        }
      } else {
        blinkTimer = 0;
      }

      // Compute discrete pose grid cell (NEVER cross-fade two cells — crisp single-cell cut!)
      const { col: poseCol, row: poseRow } = gridIndicesFromNorm(
        posX,
        posY,
        manifest.poseGrid.cols,
        manifest.poseGrid.rows,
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

      // Paint onto 512x512 canvas
      if (ctx) {
        ctx.clearRect(0, 0, MASCOT_CANVAS_SIZE, MASCOT_CANVAS_SIZE);

        // Continuous zero-G float (±4.5px) + micro-breathing (1 ± 0.01) + petting wiggle + smooth wave hop
        const floatY = Math.sin(t * 1.65) * 4.5;
        const waveHopY = waveActive ? -Math.sin(waveProgress * Math.PI) * 7.5 : 0;
        const petSwayX = petEnergy > 0.01 ? Math.sin(t * 14) * 5.0 * petEnergy : 0;
        const petRot = petEnergy > 0.01 ? Math.sin(t * 18) * 0.05 * petEnergy : 0;
        const breathAmp = 0.01 + hoverEnergy * 0.003;
        const scaleX = 1 + Math.sin(t * 2.05) * breathAmp + hoverEnergy * 0.014;
        const scaleY = 1 + Math.sin(t * 2.05 + 0.45) * breathAmp + hoverEnergy * 0.014;

        ctx.save();
        ctx.translate(MASCOT_CANVAS_SIZE * 0.5 + petSwayX, MASCOT_CANVAS_SIZE * 0.5 + floatY + waveHopY);
        if (petRot !== 0) ctx.rotate(petRot);
        ctx.scale(scaleX, scaleY);

        let drewAtlas = false;
        const cellSize = manifest.cellSize;

        if (activeClip === 'privacy' && isImageReady(privacyImg)) {
          const idx = Math.max(0, Math.min(privacyMaxIdx, Math.round(privacyFrameFloat)));
          const c = idx % privacySpec.cols;
          const r = Math.floor(idx / privacySpec.cols);
          drawCell(ctx, privacyImg, c, r, cellSize);
          drewAtlas = true;
        } else if (activeClip === 'wave' && isImageReady(waveImg)) {
          const c = waveFrameIdx % waveSpec.cols;
          const r = Math.floor(waveFrameIdx / waveSpec.cols);
          drawCell(ctx, waveImg, c, r, cellSize);
          drewAtlas = true;
        } else if (activeClip === 'blink' && isImageReady(blinkImg)) {
          const yawSteps = manifest.poseGrid.yawSteps;
          const pitchSteps = manifest.poseGrid.pitchSteps;
          const curYawDeg = yawSteps[poseCol] ?? 0;
          const curPitchDeg = pitchSteps[poseRow] ?? 0;
          const bCol = nearestStepIndex(curYawDeg, manifest.blinkGrid.yawSteps);
          const bRow = nearestStepIndex(curPitchDeg, manifest.blinkGrid.pitchSteps);
          drawCell(ctx, blinkImg, bCol, bRow, cellSize);
          drewAtlas = true;
        } else if (isImageReady(poseImg)) {
          drawCell(ctx, poseImg, poseCol, poseRow, cellSize);
          drewAtlas = true;
        }

        // Frame-0 instant poster fallback while WebP atlases finish streaming
        if (!drewAtlas && isImageReady(posterImg)) {
          const drawSize = MASCOT_CANVAS_SIZE * 0.96;
          ctx.drawImage(posterImg, -drawSize * 0.5, -drawSize * 0.5, drawSize, drawSize);
        }

        ctx.restore();

        // Ephemeral click pulse ring & sparks drawn directly on canvas (ZERO particles at rest)
        for (let i = pulseRings.length - 1; i >= 0; i--) {
          const ring = pulseRings[i]!;
          ring.age += dt;
          if (ring.age >= ring.life) {
            pulseRings.splice(i, 1);
            continue;
          }
          const p = ring.age / ring.life;
          const eased = 1 - Math.pow(1 - p, 3);
          const radius = 92 + eased * 135;
          ctx.save();
          ctx.globalAlpha = (1 - p) * 0.48;
          ctx.strokeStyle = ring.color;
          ctx.lineWidth = 2.5 * (1 - p * 0.5);
          ctx.beginPath();
          ctx.arc(MASCOT_CANVAS_SIZE * 0.5, MASCOT_CANVAS_SIZE * 0.5, radius, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }

        for (let i = sparks.length - 1; i >= 0; i--) {
          const sp = sparks[i]!;
          sp.age += dt;
          if (sp.age >= sp.life) {
            sparks.splice(i, 1);
            continue;
          }
          const p = sp.age / sp.life;
          sp.x += sp.vx * dt;
          sp.y += sp.vy * dt;
          const damp = Math.pow(0.92, dt * 60);
          sp.vx *= damp;
          sp.vy *= damp;
          ctx.save();
          ctx.globalAlpha = Math.sin(p * Math.PI) * 0.9;
          ctx.fillStyle = sp.color;
          ctx.beginPath();
          ctx.arc(sp.x, sp.y, sp.radius * (1 - p * 0.45), 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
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
      window.removeEventListener('pointermove', handleWindowPointerMove);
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
      data-mascot-engine="cursor-rig"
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
        <canvas
          ref={canvasRef}
          width={MASCOT_CANVAS_SIZE}
          height={MASCOT_CANVAS_SIZE}
          aria-hidden="true"
          data-mascot="canvas"
          className="relative z-10 w-full h-full object-contain block pointer-events-none"
        />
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

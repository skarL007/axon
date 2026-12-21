import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useMotionStore } from '../../stores/motionStore';
import {
  createWebGLContext,
  evaluatePixarBlinkEnvelope,
  type Live25DIdleAction,
  type RingPulse,
  type SparkParticle,
} from './mascot25dEngine';
import { AXO_REACTIONS, AxoRenderer, type AxoReaction, getCachedAxo, preloadAxo } from './axoBlender';
import {
  accentToRgbTuple,
  emitAxonEnvEvent,
  subscribeAxonEnvEvents,
  type AxonAccentKey,
} from './axonEnvironmentBus';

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

export type MascotFormMood = 'idle' | 'watching' | 'privacy' | 'success' | 'loading';

export type MascotClipName = 'idle' | 'blink' | 'wave' | 'privacy' | 'loading';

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
  /** Optional form interaction state (e.g. login username/password focus, submission, or loading). */
  formMood?: MascotFormMood;
  /** Normalized 0..1 progress when `formMood === 'loading'`. */
  loadingProgress?: number;
  /** Optional normalized pointer (-1..1) primarily for deterministic tests or explicit control. */
  pointerNorm?: MascotPointerNorm | null;
  /** Emitted when the user clicks/taps Axo. */
  onPulse?: (meta: MascotPulseMeta) => void;
}

const MASCOT_POSTER_SRC = '/mascot/axo-poster.webp?v=14';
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
const IDLE_ACTION_INITIAL_DELAY_MS = 3800;
const IDLE_DOZE_DELAY_MS = 24000;
const DOUBLE_CLICK_COMBO_MS = 720;
const WAVE_DURATION_SEC = 1.15;
const BLINK_SINGLE_DURATION_SEC = 0.255;
const BLINK_DOUBLE_DURATION_SEC = 0.21;

const IDLE_ACTION_ROTATION: ReadonlyArray<{ action: Exclude<Live25DIdleAction, 'none' | 'doze_nod'>; durationSec: number }> = [
  { action: 'curious_peek', durationSec: 2.6 },
  { action: 'gill_shimmer', durationSec: 2.4 },
  { action: 'playful_hop', durationSec: 1.55 },
  { action: 'double_blink_smile', durationSec: 2.2 },
  { action: 'cozy_stretch', durationSec: 2.9 },
];

let nextMascotInstanceId = 1;

function accentForState(s: MascotState): AxonAccentKey {
  if (s === 'excited') return 'mint';
  if (s === 'sleeping') return 'violet';
  return 'sky';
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
  loadingProgress,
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
  const loadingProgressRef = useRef<number>(clamp(loadingProgress ?? 0, 0, 1));
  const interactiveRef = useRef<boolean>(interactive);
  const pointerNormRef = useRef<MascotPointerNorm | null | undefined>(pointerNorm);
  const onPulseRef = useRef(onPulse);

  // Imperative bridge into the RAF engine (zero React setState on pointer/animation)
  const engineRef = useRef<{
    triggerWave: (emitPulse: boolean) => void;
    onFormMoodChange: (next: MascotFormMood, prev: MascotFormMood) => void;
    onLoadingProgressChange: (next: number, prev: number) => void;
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
    const prev = loadingProgressRef.current;
    const next = clamp(loadingProgress ?? 0, 0, 1);
    loadingProgressRef.current = next;
    engineRef.current?.onLoadingProgressChange(next, prev);
  }, [loadingProgress]);

  useEffect(() => {
    pointerNormRef.current = pointerNorm;
    engineRef.current?.onPointerNormChange(pointerNorm);
  }, [pointerNorm]);

  const reducedMotion = storeReducedMotion || systemReducedMotion;
  const palette = MASCOT_PALETTES[state];

  // Blender animation with real-time WebGL interaction (zero React setState on pointermove or frame tick)
  useEffect(() => {
    const wrapper = containerRef.current;
    if (!wrapper) return;

    if (reducedMotion) {
      wrapper.dataset.mascotPoseCol = String(NEUTRAL_COL);
      wrapper.dataset.mascotPoseRow = String(NEUTRAL_ROW);
      wrapper.dataset.mascotClip = 'idle';
      wrapper.dataset.mascotIdleAction = 'none';
      wrapper.dataset.mascotWebgl = 'reduced-motion';
      return;
    }

    const mascotId = `axo-${nextMascotInstanceId++}`;

    const canvas = canvasRef.current;
    if (!canvas) return;

    const inJsdom = isJsdomEnv();
    const gl = !inJsdom ? createWebGLContext(canvas) : null;
    let renderer: AxoRenderer | null = null;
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

    const getClientCenter = (): { cx: number; cy: number; radius: number } => {
      const vw = typeof window !== 'undefined' ? window.innerWidth || 1280 : 1280;
      const vh = typeof window !== 'undefined' ? window.innerHeight || 800 : 800;
      return {
        cx: boxWidth > 0 ? boxLeft + boxWidth * 0.5 : vw * 0.5,
        cy: boxHeight > 0 ? boxTop + boxHeight * 0.5 : vh * 0.5,
        radius: Math.max(64, (boxWidth || 160) * 0.5),
      };
    };

    const emitAnchor = (active: boolean, energy = 0.25) => {
      if (inJsdom) return;
      const { cx, cy, radius } = getClientCenter();
      emitAxonEnvEvent({
        type: 'mascot-anchor',
        id: mascotId,
        x: cx,
        y: cy,
        radius,
        accent: accentForState(stateRef.current),
        energy,
        active,
      });
    };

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
      emitAnchor(true);
    };
    refreshRect();

    const initRendererWithAssets = () => {
      if (!gl || disposed) return;
      const cached = getCachedAxo();
      if (cached) {
        try {
          renderer = new AxoRenderer(gl, cached);
        } catch {
          wrapper.dataset.mascotWebgl = 'fallback';
          showFallbackPoster();
        }
        return;
      }
      void preloadAxo()
        .then((assets) => {
          if (disposed || !gl || gl.isContextLost()) return;
          renderer = new AxoRenderer(gl, assets);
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
    let lastUserActivityAt = performance.now();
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

    // Autonomous Pixar IDLE & interactive pulse state
    let idleAction: Live25DIdleAction = 'none';
    let idleActionElapsed = 0;
    let idleActionDuration = 2.4;
    let idleNextCooldown = IDLE_ACTION_INITIAL_DELAY_MS * 0.001;
    let lastIdleRotationIdx = -1;
    let dozeTriggeredThisIdle = false;

    let tapIndex = 0;
    let lastPetReaction = -Infinity;
    const react = (name: AxoReaction, priority = false) => {
      if (formMoodRef.current !== 'privacy') renderer?.play(name, priority);
    };
    let clickCombo = 0;
    let lastWaveStartedAt = -Infinity;
    let keystrokeImpulse = 0;
    let lastKeyPulseEmittedAt = -Infinity;
    let lastPetFxAt = -Infinity;
    let lastLoadSparkAt = -Infinity;
    let readyCelebratedForLoad = false;
    let alertImpulse = 0;

    // Environment Bus incoming cues (UI intent & ambient firefly)
    let uiIntentActive = false;
    let uiIntentX = 0;
    let uiIntentY = 0;
    let uiAccentKey: AxonAccentKey | null = null;
    let uiAccentStrength = 0;
    let fireflyActive = false;
    let fireflyX = 0;
    let fireflyY = 0;
    let lastAnchorEmitAt = performance.now();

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

    const spawnClickFx = (excited: boolean, combo = false) => {
      const primary: [number, number, number] = excited ? [0.37, 0.92, 0.71] : [0.49, 0.83, 0.99];
      const secondary: [number, number, number] = combo ? [0.96, 0.55, 0.99] : [0.77, 0.71, 0.99];
      rings.push({ age: 0, life: combo ? 0.72 : 0.62, color: primary });
      if (combo) {
        rings.push({ age: -0.11, life: 0.78, color: secondary });
      }
      const count = combo ? 20 : 12;
      for (let i = 0; i < count; i++) {
        const angle = (i / count) * Math.PI * 2 + (i % 2) * 0.16;
        const speed = (combo ? 0.30 : 0.24) + (i % 3) * 0.085;
        sparks.push({
          x: 0.5 + Math.cos(angle) * 0.06,
          y: 0.48 + Math.sin(angle) * 0.06,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 0.035,
          size: i % 2 === 0 ? 1.05 : 0.78,
          color: i % 2 === 0 ? primary : secondary,
          age: 0,
          life: (combo ? 0.56 : 0.48) + (i % 3) * 0.08,
        });
      }
    };

    const spawnWakeSparks = (accent: AxonAccentKey = 'sky') => {
      const c = accentToRgbTuple(accent);
      rings.push({ age: 0, life: 0.48, color: c });
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2 + 0.3;
        sparks.push({
          x: 0.5 + Math.cos(a) * 0.05,
          y: 0.45 + Math.sin(a) * 0.05,
          vx: Math.cos(a) * 0.18,
          vy: Math.sin(a) * 0.18 - 0.04,
          size: 0.85,
          color: c,
          age: 0,
          life: 0.42,
        });
      }
    };

    const wakeFromDoze = (accent: AxonAccentKey = accentForState(stateRef.current)) => {
      if (idleAction === 'doze_nod') {
        idleAction = 'none';
        idleActionElapsed = 0;
        idleNextCooldown = 4.8;
        alertImpulse = Math.max(alertImpulse, 0.85);
        spawnWakeSparks(accent);
        const { cx, cy } = getClientCenter();
        emitAxonEnvEvent({
          type: 'mascot-pulse',
          x: cx,
          y: cy,
          accent,
          intensity: 0.72,
          kind: 'wake',
        });
      }
      dozeTriggeredThisIdle = false;
      lastUserActivityAt = performance.now();
    };

    let lastColStr = '';
    let lastRowStr = '';
    let lastClipStr = '';
    let lastIdleActionStr = '';

    const writeTelemetry = (
      col: number,
      row: number,
      clip: MascotClipName,
      curIdleAction: Live25DIdleAction,
    ) => {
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
      if (curIdleAction !== lastIdleActionStr) {
        wrapper.dataset.mascotIdleAction = curIdleAction;
        lastIdleActionStr = curIdleAction;
      }
    };

    const computeImmediateGoal = (): { x: number; y: number } => {
      const curMood = formMoodRef.current;
      const extPtr = pointerNormRef.current;
      if (curMood === 'loading') {
        if (extPtr) return targetFromNorm(extPtr.x, extPtr.y);
        const lp = loadingProgressRef.current;
        const readyLift = clamp((lp - 0.84) / 0.14, 0, 1);
        return {
          x: clamp((-0.74 + lp * 1.46) * (1 - readyLift * 0.92), -1, 1),
          y: clamp(0.36 * (1 - readyLift) - 0.08 * readyLift, -1, 1),
        };
      }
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
      if (uiIntentActive) {
        return { x: uiIntentX, y: uiIntentY };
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
            : formMoodRef.current === 'loading'
              ? 'loading'
              : stateRef.current === 'sleeping' || blinkTimer > 0
                ? 'blink'
                : 'idle';
      const srcX = inJsdom ? goal.x : posX;
      const srcY = inJsdom ? goal.y : posY;
      const { col, row } = gridIndicesFromNorm(srcX, srcY, TELEMETRY_COLS, TELEMETRY_ROWS);
      writeTelemetry(col, row, activeClip, idleAction);
    };

    if (pointerNormRef.current) {
      const initGoal = targetFromNorm(pointerNormRef.current.x, pointerNormRef.current.y);
      posX = initGoal.x;
      posY = initGoal.y;
      targetX = initGoal.x;
      targetY = initGoal.y;
    } else if (formMoodRef.current === 'loading') {
      const g = computeImmediateGoal();
      posX = g.x;
      posY = g.y;
    } else if (formMoodRef.current === 'watching') {
      posX = -0.68;
      posY = 0.08;
    }
    syncTelemetryNow();

    const clientXYToNorm = (clientX: number, clientY: number): { x: number; y: number } => {
      if (boxWidth <= 0 || boxHeight <= 0) refreshRect();
      const vw = typeof window !== 'undefined' ? window.innerWidth || 1280 : 1280;
      const vh = typeof window !== 'undefined' ? window.innerHeight || 800 : 800;
      const cx = boxWidth > 0 ? boxLeft + boxWidth * 0.5 : vw * 0.5;
      const cy = boxHeight > 0 ? boxTop + boxHeight * 0.5 : vh * 0.5;
      const spanX = Math.max(220, vw * 0.34);
      const spanY = Math.max(180, vh * 0.34);
      return {
        x: Math.tanh(((clientX - cx) / spanX) * 1.35),
        y: Math.tanh(((clientY - cy) / spanY) * 1.35),
      };
    };

    const updateTargetFromClientXY = (clientX: number, clientY: number) => {
      const n = clientXYToNorm(clientX, clientY);
      targetX = n.x;
      targetY = n.y;
      hasUserPointer = true;
      lastPointerMoveAt = performance.now();
    };

    const handleWindowPointerMove = (e: PointerEvent) => {
      if (disposed || !interactiveRef.current) return;
      if (pointerNormRef.current !== undefined) return;
      watchingFollowsPointer = true;
      wakeFromDoze();
      updateTargetFromClientXY(e.clientX, e.clientY);
      if (inJsdom) {
        posX = targetX;
        posY = targetY;
        syncTelemetryNow();
      }
    };

    const handleWindowKeyDown = () => {
      if (disposed || !interactiveRef.current) return;
      wakeFromDoze();
      const now = performance.now();
      if (formMoodRef.current === 'watching' && now - lastKeyPulseEmittedAt > 1600) react('yes');
      keystrokeImpulse = Math.min(1, keystrokeImpulse + 0.52);
      if (now - lastKeyPulseEmittedAt >= 260) {
        lastKeyPulseEmittedAt = now;
        const { cx, cy } = getClientCenter();
        emitAxonEnvEvent({
          type: 'mascot-pulse',
          x: cx,
          y: cy,
          accent: accentForState(stateRef.current),
          intensity: 0.24,
          kind: 'keystroke',
        });
      }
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
      const now = performance.now();
      const isCombo = now - lastWaveStartedAt < DOUBLE_CLICK_COMBO_MS;
      lastWaveStartedAt = now;
      wakeFromDoze(isCombo ? 'violet' : accentForState(stateRef.current));

      if (emitPulse) {
        onPulseRef.current?.({ source: 'click' });
      }
      if (privacyPhase === 'entering' || privacyPhase === 'holding') return;
      if (privacyPhase === 'exiting') {
        privacyPhase = 'none';
        privacyBlend = 0;
      }
      if (emitPulse) {
        if (isCombo) react('doubleJump', true);
        else react(AXO_REACTIONS[tapIndex++ % AXO_REACTIONS.length]!, true);
      } else {
        react(formMoodRef.current === 'success' || readyCelebratedForLoad ? 'victory' : 'hello', true);
      }
      waveActive = true;
      waveElapsed = 0;
      idleAction = 'none';
      if (isCombo) {
        clickCombo = 1.0;
        uiAccentKey = 'violet';
        uiAccentStrength = Math.max(uiAccentStrength, 0.9);
      }
      const isExcited = formMoodRef.current === 'success' || stateRef.current === 'excited';
      spawnClickFx(isExcited || isCombo, isCombo);
      const { cx, cy } = getClientCenter();
      emitAxonEnvEvent({
        type: 'mascot-pulse',
        x: cx,
        y: cy,
        accent: isCombo ? 'violet' : accentForState(stateRef.current),
        intensity: isCombo ? 1.0 : 0.78,
        kind: isCombo ? 'combo' : 'click',
      });
      syncTelemetryNow();
    };

    engineRef.current = {
      triggerWave: startWaveClip,
      onFormMoodChange(next, prev) {
        if (next === 'loading' && prev !== 'loading') {
          readyCelebratedForLoad = false;
        }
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
      onLoadingProgressChange(next, prev) {
        if (formMoodRef.current === 'loading') {
          if (!inJsdom) {
            if (prev < 0.34 && next >= 0.34) {
              spawnWakeSparks('sky');
              const { cx, cy } = getClientCenter();
              emitAxonEnvEvent({ type: 'mascot-pulse', x: cx, y: cy, accent: 'sky', intensity: 0.56, kind: 'wake' });
            } else if (prev < 0.68 && next >= 0.68) {
              spawnWakeSparks('violet');
              const { cx, cy } = getClientCenter();
              emitAxonEnvEvent({ type: 'mascot-pulse', x: cx, y: cy, accent: 'violet', intensity: 0.72, kind: 'wake' });
            }
            if (!readyCelebratedForLoad && next >= 0.90) {
              readyCelebratedForLoad = true;
              clickCombo = Math.max(clickCombo, 0.85);
              spawnClickFx(true, true);
              const { cx, cy } = getClientCenter();
              emitAxonEnvEvent({ type: 'mascot-pulse', x: cx, y: cy, accent: 'mint', intensity: 0.95, kind: 'combo' });
              startWaveClip(false);
            }
          }
          if (inJsdom) {
            const g = computeImmediateGoal();
            posX = g.x;
            posY = g.y;
          }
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
          const now = performance.now();
          if (petEnergy > 0.42 && now - lastPetReaction > 1600) {
            react(petEnergy > 0.8 ? 'tickle' : 'pet');
            lastPetReaction = now;
          }
          if (now - lastPetFxAt >= 145) {
            lastPetFxAt = now;
            const c = accentToRgbTuple('violet');
            sparks.push({
              x: 0.42 + Math.random() * 0.16,
              y: 0.38 + Math.random() * 0.12,
              vx: (Math.random() - 0.5) * 0.12,
              vy: -0.14 - Math.random() * 0.08,
              size: 0.72,
              color: c,
              age: 0,
              life: 0.48,
            });
            const { cx, cy } = getClientCenter();
            emitAxonEnvEvent({
              type: 'mascot-pulse',
              x: cx,
              y: cy,
              accent: 'violet',
              intensity: 0.42,
              kind: 'pet',
            });
          }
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
          if (emitClickIfStationary) react(Math.abs(targetX) > Math.abs(targetY) ? 'orbit' : 'jump', true);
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
        !uiIntentActive &&
        (!hasUserPointer || now - lastPointerMoveAt > IDLE_CURIOSITY_DELAY_MS);

      let goalX = 0;
      let goalY = 0;
      if (curMood === 'loading') {
        const g = computeImmediateGoal();
        goalX = g.x;
        goalY = g.y;
      } else if (curMood === 'watching') {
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
      } else if (uiIntentActive) {
        goalX = uiIntentX;
        goalY = uiIntentY;
      } else if (inIdleCuriosity && fireflyActive && idleAction === 'curious_peek') {
        goalX = fireflyX;
        goalY = fireflyY;
      } else if (inIdleCuriosity) {
        goalX = Math.sin(t * 0.52) * 0.44 + Math.sin(t * 1.12) * 0.14;
        goalY = Math.cos(t * 0.41) * 0.26 - 0.05;
      } else if (hasUserPointer) {
        goalX = targetX;
        goalY = targetY;
      }

      // Autonomous Pixar IDLE choreography scheduler (curious_peek, gill_shimmer, cozy_stretch, playful_hop, double_blink_smile, doze_nod)
      let idleProgress = 0;
      if (!inJsdom && curMood === 'idle' && curState !== 'sleeping' && !waveActive && dragPointerId === null && privacyPhase === 'none') {
        const idleElapsedMs = now - lastUserActivityAt;
        if (idleAction !== 'none') {
          idleActionElapsed += dt;
          if (idleActionElapsed >= idleActionDuration) {
            idleAction = 'none';
            idleActionElapsed = 0;
            idleNextCooldown = 4.6 + Math.random() * 3.0;
          } else {
            idleProgress = clamp(idleActionElapsed / idleActionDuration, 0, 1);
          }
        } else if (idleElapsedMs >= IDLE_ACTION_INITIAL_DELAY_MS) {
          idleNextCooldown -= dt;
          if (idleNextCooldown <= 0) {
            if (idleElapsedMs >= IDLE_DOZE_DELAY_MS && !dozeTriggeredThisIdle) {
              idleAction = 'doze_nod';
              idleActionDuration = 2.8;
              idleActionElapsed = 0;
              dozeTriggeredThisIdle = true;
            } else {
              let pickIdx = Math.floor(Math.random() * IDLE_ACTION_ROTATION.length);
              if (pickIdx === lastIdleRotationIdx) {
                pickIdx = (pickIdx + 1 + Math.floor(Math.random() * (IDLE_ACTION_ROTATION.length - 1))) % IDLE_ACTION_ROTATION.length;
              }
              lastIdleRotationIdx = pickIdx;
              const chosen = IDLE_ACTION_ROTATION[pickIdx]!;
              idleAction = chosen.action;
              idleActionDuration = chosen.durationSec;
              idleActionElapsed = 0;
              if (idleAction === 'double_blink_smile' && blinkTimer <= 0 && doubleBlinkGap <= 0) {
                blinkDuration = BLINK_DOUBLE_DURATION_SEC;
                blinkTimer = blinkDuration;
                pendingDoubleBlink = true;
              }
            }
          }
        }
      } else if (idleAction !== 'none') {
        idleAction = 'none';
        idleActionElapsed = 0;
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
      clickCombo = Math.max(0, clickCombo - dt * 1.15);
      keystrokeImpulse = Math.max(0, keystrokeImpulse - dt * 4.5);
      alertImpulse = Math.max(0, alertImpulse - dt * 1.85);
      if (uiAccentKey && (uiIntentActive || clickCombo > 0.05 || alertImpulse > 0.05)) {
        uiAccentStrength += (1 - uiAccentStrength) * (1 - Math.exp(-dt * 7));
      } else {
        uiAccentStrength = Math.max(0, uiAccentStrength - dt * 2.2);
        if (uiAccentStrength <= 0.01) uiAccentKey = null;
      }

      if (now - lastAnchorEmitAt >= 900) {
        lastAnchorEmitAt = now;
        emitAnchor(true, clamp(hoverEnergy * 0.5 + petEnergy * 0.5 + clickCombo * 0.6 + 0.25, 0, 1));
      }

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

      // Periodic subtle orbital charge sparks while Axo is actively charging/loading
      if (!inJsdom && curMood === 'loading' && now - lastLoadSparkAt >= 95 && sparks.length < 28) {
        lastLoadSparkAt = now;
        const lp = loadingProgressRef.current;
        const angle = t * (2.9 + 1.6 * lp);
        const orbitR = 0.25 + 0.06 * Math.sin(t * 2.1);
        const c: [number, number, number] = lp >= 0.88
          ? [0.34, 0.96, 0.74]
          : lp >= 0.45
            ? [0.68, 0.52, 1.0]
            : [0.28, 0.84, 1.0];
        sparks.push({
          x: 0.5 + Math.cos(angle) * orbitR,
          y: 0.43 + Math.sin(angle * 0.85) * 0.13,
          vx: -Math.sin(angle) * 0.06,
          vy: -0.11 - lp * 0.06,
          size: 0.76 + lp * 0.26,
          color: c,
          age: 0,
          life: 0.62,
        });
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
      } else if (curMood === 'loading') {
        activeClip = 'loading';
      } else if (curState === 'sleeping' || blinkTimer > 0) {
        activeClip = 'blink';
      }

      writeTelemetry(poseCol, poseRow, activeClip, idleAction);

      let activeAccentTint: [number, number, number] | null = null;
      if (uiAccentKey && uiAccentStrength > 0.02) {
        const targetRgb = accentToRgbTuple(uiAccentKey);
        const stateRgb = accentToRgbTuple(accentForState(curState));
        activeAccentTint = [
          stateRgb[0] + (targetRgb[0] - stateRgb[0]) * uiAccentStrength,
          stateRgb[1] + (targetRgb[1] - stateRgb[1]) * uiAccentStrength,
          stateRgb[2] + (targetRgb[2] - stateRgb[2]) * uiAccentStrength,
        ];
      }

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
            loadingProgress: loadingProgressRef.current,
            idleAction,
            idleActionProgress: idleProgress,
            clickCombo,
            keystrokeImpulse,
            alertImpulse,
            accentTint: activeAccentTint,
          },
          sparks,
          rings,
        );
        const reaction = renderer.reaction ?? 'idle';
        if (wrapper.dataset.mascotReaction !== reaction) wrapper.dataset.mascotReaction = reaction;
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

    const unsubscribeEnv = subscribeAxonEnvEvents((ev) => {
      if (disposed || !interactiveRef.current) return;
      if (ev.type === 'env-firefly') {
        if (ev.active) {
          const n = clientXYToNorm(ev.x, ev.y);
          fireflyX = n.x;
          fireflyY = n.y;
          fireflyActive = true;
        } else {
          fireflyActive = false;
        }
        return;
      }
      if (ev.type === 'ui-intent') {
        if (ev.mood === 'clear') {
          uiIntentActive = false;
          return;
        }
        if (ev.accent) {
          uiAccentKey = ev.accent;
          uiAccentStrength = Math.max(uiAccentStrength, 0.75);
        }
        if (ev.mood === 'excited') react(formMoodRef.current === 'idle' ? 'listen' : 'wink');
        if (ev.mood === 'alert') {
          react('no', true);
          alertImpulse = Math.max(alertImpulse, 0.92);
          if (blinkTimer <= 0 && doubleBlinkGap <= 0) {
            blinkDuration = BLINK_SINGLE_DURATION_SEC;
            blinkTimer = blinkDuration;
          }
          spawnWakeSparks('rose');
        }
        if (ev.impulse) {
          startWaveClip(false);
        }
        if (typeof ev.targetX === 'number' && typeof ev.targetY === 'number') {
          const n = clientXYToNorm(ev.targetX, ev.targetY);
          uiIntentX = n.x;
          uiIntentY = n.y;
          uiIntentActive = true;
          if (inJsdom && pointerNormRef.current === undefined) {
            posX = n.x;
            posY = n.y;
            syncTelemetryNow();
          }
        }
      }
    });

    let rectRafId = 0;
    const scheduleRefreshRect = () => {
      if (disposed || rectRafId) return;
      if (inJsdom || typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
        refreshRect();
        return;
      }
      rectRafId = window.requestAnimationFrame(() => {
        rectRafId = 0;
        if (!disposed) refreshRect();
      });
    };

    const handleWindowScroll = (ev: Event) => {
      if (disposed) return;
      const target = ev.target;
      // Ignore scroll events from unrelated scroll containers that do not contain the mascot.
      if (
        target instanceof Element &&
        target !== document.documentElement &&
        target !== document.body &&
        !target.contains(wrapper)
      ) {
        return;
      }
      scheduleRefreshRect();
    };

    window.addEventListener('pointermove', handleWindowPointerMove, { passive: true });
    window.addEventListener('keydown', handleWindowKeyDown, { passive: true });
    window.addEventListener('resize', scheduleRefreshRect, { passive: true });
    window.addEventListener('scroll', handleWindowScroll, { passive: true, capture: true });
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => scheduleRefreshRect());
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

    emitAnchor(true);
    startLoop();

    return () => {
      disposed = true;
      emitAnchor(false, 0);
      unsubscribeEnv();
      engineRef.current = null;
      stopLoop();
      if (rectRafId && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rectRafId);
      }
      rectRafId = 0;
      canvas.removeEventListener('webglcontextlost', handleContextLost);
      canvas.removeEventListener('webglcontextrestored', handleContextRestored);
      renderer?.dispose();
      renderer = null;
      if (gl && !gl.isContextLost()) {
        gl.getExtension('WEBGL_lose_context')?.loseContext();
      }
      window.removeEventListener('pointermove', handleWindowPointerMove);
      window.removeEventListener('keydown', handleWindowKeyDown);
      window.removeEventListener('resize', scheduleRefreshRect);
      window.removeEventListener('scroll', handleWindowScroll, true);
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
      role={interactive && !reducedMotion ? 'button' : 'presentation'}
      aria-label={interactive && !reducedMotion ? 'Axo' : undefined}
      tabIndex={interactive && !reducedMotion ? 0 : undefined}
      onKeyDown={interactive && !reducedMotion ? (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        if (!event.repeat) handleClick();
      } : undefined}
      data-mascot-engine="blender3d"
      data-mascot-webgl={reducedMotion ? 'reduced-motion' : 'pending'}
      data-mascot-state={state}
      data-mascot-focus={formMood}
      data-mascot-pose-col="4"
      data-mascot-pose-row="3"
      data-mascot-clip="idle"
      data-mascot-idle-action="none"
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
      {/* Soft shadow under the floating head */}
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

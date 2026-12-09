import React, { useEffect, useMemo, useRef, useState, type JSX } from 'react';
import { useMotionStore } from '../../stores/motionStore';
import { useThemeStore } from '../../stores/themeStore';

export type SynapticFieldVariant = 'lounge' | 'auth';
export type SynapticFieldMood = 'default' | 'add' | 'voice' | 'watch' | 'calm' | 'excited';
export type SynapticAccentKey = 'sky' | 'lavender' | 'mint' | 'marquee';

export interface SynapticFieldAnchor {
  /** Normalized horizontal coordinate (0..1). */
  x: number;
  /** Normalized vertical coordinate (0..1). */
  y: number;
}

export interface SynapticFieldPointer {
  /** Normalized horizontal offset from center (-1..1). */
  x: number;
  /** Normalized vertical offset from center (-1..1). */
  y: number;
}

export interface SynapticFieldPulse {
  /** Monotonically increasing trigger identifier; incrementing spawns a concentric wave. */
  id: number;
  /** Optional normalized origin X (0..1); defaults to anchor.x. */
  x?: number;
  /** Optional normalized origin Y (0..1); defaults to anchor.y. */
  y?: number;
  /** Optional accent color override for the shockwave. */
  color?: SynapticAccentKey;
}

export interface SynapticFieldProps {
  variant?: SynapticFieldVariant;
  mood?: SynapticFieldMood;
  anchor?: SynapticFieldAnchor;
  pointer?: SynapticFieldPointer | null;
  pulse?: SynapticFieldPulse | null;
  className?: string;
}

type RgbTuple = [number, number, number];
type TokenPalette = Record<SynapticAccentKey, RgbTuple>;

const DEFAULT_PALETTE: TokenPalette = {
  sky: [56, 189, 248],
  lavender: [167, 139, 250],
  mint: [94, 234, 180],
  marquee: [232, 165, 75],
};

const MOOD_ACCENTS: Record<
  SynapticFieldMood,
  { primary: SynapticAccentKey; secondary: SynapticAccentKey; intensity: number }
> = {
  default: { primary: 'sky', secondary: 'lavender', intensity: 1.0 },
  add: { primary: 'sky', secondary: 'mint', intensity: 1.18 },
  voice: { primary: 'mint', secondary: 'sky', intensity: 1.2 },
  watch: { primary: 'lavender', secondary: 'marquee', intensity: 1.18 },
  calm: { primary: 'lavender', secondary: 'sky', intensity: 0.78 },
  excited: { primary: 'mint', secondary: 'marquee', intensity: 1.28 },
};

const DEFAULT_ANCHOR: Record<SynapticFieldVariant, SynapticFieldAnchor> = {
  lounge: { x: 0.5, y: 0.34 },
  auth: { x: 0.5, y: 0.44 },
};

const SHOCKWAVE_DURATION_MS = 1400;
const MAX_ACTIVE_SHOCKWAVES = 5;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function parseRgbVar(raw: string, fallback: RgbTuple): RgbTuple {
  const parts = raw.trim().split(/[\s,]+/).map(Number);
  if (parts.length >= 3 && parts.slice(0, 3).every((n) => Number.isFinite(n))) {
    return [parts[0]!, parts[1]!, parts[2]!];
  }
  return fallback;
}

function readThemePalette(): TokenPalette {
  if (typeof window === 'undefined' || typeof document === 'undefined' || typeof getComputedStyle !== 'function') {
    return DEFAULT_PALETTE;
  }
  try {
    const styles = getComputedStyle(document.documentElement);
    return {
      sky: parseRgbVar(styles.getPropertyValue('--accent-sky'), DEFAULT_PALETTE.sky),
      lavender: parseRgbVar(styles.getPropertyValue('--accent-lavender'), DEFAULT_PALETTE.lavender),
      mint: parseRgbVar(styles.getPropertyValue('--accent-mint'), DEFAULT_PALETTE.mint),
      marquee: parseRgbVar(styles.getPropertyValue('--marquee'), DEFAULT_PALETTE.marquee),
    };
  } catch {
    return DEFAULT_PALETTE;
  }
}

function rgba(rgb: RgbTuple, alpha: number): string {
  return `rgba(${Math.round(rgb[0])}, ${Math.round(rgb[1])}, ${Math.round(rgb[2])}, ${clamp(alpha, 0, 1).toFixed(3)})`;
}

function lerpRgb(a: RgbTuple, b: RgbTuple, t: number): RgbTuple {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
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

function isJsdomEnvironment(): boolean {
  return typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent);
}

interface SimNode {
  /** Base normalized coordinates in [0.04, 0.96]. */
  bx: number;
  by: number;
  /** Depth plane in [0.32, 1.0]. */
  depth: number;
  /** Drift phase and angular speed. */
  phaseX: number;
  phaseY: number;
  speedX: number;
  speedY: number;
  ampX: number;
  ampY: number;
  radius: number;
  role: SynapticAccentKey;
  /** Current computed screen position. */
  x: number;
  y: number;
  /** Illumination boost from shockwaves/sparks (0..1). */
  charge: number;
}

interface SimEdge {
  a: number;
  b: number;
  baseDist: number;
}

interface SimSpark {
  edgeIndex: number;
  /** Progress along directed edge (0..1). */
  t: number;
  speed: number;
  /** Direction: true = a->b, false = b->a. */
  forward: boolean;
  role: SynapticAccentKey;
}

interface Shockwave {
  startTime: number;
  ox: number;
  oy: number;
  colorKey: SynapticAccentKey;
}

const ACCENT_ROLES: SynapticAccentKey[] = ['sky', 'sky', 'lavender', 'sky', 'mint', 'lavender', 'marquee'];

/** Deterministic Halton-like field geometry so layouts stay calm and evenly spaced. */
function buildGraph(count: number, anchor: SynapticFieldAnchor): { nodes: SimNode[]; edges: SimEdge[]; sparks: SimSpark[] } {
  const nodes: SimNode[] = [];
  const phi = 0.6180339887498949;
  const psi = 0.7548776662466927;

  for (let i = 0; i < count; i++) {
    const u = ((i + 0.5) * phi + 0.13) % 1;
    const v = ((i + 0.5) * psi + 0.21) % 1;
    // Keep margins soft inside viewport
    const bx = 0.04 + u * 0.92;
    const by = 0.05 + v * 0.90;
    const depth = 0.34 + (i % 3) * 0.31;
    nodes.push({
      bx,
      by,
      depth,
      phaseX: i * 1.71,
      phaseY: i * 2.39,
      speedX: 0.00022 + (i % 5) * 0.000045,
      speedY: 0.00019 + (i % 4) * 0.00005,
      ampX: 5 + depth * 9,
      ampY: 4 + depth * 8,
      radius: 1.5 + depth * 1.65,
      role: ACCENT_ROLES[i % ACCENT_ROLES.length]!,
      x: 0,
      y: 0,
      charge: 0,
    });
  }

  const edgeSet = new Set<string>();
  const edges: SimEdge[] = [];
  const maxNeighbors = 3;
  const maxDist = count > 30 ? 0.25 : 0.28;

  for (let i = 0; i < nodes.length; i++) {
    const ni = nodes[i]!;
    const candidates: { j: number; dist: number }[] = [];
    for (let j = 0; j < nodes.length; j++) {
      if (i === j) continue;
      const nj = nodes[j]!;
      const dist = Math.hypot(ni.bx - nj.bx, ni.by - nj.by);
      if (dist <= maxDist) {
        candidates.push({ j, dist });
      }
    }
    candidates.sort((a, b) => a.dist - b.dist);
    for (const c of candidates.slice(0, maxNeighbors)) {
      const a = Math.min(i, c.j);
      const b = Math.max(i, c.j);
      const key = `${a}:${b}`;
      if (!edgeSet.has(key)) {
        edgeSet.add(key);
        edges.push({ a, b, baseDist: c.dist });
      }
    }
  }

  const sparkCount = count > 30 ? 10 : 7;
  const sparks: SimSpark[] = [];
  if (edges.length > 0) {
    for (let i = 0; i < sparkCount; i++) {
      const edgeIndex = (i * 5 + 1) % edges.length;
      const edge = edges[edgeIndex]!;
      const na = nodes[edge.a]!;
      const nb = nodes[edge.b]!;
      const distA = Math.hypot(na.bx - anchor.x, na.by - anchor.y);
      const distB = Math.hypot(nb.bx - anchor.x, nb.by - anchor.y);
      sparks.push({
        edgeIndex,
        t: (i / sparkCount) % 1,
        speed: 0.00024 + (i % 4) * 0.000055,
        // Bias travel direction inward toward anchor
        forward: distB <= distA,
        role: i % 3 === 0 ? 'mint' : i % 2 === 0 ? 'lavender' : 'sky',
      });
    }
  }

  return { nodes, edges, sparks };
}

function pickNextInwardEdge(
  edges: SimEdge[],
  nodes: SimNode[],
  fromNodeIndex: number,
  anchor: SynapticFieldAnchor,
  seed: number,
): { edgeIndex: number; forward: boolean } {
  const fromNode = nodes[fromNodeIndex]!;
  const fromDist = Math.hypot(fromNode.bx - anchor.x, fromNode.by - anchor.y);
  let bestInward: { edgeIndex: number; forward: boolean; dist: number } | null = null;
  const connected: { edgeIndex: number; forward: boolean }[] = [];

  for (let i = 0; i < edges.length; i++) {
    const e = edges[i]!;
    if (e.a === fromNodeIndex || e.b === fromNodeIndex) {
      const forward = e.a === fromNodeIndex;
      const targetIdx = forward ? e.b : e.a;
      const target = nodes[targetIdx]!;
      const targetDist = Math.hypot(target.bx - anchor.x, target.by - anchor.y);
      connected.push({ edgeIndex: i, forward });
      if (targetDist < fromDist && (!bestInward || targetDist < bestInward.dist)) {
        bestInward = { edgeIndex: i, forward, dist: targetDist };
      }
    }
  }

  if (bestInward) {
    return { edgeIndex: bestInward.edgeIndex, forward: bestInward.forward };
  }

  // Once a spark reaches the inner core near anchor, respawn near the perimeter
  if (edges.length > 0) {
    const idx = Math.abs(seed) % edges.length;
    const e = edges[idx]!;
    const na = nodes[e.a]!;
    const nb = nodes[e.b]!;
    const dA = Math.hypot(na.bx - anchor.x, na.by - anchor.y);
    const dB = Math.hypot(nb.bx - anchor.x, nb.by - anchor.y);
    return { edgeIndex: idx, forward: dB <= dA };
  }

  return connected[0] ?? { edgeIndex: 0, forward: true };
}

function buildAuroraBackground(mood: SynapticFieldMood, anchor: SynapticFieldAnchor, variant: SynapticFieldVariant): string {
  const ax = Math.round(clamp(anchor.x, 0.05, 0.95) * 100);
  const ay = Math.round(clamp(anchor.y, 0.05, 0.95) * 100);
  const cfg = MOOD_ACCENTS[mood];
  const primaryVar = cfg.primary === 'marquee' ? '--marquee' : `--accent-${cfg.primary}`;
  const secondaryVar = cfg.secondary === 'marquee' ? '--marquee' : `--accent-${cfg.secondary}`;
  const scale = variant === 'auth' ? 0.88 : 1.0;
  const pAlpha = (0.20 * cfg.intensity * scale).toFixed(3);
  const sAlpha = (0.12 * cfg.intensity * scale).toFixed(3);
  const tertiaryAlpha = (0.065 * cfg.intensity * scale).toFixed(3);
  const offX = clamp(ax + (ax > 50 ? -24 : 24), 12, 88);
  const offY = clamp(ay + 22, 15, 88);

  return [
    `radial-gradient(ellipse 52% 46% at ${ax}% ${ay}%, rgb(var(${primaryVar}) / ${pAlpha}) 0%, rgb(var(${secondaryVar}) / ${sAlpha}) 44%, transparent 74%)`,
    `radial-gradient(ellipse 46% 40% at ${offX}% ${offY}%, rgb(var(${secondaryVar}) / ${tertiaryAlpha}) 0%, transparent 70%)`,
  ].join(', ');
}

function StaticSynapticSvg({ variant }: { variant: SynapticFieldVariant }): JSX.Element {
  const isAuth = variant === 'auth';
  return (
    <svg
      aria-hidden="true"
      data-synaptic-fallback="true"
      viewBox={isAuth ? '0 0 1440 900' : '0 0 800 540'}
      fill="none"
      preserveAspectRatio="xMidYMid slice"
      className="pointer-events-none absolute inset-0 w-full h-full opacity-85"
    >
      {isAuth ? (
        <>
          <g stroke="rgb(var(--accent-sky) / 0.09)" strokeWidth="1">
            <path d="M90 140 L260 210 L420 120 L650 165 L860 95 L1120 175 L1340 110" />
            <path d="M260 210 L190 430 L345 550 L165 760" />
            <path d="M1120 175 L1235 390 L1085 570 L1295 780" />
            <path d="M345 550 L620 710 L890 675 L1085 570" />
          </g>
          <g fill="rgb(var(--accent-sky) / 0.22)">
            <circle cx="90" cy="140" r="2.5" />
            <circle cx="260" cy="210" r="3" />
            <circle cx="420" cy="120" r="2.5" />
            <circle cx="860" cy="95" r="2.5" />
            <circle cx="1120" cy="175" r="3" />
            <circle cx="1340" cy="110" r="2.5" />
            <circle cx="190" cy="430" r="2.5" />
            <circle cx="1235" cy="390" r="2.8" />
          </g>
          <g fill="rgb(var(--accent-lavender) / 0.24)">
            <circle cx="345" cy="550" r="3" />
            <circle cx="1085" cy="570" r="3" />
            <circle cx="620" cy="710" r="2.5" />
            <circle cx="890" cy="675" r="2.5" />
          </g>
        </>
      ) : (
        <>
          <g stroke="rgb(var(--accent-sky) / 0.12)" strokeWidth="1">
            <path d="M80 120 L220 185 L315 100 L470 130 L595 75 L720 155" />
            <path d="M220 185 L175 315 L285 375 L155 470" />
            <path d="M595 75 L645 235 L535 330 L680 455" />
            <path d="M285 375 L410 440 L535 330" />
            <path d="M315 100 L405 220 L535 330" />
          </g>
          <g fill="rgb(var(--accent-sky) / 0.24)">
            <circle cx="80" cy="120" r="2.5" />
            <circle cx="220" cy="185" r="3" />
            <circle cx="315" cy="100" r="2.5" />
            <circle cx="470" cy="130" r="2.2" />
            <circle cx="595" cy="75" r="3" />
            <circle cx="720" cy="155" r="2.5" />
            <circle cx="175" cy="315" r="2.5" />
            <circle cx="645" cy="235" r="2.8" />
          </g>
          <g fill="rgb(var(--accent-lavender) / 0.24)">
            <circle cx="285" cy="375" r="3" />
            <circle cx="535" cy="330" r="3" />
            <circle cx="410" cy="440" r="2.5" />
          </g>
        </>
      )}
    </svg>
  );
}

/**
 * Interactive two-layer synaptic backdrop:
 *  - Layer 1: Mood-reactive ambient aurora with counter-parallax opposite to pointer.
 *  - Layer 2: 60fps Canvas synaptic field (28 lounge / 36 auth nodes, pointer gravity
 *    & spotlight, sparks flowing toward anchor, concentric 1.4s shockwaves on pulse).
 *
 * Gracefully degrades to a clean static SVG fallback under reduced motion or jsdom,
 * pauses when `document.hidden`, and cleans up all rAF & ResizeObserver handles.
 */
export function SynapticField({
  variant = 'lounge',
  mood = 'default',
  anchor,
  pointer = null,
  pulse = null,
  className,
}: SynapticFieldProps): JSX.Element {
  const storeReducedMotion = useMotionStore((s) => s.reducedMotion);
  const theme = useThemeStore((s) => s.theme);
  const [systemReducedMotion, setSystemReducedMotion] = useState<boolean>(readSystemReducedMotion);
  const [canvasUnavailable, setCanvasUnavailable] = useState<boolean>(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const resolvedAnchor = useMemo<SynapticFieldAnchor>(
    () => anchor ?? DEFAULT_ANCHOR[variant],
    [anchor, variant],
  );

  // Refs keep the 60fps loop synced with reactive props without tearing down the canvas.
  const moodRef = useRef<SynapticFieldMood>(mood);
  const anchorRef = useRef<SynapticFieldAnchor>(resolvedAnchor);
  const pointerRef = useRef<SynapticFieldPointer | null>(pointer);
  const themePaletteRef = useRef<TokenPalette>(DEFAULT_PALETTE);
  const shockwavesRef = useRef<Shockwave[]>([]);
  const lastPulseIdRef = useRef<number>(pulse?.id ?? 0);

  moodRef.current = mood;
  anchorRef.current = resolvedAnchor;
  pointerRef.current = pointer;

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
  const useStaticFallback = reducedMotion || isJsdomEnvironment() || canvasUnavailable;

  // Enqueue a shockwave whenever `pulse.id` increments.
  useEffect(() => {
    if (!pulse || pulse.id <= 0 || pulse.id === lastPulseIdRef.current) return;
    lastPulseIdRef.current = pulse.id;
    if (useStaticFallback) return;

    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const wave: Shockwave = {
      startTime: now,
      ox: clamp(pulse.x ?? anchorRef.current.x, 0, 1),
      oy: clamp(pulse.y ?? anchorRef.current.y, 0, 1),
      colorKey: pulse.color ?? MOOD_ACCENTS[moodRef.current].primary,
    };
    const list = shockwavesRef.current;
    list.push(wave);
    if (list.length > MAX_ACTIVE_SHOCKWAVES) {
      list.splice(0, list.length - MAX_ACTIVE_SHOCKWAVES);
    }
  }, [pulse, useStaticFallback]);

  // Refresh CSS token palette on theme changes.
  useEffect(() => {
    themePaletteRef.current = readThemePalette();
  }, [theme]);

  // Main 60fps Canvas loop.
  useEffect(() => {
    if (useStaticFallback) return;
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext('2d');
    } catch {
      ctx = null;
    }
    if (!ctx) {
      setCanvasUnavailable(true);
      return;
    }
    const context = ctx;

    const nodeCount = variant === 'auth' ? 36 : 28;
    const { nodes, edges, sparks } = buildGraph(nodeCount, anchorRef.current);
    themePaletteRef.current = readThemePalette();

    let width = 1;
    let height = 1;
    let rafId = 0;
    let prevTime = 0;
    let sparkSeed = 17;

    // Smoothed pointer state in [-1, 1] and visibility blend (0..1)
    let smoothPx = 0;
    let smoothPy = 0;
    let pointerPresence = 0;

    // Smoothed mood accent RGB for seamless color transitions
    const initialMood = MOOD_ACCENTS[moodRef.current];
    let currentPrimary: RgbTuple = [...themePaletteRef.current[initialMood.primary]];
    let currentSecondary: RgbTuple = [...themePaletteRef.current[initialMood.secondary]];

    const resize = () => {
      const rect = container.getBoundingClientRect();
      width = Math.max(1, rect.width || window.innerWidth || 1);
      height = Math.max(1, rect.height || window.innerHeight || 1);
      const dpr = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(4_000_000 / (width * height)));
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      themePaletteRef.current = readThemePalette();
    };

    const draw = (now: number) => {
      rafId = 0;
      if (document.hidden) return;

      const dt = prevTime > 0 ? Math.min(48, Math.max(1, now - prevTime)) : 16.67;
      prevTime = now;

      const palette = themePaletteRef.current;
      const moodCfg = MOOD_ACCENTS[moodRef.current];
      const colorStep = 1 - Math.exp(-dt / 260);
      currentPrimary = lerpRgb(currentPrimary, palette[moodCfg.primary], colorStep);
      currentSecondary = lerpRgb(currentSecondary, palette[moodCfg.secondary], colorStep);

      const rawPtr = pointerRef.current;
      const follow = 1 - Math.exp(-dt / 85);
      const targetPresence = rawPtr ? 1 : 0;
      pointerPresence += (targetPresence - pointerPresence) * (1 - Math.exp(-dt / 140));
      if (rawPtr) {
        smoothPx += (clamp(rawPtr.x, -1, 1) - smoothPx) * follow;
        smoothPy += (clamp(rawPtr.y, -1, 1) - smoothPy) * follow;
      } else {
        smoothPx += (0 - smoothPx) * follow;
        smoothPy += (0 - smoothPy) * follow;
      }

      const cursorX = (0.5 + smoothPx * 0.5) * width;
      const cursorY = (0.5 + smoothPy * 0.5) * height;
      const maxWaveR = Math.hypot(width, height) * 0.60;

      // Prune completed shockwaves and compute active wave fronts
      const waves = shockwavesRef.current;
      const activeWaves: { cx: number; cy: number; radius: number; alpha: number; rgb: RgbTuple }[] = [];
      for (let i = waves.length - 1; i >= 0; i--) {
        const w = waves[i]!;
        const progress = (now - w.startTime) / SHOCKWAVE_DURATION_MS;
        if (progress >= 1) {
          waves.splice(i, 1);
          continue;
        }
        const t = clamp(progress, 0, 1);
        const eased = 1 - (1 - t) ** 3; // easeOutCubic
        activeWaves.push({
          cx: w.ox * width,
          cy: w.oy * height,
          radius: 14 + eased * maxWaveR,
          alpha: (1 - t) ** 1.35,
          rgb: palette[w.colorKey],
        });
      }

      context.clearRect(0, 0, width, height);

      // Subtle interactive pointer spotlight
      if (pointerPresence > 0.015) {
        const spotRadius = Math.min(240, Math.max(150, Math.min(width, height) * 0.34));
        const spot = context.createRadialGradient(cursorX, cursorY, 0, cursorX, cursorY, spotRadius);
        spot.addColorStop(0, rgba(currentPrimary, 0.085 * pointerPresence * moodCfg.intensity));
        spot.addColorStop(0.5, rgba(currentSecondary, 0.032 * pointerPresence * moodCfg.intensity));
        spot.addColorStop(1, rgba(currentPrimary, 0));
        context.fillStyle = spot;
        context.beginPath();
        context.arc(cursorX, cursorY, spotRadius, 0, Math.PI * 2);
        context.fill();
      }

      // 1. Update node positions (drift + layered counter-parallax + pointer gravity/deflection + wave charge)
      const chargeDecay = Math.exp(-dt / 240);
      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i]!;
        let nx = n.bx * width + Math.sin(now * n.speedX + n.phaseX) * n.ampX - smoothPx * 24 * n.depth;
        let ny = n.by * height + Math.cos(now * n.speedY + n.phaseY) * n.ampY - smoothPy * 18 * n.depth;

        if (pointerPresence > 0.01) {
          const dx = cursorX - nx;
          const dy = cursorY - ny;
          const dist = Math.hypot(dx, dy);
          if (dist > 0.001 && dist < 195) {
            const ux = dx / dist;
            const uy = dy / dist;
            if (dist < 58) {
              // Gentle outward deflection right under the cursor
              const push = ((58 - dist) / 58) * 10 * n.depth * pointerPresence;
              nx -= ux * push;
              ny -= uy * push;
            } else {
              // Soft inward attraction in outer halo
              const pull = Math.sin(((dist - 58) / 137) * Math.PI) * 9 * n.depth * pointerPresence;
              nx += ux * pull;
              ny += uy * pull;
            }
          }
        }

        n.x = nx;
        n.y = ny;
        n.charge *= chargeDecay;

        for (let w = 0; w < activeWaves.length; w++) {
          const wave = activeWaves[w]!;
          const d = Math.abs(Math.hypot(nx - wave.cx, ny - wave.cy) - wave.radius);
          if (d < 46) {
            const boost = (1 - d / 46) * wave.alpha;
            if (boost > n.charge) n.charge = boost;
          }
        }
      }

      // 2. Draw synaptic filaments
      context.lineWidth = 1;
      for (let i = 0; i < edges.length; i++) {
        const e = edges[i]!;
        const a = nodes[e.a]!;
        const b = nodes[e.b]!;
        const midX = (a.x + b.x) * 0.5;
        const midY = (a.y + b.y) * 0.5;

        let pointerBoost = 0;
        if (pointerPresence > 0.01) {
          const dPtr = Math.hypot(midX - cursorX, midY - cursorY);
          if (dPtr < 210) {
            pointerBoost = (1 - dPtr / 210) * 0.16 * pointerPresence;
          }
        }

        const waveBoost = Math.max(a.charge, b.charge) * 0.34;
        const avgDepth = (a.depth + b.depth) * 0.5;
        const baseAlpha = (variant === 'auth' ? 0.068 : 0.092) * avgDepth * moodCfg.intensity;
        const alpha = clamp(baseAlpha + pointerBoost + waveBoost, 0, 0.52);

        const edgeRgb = waveBoost > 0.06
          ? lerpRgb(currentPrimary, currentSecondary, 0.35)
          : lerpRgb(currentPrimary, currentSecondary, (i % 5) * 0.2);

        context.strokeStyle = rgba(edgeRgb, alpha);
        context.beginPath();
        context.moveTo(a.x, a.y);
        context.lineTo(b.x, b.y);
        context.stroke();
      }

      // 3. Draw concentric shockwaves
      for (let w = 0; w < activeWaves.length; w++) {
        const wave = activeWaves[w]!;
        // Crisp leading ring
        context.lineWidth = 1.65;
        context.strokeStyle = rgba(wave.rgb, 0.46 * wave.alpha);
        context.beginPath();
        context.arc(wave.cx, wave.cy, wave.radius, 0, Math.PI * 2);
        context.stroke();

        // Trailing harmonic inner ring
        if (wave.radius > 28) {
          context.lineWidth = 1;
          context.strokeStyle = rgba(currentSecondary, 0.24 * wave.alpha);
          context.beginPath();
          context.arc(wave.cx, wave.cy, wave.radius * 0.84, 0, Math.PI * 2);
          context.stroke();
        }
      }

      // 4. Advance & draw synaptic sparks traveling toward anchor
      const curAnchor = anchorRef.current;
      for (let i = 0; i < sparks.length; i++) {
        const sp = sparks[i]!;
        const edge = edges[sp.edgeIndex];
        if (!edge) continue;

        sp.t += sp.speed * dt;
        if (sp.t >= 1) {
          const arrivedNode = sp.forward ? edge.b : edge.a;
          nodes[arrivedNode]!.charge = Math.max(nodes[arrivedNode]!.charge, 0.55);
          sparkSeed += 7;
          const next = pickNextInwardEdge(edges, nodes, arrivedNode, curAnchor, sparkSeed + i);
          sp.edgeIndex = next.edgeIndex;
          sp.forward = next.forward;
          sp.t = 0;
        }

        const activeEdge = edges[sp.edgeIndex]!;
        const from = sp.forward ? nodes[activeEdge.a]! : nodes[activeEdge.b]!;
        const to = sp.forward ? nodes[activeEdge.b]! : nodes[activeEdge.a]!;

        const headX = from.x + (to.x - from.x) * sp.t;
        const headY = from.y + (to.y - from.y) * sp.t;
        const tailT = Math.max(0, sp.t - 0.22);
        const tailX = from.x + (to.x - from.x) * tailT;
        const tailY = from.y + (to.y - from.y) * tailT;

        const sparkRgb = sp.role === 'sky' ? currentPrimary : palette[sp.role];
        const fade = Math.sin(sp.t * Math.PI);

        // Luminous tail
        context.lineWidth = 1.6;
        context.strokeStyle = rgba(sparkRgb, 0.42 * fade);
        context.beginPath();
        context.moveTo(tailX, tailY);
        context.lineTo(headX, headY);
        context.stroke();

        // Spark head glow
        context.fillStyle = rgba(sparkRgb, 0.85 * fade);
        context.beginPath();
        context.arc(headX, headY, 2.1, 0, Math.PI * 2);
        context.fill();
      }

      // 5. Draw synaptic nodes
      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i]!;
        const baseRgb = n.role === 'sky'
          ? currentPrimary
          : n.role === 'lavender'
            ? currentSecondary
            : palette[n.role];

        let ptrGlow = 0;
        if (pointerPresence > 0.01) {
          const d = Math.hypot(n.x - cursorX, n.y - cursorY);
          if (d < 190) ptrGlow = (1 - d / 190) * 0.42 * pointerPresence;
        }

        const energy = clamp(n.charge + ptrGlow, 0, 1);
        const r = n.radius + energy * 1.9;
        const alpha = clamp((0.18 + n.depth * 0.18) * moodCfg.intensity + energy * 0.58, 0, 0.94);

        if (energy > 0.08) {
          context.fillStyle = rgba(baseRgb, 0.24 * energy);
          context.beginPath();
          context.arc(n.x, n.y, r * 3.1, 0, Math.PI * 2);
          context.fill();
        }

        context.fillStyle = rgba(baseRgb, alpha);
        context.beginPath();
        context.arc(n.x, n.y, r, 0, Math.PI * 2);
        context.fill();
      }

      rafId = window.requestAnimationFrame(draw);
    };

    const start = () => {
      if (document.hidden || rafId) return;
      prevTime = 0;
      rafId = window.requestAnimationFrame(draw);
    };

    const stop = () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    const handleVisibility = () => {
      if (document.hidden) {
        stop();
      } else {
        start();
      }
    };

    resize();
    start();

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver(resize);
      resizeObserver.observe(container);
    }
    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      stop();
      resizeObserver?.disconnect();
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [variant, useStaticFallback]);

  const auroraBackground = useMemo(
    () => buildAuroraBackground(mood, resolvedAnchor, variant),
    [mood, resolvedAnchor, variant],
  );

  // Layer 1 counter-parallax opposite to cursor (~25% counter-motion)
  const auroraTransform = !reducedMotion && pointer
    ? `translate3d(${(-clamp(pointer.x, -1, 1) * 26).toFixed(1)}px, ${(-clamp(pointer.y, -1, 1) * 22).toFixed(1)}px, 0)`
    : 'translate3d(0px, 0px, 0)';

  const basePositionClass = variant === 'auth'
    ? 'pointer-events-none fixed inset-0 z-0 overflow-hidden'
    : 'pointer-events-none absolute inset-0 overflow-hidden';

  return (
    <div
      ref={containerRef}
      aria-hidden="true"
      data-synaptic-field={variant}
      data-synaptic-mood={mood}
      className={`${basePositionClass} ${className ?? ''}`}
    >
      {/* Layer 1: Mood-reactive ambient aurora with opposite-cursor counter-parallax */}
      <div
        data-synaptic-aurora="true"
        className="pointer-events-none absolute -inset-12 transition-[transform,opacity] duration-500 ease-out"
        style={{
          backgroundImage: auroraBackground,
          transform: auroraTransform,
          willChange: !reducedMotion ? 'transform' : undefined,
        }}
      />

      {/* Layer 2: 60fps interactive synaptic Canvas, or static SVG fallback */}
      {useStaticFallback ? (
        <StaticSynapticSvg variant={variant} />
      ) : (
        <canvas
          ref={canvasRef}
          data-synaptic-canvas="true"
          className="pointer-events-none absolute inset-0 w-full h-full block"
        />
      )}
    </div>
  );
}

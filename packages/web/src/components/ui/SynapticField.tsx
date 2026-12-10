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

export interface SynapticFieldTargetPoint {
  /** Normalized horizontal coordinate (0..1) of the hovered/focused action button. */
  x: number;
  /** Normalized vertical coordinate (0..1) of the hovered/focused action button. */
  y: number;
}

export interface SynapticFieldPulse {
  /** Monotonically increasing trigger identifier; incrementing spawns dual waves + 14 radial sparks. */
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
  /** When true, activates a smooth gravitational vortex swirl around the cursor; releasing triggers a radial burst. */
  pointerDown?: boolean;
  pulse?: SynapticFieldPulse | null;
  /** Normalized (0..1) coordinates of an active/hovered action button to link with `anchor`. */
  targetPoint?: SynapticFieldTargetPoint | null;
  /** Monotonically increasing counter for high-energy surges triggered by the Axon brand mark. */
  brandSurgeId?: number;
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
  calm: { primary: 'lavender', secondary: 'sky', intensity: 0.8 },
  excited: { primary: 'mint', secondary: 'marquee', intensity: 1.28 },
};

const DEFAULT_ANCHOR: Record<SynapticFieldVariant, SynapticFieldAnchor> = {
  lounge: { x: 0.5, y: 0.34 },
  auth: { x: 0.5, y: 0.44 },
};

export const SYNAPTIC_STAR_DUST_COUNT = 70;
export const SYNAPTIC_MAGNETIC_TETHER_COUNT = 6;
export const SYNAPTIC_RADIAL_BURST_COUNT = 14;
export const SYNAPTIC_COMET_TRAIL_LENGTH = 14;

const SHOCKWAVE_DURATION_MS = 1450;
const BRAND_FLASH_DURATION_MS = 960;
const MAX_ACTIVE_SHOCKWAVES = 6;
const MAX_RADIAL_BURST_SPARKS = 56;

const FIREFLY_ORBITS = [
  { rx: 18, ry: 13, tilt: 0.32, speed: 0.0026, phase: 0.0, size: 2.3 },
  { rx: 27, ry: 20, tilt: -0.64, speed: -0.00205, phase: 1.57, size: 2.0 },
  { rx: 35, ry: 23, tilt: 0.96, speed: 0.00168, phase: 3.14, size: 1.8 },
  { rx: 43, ry: 28, tilt: -1.18, speed: -0.00138, phase: 4.71, size: 1.6 },
] as const;

const Z_PLANES = [
  { depth: 0.22, minR: 0.75, maxR: 1.15, parallax: 9, alphaMin: 0.2, alphaMax: 0.34, bokeh: false },
  { depth: 0.46, minR: 1.1, maxR: 1.65, parallax: 19, alphaMin: 0.26, alphaMax: 0.44, bokeh: false },
  { depth: 0.74, minR: 1.6, maxR: 2.45, parallax: 32, alphaMin: 0.3, alphaMax: 0.54, bokeh: false },
  { depth: 1.0, minR: 3.1, maxR: 5.2, parallax: 46, alphaMin: 0.13, alphaMax: 0.24, bokeh: true },
] as const;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function quadBezierPoint(
  x0: number,
  y0: number,
  cx: number,
  cy: number,
  x1: number,
  y1: number,
  t: number,
): [number, number] {
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;
  const twoMtT = 2 * mt * t;
  return [
    mt2 * x0 + twoMtT * cx + t2 * x1,
    mt2 * y0 + twoMtT * cy + t2 * y1,
  ];
}

function strokeTiltedEllipseArc(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  rotation: number,
  startAngle = 0,
  endAngle = Math.PI * 2,
  segments = 44,
): void {
  const cosR = Math.cos(rotation);
  const sinR = Math.sin(rotation);
  const span = endAngle - startAngle;
  ctx.beginPath();
  for (let i = 0; i <= segments; i++) {
    const a = startAngle + (span * i) / segments;
    const lx = Math.cos(a) * rx;
    const ly = Math.sin(a) * ry;
    const px = cx + lx * cosR - ly * sinR;
    const py = cy + lx * sinR + ly * cosR;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.stroke();
}

function strokeHexagon(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  rotation: number,
): void {
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = rotation + (i * Math.PI) / 3;
    const px = cx + Math.cos(a) * radius;
    const py = cy + Math.sin(a) * radius;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  const x0 = cx + Math.cos(rotation) * radius;
  const y0 = cy + Math.sin(rotation) * radius;
  ctx.lineTo(x0, y0);
  ctx.stroke();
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
  bx: number;
  by: number;
  depth: number;
  phaseX: number;
  phaseY: number;
  speedX: number;
  speedY: number;
  ampX: number;
  ampY: number;
  radius: number;
  role: SynapticAccentKey;
  x: number;
  y: number;
  charge: number;
}

interface SimEdge {
  a: number;
  b: number;
  baseDist: number;
}

interface SimSpark {
  edgeIndex: number;
  t: number;
  speed: number;
  forward: boolean;
  role: SynapticAccentKey;
}

interface StarDust {
  bx: number;
  by: number;
  planeIndex: number;
  depth: number;
  parallax: number;
  radius: number;
  baseAlpha: number;
  bokeh: boolean;
  driftPhase: number;
  driftSpeed: number;
  twinklePhase: number;
  twinkleSpeed: number;
  role: SynapticAccentKey;
}

interface Shockwave {
  startTime: number;
  ox: number;
  oy: number;
  colorKey: SynapticAccentKey;
  energy: number;
  tripleRing: boolean;
}

interface RadialBurstSpark {
  startTime: number;
  duration: number;
  ox: number;
  oy: number;
  baseAngle: number;
  curl: number;
  reachFactor: number;
  colorKey: SynapticAccentKey;
  energy: number;
}

interface BrandFlash {
  startTime: number;
  ox: number;
  oy: number;
  colorKey: SynapticAccentKey;
}

const ACCENT_ROLES: SynapticAccentKey[] = ['sky', 'sky', 'lavender', 'sky', 'mint', 'lavender', 'marquee'];

/** Deterministic edge-to-edge neural constellation (`48` lounge / `56` auth nodes). */
function buildGraph(count: number, anchor: SynapticFieldAnchor): { nodes: SimNode[]; edges: SimEdge[]; sparks: SimSpark[] } {
  const nodes: SimNode[] = [];
  const phi = 0.6180339887498949;
  const psi = 0.7548776662466927;

  for (let i = 0; i < count; i++) {
    const u = ((i + 0.5) * phi + 0.09) % 1;
    const v = ((i + 0.5) * psi + 0.17) % 1;
    // Edge-to-edge coverage so corners are vividly connected
    const bx = 0.015 + u * 0.97;
    const by = 0.02 + v * 0.96;
    const depth = 0.34 + (i % 3) * 0.32;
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
      radius: 1.65 + depth * 1.8,
      role: ACCENT_ROLES[i % ACCENT_ROLES.length]!,
      x: 0,
      y: 0,
      charge: 0,
    });
  }

  const edgeSet = new Set<string>();
  const edges: SimEdge[] = [];
  const maxNeighbors = 3;
  const maxDist = count > 50 ? 0.215 : 0.235;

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

  const sparkCount = count > 50 ? 12 : 9;
  const sparks: SimSpark[] = [];
  if (edges.length > 0) {
    for (let i = 0; i < sparkCount; i++) {
      const edgeIndex = (i * 7 + 1) % edges.length;
      const edge = edges[edgeIndex]!;
      const na = nodes[edge.a]!;
      const nb = nodes[edge.b]!;
      const distA = Math.hypot(na.bx - anchor.x, na.by - anchor.y);
      const distB = Math.hypot(nb.bx - anchor.x, nb.by - anchor.y);
      sparks.push({
        edgeIndex,
        t: (i / sparkCount) % 1,
        speed: 0.00026 + (i % 4) * 0.000055,
        forward: distB <= distA,
        role: i % 3 === 0 ? 'mint' : i % 2 === 0 ? 'lavender' : 'sky',
      });
    }
  }

  return { nodes, edges, sparks };
}

/** Deterministic `70` stellar dust / bokeh particles distributed across 4 Z-depth planes. */
function buildStarDust(count: number): StarDust[] {
  const stars: StarDust[] = [];
  const phi = 0.7548776662466927;
  const psi = 0.5698402909980532;

  for (let i = 0; i < count; i++) {
    // 4 Z planes: ~30% far, ~30% mid-far, ~24% mid-near, ~16% bokeh foreground
    const mod = i % 20;
    const planeIndex = mod < 6 ? 0 : mod < 12 ? 1 : mod < 17 ? 2 : 3;
    const plane = Z_PLANES[planeIndex]!;
    const frac = ((i * 0.38196601125) % 1);
    const u = ((i + 0.37) * phi + 0.19) % 1;
    const v = ((i + 0.61) * psi + 0.07) % 1;

    stars.push({
      bx: 0.01 + u * 0.98,
      by: 0.01 + v * 0.98,
      planeIndex,
      depth: plane.depth,
      parallax: plane.parallax,
      radius: plane.minR + frac * (plane.maxR - plane.minR),
      baseAlpha: plane.alphaMin + (1 - frac) * (plane.alphaMax - plane.alphaMin),
      bokeh: plane.bokeh,
      driftPhase: i * 1.37,
      driftSpeed: 0.00016 + planeIndex * 0.000055,
      twinklePhase: i * 2.13,
      twinkleSpeed: 0.0014 + (i % 5) * 0.00038,
      role: ACCENT_ROLES[(i + 2) % ACCENT_ROLES.length]!,
    });
  }

  return stars;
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

/**
 * Layer 1 — Multi-lobe cosmic volumetric nebula spanning top-left to bottom-right
 * (eliminating dark empty corners while keeping high text contrast across all themes).
 */
function buildNebulaBackground(mood: SynapticFieldMood, anchor: SynapticFieldAnchor, variant: SynapticFieldVariant): string {
  const ax = Math.round(clamp(anchor.x, 0.08, 0.92) * 100);
  const ay = Math.round(clamp(anchor.y, 0.08, 0.92) * 100);
  const cfg = MOOD_ACCENTS[mood];
  const primaryVar = cfg.primary === 'marquee' ? '--marquee' : `--accent-${cfg.primary}`;
  const secondaryVar = cfg.secondary === 'marquee' ? '--marquee' : `--accent-${cfg.secondary}`;
  const scale = variant === 'auth' ? 0.95 : 1.08;

  const topLeftA = (0.175 * cfg.intensity * scale).toFixed(3);
  const topLeftMid = (0.072 * cfg.intensity * scale).toFixed(3);
  const centerPrimary = (0.23 * cfg.intensity * scale).toFixed(3);
  const centerSecondary = (0.125 * cfg.intensity * scale).toFixed(3);
  const bottomRightA = (0.185 * cfg.intensity * scale).toFixed(3);
  const bottomRightMid = (0.078 * cfg.intensity * scale).toFixed(3);
  const cornerWhisperA = (0.095 * cfg.intensity * scale).toFixed(3);

  return [
    // Lobe 1: Top-left atmospheric cyan/sky nebula cloud
    `radial-gradient(ellipse 64% 56% at 13% 15%, rgb(var(--accent-sky) / ${topLeftA}) 0%, rgb(var(${primaryVar}) / ${topLeftMid}) 40%, transparent 74%)`,
    // Lobe 2: Center anchor mood-reactive core nebula
    `radial-gradient(ellipse 56% 48% at ${ax}% ${ay}%, rgb(var(${primaryVar}) / ${centerPrimary}) 0%, rgb(var(${secondaryVar}) / ${centerSecondary}) 44%, transparent 76%)`,
    // Lobe 3: Bottom-right violet/lavender deep nebula cloud
    `radial-gradient(ellipse 66% 58% at 87% 85%, rgb(var(--accent-lavender) / ${bottomRightA}) 0%, rgb(var(${secondaryVar}) / ${bottomRightMid}) 42%, transparent 76%)`,
    // Corner balance washes (top-right & bottom-left) so zero dark dead corners remain
    `radial-gradient(ellipse 46% 42% at 86% 18%, rgb(var(--accent-mint) / ${cornerWhisperA}) 0%, transparent 70%)`,
    `radial-gradient(ellipse 48% 42% at 15% 86%, rgb(var(--accent-lavender) / ${cornerWhisperA}) 0%, transparent 70%)`,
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
      className="pointer-events-none absolute inset-0 w-full h-full opacity-90"
    >
      {isAuth ? (
        <>
          <g stroke="rgb(var(--accent-sky) / 0.14)" strokeWidth="1">
            <ellipse cx="720" cy="400" rx="420" ry="155" strokeDasharray="6 10" opacity="0.65" />
            <ellipse cx="720" cy="400" rx="610" ry="230" opacity="0.45" />
            <path d="M55 110 L240 190 L420 110 L650 165 L860 95 L1120 175 L1380 95" />
            <path d="M240 190 L165 420 L335 555 L120 790" />
            <path d="M1120 175 L1255 395 L1090 575 L1340 810" />
            <path d="M335 555 L620 715 L895 675 L1090 575" />
          </g>
          <g fill="rgb(var(--accent-sky) / 0.34)">
            <circle cx="55" cy="110" r="2.8" />
            <circle cx="240" cy="190" r="3.2" />
            <circle cx="420" cy="110" r="2.6" />
            <circle cx="860" cy="95" r="2.8" />
            <circle cx="1120" cy="175" r="3.2" />
            <circle cx="1380" cy="95" r="2.8" />
            <circle cx="165" cy="420" r="2.8" />
            <circle cx="1255" cy="395" r="3" />
          </g>
          <g fill="rgb(var(--accent-lavender) / 0.36)">
            <circle cx="335" cy="555" r="3.2" />
            <circle cx="1090" cy="575" r="3.2" />
            <circle cx="620" cy="715" r="2.8" />
            <circle cx="895" cy="675" r="2.8" />
            <circle cx="120" cy="790" r="2.6" />
            <circle cx="1340" cy="810" r="2.6" />
          </g>
        </>
      ) : (
        <>
          <g stroke="rgb(var(--accent-sky) / 0.17)" strokeWidth="1">
            <ellipse cx="400" cy="190" rx="240" ry="88" strokeDasharray="5 9" opacity="0.65" />
            <ellipse cx="400" cy="190" rx="355" ry="138" opacity="0.45" />
            <path d="M40 95 L205 175 L315 90 L475 125 L605 68 L760 135" />
            <path d="M205 175 L145 315 L280 380 L95 490" />
            <path d="M605 68 L675 235 L540 335 L725 485" />
            <path d="M280 380 L410 445 L540 335" />
            <path d="M315 90 L405 220 L540 335" />
          </g>
          <g fill="rgb(var(--accent-sky) / 0.36)">
            <circle cx="40" cy="95" r="2.8" />
            <circle cx="205" cy="175" r="3.2" />
            <circle cx="315" cy="90" r="2.6" />
            <circle cx="475" cy="125" r="2.4" />
            <circle cx="605" cy="68" r="3.2" />
            <circle cx="760" cy="135" r="2.8" />
            <circle cx="145" cy="315" r="2.6" />
            <circle cx="675" cy="235" r="3" />
          </g>
          <g fill="rgb(var(--accent-lavender) / 0.36)">
            <circle cx="280" cy="380" r="3.2" />
            <circle cx="540" cy="335" r="3.2" />
            <circle cx="410" cy="445" r="2.8" />
            <circle cx="95" cy="490" r="2.6" />
            <circle cx="725" cy="485" r="2.6" />
          </g>
        </>
      )}
    </svg>
  );
}

/**
 * Five-layer interactive 3D-perspective neural universe (60fps pure Canvas 2D + CSS nebula):
 *  - Layer 1: Multi-lobe cosmic volumetric nebula (top-left → center → bottom-right) with counter-parallax.
 *  - Layer 2: 3D tilted orbital depth rings & curved neural horizon grid pivoting smoothly with cursor.
 *  - Layer 3: `70` stellar dust & bokeh orbs across 4 Z-depth planes with wake deflection & vortex swirl.
 *  - Layer 4: Edge-to-edge dense neural constellation (`48` lounge / `56` auth nodes), 6 magnetic Bezier
 *    cursor tethers, continuous cursor→anchor filament with packets, 14-point comet trail, 4 orbiting
 *    fireflies, expanded spotlight (`0.22`/`0.09`), and hold-click gravitational vortex (`pointerDown`).
 *  - Layer 5: `anchor ↔ targetPoint` energy conduit for hovered buttons + triple-ring geometric brand
 *    surge flash (`brandSurgeId`) + dual concentric waves & `14` curved radial sparks on burst.
 *
 * Gracefully degrades to a static SVG fallback under `reducedMotion` or jsdom,
 * pauses when `document.hidden`, and cleans up all rAF & ResizeObserver handles on unmount.
 */
export function SynapticField({
  variant = 'lounge',
  mood = 'default',
  anchor,
  pointer = null,
  pointerDown = false,
  pulse = null,
  targetPoint = null,
  brandSurgeId = 0,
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

  // Reactive refs keep the 60fps Canvas loop synchronized without teardown/re-init.
  const moodRef = useRef<SynapticFieldMood>(mood);
  const anchorRef = useRef<SynapticFieldAnchor>(resolvedAnchor);
  const pointerRef = useRef<SynapticFieldPointer | null>(pointer);
  const pointerDownRef = useRef<boolean>(pointerDown);
  const targetPointRef = useRef<SynapticFieldTargetPoint | null>(targetPoint);
  const themePaletteRef = useRef<TokenPalette>(DEFAULT_PALETTE);
  const shockwavesRef = useRef<Shockwave[]>([]);
  const radialSparksRef = useRef<RadialBurstSpark[]>([]);
  const brandFlashesRef = useRef<BrandFlash[]>([]);
  const lastPulseIdRef = useRef<number>(pulse?.id ?? 0);
  const lastBrandSurgeIdRef = useRef<number>(brandSurgeId);
  const prevPointerDownRef = useRef<boolean>(pointerDown);
  const burstPhaseCounterRef = useRef<number>(0);

  moodRef.current = mood;
  anchorRef.current = resolvedAnchor;
  pointerRef.current = pointer;
  pointerDownRef.current = pointerDown;
  targetPointRef.current = targetPoint;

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

  const enqueueBurst = (
    ox: number,
    oy: number,
    colorKey: SynapticAccentKey,
    energy: number,
    tripleRing = false,
  ) => {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const clampedOx = clamp(ox, 0, 1);
    const clampedOy = clamp(oy, 0, 1);

    const waves = shockwavesRef.current;
    waves.push({
      startTime: now,
      ox: clampedOx,
      oy: clampedOy,
      colorKey,
      energy,
      tripleRing,
    });
    if (waves.length > MAX_ACTIVE_SHOCKWAVES) {
      waves.splice(0, waves.length - MAX_ACTIVE_SHOCKWAVES);
    }

    const burstSparks = radialSparksRef.current;
    const phaseOffset = (burstPhaseCounterRef.current++ * 0.41) % (Math.PI * 2);
    const secondaryKey = MOOD_ACCENTS[moodRef.current].secondary;
    for (let k = 0; k < SYNAPTIC_RADIAL_BURST_COUNT; k++) {
      const frac = k / SYNAPTIC_RADIAL_BURST_COUNT;
      const baseAngle = phaseOffset + frac * Math.PI * 2 + ((k % 3) - 1) * 0.065;
      const curveSign = k % 2 === 0 ? 1 : -1;
      burstSparks.push({
        startTime: now + (k % 3) * 24,
        duration: 980 + (k % 4) * 95,
        ox: clampedOx,
        oy: clampedOy,
        baseAngle,
        curl: curveSign * (0.36 + (k % 3) * 0.14),
        // Screen-crossing reach across the full diagonal
        reachFactor: (0.46 + (k % 4) * 0.075) * (energy > 1.1 ? 1.15 : 1.0),
        colorKey: k % 3 === 0 ? secondaryKey : k % 5 === 0 ? 'mint' : colorKey,
        energy,
      });
    }
    if (burstSparks.length > MAX_RADIAL_BURST_SPARKS) {
      burstSparks.splice(0, burstSparks.length - MAX_RADIAL_BURST_SPARKS);
    }
  };

  // Trigger dual shockwaves + 14 radial sparks whenever `pulse.id` increments.
  useEffect(() => {
    if (!pulse || pulse.id <= 0 || pulse.id === lastPulseIdRef.current) return;
    lastPulseIdRef.current = pulse.id;
    if (useStaticFallback) return;

    enqueueBurst(
      pulse.x ?? anchorRef.current.x,
      pulse.y ?? anchorRef.current.y,
      pulse.color ?? MOOD_ACCENTS[moodRef.current].primary,
      1.05,
      false,
    );
  }, [pulse, useStaticFallback]);

  // Trigger 3 harmonic rings + 14 radial sparks + geometric hexagonal brand flash on `brandSurgeId`.
  useEffect(() => {
    if (!brandSurgeId || brandSurgeId <= 0 || brandSurgeId === lastBrandSurgeIdRef.current) return;
    lastBrandSurgeIdRef.current = brandSurgeId;
    if (useStaticFallback) return;

    const brandOriginX = variant === 'auth' ? 0.5 : anchorRef.current.x;
    const brandOriginY = variant === 'auth' ? 0.18 : clamp(anchorRef.current.y + 0.13, 0.2, 0.8);
    const primaryKey = MOOD_ACCENTS[moodRef.current].primary;
    enqueueBurst(brandOriginX, brandOriginY, primaryKey, 1.32, true);

    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const flashes = brandFlashesRef.current;
    flashes.push({
      startTime: now,
      ox: brandOriginX,
      oy: brandOriginY,
      colorKey: primaryKey,
    });
    if (flashes.length > 3) flashes.splice(0, flashes.length - 3);
  }, [brandSurgeId, variant, useStaticFallback]);

  // Release vortex hold (`pointerDown`: true -> false) triggers a radial burst from pointer!
  useEffect(() => {
    const wasDown = prevPointerDownRef.current;
    prevPointerDownRef.current = pointerDown;
    if (!wasDown || pointerDown || useStaticFallback) return;

    const ptr = pointerRef.current;
    const ox = ptr ? clamp(0.5 + ptr.x * 0.5, 0.05, 0.95) : anchorRef.current.x;
    const oy = ptr ? clamp(0.5 + ptr.y * 0.5, 0.05, 0.95) : anchorRef.current.y;
    enqueueBurst(ox, oy, MOOD_ACCENTS[moodRef.current].primary, 1.18, false);
  }, [pointerDown, useStaticFallback]);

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

    const nodeCount = variant === 'auth' ? 56 : 48;
    const { nodes, edges, sparks } = buildGraph(nodeCount, anchorRef.current);
    const starDust = buildStarDust(SYNAPTIC_STAR_DUST_COUNT);
    themePaletteRef.current = readThemePalette();

    let width = 1;
    let height = 1;
    let rafId = 0;
    let prevTime = 0;
    let sparkSeed = 17;

    // Smoothed pointer state in [-1, 1], presence (0..1), and vortex intensity (0..1)
    let smoothPx = 0;
    let smoothPy = 0;
    let pointerPresence = 0;
    let vortexStrength = 0;

    // Fixed ring buffer for the 14-point cursor comet trail (zero heap churn per frame)
    const cometX = new Float32Array(SYNAPTIC_COMET_TRAIL_LENGTH);
    const cometY = new Float32Array(SYNAPTIC_COMET_TRAIL_LENGTH);
    let cometHead = 0;
    let cometCount = 0;
    let lastTrailSampleTime = -Infinity;

    // Smoothed button targetPoint in [0, 1] and conduit visibility blend (0..1)
    let smoothTx = anchorRef.current.x;
    let smoothTy = clamp(anchorRef.current.y + 0.32, 0.1, 0.92);
    let targetPresence = 0;

    // Reusable 6-slot magnetic tether buffers (zero per-frame heap allocation)
    const nearestIndices = new Int16Array(SYNAPTIC_MAGNETIC_TETHER_COUNT);
    const nearestDists = new Float32Array(SYNAPTIC_MAGNETIC_TETHER_COUNT);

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
      const colorStep = 1 - Math.exp(-dt / 230);
      currentPrimary = lerpRgb(currentPrimary, palette[moodCfg.primary], colorStep);
      currentSecondary = lerpRgb(currentSecondary, palette[moodCfg.secondary], colorStep);

      const rawPtr = pointerRef.current;
      const follow = 1 - Math.exp(-dt / 78);
      const targetPtrPresence = rawPtr ? 1 : 0;
      pointerPresence += (targetPtrPresence - pointerPresence) * (1 - Math.exp(-dt / 130));
      if (rawPtr) {
        smoothPx += (clamp(rawPtr.x, -1, 1) - smoothPx) * follow;
        smoothPy += (clamp(rawPtr.y, -1, 1) - smoothPy) * follow;
      } else {
        smoothPx += (0 - smoothPx) * follow;
        smoothPy += (0 - smoothPy) * follow;
      }

      const desiredVortex = pointerDownRef.current && rawPtr ? 1 : 0;
      vortexStrength += (desiredVortex - vortexStrength) * (1 - Math.exp(-dt / (desiredVortex ? 115 : 190)));
      const speedMultiplier = 1 + vortexStrength * 1.35;

      const rawTarget = targetPointRef.current;
      const conduitFollow = 1 - Math.exp(-dt / 100);
      const desiredTargetPresence = rawTarget ? 1 : 0;
      targetPresence += (desiredTargetPresence - targetPresence) * (1 - Math.exp(-dt / (rawTarget ? 125 : 210)));
      if (rawTarget) {
        if (targetPresence < 0.05) {
          smoothTx = clamp(rawTarget.x, 0, 1);
          smoothTy = clamp(rawTarget.y, 0, 1);
        } else {
          smoothTx += (clamp(rawTarget.x, 0, 1) - smoothTx) * conduitFollow;
          smoothTy += (clamp(rawTarget.y, 0, 1) - smoothTy) * conduitFollow;
        }
      }

      const curAnchor = anchorRef.current;
      const anchorX = curAnchor.x * width;
      const anchorY = curAnchor.y * height;
      const cursorX = (0.5 + smoothPx * 0.5) * width;
      const cursorY = (0.5 + smoothPy * 0.5) * height;
      const minDim = Math.min(width, height);
      const diag = Math.hypot(width, height);
      const maxWaveR = diag * 0.72;

      // Update fixed 14-point comet cursor trail buffer
      if (pointerPresence > 0.04) {
        if (cometCount === 0 || now - lastTrailSampleTime >= 14) {
          cometX[cometHead] = cursorX;
          cometY[cometHead] = cursorY;
          cometHead = (cometHead + 1) % SYNAPTIC_COMET_TRAIL_LENGTH;
          if (cometCount < SYNAPTIC_COMET_TRAIL_LENGTH) cometCount++;
          lastTrailSampleTime = now;
        }
      } else {
        cometCount = 0;
      }

      // Prune completed shockwaves and compute active wave fronts
      const waves = shockwavesRef.current;
      const activeWaves: {
        cx: number;
        cy: number;
        radius: number;
        alpha: number;
        rgb: RgbTuple;
        energy: number;
        tripleRing: boolean;
      }[] = [];
      for (let i = waves.length - 1; i >= 0; i--) {
        const w = waves[i]!;
        const progress = (now - w.startTime) / SHOCKWAVE_DURATION_MS;
        if (progress >= 1) {
          waves.splice(i, 1);
          continue;
        }
        const t = clamp(progress, 0, 1);
        const eased = 1 - (1 - t) ** 3;
        activeWaves.push({
          cx: w.ox * width,
          cy: w.oy * height,
          radius: 16 + eased * maxWaveR * (w.energy > 1.1 ? 1.08 : 1.0),
          alpha: (1 - t) ** 1.28,
          rgb: palette[w.colorKey],
          energy: w.energy,
          tripleRing: w.tripleRing,
        });
      }

      // Compute active curved radial burst sparks (14 per burst, screen-crossing reach)
      const burstSparks = radialSparksRef.current;
      const activeBurstSparks: {
        hx: number;
        hy: number;
        mx: number;
        my: number;
        tx: number;
        ty: number;
        alpha: number;
        rgb: RgbTuple;
        energy: number;
      }[] = [];
      for (let i = burstSparks.length - 1; i >= 0; i--) {
        const sp = burstSparks[i]!;
        const elapsed = now - sp.startTime;
        if (elapsed < 0) continue;
        const progress = elapsed / sp.duration;
        if (progress >= 1) {
          burstSparks.splice(i, 1);
          continue;
        }
        const t = clamp(progress, 0, 1);
        const tMid = Math.max(0, t - 0.085);
        const tTail = Math.max(0, t - 0.19);
        const oxPx = sp.ox * width;
        const oyPx = sp.oy * height;
        const maxReach = Math.max(190, diag * sp.reachFactor);

        const rHead = 14 + (1 - (1 - t) ** 3) * maxReach;
        const aHead = sp.baseAngle + sp.curl * t;
        const rMid = 14 + (1 - (1 - tMid) ** 3) * maxReach;
        const aMid = sp.baseAngle + sp.curl * tMid;
        const rTail = 14 + (1 - (1 - tTail) ** 3) * maxReach;
        const aTail = sp.baseAngle + sp.curl * tTail;

        const fade = Math.sin(Math.min(1, t * 1.1) * Math.PI) * (1 - t * 0.42);
        activeBurstSparks.push({
          hx: oxPx + Math.cos(aHead) * rHead,
          hy: oyPx + Math.sin(aHead) * rHead,
          mx: oxPx + Math.cos(aMid) * rMid,
          my: oyPx + Math.sin(aMid) * rMid,
          tx: oxPx + Math.cos(aTail) * rTail,
          ty: oyPx + Math.sin(aTail) * rTail,
          alpha: clamp(fade * sp.energy, 0, 1),
          rgb: palette[sp.colorKey],
          energy: sp.energy,
        });
      }

      context.clearRect(0, 0, width, height);

      // ─── LAYER 1B: Breathing Cosmic Nebula Canvas Clouds (multi-lobe depth parallax) ───
      const breatheA = 0.88 + 0.12 * Math.sin(now * 0.00055);
      const breatheB = 0.88 + 0.12 * Math.cos(now * 0.00047 + 1.4);
      const nebLobes: Array<{ x: number; y: number; r: number; rgb: RgbTuple; a: number }> = [
        {
          x: width * 0.14 - smoothPx * 22,
          y: height * 0.18 - smoothPy * 16,
          r: Math.max(220, diag * 0.34),
          rgb: palette.sky,
          a: 0.095 * breatheA * moodCfg.intensity,
        },
        {
          x: anchorX - smoothPx * 14,
          y: anchorY - smoothPy * 12,
          r: Math.max(200, diag * 0.3),
          rgb: currentPrimary,
          a: 0.09 * breatheB * moodCfg.intensity,
        },
        {
          x: width * 0.86 - smoothPx * 28,
          y: height * 0.84 - smoothPy * 22,
          r: Math.max(230, diag * 0.36),
          rgb: palette.lavender,
          a: 0.10 * breatheA * moodCfg.intensity,
        },
      ];
      for (let l = 0; l < nebLobes.length; l++) {
        const lobe = nebLobes[l]!;
        const g = context.createRadialGradient(lobe.x, lobe.y, 0, lobe.x, lobe.y, lobe.r);
        g.addColorStop(0, rgba(lobe.rgb, lobe.a));
        g.addColorStop(0.55, rgba(lobe.rgb, lobe.a * 0.35));
        g.addColorStop(1, rgba(lobe.rgb, 0));
        context.fillStyle = g;
        context.beginPath();
        context.arc(lobe.x, lobe.y, lobe.r, 0, Math.PI * 2);
        context.fill();
      }

      // ─── LAYER 2: 3D Perspective Orbital Rings & Curved Neural Horizon Grid ───
      const ringCenterX = anchorX - smoothPx * 18;
      const ringCenterY = anchorY - smoothPy * 14;
      const pitchSquash = clamp(0.35 + smoothPy * 0.09, 0.22, 0.52);

      // Soft curved neural perspective horizon grid (4 depth arcs + 5 converging meridians)
      const horizonY = height * 0.62 - smoothPy * 16;
      const vanishX = anchorX + smoothPx * 46;
      const vanishY = anchorY - 26 + smoothPy * 20;
      context.lineWidth = 1;
      for (let row = 0; row < 4; row++) {
        const frac = (row + 1) / 4;
        const yEdge = horizonY + (height - horizonY) * (frac ** 1.45);
        const bowY = yEdge - (1 - frac) * 34 + smoothPy * 14 * frac;
        const alpha = (0.042 + frac * 0.032) * moodCfg.intensity;
        context.strokeStyle = rgba(row % 2 === 0 ? currentPrimary : currentSecondary, alpha);
        context.beginPath();
        context.moveTo(-width * 0.04, yEdge);
        context.quadraticCurveTo(vanishX, bowY, width * 1.04, yEdge);
        context.stroke();
      }
      for (let m = -2; m <= 2; m++) {
        const endX = width * (0.5 + m * 0.32) - smoothPx * 24;
        const cpX = (vanishX + endX) * 0.5 + m * 22;
        const cpY = (vanishY + height) * 0.5 + 14;
        context.strokeStyle = rgba(currentPrimary, (0.05 - Math.abs(m) * 0.008) * moodCfg.intensity);
        context.beginPath();
        context.moveTo(vanishX + m * 26, Math.max(0, horizonY - 22));
        context.quadraticCurveTo(cpX, cpY, endX, height * 1.04);
        context.stroke();
      }

      // 3 translucent 3D orbital depth rings around anchor
      const orbitalRings = [
        { rx: Math.max(120, minDim * 0.27), rot: -0.22 + smoothPx * 0.14, squash: pitchSquash * 1.08, alpha: 0.115, rgb: currentPrimary, speed: 0.00048 },
        { rx: Math.max(185, minDim * 0.43), rot: 0.31 - smoothPx * 0.11, squash: pitchSquash * 0.94, alpha: 0.09, rgb: currentSecondary, speed: -0.00036 },
        { rx: Math.max(255, minDim * 0.60), rot: -0.08 + smoothPy * 0.12, squash: pitchSquash * 0.84, alpha: 0.068, rgb: palette.sky, speed: 0.00026 },
      ];
      for (let r = 0; r < orbitalRings.length; r++) {
        const ring = orbitalRings[r]!;
        const ry = ring.rx * ring.squash;
        context.lineWidth = r === 0 ? 1.15 : 0.95;
        context.strokeStyle = rgba(ring.rgb, ring.alpha * moodCfg.intensity);
        strokeTiltedEllipseArc(context, ringCenterX, ringCenterY, ring.rx, ry, ring.rot);

        // Luminous gliding orbital highlight segment
        const arcStart = (now * ring.speed * speedMultiplier + r * 2.1) % (Math.PI * 2);
        context.lineWidth = 1.65;
        context.strokeStyle = rgba(ring.rgb, (0.24 + vortexStrength * 0.18) * moodCfg.intensity);
        strokeTiltedEllipseArc(context, ringCenterX, ringCenterY, ring.rx, ry, ring.rot, arcStart, arcStart + 0.72, 14);
      }

      // ─── LAYER 3: 70 Stellar Dust / Bokeh Particles across 4 Z-Depth Planes ───
      for (let i = 0; i < starDust.length; i++) {
        const st = starDust[i]!;
        let sx = st.bx * width + Math.sin(now * st.driftSpeed + st.driftPhase) * (4 + st.depth * 7) - smoothPx * st.parallax;
        let sy = st.by * height + Math.cos(now * st.driftSpeed * 0.86 + st.driftPhase) * (3 + st.depth * 6) - smoothPy * st.parallax * 0.82;

        // Fluid wake deflection around cursor + gravitational swirl during vortex hold
        if (pointerPresence > 0.015) {
          const dx = sx - cursorX;
          const dy = sy - cursorY;
          const d = Math.hypot(dx, dy);
          if (vortexStrength > 0.02 && d > 4 && d < 285) {
            const pull = (1 - d / 285) * vortexStrength * (0.42 + st.depth * 0.55);
            const swirlAngle = pull * 1.15;
            const cosA = Math.cos(swirlAngle);
            const sinA = Math.sin(swirlAngle);
            const rx = dx * (1 - pull * 0.34);
            const ry = dy * (1 - pull * 0.34);
            sx = cursorX + rx * cosA - ry * sinA;
            sy = cursorY + rx * sinA + ry * cosA;
          } else if (d > 0.5 && d < 135) {
            const deflect = ((135 - d) / 135) * (10 + st.depth * 14) * pointerPresence;
            sx += (dx / d) * deflect;
            sy += (dy / d) * deflect;
          }
        }

        const twinkle = 0.72 + 0.28 * Math.sin(now * st.twinkleSpeed + st.twinklePhase);
        const starRgb = st.role === 'sky' ? currentPrimary : st.role === 'lavender' ? currentSecondary : palette[st.role];
        const alpha = clamp(st.baseAlpha * twinkle * moodCfg.intensity, 0, 0.85);

        if (st.bokeh) {
          // Soft foreground bokeh orb
          context.fillStyle = rgba(starRgb, alpha * 0.42);
          context.beginPath();
          context.arc(sx, sy, st.radius * 2.1, 0, Math.PI * 2);
          context.fill();

          context.fillStyle = rgba(starRgb, alpha * 0.82);
          context.beginPath();
          context.arc(sx, sy, st.radius * 0.75, 0, Math.PI * 2);
          context.fill();
        } else {
          context.fillStyle = rgba(starRgb, alpha);
          context.beginPath();
          context.arc(sx, sy, st.radius, 0, Math.PI * 2);
          context.fill();
        }
      }

      // ─── Expanded Volumetric Interactive Cursor Spotlight (0.22 primary / 0.09 secondary) ───
      if (pointerPresence > 0.015) {
        const spotRadius = Math.min(340, Math.max(205, minDim * 0.44)) * (1 + vortexStrength * 0.16);
        const spot = context.createRadialGradient(cursorX, cursorY, 0, cursorX, cursorY, spotRadius);
        const primaryAlpha = (0.22 + vortexStrength * 0.08) * pointerPresence * moodCfg.intensity;
        const secondaryAlpha = (0.09 + vortexStrength * 0.05) * pointerPresence * moodCfg.intensity;
        spot.addColorStop(0, rgba(currentPrimary, primaryAlpha));
        spot.addColorStop(0.42, rgba(currentSecondary, secondaryAlpha));
        spot.addColorStop(0.76, rgba(currentPrimary, 0.028 * pointerPresence * moodCfg.intensity));
        spot.addColorStop(1, rgba(currentPrimary, 0));
        context.fillStyle = spot;
        context.beginPath();
        context.arc(cursorX, cursorY, spotRadius, 0, Math.PI * 2);
        context.fill();
      }

      // ─── LAYER 4: Dense Edge-to-Edge Constellation + Physics + 6 Tethers + Comet + Vortex ───
      const chargeDecay = Math.exp(-dt / 250);
      for (let slot = 0; slot < SYNAPTIC_MAGNETIC_TETHER_COUNT; slot++) {
        nearestIndices[slot] = -1;
        nearestDists[slot] = Infinity;
      }

      const maxTetherDist = Math.max(275, minDim * 0.52);
      const targetScreenX = smoothTx * width;
      const targetScreenY = smoothTy * height;

      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i]!;
        let nx = n.bx * width + Math.sin(now * n.speedX + n.phaseX) * n.ampX - smoothPx * 26 * n.depth;
        let ny = n.by * height + Math.cos(now * n.speedY + n.phaseY) * n.ampY - smoothPy * 20 * n.depth;

        if (pointerPresence > 0.01) {
          const dx = cursorX - nx;
          const dy = cursorY - ny;
          const dist = Math.hypot(dx, dy);

          if (vortexStrength > 0.02 && dist > 6 && dist < 310) {
            // Gravitational swirl around the held cursor
            const factor = (1 - dist / 310) * vortexStrength * (0.55 + n.depth * 0.45);
            const rx = -dx * (1 - factor * 0.38);
            const ry = -dy * (1 - factor * 0.38);
            const swirl = factor * 1.1;
            const c = Math.cos(swirl);
            const s = Math.sin(swirl);
            nx = cursorX + rx * c - ry * s;
            ny = cursorY + rx * s + ry * c;
            if (factor * 0.9 > n.charge) n.charge = Math.min(1, factor * 0.9);
          } else if (dist > 0.001 && dist < 220) {
            const ux = dx / dist;
            const uy = dy / dist;
            if (dist < 58) {
              const push = ((58 - dist) / 58) * 12 * n.depth * pointerPresence;
              nx -= ux * push;
              ny -= uy * push;
            } else {
              const pull = Math.sin(((dist - 58) / 162) * Math.PI) * 12 * n.depth * pointerPresence;
              nx += ux * pull;
              ny += uy * pull;
            }
          }
        }

        n.x = nx;
        n.y = ny;
        n.charge *= chargeDecay;

        // Track 6 nearest constellation nodes to cursor for magnetic Bezier tethers
        if (pointerPresence > 0.02) {
          const dCursor = Math.hypot(nx - cursorX, ny - cursorY);
          if (dCursor < maxTetherDist && dCursor < nearestDists[SYNAPTIC_MAGNETIC_TETHER_COUNT - 1]!) {
            let insertAt = SYNAPTIC_MAGNETIC_TETHER_COUNT - 1;
            while (insertAt > 0 && dCursor < nearestDists[insertAt - 1]!) {
              nearestDists[insertAt] = nearestDists[insertAt - 1]!;
              nearestIndices[insertAt] = nearestIndices[insertAt - 1]!;
              insertAt--;
            }
            nearestDists[insertAt] = dCursor;
            nearestIndices[insertAt] = i;
          }
        }

        // Shockwave illumination
        for (let w = 0; w < activeWaves.length; w++) {
          const wave = activeWaves[w]!;
          const d = Math.abs(Math.hypot(nx - wave.cx, ny - wave.cy) - wave.radius);
          if (d < 54) {
            const boost = (1 - d / 54) * wave.alpha * wave.energy;
            if (boost > n.charge) n.charge = Math.min(1, boost);
          }
        }

        // Radial burst spark passage illumination
        for (let s = 0; s < activeBurstSparks.length; s++) {
          const bsp = activeBurstSparks[s]!;
          const dSpark = Math.hypot(nx - bsp.hx, ny - bsp.hy);
          if (dSpark < 68) {
            const boost = (1 - dSpark / 68) * 0.92 * bsp.alpha;
            if (boost > n.charge) n.charge = Math.min(1, boost);
          }
        }

        // Subtle illumination near active anchor <-> targetPoint conduit
        if (targetPresence > 0.02) {
          const dTarget = Math.hypot(nx - targetScreenX, ny - targetScreenY);
          if (dTarget < 135) {
            const boost = (1 - dTarget / 135) * 0.38 * targetPresence;
            if (boost > n.charge) n.charge = Math.min(1, boost);
          }
        }
      }

      // Charge the 6 magnetically tethered nodes
      if (pointerPresence > 0.02) {
        for (let slot = 0; slot < SYNAPTIC_MAGNETIC_TETHER_COUNT; slot++) {
          const idx = nearestIndices[slot]!;
          if (idx < 0) continue;
          const prox = clamp(1 - nearestDists[slot]! / maxTetherDist, 0, 1);
          const n = nodes[idx]!;
          const tetherBoost = (0.24 + 0.42 * prox + vortexStrength * 0.25) * pointerPresence;
          if (tetherBoost > n.charge) n.charge = Math.min(1, tetherBoost);
        }
      }

      // Draw constellation filaments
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
          if (dPtr < 240) {
            pointerBoost = (1 - dPtr / 240) * (0.24 + vortexStrength * 0.14) * pointerPresence;
          }
        }

        const waveBoost = Math.max(a.charge, b.charge) * 0.40;
        const avgDepth = (a.depth + b.depth) * 0.5;
        const baseAlpha = (variant === 'auth' ? 0.105 : 0.142) * avgDepth * moodCfg.intensity;
        const alpha = clamp(baseAlpha + pointerBoost + waveBoost, 0, 0.62);

        const edgeRgb = waveBoost > 0.06
          ? lerpRgb(currentPrimary, currentSecondary, 0.35)
          : lerpRgb(currentPrimary, currentSecondary, (i % 5) * 0.2);

        context.strokeStyle = rgba(edgeRgb, alpha);
        context.beginPath();
        context.moveTo(a.x, a.y);
        context.lineTo(b.x, b.y);
        context.stroke();
      }

      // ─── LAYER 5A: Energy Conduit `anchor <-> targetPoint` for hovered/focused buttons ───
      if (targetPresence > 0.015) {
        const dx = targetScreenX - anchorX;
        const dy = targetScreenY - anchorY;
        const dist = Math.hypot(dx, dy);
        if (dist > 12) {
          const nxPerp = -dy / dist;
          const nyPerp = dx / dist;
          const sway = Math.sin(now * 0.0018) * 16 + (dx >= 0 ? 1 : -1) * Math.min(34, dist * 0.16);
          const cpX = (anchorX + targetScreenX) * 0.5 + nxPerp * sway;
          const cpY = (anchorY + targetScreenY) * 0.5 + nyPerp * sway;

          const targetGlow = context.createRadialGradient(
            targetScreenX,
            targetScreenY,
            0,
            targetScreenX,
            targetScreenY,
            84,
          );
          targetGlow.addColorStop(0, rgba(currentPrimary, 0.18 * targetPresence));
          targetGlow.addColorStop(0.55, rgba(currentSecondary, 0.07 * targetPresence));
          targetGlow.addColorStop(1, rgba(currentPrimary, 0));
          context.fillStyle = targetGlow;
          context.beginPath();
          context.arc(targetScreenX, targetScreenY, 84, 0, Math.PI * 2);
          context.fill();

          context.lineWidth = 4.4;
          context.strokeStyle = rgba(currentPrimary, 0.14 * targetPresence);
          context.beginPath();
          context.moveTo(anchorX, anchorY);
          context.quadraticCurveTo(cpX, cpY, targetScreenX, targetScreenY);
          context.stroke();

          context.lineWidth = 1.5;
          context.strokeStyle = rgba(lerpRgb(currentPrimary, currentSecondary, 0.25), 0.44 * targetPresence);
          context.beginPath();
          context.moveTo(anchorX, anchorY);
          context.quadraticCurveTo(cpX, cpY, targetScreenX, targetScreenY);
          context.stroke();

          for (let m = 0; m < 4; m++) {
            const rawPhase = ((now * 0.0006 * speedMultiplier + m * 0.25) % 1);
            const reverse = m === 3;
            const u = reverse ? 1 - rawPhase : rawPhase;
            const uTail = reverse ? Math.min(1, u + 0.14) : Math.max(0, u - 0.14);
            const [mx, my] = quadBezierPoint(anchorX, anchorY, cpX, cpY, targetScreenX, targetScreenY, u);
            const [tx, ty] = quadBezierPoint(anchorX, anchorY, cpX, cpY, targetScreenX, targetScreenY, uTail);
            const fade = Math.sin(rawPhase * Math.PI) * targetPresence;
            const moteRgb = reverse ? currentSecondary : currentPrimary;

            context.lineWidth = 2.0;
            context.strokeStyle = rgba(moteRgb, 0.58 * fade);
            context.beginPath();
            context.moveTo(tx, ty);
            context.lineTo(mx, my);
            context.stroke();

            context.fillStyle = rgba(moteRgb, 0.94 * fade);
            context.beginPath();
            context.arc(mx, my, 2.35, 0, Math.PI * 2);
            context.fill();
          }
        }
      }

      // ─── 6 Magnetic Cursor Bezier Tethers + Curved Filament `cursor -> anchor` + Comet Trail + Vortex Halo ───
      if (pointerPresence > 0.02) {
        // 14-point smooth cyan→violet comet trail behind the mouse
        if (cometCount >= 2) {
          for (let k = 1; k < cometCount; k++) {
            const i0 = (cometHead - cometCount + k - 1 + SYNAPTIC_COMET_TRAIL_LENGTH) % SYNAPTIC_COMET_TRAIL_LENGTH;
            const i1 = (cometHead - cometCount + k + SYNAPTIC_COMET_TRAIL_LENGTH) % SYNAPTIC_COMET_TRAIL_LENGTH;
            const frac = k / (cometCount - 1);
            const trailRgb = lerpRgb(currentSecondary, currentPrimary, frac);
            context.lineWidth = 0.8 + frac * (3.2 + vortexStrength * 1.4);
            context.strokeStyle = rgba(trailRgb, frac * frac * (0.34 + vortexStrength * 0.16) * pointerPresence);
            context.beginPath();
            context.moveTo(cometX[i0]!, cometY[i0]!);
            context.lineTo(cometX[i1]!, cometY[i1]!);
            context.stroke();
          }
        }

        // 6 Magnetic Bezier Tethers to the 6 closest constellation nodes
        for (let slot = 0; slot < SYNAPTIC_MAGNETIC_TETHER_COUNT; slot++) {
          const idx = nearestIndices[slot]!;
          if (idx < 0) continue;
          const n = nodes[idx]!;
          const dist = nearestDists[slot]!;
          const prox = clamp(1 - dist / maxTetherDist, 0, 1);
          const dx = n.x - cursorX;
          const dy = n.y - cursorY;
          const safeDist = Math.max(1, dist);
          const perpX = -dy / safeDist;
          const perpY = dx / safeDist;
          const bow = Math.sin(now * 0.0023 + slot * 1.65) * Math.min(32, safeDist * (0.16 + vortexStrength * 0.1));
          const cpX = (cursorX + n.x) * 0.5 + perpX * bow;
          const cpY = (cursorY + n.y) * 0.5 + perpY * bow;
          const tetherAlpha = clamp((0.14 + 0.34 * prox + vortexStrength * 0.16) * pointerPresence, 0, 0.56);
          const tetherRgb = slot % 2 === 0 ? currentPrimary : currentSecondary;

          context.lineWidth = 1.05 + prox * 0.65 + vortexStrength * 0.4;
          context.strokeStyle = rgba(tetherRgb, tetherAlpha);
          context.beginPath();
          context.moveTo(cursorX, cursorY);
          context.quadraticCurveTo(cpX, cpY, n.x, n.y);
          context.stroke();
        }

        // Continuous curved synaptic filament from cursor -> anchor (Axo) with sliding luminous packets
        const adx = anchorX - cursorX;
        const ady = anchorY - cursorY;
        const aDist = Math.hypot(adx, ady);
        if (aDist > 18) {
          const perpX = -ady / aDist;
          const perpY = adx / aDist;
          const arcOffset = Math.sin(now * 0.0015) * 20 + Math.min(44, aDist * 0.13);
          const cpX = (cursorX + anchorX) * 0.5 + perpX * arcOffset;
          const cpY = (cursorY + anchorY) * 0.5 + perpY * arcOffset;

          context.lineWidth = 3.6;
          context.strokeStyle = rgba(currentPrimary, (0.11 + vortexStrength * 0.07) * pointerPresence);
          context.beginPath();
          context.moveTo(cursorX, cursorY);
          context.quadraticCurveTo(cpX, cpY, anchorX, anchorY);
          context.stroke();

          context.lineWidth = 1.35;
          context.strokeStyle = rgba(lerpRgb(currentPrimary, currentSecondary, 0.3), (0.32 + vortexStrength * 0.16) * pointerPresence);
          context.beginPath();
          context.moveTo(cursorX, cursorY);
          context.quadraticCurveTo(cpX, cpY, anchorX, anchorY);
          context.stroke();

          // 4 luminous packets sliding from mouse straight into Axo
          for (let p = 0; p < 4; p++) {
            const u = (now * 0.00056 * speedMultiplier + p * 0.25) % 1;
            const uTail = Math.max(0, u - 0.13);
            const [px, py] = quadBezierPoint(cursorX, cursorY, cpX, cpY, anchorX, anchorY, u);
            const [tx, ty] = quadBezierPoint(cursorX, cursorY, cpX, cpY, anchorX, anchorY, uTail);
            const fade = Math.sin(u * Math.PI) * pointerPresence;
            const pktRgb = p % 2 === 1 ? palette.mint : currentPrimary;

            context.lineWidth = 2.0;
            context.strokeStyle = rgba(pktRgb, 0.58 * fade);
            context.beginPath();
            context.moveTo(tx, ty);
            context.lineTo(px, py);
            context.stroke();

            context.fillStyle = rgba(pktRgb, 0.94 * fade);
            context.beginPath();
            context.arc(px, py, 2.35, 0, Math.PI * 2);
            context.fill();
          }
        }

        // Gravitational vortex pulsing halo & counter-rotating arcs while holding click
        if (vortexStrength > 0.03) {
          const pulseR = 34 + Math.sin(now * 0.011) * 7 + vortexStrength * 14;
          const vRot = now * 0.0038;
          context.lineWidth = 1.7;
          context.strokeStyle = rgba(currentPrimary, 0.48 * vortexStrength);
          strokeTiltedEllipseArc(context, cursorX, cursorY, pulseR, pulseR * 0.86, vRot, 0, Math.PI * 1.4, 24);

          context.lineWidth = 1.3;
          context.strokeStyle = rgba(palette.mint, 0.42 * vortexStrength);
          strokeTiltedEllipseArc(context, cursorX, cursorY, pulseR * 0.64, pulseR * 0.64, -vRot * 1.35, 0.4, Math.PI * 1.65, 20);

          const coreGlow = context.createRadialGradient(cursorX, cursorY, 0, cursorX, cursorY, pulseR * 1.45);
          coreGlow.addColorStop(0, rgba(palette.mint, 0.22 * vortexStrength));
          coreGlow.addColorStop(0.55, rgba(currentPrimary, 0.1 * vortexStrength));
          coreGlow.addColorStop(1, rgba(currentPrimary, 0));
          context.fillStyle = coreGlow;
          context.beginPath();
          context.arc(cursorX, cursorY, pulseR * 1.45, 0, Math.PI * 2);
          context.fill();
        }
      }

      // ─── LAYER 5B: Geometric Brand Flash (`brandSurgeId`) ───
      const flashes = brandFlashesRef.current;
      for (let i = flashes.length - 1; i >= 0; i--) {
        const fl = flashes[i]!;
        const progress = (now - fl.startTime) / BRAND_FLASH_DURATION_MS;
        if (progress >= 1) {
          flashes.splice(i, 1);
          continue;
        }
        const t = clamp(progress, 0, 1);
        const eased = 1 - (1 - t) ** 3;
        const fade = (1 - t) ** 1.35;
        const fx = fl.ox * width;
        const fy = fl.oy * height;
        const baseR = Math.max(95, minDim * 0.24) * (0.55 + eased * 0.95);
        const flRgb = palette[fl.colorKey];

        // Outer neural hexagon silhouette
        context.lineWidth = 1.6;
        context.strokeStyle = rgba(flRgb, 0.42 * fade);
        strokeHexagon(context, fx, fy, baseR, -Math.PI / 6 + eased * 0.18);

        // Counter-rotated inner sacred-geometry hexagon
        context.lineWidth = 1.1;
        context.strokeStyle = rgba(currentSecondary, 0.34 * fade);
        strokeHexagon(context, fx, fy, baseR * 0.68, Math.PI / 6 - eased * 0.22);

        // 6 neural spokes radiating from inner to outer vertices
        context.lineWidth = 1.0;
        context.strokeStyle = rgba(palette.mint, 0.3 * fade);
        for (let v = 0; v < 6; v++) {
          const a = -Math.PI / 6 + eased * 0.18 + (v * Math.PI) / 3;
          context.beginPath();
          context.moveTo(fx + Math.cos(a) * baseR * 0.42, fy + Math.sin(a) * baseR * 0.42);
          context.lineTo(fx + Math.cos(a) * baseR * 1.12, fy + Math.sin(a) * baseR * 1.12);
          context.stroke();
        }

        // Central soma ring flash
        context.lineWidth = 2.0;
        context.strokeStyle = rgba(flRgb, 0.48 * fade);
        context.beginPath();
        context.arc(fx, fy, baseR * 0.24, 0, Math.PI * 2);
        context.stroke();
      }

      // ─── Dual / Triple Harmonic Concentric Shockwaves ───
      for (let w = 0; w < activeWaves.length; w++) {
        const wave = activeWaves[w]!;
        context.lineWidth = 1.85;
        context.strokeStyle = rgba(wave.rgb, clamp(0.55 * wave.alpha * wave.energy, 0, 0.76));
        context.beginPath();
        context.arc(wave.cx, wave.cy, wave.radius, 0, Math.PI * 2);
        context.stroke();

        if (wave.radius > 26) {
          context.lineWidth = 1.15;
          context.strokeStyle = rgba(currentSecondary, clamp(0.32 * wave.alpha * wave.energy, 0, 0.50));
          context.beginPath();
          context.arc(wave.cx, wave.cy, wave.radius * 0.80, 0, Math.PI * 2);
          context.stroke();
        }

        if (wave.tripleRing && wave.radius > 44) {
          context.lineWidth = 0.95;
          context.strokeStyle = rgba(palette.mint, clamp(0.28 * wave.alpha, 0, 0.42));
          context.beginPath();
          context.arc(wave.cx, wave.cy, wave.radius * 0.62, 0, Math.PI * 2);
          context.stroke();
        }
      }

      // ─── 14 Curved Radial Burst Sparks ───
      for (let s = 0; s < activeBurstSparks.length; s++) {
        const bsp = activeBurstSparks[s]!;
        context.lineWidth = 1.9;
        context.strokeStyle = rgba(bsp.rgb, 0.58 * bsp.alpha);
        context.beginPath();
        context.moveTo(bsp.tx, bsp.ty);
        context.quadraticCurveTo(bsp.mx, bsp.my, bsp.hx, bsp.hy);
        context.stroke();

        context.fillStyle = rgba(bsp.rgb, 0.30 * bsp.alpha);
        context.beginPath();
        context.arc(bsp.hx, bsp.hy, 5.4, 0, Math.PI * 2);
        context.fill();

        context.fillStyle = rgba(bsp.rgb, 0.95 * bsp.alpha);
        context.beginPath();
        context.arc(bsp.hx, bsp.hy, 2.2, 0, Math.PI * 2);
        context.fill();
      }

      // ─── Ambient Synaptic Edge Sparks Converging Toward Anchor ───
      for (let i = 0; i < sparks.length; i++) {
        const sp = sparks[i]!;
        const edge = edges[sp.edgeIndex];
        if (!edge) continue;

        sp.t += sp.speed * speedMultiplier * dt;
        if (sp.t >= 1) {
          const arrivedNode = sp.forward ? edge.b : edge.a;
          nodes[arrivedNode]!.charge = Math.max(nodes[arrivedNode]!.charge, 0.62);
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

        context.lineWidth = 1.65;
        context.strokeStyle = rgba(sparkRgb, 0.50 * fade);
        context.beginPath();
        context.moveTo(tailX, tailY);
        context.lineTo(headX, headY);
        context.stroke();

        context.fillStyle = rgba(sparkRgb, 0.90 * fade);
        context.beginPath();
        context.arc(headX, headY, 2.2, 0, Math.PI * 2);
        context.fill();
      }

      // ─── Constellation Synaptic Nodes ───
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
          if (d < 220) ptrGlow = (1 - d / 220) * 0.48 * pointerPresence;
        }

        const energy = clamp(n.charge + ptrGlow, 0, 1);
        const r = n.radius + energy * 2.1;
        const alpha = clamp((0.27 + n.depth * 0.26) * moodCfg.intensity + energy * 0.52, 0, 0.96);

        if (energy > 0.06) {
          context.fillStyle = rgba(baseRgb, 0.30 * energy);
          context.beginPath();
          context.arc(n.x, n.y, r * 3.2, 0, Math.PI * 2);
          context.fill();
        }

        context.fillStyle = rgba(baseRgb, alpha);
        context.beginPath();
        context.arc(n.x, n.y, r, 0, Math.PI * 2);
        context.fill();
      }

      // ─── 4 Bioluminescent Orbiting Fireflies Around Cursor ───
      if (pointerPresence > 0.02) {
        const fireflyColors: RgbTuple[] = [currentPrimary, currentSecondary, palette.mint, palette.marquee];
        const orbitTighten = 1 - vortexStrength * 0.28;
        const orbitSpeedMult = 1 + vortexStrength * 1.25;
        for (let f = 0; f < FIREFLY_ORBITS.length; f++) {
          const orb = FIREFLY_ORBITS[f]!;
          const cosTilt = Math.cos(orb.tilt);
          const sinTilt = Math.sin(orb.tilt);
          const angle = now * orb.speed * orbitSpeedMult + orb.phase;
          const prevAngle = angle - orb.speed * orbitSpeedMult * 68;

          const lx = Math.cos(angle) * orb.rx * orbitTighten;
          const ly = Math.sin(angle) * orb.ry * orbitTighten;
          const fx = cursorX + lx * cosTilt - ly * sinTilt;
          const fy = cursorY + lx * sinTilt + ly * cosTilt;

          const plx = Math.cos(prevAngle) * orb.rx * orbitTighten;
          const ply = Math.sin(prevAngle) * orb.ry * orbitTighten;
          const pfx = cursorX + plx * cosTilt - ply * sinTilt;
          const pfy = cursorY + plx * sinTilt + ply * cosTilt;

          const fRgb = fireflyColors[f]!;
          const pulseScale = 0.85 + 0.15 * Math.sin(now * 0.0065 + f * 2.1);

          context.lineWidth = 1.4;
          context.strokeStyle = rgba(fRgb, 0.40 * pointerPresence);
          context.beginPath();
          context.moveTo(pfx, pfy);
          context.lineTo(fx, fy);
          context.stroke();

          context.fillStyle = rgba(fRgb, 0.30 * pointerPresence * pulseScale);
          context.beginPath();
          context.arc(fx, fy, orb.size * 3.5, 0, Math.PI * 2);
          context.fill();

          context.fillStyle = rgba(fRgb, 0.95 * pointerPresence);
          context.beginPath();
          context.arc(fx, fy, orb.size * pulseScale, 0, Math.PI * 2);
          context.fill();
        }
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

  const nebulaBackground = useMemo(
    () => buildNebulaBackground(mood, resolvedAnchor, variant),
    [mood, resolvedAnchor, variant],
  );

  // Layer 1 smooth 3D counter-parallax opposite to cursor (~25% counter-motion)
  const auroraTransform = !reducedMotion && pointer
    ? `translate3d(${(-clamp(pointer.x, -1, 1) * 26).toFixed(1)}px, ${(-clamp(pointer.y, -1, 1) * 22).toFixed(1)}px, 0)${pointerDown ? ' scale3d(1.03, 1.03, 1)' : ''}`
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
      data-synaptic-target={targetPoint ? 'active' : 'none'}
      data-synaptic-vortex={pointerDown ? 'active' : 'idle'}
      className={`${basePositionClass} ${className ?? ''}`}
    >
      {/* Layer 1: Multi-lobe cosmic volumetric nebula with opposite-cursor 3D counter-parallax */}
      <div
        data-synaptic-aurora="true"
        className="pointer-events-none absolute -inset-12 transition-[transform,opacity] duration-500 ease-out"
        style={{
          backgroundImage: nebulaBackground,
          transform: auroraTransform,
          willChange: !reducedMotion ? 'transform' : undefined,
        }}
      />

      {/* Layers 2–5: 60fps interactive 3D-perspective Canvas, or static SVG fallback */}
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

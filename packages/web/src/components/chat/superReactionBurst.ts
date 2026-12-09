/**
 * The super reaction burst: the pill's emoji multiplied into particles that fly
 * out and fade, behind a ring flash. Loaded lazily (`ReactionPill` imports it
 * on first use), drawn with the Web Animations API on a few DOM nodes in one
 * fixed overlay above the app, so the message list's scroll container cannot
 * clip it and nothing here takes input.
 *
 * Callers check reduced motion before loading this module; it checks again,
 * since the setting can change between the import and the call.
 */

import { isMotionReduced } from '../../utils/motion';

export type BurstIntensity = 'full' | 'gentle';

interface BurstShape {
  minParticles: number;
  maxParticles: number;
  minDistance: number;
  maxDistance: number;
  durationMs: number;
  particleScale: number;
  ring: boolean;
}

const SHAPES: Readonly<Record<BurstIntensity, BurstShape>> = {
  full: { minParticles: 8, maxParticles: 14, minDistance: 42, maxDistance: 92, durationMs: 1200, particleScale: 1.15, ring: true },
  gentle: { minParticles: 5, maxParticles: 6, minDistance: 20, maxDistance: 38, durationMs: 800, particleScale: 0.85, ring: false },
};

/** Particles alive at once across every burst; past it new bursts draw fewer. */
const MAX_LIVE_PARTICLES = 96;
const OVERLAY_ID = 'super-reaction-overlay';

let liveParticles = 0;
let liveBursts = 0;

function overlay(): HTMLDivElement {
  const existing = document.getElementById(OVERLAY_ID);
  if (existing instanceof HTMLDivElement) return existing;
  const layer = document.createElement('div');
  layer.id = OVERLAY_ID;
  layer.setAttribute('aria-hidden', 'true');
  Object.assign(layer.style, {
    position: 'fixed',
    inset: '0',
    pointerEvents: 'none',
    overflow: 'hidden',
    zIndex: '450',
    contain: 'strict',
  } satisfies Partial<CSSStyleDeclaration>);
  document.body.appendChild(layer);
  return layer;
}

function releaseOverlay(): void {
  if (liveBursts > 0) return;
  document.getElementById(OVERLAY_ID)?.remove();
}

function onScreen(rect: DOMRect): boolean {
  return rect.width > 0
    && rect.height > 0
    && rect.bottom > 0
    && rect.right > 0
    && rect.top < window.innerHeight
    && rect.left < window.innerWidth;
}

/** One particle: a copy of the pill's emoji (text or custom emoji image). */
function particleFrom(source: Element, size: number): HTMLElement {
  const wrap = document.createElement('span');
  Object.assign(wrap.style, {
    position: 'absolute',
    left: '0',
    top: '0',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: `${size}px`,
    height: `${size}px`,
    fontSize: `${size}px`,
    lineHeight: '1',
    willChange: 'transform, opacity',
  } satisfies Partial<CSSStyleDeclaration>);
  const copy = source.cloneNode(true) as HTMLElement;
  copy.removeAttribute('id');
  for (const img of copy.querySelectorAll('img')) {
    img.removeAttribute('loading');
    img.style.width = `${size}px`;
    img.style.height = `${size}px`;
    img.style.objectFit = 'contain';
  }
  wrap.appendChild(copy);
  return wrap;
}

function remove(node: Element, animation: Animation, fallbackMs: number, onDone: () => void): void {
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    node.remove();
    onDone();
  };
  animation.finished.then(finish, finish);
  // `finished` never settles for an animation the page throttles in a
  // background tab; the timer guarantees the node goes.
  window.setTimeout(finish, fallbackMs + 250);
}

/**
 * Plays a burst at `anchor` (the pill). The emoji is taken from the pill's
 * `[data-reaction-emoji]` element. Does nothing when motion is reduced, when
 * the pill is not on screen, or where the Web Animations API is missing.
 */
export function playSuperReactionBurst(anchor: HTMLElement, intensity: BurstIntensity = 'full'): void {
  if (isMotionReduced() || !anchor.isConnected) return;
  const source = anchor.querySelector('[data-reaction-emoji]') ?? anchor;
  const rect = source.getBoundingClientRect();
  if (!onScreen(anchor.getBoundingClientRect()) || typeof anchor.animate !== 'function') return;

  const shape = SHAPES[intensity];
  const budget = MAX_LIVE_PARTICLES - liveParticles;
  const wanted = shape.minParticles + Math.floor(Math.random() * (shape.maxParticles - shape.minParticles + 1));
  const count = Math.max(0, Math.min(wanted, budget));
  if (count === 0) return;

  const layer = overlay();
  liveBursts += 1;
  let pendingNodes = 0;
  const settle = () => {
    pendingNodes -= 1;
    if (pendingNodes > 0) return;
    liveBursts -= 1;
    releaseOverlay();
  };

  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const size = Math.max(14, Math.round(rect.height || 16));

  if (shape.ring) {
    const ring = document.createElement('span');
    const ringSize = size * 2;
    Object.assign(ring.style, {
      position: 'absolute',
      left: `${cx - ringSize / 2}px`,
      top: `${cy - ringSize / 2}px`,
      width: `${ringSize}px`,
      height: `${ringSize}px`,
      borderRadius: '9999px',
      border: '2px solid rgb(var(--accent-lavender) / 0.9)',
      boxShadow: '0 0 12px rgb(var(--accent-rose) / 0.55), inset 0 0 10px rgb(var(--accent-sky) / 0.45)',
      willChange: 'transform, opacity',
    } satisfies Partial<CSSStyleDeclaration>);
    layer.appendChild(ring);
    pendingNodes += 1;
    const ringAnimation = ring.animate(
      [
        { transform: 'scale(0.35)', opacity: 0.95 },
        { transform: 'scale(1.6)', opacity: 0.55, offset: 0.45 },
        { transform: 'scale(2.4)', opacity: 0 },
      ],
      { duration: 650, easing: 'cubic-bezier(0.2, 0.7, 0.3, 1)', fill: 'forwards' },
    );
    remove(ring, ringAnimation, 650, settle);
  }

  const turn = Math.random() * Math.PI * 2;
  for (let i = 0; i < count; i++) {
    const angle = turn + (i / count) * Math.PI * 2 + (Math.random() - 0.5) * 0.5;
    const distance = shape.minDistance + Math.random() * (shape.maxDistance - shape.minDistance);
    const dx = Math.cos(angle) * distance;
    // A little lift, so the spray reads as a burst rather than a ring.
    const dy = Math.sin(angle) * distance - distance * 0.25;
    const scale = shape.particleScale * (0.7 + Math.random() * 0.5);
    const spin = (Math.random() - 0.5) * 70;
    const duration = shape.durationMs * (0.75 + Math.random() * 0.25);
    const delay = Math.random() * 110;

    const particle = particleFrom(source, size);
    const x = cx - size / 2;
    const y = cy - size / 2;
    particle.style.transform = `translate(${x}px, ${y}px) scale(0.3)`;
    particle.style.opacity = '0';
    layer.appendChild(particle);
    liveParticles += 1;
    pendingNodes += 1;

    const animation = particle.animate(
      [
        { transform: `translate(${x}px, ${y}px) scale(0.3) rotate(0deg)`, opacity: 0 },
        { transform: `translate(${x + dx * 0.55}px, ${y + dy * 0.55}px) scale(${scale}) rotate(${spin * 0.5}deg)`, opacity: 1, offset: 0.3 },
        { transform: `translate(${x + dx}px, ${y + dy + distance * 0.2}px) scale(${scale * 0.55}) rotate(${spin}deg)`, opacity: 0 },
      ],
      { duration, delay, easing: 'cubic-bezier(0.15, 0.75, 0.35, 1)', fill: 'forwards' },
    );
    remove(particle, animation, duration + delay, () => {
      liveParticles -= 1;
      settle();
    });
  }

  if (intensity === 'full') {
    anchor.animate(
      [{ transform: 'scale(1)' }, { transform: 'scale(1.14)' }, { transform: 'scale(1)' }],
      { duration: 320, easing: 'cubic-bezier(0.3, 1.4, 0.5, 1)' },
    );
  }
}

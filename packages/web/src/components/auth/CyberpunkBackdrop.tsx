import { useEffect, useRef } from 'react';
import { useThemeStore } from '../../stores/themeStore';
import { useMotionStore } from '../../stores/motionStore';
import {
  accentToCanvasRgb,
  emitAxonEnvEvent,
  subscribeAxonEnvEvents,
  type AxonAccentKey,
} from '../ui/axonEnvironmentBus';

export interface CyberpunkBackdropProps {
  /** Render inside a relative container (`position: absolute; inset: 0`) instead of fixed to viewport. */
  contained?: boolean;
}

interface BackdropAnchor {
  id: string;
  x: number;
  y: number;
  radius: number;
  accent: AxonAccentKey;
  energy: number;
}

interface BackdropShockwave {
  x: number;
  y: number;
  color: string;
  intensity: number;
  bornAt: number;
  lifeMs: number;
}

/** Pointer & Axon Environment reactive light backdrop. Zero work when hidden or reduced-motion. */
export function CyberpunkBackdrop({ contained = false }: CyberpunkBackdropProps = {}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const theme = useThemeStore(s => s.theme);
  const reducedMotion = useMotionStore(s => s.reducedMotion);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || theme !== 'cyberpunk' || reducedMotion || typeof CanvasRenderingContext2D === 'undefined') return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const pointer = window.matchMedia('(any-pointer: fine)');
    let width = 1, height = 1, rectLeft = 0, rectTop = 0, frame = 0;
    let targetX = 0, targetY = 0, x = 0, y = 0;
    let lastMove = -Infinity, previousTime = 0, lastFireflyEmit = 0;
    let entered = false, listening = false;
    let cyan = '120,224,250', pink = '248,135,198';
    const trail: { x: number; y: number; time: number }[] = [];
    const anchors = new Map<string, BackdropAnchor>();
    const shockwaves: BackdropShockwave[] = [];
    const intent = { active: false, x: 0, y: 0, color: cyan, strength: 0 };

    const color = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim().split(/\s+/).join(',');

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      rectLeft = rect.left;
      rectTop = rect.top;
      width = Math.max(1, rect.width);
      height = Math.max(1, rect.height);
      const ratio = Math.min(window.devicePixelRatio || 1, 1.5, Math.sqrt(4_000_000 / (width * height)));
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      cyan = color('--accent-sky') || cyan;
      pink = color('--marquee') || pink;
    };

    const toLocal = (clientX: number, clientY: number): { lx: number; ly: number; inside: boolean } => {
      const lx = clientX - rectLeft;
      const ly = clientY - rectTop;
      const inside = lx >= -160 && lx <= width + 160 && ly >= -160 && ly <= height + 160;
      return { lx, ly, inside };
    };

    const draw = (now: number) => {
      frame = 0;
      ctx.clearRect(0, 0, width, height);
      const energy = Math.max(0, 1 - Math.max(0, now - lastMove - 80) / 1400);
      for (let i = shockwaves.length - 1; i >= 0; i--) {
        const sw = shockwaves[i]!;
        if (now - sw.bornAt >= sw.lifeMs) shockwaves.splice(i, 1);
      }

      const hasLiveEnv = anchors.size > 0 || shockwaves.length > 0 || intent.strength > 0.015;
      if ((energy <= 0 && !hasLiveEnv) || document.hidden || motion.matches) return;

      const delta = Math.min(64, now - (previousTime || now));
      previousTime = now;
      const dtSec = delta * 0.001;
      const tSec = now * 0.001;

      const follow = 1 - Math.exp(-delta / 70);
      x += (targetX - x) * follow;
      y += (targetY - y) * follow;

      intent.strength += ((intent.active ? 1 : 0) - intent.strength) * (1 - Math.exp(-dtSec * 8));

      // 1. Living breathing floor/grid reflection + ambient mote under active Axo anchors
      const step = 64;
      for (const a of anchors.values()) {
        const aCol = accentToCanvasRgb(a.accent);
        const breath = 0.65 + 0.35 * Math.sin(tSec * 2.1);
        const rGlow = Math.max(120, a.radius * 1.85);
        const g = ctx.createRadialGradient(a.x, a.y + a.radius * 0.12, 0, a.x, a.y + a.radius * 0.12, rGlow);
        g.addColorStop(0, `rgba(${aCol},${(0.10 + 0.08 * a.energy) * breath})`);
        g.addColorStop(0.5, `rgba(${aCol},${0.035 * breath})`);
        g.addColorStop(1, `rgba(${aCol},0)`);
        ctx.fillStyle = g;
        ctx.fillRect(a.x - rGlow, a.y - rGlow, rGlow * 2, rGlow * 2);

        const maxDist = Math.max(150, a.radius * 1.9);
        const gx0 = Math.max(0, Math.floor((a.x - maxDist) / step) * step);
        const gx1 = Math.min(width, a.x + maxDist);
        const gy0 = Math.max(0, Math.floor((a.y - maxDist) / step) * step);
        const gy1 = Math.min(height, a.y + maxDist);
        for (let gx = gx0; gx < gx1; gx += step) {
          for (let gy = gy0; gy < gy1; gy += step) {
            const prox = Math.max(0, 1 - Math.hypot(gx - a.x, gy - a.y) / maxDist) * breath;
            if (prox <= 0.02) continue;
            ctx.fillStyle = `rgba(${aCol},${prox * (0.28 + 0.25 * a.energy)})`;
            ctx.fillRect(gx - 1.25, gy - 1.25, 2.5, 2.5);
          }
        }
      }

      // 2. Two gentle orbiting bioluminescent ambient motes (emits env-firefly for idle Axo!)
      if (anchors.size > 0) {
        const firstAnchor = anchors.values().next().value as BackdropAnchor | undefined;
        if (firstAnchor) {
          for (let m = 0; m < 2; m++) {
            const orbitR = firstAnchor.radius * (1.25 + m * 0.45);
            const ang = tSec * (0.42 + m * 0.21) + m * 2.4;
            const mx = clampCoord(firstAnchor.x + Math.cos(ang) * orbitR * 1.35 + Math.sin(tSec * 0.7) * 32, 24, width - 24);
            const my = clampCoord(firstAnchor.y + Math.sin(ang * 0.85) * orbitR * 0.72 - 18, 56, height - 24);
            const mAlpha = 0.28 + 0.16 * Math.sin(tSec * 2.8 + m);
            const mColor = m === 0 ? cyan : pink;
            const mg = ctx.createRadialGradient(mx, my, 0, mx, my, 16);
            mg.addColorStop(0, `rgba(${mColor},${mAlpha})`);
            mg.addColorStop(1, `rgba(${mColor},0)`);
            ctx.fillStyle = mg;
            ctx.beginPath();
            ctx.arc(mx, my, 16, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = `rgba(${mColor},${Math.min(0.85, mAlpha * 1.9)})`;
            ctx.beginPath();
            ctx.arc(mx, my, 1.8, 0, Math.PI * 2);
            ctx.fill();

            if (m === 0 && now - lastFireflyEmit >= 160) {
              lastFireflyEmit = now;
              emitAxonEnvEvent({
                type: 'env-firefly',
                x: rectLeft + mx,
                y: rectTop + my,
                active: true,
              });
            }
          }
        }
      }

      // 3. Pointer-driven glow, grid crosshairs & floor horizon
      if (energy > 0) {
        const glow = ctx.createRadialGradient(x, y, 0, x, y, 380);
        glow.addColorStop(0, `rgba(${cyan},${0.16 * energy})`);
        glow.addColorStop(0.45, `rgba(${cyan},${0.045 * energy})`);
        glow.addColorStop(1, `rgba(${cyan},0)`);
        ctx.fillStyle = glow;
        ctx.fillRect(x - 380, y - 380, 760, 760);

        for (let i = 0; i < 64; i++) {
          const depth = 0.25 + (i % 3) * 0.3;
          const px = ((i * 0.61803398875) % 1) * width + (x - width / 2) * depth * 0.035;
          const py = ((i * 0.754877666) % 1) * height + (y - height / 2) * depth * 0.035;
          const near = Math.max(0, 1 - Math.hypot(px - x, py - y) / 440);
          ctx.fillStyle = `rgba(${i % 7 === 0 ? pink : cyan},${(0.12 + near * 0.55) * depth * energy})`;
          ctx.beginPath();
          ctx.arc(px, py, 0.7 + depth, 0, Math.PI * 2);
          ctx.fill();
          if (near > 0.35) {
            ctx.strokeStyle = `rgba(${cyan},${near * energy * 0.13})`;
            ctx.beginPath();
            ctx.moveTo(px + 6, py); ctx.lineTo(px + 22 * near, py);
            ctx.stroke();
          }
        }

        for (let gx = Math.max(0, Math.floor((x - 320) / step) * step); gx < Math.min(width, x + 320); gx += step) {
          for (let gy = Math.max(0, Math.floor((y - 320) / step) * step); gy < Math.min(height, y + 320); gy += step) {
            const proximity = Math.max(0, 1 - Math.hypot(gx - x, gy - y) / 320) * energy;
            if (proximity <= 0) continue;
            ctx.strokeStyle = `rgba(${cyan},${proximity * 0.42})`;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(gx + 16, gy); ctx.lineTo(gx, gy); ctx.lineTo(gx, gy + 16);
            ctx.stroke();
            ctx.fillStyle = `rgba(${cyan},${proximity * 0.85})`;
            ctx.fillRect(gx - 1.5, gy - 1.5, 3, 3);
          }
        }

        const horizon = height * 0.66;
        const vanishingX = width / 2 + (x - width / 2) * 0.12;
        ctx.strokeStyle = `rgba(${cyan},${energy * 0.1})`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let i = -8; i <= 8; i++) {
          ctx.moveTo(vanishingX + i * 18, horizon);
          ctx.lineTo(width / 2 + i * width / 8, height);
        }
        for (let i = 1; i < 8; i++) {
          const yy = horizon + (height - horizon) * (i / 8) ** 2;
          ctx.moveTo(0, yy); ctx.lineTo(width, yy);
        }
        ctx.stroke();

        for (let i = -5; i <= 5; i++) {
          const travel = ((now / 3800 + (i + 5) * 0.173) % 1) ** 2;
          const startX = vanishingX + i * 18;
          const endX = width / 2 + i * width / 8;
          const px = startX + (endX - startX) * travel;
          const py = horizon + (height - horizon) * travel;
          ctx.fillStyle = `rgba(${i % 3 === 0 ? pink : cyan},${Math.sin(travel * Math.PI) * energy * 0.65})`;
          ctx.fillRect(px - 1, py - 1, 2, 2 + travel * 5);
        }

        while (trail.length && now - trail[0]!.time > 850) trail.shift();
        for (const point of trail) {
          const age = Math.max(0, Math.min(1, (now - point.time) / 850));
          ctx.strokeStyle = `rgba(${pink},${(1 - age) * 0.3 * energy})`;
          ctx.beginPath();
          ctx.arc(point.x, point.y, Math.max(1, 8 + age * 70), 0, Math.PI * 2);
          ctx.stroke();
        }
      }

      // 4. Expanding synaptic grid shockwaves from mascot clicks, combos, wake & brand surges
      for (const sw of shockwaves) {
        const p = Math.max(0, Math.min(1, (now - sw.bornAt) / sw.lifeMs));
        const eased = 1 - Math.pow(1 - p, 3);
        const r = Math.max(1, 24 + eased * (360 + 110 * sw.intensity));
        const fade = (1 - p) * (0.28 + 0.22 * sw.intensity);

        ctx.strokeStyle = `rgba(${sw.color},${fade})`;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(sw.x, sw.y, r, 0, Math.PI * 2);
        ctx.stroke();

        const x0 = Math.max(0, Math.floor((sw.x - r - 48) / step) * step);
        const x1 = Math.min(width, sw.x + r + 48);
        const y0 = Math.max(0, Math.floor((sw.y - r - 48) / step) * step);
        const y1 = Math.min(height, sw.y + r + 48);
        for (let gx = x0; gx < x1; gx += step) {
          for (let gy = y0; gy < y1; gy += step) {
            const band = Math.max(0, 1 - Math.abs(Math.hypot(gx - sw.x, gy - sw.y) - r) / 52);
            if (band <= 0.05) continue;
            ctx.fillStyle = `rgba(${sw.color},${band * fade * 1.4})`;
            ctx.fillRect(gx - 1.5, gy - 1.5, 3, 3);
          }
        }
      }

      // 5. Subtle UI-intent light pool + synaptic thread from nearest Axo anchor toward hovered action
      if (intent.strength > 0.02) {
        const ig = ctx.createRadialGradient(intent.x, intent.y, 0, intent.x, intent.y, 170);
        ig.addColorStop(0, `rgba(${intent.color},${0.16 * intent.strength})`);
        ig.addColorStop(1, `rgba(${intent.color},0)`);
        ctx.fillStyle = ig;
        ctx.fillRect(intent.x - 170, intent.y - 170, 340, 340);

        const firstAnchor = anchors.values().next().value as BackdropAnchor | undefined;
        if (firstAnchor) {
          ctx.strokeStyle = `rgba(${intent.color},${0.14 * intent.strength})`;
          ctx.lineWidth = 1;
          ctx.setLineDash([4, 6]);
          ctx.beginPath();
          ctx.moveTo(firstAnchor.x, firstAnchor.y);
          ctx.quadraticCurveTo(
            (firstAnchor.x + intent.x) * 0.5,
            Math.min(firstAnchor.y, intent.y) - 24,
            intent.x,
            intent.y,
          );
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }

      frame = window.requestAnimationFrame(draw);
    };

    const scheduleFrame = () => {
      if (!frame && !document.hidden && !motion.matches) {
        previousTime = 0;
        frame = window.requestAnimationFrame(draw);
      }
    };

    const move = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse' && event.pointerType !== 'pen') return;
      const rect = canvas.getBoundingClientRect();
      rectLeft = rect.left;
      rectTop = rect.top;
      targetX = event.clientX - rect.left;
      targetY = event.clientY - rect.top;
      if (!entered) { x = targetX; y = targetY; entered = true; }
      lastMove = performance.now();
      if (!trail.length || lastMove - trail[trail.length - 1]!.time > 65) {
        trail.push({ x: targetX, y: targetY, time: lastMove });
        if (trail.length > 12) trail.shift();
      }
      scheduleFrame();
    };
    const stop = () => {
      if (frame) window.cancelAnimationFrame(frame);
      frame = 0; entered = false; lastMove = -Infinity; trail.length = 0;
      ctx.clearRect(0, 0, width, height);
    };
    const visibility = () => {
      if (document.hidden) stop();
      else if (anchors.size > 0 || shockwaves.length > 0) scheduleFrame();
    };
    const sync = () => {
      const enabled = !motion.matches && pointer.matches;
      if (enabled && !listening) {
        window.addEventListener('pointermove', move, { passive: true });
        listening = true;
      } else if (!enabled && listening) {
        window.removeEventListener('pointermove', move);
        listening = false;
      }
      if (!enabled) stop();
      else if (anchors.size > 0) scheduleFrame();
    };

    const unsubEnv = subscribeAxonEnvEvents((ev) => {
      if (motion.matches) return;
      const rect = canvas.getBoundingClientRect();
      rectLeft = rect.left;
      rectTop = rect.top;
      if (ev.type === 'mascot-anchor') {
        if (!ev.active) {
          anchors.delete(ev.id);
          if (anchors.size === 0) emitAxonEnvEvent({ type: 'env-firefly', x: 0, y: 0, active: false });
          return;
        }
        const { lx, ly, inside } = toLocal(ev.x, ev.y);
        if (inside) {
          anchors.set(ev.id, { id: ev.id, x: lx, y: ly, radius: ev.radius, accent: ev.accent, energy: ev.energy });
          scheduleFrame();
        } else {
          anchors.delete(ev.id);
        }
        return;
      }
      if (ev.type === 'mascot-pulse') {
        const { lx, ly, inside } = toLocal(ev.x, ev.y);
        if (!inside) return;
        shockwaves.push({
          x: lx,
          y: ly,
          color: accentToCanvasRgb(ev.accent),
          intensity: ev.intensity,
          bornAt: performance.now(),
          lifeMs: ev.kind === 'combo' ? 1150 : ev.kind === 'pet' ? 750 : 920,
        });
        if (shockwaves.length > 6) shockwaves.shift();
        scheduleFrame();
        return;
      }
      if (ev.type === 'ui-intent') {
        if (ev.mood === 'clear') {
          intent.active = false;
          return;
        }
        if (ev.accent) intent.color = accentToCanvasRgb(ev.accent);
        if (typeof ev.targetX === 'number' && typeof ev.targetY === 'number') {
          const { lx, ly, inside } = toLocal(ev.targetX, ev.targetY);
          if (inside) {
            intent.x = lx;
            intent.y = ly;
            intent.active = true;
            scheduleFrame();
          }
        }
      }
    });

    resize(); sync();
    let resizeObserver: ResizeObserver | null = null;
    if (contained && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => resize());
      resizeObserver.observe(canvas);
    }
    motion.addEventListener('change', sync);
    pointer.addEventListener('change', sync);
    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('blur', stop);
    return () => {
      stop();
      unsubEnv();
      resizeObserver?.disconnect();
      window.removeEventListener('pointermove', move);
      motion.removeEventListener('change', sync);
      pointer.removeEventListener('change', sync);
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('blur', stop);
    };
  }, [theme, reducedMotion, contained]);

  return theme === 'cyberpunk' && !reducedMotion
    ? (
        <canvas
          ref={canvasRef}
          className={contained ? 'cyberpunk-backdrop cyberpunk-backdrop-contained' : 'cyberpunk-backdrop'}
          aria-hidden="true"
        />
      )
    : null;
}

function clampCoord(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

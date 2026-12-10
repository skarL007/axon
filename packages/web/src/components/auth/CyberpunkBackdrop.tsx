import { useEffect, useRef } from 'react';
import { useThemeStore } from '../../stores/themeStore';
import { useMotionStore } from '../../stores/motionStore';

export interface CyberpunkBackdropProps {
  /** Render inside a relative container (`position: absolute; inset: 0`) instead of fixed to viewport. */
  contained?: boolean;
}

/** Pointer-driven light, entirely decorative. No animation loop while idle. */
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
    let width = 1, height = 1, frame = 0;
    let targetX = 0, targetY = 0, x = 0, y = 0;
    let lastMove = -Infinity, previousTime = 0;
    let entered = false, listening = false;
    let cyan = '120,224,250', pink = '248,135,198';
    const trail: { x: number; y: number; time: number }[] = [];
    const color = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim().split(/\s+/).join(',');

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      width = Math.max(1, rect.width);
      height = Math.max(1, rect.height);
      const ratio = Math.min(window.devicePixelRatio || 1, 1.5, Math.sqrt(4_000_000 / (width * height)));
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      cyan = color('--accent-sky') || cyan;
      pink = color('--marquee') || pink;
    };

    const draw = (now: number) => {
      frame = 0;
      ctx.clearRect(0, 0, width, height);
      const energy = Math.max(0, 1 - Math.max(0, now - lastMove - 80) / 1400);
      if (energy <= 0 || document.hidden) return;
      const delta = Math.min(64, now - (previousTime || now));
      previousTime = now;
      const follow = 1 - Math.exp(-delta / 70);
      x += (targetX - x) * follow;
      y += (targetY - y) * follow;

      // A pool of cyan light reveals circuitry under the pointer.
      const glow = ctx.createRadialGradient(x, y, 0, x, y, 380);
      glow.addColorStop(0, `rgba(${cyan},${0.16 * energy})`);
      glow.addColorStop(0.45, `rgba(${cyan},${0.045 * energy})`);
      glow.addColorStop(1, `rgba(${cyan},0)`);
      ctx.fillStyle = glow;
      ctx.fillRect(x - 380, y - 380, 760, 760);

      // Three depth planes of dust respond at different speeds to the pointer.
      // Deterministic positions avoid allocations and random flicker per frame.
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

      const step = 64;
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

      // The floor's vanishing point follows slightly, rather than moving the UI.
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

      // Small packets travel down the floor, making its perspective tangible.
      for (let i = -5; i <= 5; i++) {
        const travel = ((now / 3800 + (i + 5) * 0.173) % 1) ** 2;
        const startX = vanishingX + i * 18;
        const endX = width / 2 + i * width / 8;
        const px = startX + (endX - startX) * travel;
        const py = horizon + (height - horizon) * travel;
        ctx.fillStyle = `rgba(${i % 3 === 0 ? pink : cyan},${Math.sin(travel * Math.PI) * energy * 0.65})`;
        ctx.fillRect(px - 1, py - 1, 2, 2 + travel * 5);
      }

      // Bounded pulse trail: at most twelve rings, each lasting less than a second.
      while (trail.length && now - trail[0]!.time > 850) trail.shift();
      for (const point of trail) {
        const age = (now - point.time) / 850;
        ctx.strokeStyle = `rgba(${pink},${(1 - age) * 0.3 * energy})`;
        ctx.beginPath();
        ctx.arc(point.x, point.y, 8 + age * 70, 0, Math.PI * 2);
        ctx.stroke();
      }
      frame = window.requestAnimationFrame(draw);
    };

    const move = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse' && event.pointerType !== 'pen') return;
      const rect = canvas.getBoundingClientRect();
      targetX = event.clientX - rect.left;
      targetY = event.clientY - rect.top;
      if (!entered) { x = targetX; y = targetY; entered = true; }
      lastMove = performance.now();
      if (!trail.length || lastMove - trail[trail.length - 1]!.time > 65) {
        trail.push({ x: targetX, y: targetY, time: lastMove });
        if (trail.length > 12) trail.shift();
      }
      if (!frame) { previousTime = 0; frame = window.requestAnimationFrame(draw); }
    };
    const stop = () => {
      if (frame) window.cancelAnimationFrame(frame);
      frame = 0; entered = false; lastMove = -Infinity; trail.length = 0;
      ctx.clearRect(0, 0, width, height);
    };
    const visibility = () => { if (document.hidden) stop(); };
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
    };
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

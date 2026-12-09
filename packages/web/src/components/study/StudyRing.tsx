import type { ReactNode } from 'react';

interface StudyRingProps {
  /** 0..1 of the phase done. */
  progress: number;
  size: number;
  stroke: number;
  /** Rose in focus, mint on a break. */
  focus: boolean;
  children?: ReactNode;
}

/**
 * The phase progress ring shared by the dock and the always-on-top window: a
 * faint track, the elapsed arc in the phase colour with a soft glow, and
 * whatever sits in the middle (a play button, the clock).
 */
export function StudyRing({ progress, size, stroke, focus, children }: StudyRingProps) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const color = focus ? 'rgb(var(--study-focus))' : 'rgb(var(--study-break))';
  const clamped = Math.max(0, Math.min(1, progress));
  return (
    <div className="relative flex-shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90" aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="currentColor" strokeWidth={stroke} pathLength={100} className="study-ring-track text-white/[0.08]" />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - clamped)}
          style={{ filter: `drop-shadow(0 0 ${Math.max(2, stroke)}px ${color})` }}
          className="transition-[stroke-dashoffset] duration-300 ease-linear motion-reduce:transition-none"
        />
      </svg>
      <div className="absolute inset-0 flex items-center justify-center">{children}</div>
    </div>
  );
}

/** Round dots: rounds done in the current cycle before the long break. */
export function StudyRoundDots({ done, total, focus }: { done: number; total: number; focus: boolean }) {
  return (
    <span className="flex items-center gap-1" aria-hidden="true">
      {Array.from({ length: total }, (_, i) => (
        <span
          key={i}
          className={`study-dot h-1.5 rounded-full transition-all duration-300 ${
            i < done ? `w-1.5 ${focus ? 'bg-study-focus' : 'bg-study-break'}` : i === done ? 'w-3 bg-white/40' : 'w-1.5 bg-white/15'
          }`}
        />
      ))}
    </span>
  );
}

/** Three bars that bounce while music plays (still under reduced motion). */
export function EqualizerBars({ active }: { active: boolean }) {
  return (
    <span className="flex items-end gap-[2px] h-3" aria-hidden="true">
      {[0, 160, 320].map((delay) => (
        <span
          key={delay}
          className={`w-[3px] rounded-full bg-current origin-bottom ${active ? 'animate-[study-eq_0.9s_ease-in-out_infinite] motion-reduce:animate-none' : ''}`}
          style={{ height: '100%', animationDelay: `${delay}ms`, transform: active ? undefined : 'scaleY(0.35)' }}
        />
      ))}
    </span>
  );
}

import { useId, type CSSProperties, type ReactElement } from 'react';
import type { AvatarDecoration } from '@backspace/shared';

/**
 * Original artwork for every avatar decoration, as small inline SVG.
 *
 * Coordinate system: a 120×120 view box whose centre circle of radius 50 is
 * exactly the avatar (the overlay is drawn at 1.2× the avatar's size), so
 * everything outside r=50 sits around the picture and everything inside it
 * covers the face. Art stays near or outside the rim.
 *
 * Colours come from the theme accent tokens, so a re-theme re-tints every
 * decoration. Motion is CSS only (`.deco-*` classes in globals.css), which the
 * overlay pauses in long lists and drops entirely under reduced motion.
 *
 * Loaded lazily by `AvatarDecorationOverlay`: nobody pays for this module until
 * the first decorated avatar is on screen.
 */

const C = (token: string, alpha?: number): string =>
  alpha === undefined ? `rgb(var(--${token}))` : `rgb(var(--${token}) / ${alpha})`;

const fill = (token: string, alpha?: number): CSSProperties => ({ fill: C(token, alpha) });
const stroke = (token: string, alpha?: number): CSSProperties => ({ stroke: C(token, alpha), fill: 'none' });

/** Points on a circle around the view box centre. */
function polar(radius: number, degrees: number): { x: number; y: number } {
  const rad = (degrees - 90) * (Math.PI / 180);
  return { x: 60 + radius * Math.cos(rad), y: 60 + radius * Math.sin(rad) };
}

const HEART = 'M0 2.2C-1.6-.6-5-.2-5 2.6c0 2.3 2.6 4.2 5 6.2 2.4-2 5-3.9 5-6.2 0-2.8-3.4-3.2-5-.4z';
const STAR4 = 'M0-6 1.5-1.5 6 0 1.5 1.5 0 6-1.5 1.5-6 0-1.5-1.5z';
const PETAL = 'M0-5C3-3 3.2 1.6 0 5-3.2 1.6-3-3 0-5z';

function Hearts(): ReactElement {
  const positions = [0, 72, 144, 216, 288];
  return (
    <g className="deco-spin deco-slow">
      {positions.map((deg, i) => {
        const p = polar(55, deg);
        const scale = i % 2 === 0 ? 1 : 0.75;
        return (
          <g key={deg} transform={`translate(${p.x} ${p.y}) scale(${scale})`}>
            <path d={HEART} style={fill(i % 2 === 0 ? 'accent-rose' : 'accent-peach')} className="deco-pulse" />
          </g>
        );
      })}
    </g>
  );
}

function NeonRing(): ReactElement {
  return (
    <g>
      <circle cx="60" cy="60" r="55" strokeWidth="5" style={stroke('accent-sky', 0.25)} className="deco-pulse" />
      <circle cx="60" cy="60" r="54" strokeWidth="2.2" style={stroke('accent-sky')} />
      <circle cx="60" cy="60" r="54" strokeWidth="2.4" strokeDasharray="18 322" strokeLinecap="round" style={stroke('accent-lavender')} className="deco-spin" />
    </g>
  );
}

function Sakura(): ReactElement {
  const petals = [
    { deg: 300, r: 55, rot: 20, s: 1 },
    { deg: 330, r: 57, rot: -30, s: 0.8 },
    { deg: 20, r: 56, rot: 60, s: 0.9 },
    { deg: 150, r: 56, rot: 100, s: 0.85 },
    { deg: 200, r: 55, rot: -50, s: 1 },
    { deg: 240, r: 57, rot: 15, s: 0.7 },
  ];
  return (
    <g>
      <path d="M14 34C24 20 38 12 52 9" strokeWidth="2" strokeLinecap="round" style={stroke('accent-peach', 0.7)} />
      {petals.map((petal, i) => {
        const p = polar(petal.r, petal.deg);
        return (
          <g key={i} transform={`translate(${p.x} ${p.y}) rotate(${petal.rot}) scale(${petal.s})`}>
            <path d={PETAL} style={fill(i % 2 === 0 ? 'accent-peach' : 'accent-rose', 0.95)} className={i % 2 === 0 ? 'deco-sway' : 'deco-sway deco-delay'} />
          </g>
        );
      })}
    </g>
  );
}

function Stars(): ReactElement {
  const stars = [10, 100, 190, 280];
  return (
    <g className="deco-spin">
      {stars.map((deg, i) => {
        const p = polar(55, deg);
        return (
          <g key={deg} transform={`translate(${p.x} ${p.y}) scale(${i % 2 === 0 ? 1 : 0.7})`}>
            <path d={STAR4} style={fill(i % 2 === 0 ? 'accent-amber' : 'accent-sky')} className={i % 2 === 0 ? 'deco-twinkle' : 'deco-twinkle deco-delay'} />
          </g>
        );
      })}
    </g>
  );
}

function Aurora(): ReactElement {
  const id = useId().replace(/:/g, '');
  return (
    <g>
      <defs>
        <linearGradient id={`aurora-${id}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" style={{ stopColor: C('accent-mint') }} />
          <stop offset="0.5" style={{ stopColor: C('accent-sky') }} />
          <stop offset="1" style={{ stopColor: C('accent-lavender') }} />
        </linearGradient>
      </defs>
      <g className="deco-spin deco-slow">
        <circle cx="60" cy="60" r="55" strokeWidth="6" strokeLinecap="round" strokeDasharray="120 40 60 126" stroke={`url(#aurora-${id})`} fill="none" opacity="0.85" />
      </g>
      <circle cx="60" cy="60" r="52" strokeWidth="1.2" style={stroke('accent-mint', 0.45)} className="deco-pulse" />
    </g>
  );
}

function Snowflake({ x, y, size, className }: { x: number; y: number; size: number; className: string }): ReactElement {
  const arms = [0, 60, 120];
  return (
    <g transform={`translate(${x} ${y}) scale(${size})`} className={className}>
      {arms.map(deg => (
        <g key={deg} transform={`rotate(${deg})`}>
          <line x1="-5" y1="0" x2="5" y2="0" strokeWidth="1.3" strokeLinecap="round" style={stroke('accent-sky')} />
          <path d="M3.4 0 4.6-1.4M3.4 0 4.6 1.4M-3.4 0-4.6-1.4M-3.4 0-4.6 1.4" strokeWidth="1" strokeLinecap="round" style={stroke('accent-sky')} />
        </g>
      ))}
    </g>
  );
}

function Snowflakes(): ReactElement {
  const flakes = [{ deg: 35, s: 1 }, { deg: 125, s: 0.7 }, { deg: 215, s: 0.9 }, { deg: 305, s: 0.75 }];
  return (
    <g className="deco-spin deco-slow">
      {flakes.map((flake, i) => {
        const p = polar(55, flake.deg);
        return <Snowflake key={flake.deg} x={p.x} y={p.y} size={flake.s} className={i % 2 === 0 ? 'deco-twinkle' : 'deco-twinkle deco-delay'} />;
      })}
    </g>
  );
}

function Flames(): ReactElement {
  // Tongues of flame licking outward from the lower rim, bases on the circle,
  // tallest at the bottom. The path points up from its base at the origin.
  const tongues = [{ deg: 120, h: 0.7 }, { deg: 145, h: 0.9 }, { deg: 165, h: 1.05 }, { deg: 180, h: 1.15 }, { deg: 195, h: 1.05 }, { deg: 215, h: 0.9 }, { deg: 240, h: 0.7 }];
  return (
    <g>
      {tongues.map((tongue, i) => {
        const p = polar(49, tongue.deg);
        return (
          <g key={tongue.deg} transform={`translate(${p.x} ${p.y}) rotate(${tongue.deg}) scale(${tongue.h * 0.55})`}>
            <path d="M0 0C-6-2-7-9-2-15c0 4 2 5 2 5s0-5 4-9c1 5 5 9 4 14-1 4-4 5-8 5z" style={fill(i % 2 === 0 ? 'accent-coral' : 'accent-amber', 0.95)} className={i % 2 === 0 ? 'deco-flicker' : 'deco-flicker deco-delay'} />
          </g>
        );
      })}
    </g>
  );
}

function Crown(): ReactElement {
  return (
    <g transform="translate(60 9) rotate(-14 0 0)">
      <path d="M-15 6-17-9-8-2 0-12 8-2 17-9 15 6z" style={fill('accent-amber')} strokeWidth="1.2" strokeLinejoin="round" stroke="rgb(0 0 0 / 0.25)" />
      <rect x="-15" y="5" width="30" height="4" rx="1.5" style={fill('accent-amber')} />
      <circle cx="0" cy="-12" r="2" style={fill('accent-rose')} className="deco-twinkle" />
      <circle cx="-17" cy="-9" r="1.6" style={fill('accent-sky')} className="deco-twinkle deco-delay" />
      <circle cx="17" cy="-9" r="1.6" style={fill('accent-mint')} className="deco-twinkle" />
    </g>
  );
}

function CatEars(): ReactElement {
  const ear = (side: 1 | -1): ReactElement => (
    <g transform={`translate(${60 + side * 30} 20) scale(${side} 1)`}>
      <g className={side === 1 ? 'deco-twitch' : undefined}>
        <path d="M-12 8-4-16 13 2z" style={fill('accent-lavender')} strokeLinejoin="round" />
        <path d="M-6 4-3-9 6 1z" style={fill('accent-rose', 0.85)} />
      </g>
    </g>
  );
  return <g>{ear(-1)}{ear(1)}</g>;
}

function PixelFrame(): ReactElement {
  // A stepped square ring of pixels around the circle, corners notched.
  const cells: Array<{ x: number; y: number; alt: boolean }> = [];
  const step = 8;
  for (let i = 0; i <= 12; i++) {
    const v = 8 + i * step;
    if (i === 0 || i === 12) continue;
    cells.push({ x: v, y: 4, alt: i % 2 === 0 }, { x: v, y: 108, alt: i % 2 === 1 });
    cells.push({ x: 4, y: v, alt: i % 2 === 1 }, { x: 108, y: v, alt: i % 2 === 0 });
  }
  return (
    <g>
      {cells.map((cell, i) => (
        <rect key={i} x={cell.x} y={cell.y} width="7" height="7" style={fill(cell.alt ? 'accent-mint' : 'accent-sky', cell.alt ? 1 : 0.8)} className={cell.alt ? 'deco-blink' : undefined} />
      ))}
      {[[12, 12], [100, 12], [12, 100], [100, 100]].map(([x, y]) => (
        <rect key={`${x}-${y}`} x={x} y={y} width="7" height="7" style={fill('accent-lavender')} />
      ))}
    </g>
  );
}

const ART: Record<Exclude<AvatarDecoration, 'none'>, () => ReactElement> = {
  hearts: Hearts,
  neon_ring: NeonRing,
  sakura: Sakura,
  stars: Stars,
  aurora: Aurora,
  snowflakes: Snowflakes,
  flames: Flames,
  crown: Crown,
  cat_ears: CatEars,
  pixel_frame: PixelFrame,
};

export default function AvatarDecorationArt({ decoration }: { decoration: Exclude<AvatarDecoration, 'none'> }): ReactElement {
  const Art = ART[decoration];
  return (
    <svg viewBox="0 0 120 120" width="100%" height="100%" aria-hidden="true" focusable="false" className="block overflow-visible">
      <Art />
    </svg>
  );
}

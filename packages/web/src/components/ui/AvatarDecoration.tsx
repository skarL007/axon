import { Suspense, lazy } from 'react';
import { normalizeAvatarDecoration, type AvatarDecoration } from '@backspace/shared';
import { useMotionReduced } from '../../utils/motion';

const AvatarDecorationArt = lazy(() => import('./avatarDecorationArt'));

/**
 * When a decoration animates.
 * - `hover`: paused until the avatar (or the row holding it) is hovered. The
 *   default, because avatars repeat down long lists (messages, members).
 * - `always`: plays continuously; the profile card, the profile modal and the
 *   settings preview, where one avatar is the subject.
 * Reduced motion (system or the app setting) stops both.
 */
export type DecorationMotion = 'hover' | 'always';

/** Smallest avatar that draws a decoration; below it the art is unreadable noise. */
export const MIN_DECORATED_AVATAR_SIZE = 32;

/** The overlay is this much larger than the avatar, centred on it. */
export const DECORATION_SCALE = 1.2;

/**
 * The decoration drawn around an avatar. Absolutely positioned and centred on
 * the avatar's box at 1.2× its size, so it overhangs the circle without
 * changing layout; it never takes pointer events and is hidden from assistive
 * technology (it is pure ornament).
 */
export function AvatarDecorationOverlay({ decoration, size, motion = 'hover' }: {
  decoration: unknown;
  /** The avatar's outer size in px (including any ring). */
  size: number;
  motion?: DecorationMotion;
}) {
  const id = normalizeAvatarDecoration(decoration);
  if (id === 'none' || size < MIN_DECORATED_AVATAR_SIZE) return null;
  return <DecorationLayer decoration={id} size={size} motion={motion} />;
}

function DecorationLayer({ decoration, size, motion }: {
  decoration: Exclude<AvatarDecoration, 'none'>;
  size: number;
  motion: DecorationMotion;
}) {
  // Reduced motion draws the art still. The CSS also stops it (system query
  // and :root[data-motion]); this makes the static state explicit and testable.
  const reduced = useMotionReduced();
  // Rounded to 1/100 px: (1.2 - 1) is not exact in binary floating point.
  const overhang = Math.round(((size * (DECORATION_SCALE - 1)) / 2) * 100) / 100;
  return (
    <span
      className="avatar-decoration"
      data-avatar-decoration={decoration}
      data-decoration-motion={reduced ? 'static' : motion}
      aria-hidden="true"
      style={{ inset: -overhang }}
    >
      <Suspense fallback={null}>
        <AvatarDecorationArt decoration={decoration} />
      </Suspense>
    </span>
  );
}

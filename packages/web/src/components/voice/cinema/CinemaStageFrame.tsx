import type { ReactNode } from 'react';
import { useDarkRoomActive } from '../../../stores/cinemaStore';
import { CinemaReactionLayer } from './CinemaReactions';

/**
 * The frame every stage sits in: a watch party player or a focused screen
 * share. In dark room it gains the cinematic frame and the ambient glow, both
 * drawn from the `--accent-primary` token (`.cinema-frame` in globals.css),
 * and it always carries the floating reactions.
 */
export function CinemaStageFrame({ children, className = '' }: { children: ReactNode; className?: string }) {
  const darkRoom = useDarkRoomActive();
  return (
    <div
      data-testid="cinema-stage-frame"
      className={`relative h-full w-full rounded-xl ${darkRoom ? 'cinema-frame' : ''} ${className}`}
    >
      {children}
      <CinemaReactionLayer />
    </div>
  );
}

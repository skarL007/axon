import { useTranslation } from 'react-i18next';
import { useCinemaStore } from '../../../stores/cinemaStore';
import { getActiveRoom } from '../../../hooks/useLiveKit';
import { sendCinemaReaction } from '../../../utils/cinemaReactionChannel';
import { CINEMA_REACTIONS } from '../../../utils/cinemaReactions';

/**
 * The reactions floating up over the stage. Purely decorative for assistive
 * technology (`aria-hidden`): they repeat no information and would otherwise
 * be announced one by one. The layer is a size container so the rise is a
 * share of the stage height (`cqh`), whatever the stage's size.
 */
export function CinemaReactionLayer() {
  const reactions = useCinemaStore((s) => s.reactions);
  return (
    <div aria-hidden="true" className="cinema-reaction-layer pointer-events-none absolute inset-0 overflow-hidden z-[15]">
      {reactions.map((reaction) => (
        <span
          key={reaction.id}
          className="cinema-reaction absolute bottom-[12%] text-3xl leading-none select-none"
          style={{ left: `${reaction.leftPct}%`, ['--cinema-drift' as string]: `${reaction.driftPx}px` }}
        >
          {reaction.emoji}
        </span>
      ))}
    </div>
  );
}

/** The quick reaction row: one button per allowed emoji, sent over the LiveKit data channel. */
export function CinemaReactionBar({ className = '' }: { className?: string }) {
  const { t } = useTranslation('voice');
  return (
    <div role="group" aria-label={t('cinema.reactions.label')} className={`flex items-center gap-0.5 ${className}`}>
      {CINEMA_REACTIONS.map((emoji) => (
        <button
          key={emoji}
          type="button"
          onClick={() => sendCinemaReaction(getActiveRoom(), emoji)}
          className="w-8 h-8 rounded-full flex items-center justify-center text-lg leading-none hover:bg-interactive-hover active:scale-90 transition-transform motion-reduce:transition-none motion-reduce:active:scale-100"
          aria-label={t('cinema.reactions.send', { emoji })}
          title={t('cinema.reactions.send', { emoji })}
        >
          {emoji}
        </button>
      ))}
    </div>
  );
}

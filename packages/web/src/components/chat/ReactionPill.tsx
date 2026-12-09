import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { parseCustomEmojiToken, type Reaction } from '@backspace/shared';
import { useFormatters } from '../../i18n/formatters';
import { useAuthStore } from '../../stores/authStore';
import { useSpaceStore } from '../../stores/spaceStore';
import { useUIStore } from '../../stores/uiStore';
import { useFloatingPosition } from '../../hooks/useFloatingPosition';
import { usePortalContainer } from '../../hooks/usePortalContainer';
import { getCanonicalUserView } from '../../utils/userViewLookup';
import { parseFederatedUsername } from '../../utils/identity';
import { isOwnReaction, reactionSentence, summarizeReactors } from './reactionSummary';
import { CustomEmoji } from './CustomEmoji';
import { isMotionReduced } from '../../utils/motion';
import { SparkleIcon } from '../ui/SparkleIcon';
import { subscribeSuperReactionBursts, takeSuperReactionBurst } from '../../utils/superReactionBursts';
import type { BurstIntensity } from './superReactionBurst';

/** Shortest gap between two hover bursts on one pill. */
const HOVER_BURST_THROTTLE_MS = 1500;

/**
 * Plays a burst at the pill. The animation lives in its own chunk, loaded on
 * the first burst; nothing is loaded or played when motion is reduced.
 */
function playBurst(anchor: HTMLElement | null, intensity: BurstIntensity): void {
  if (!anchor || isMotionReduced()) return;
  import('./superReactionBurst')
    .then(({ playSuperReactionBurst }) => playSuperReactionBurst(anchor, intensity))
    .catch(() => {
      // A failed chunk load costs only the animation; the pill is already drawn.
    });
}

/** A reaction's emoji: a custom emoji token drawn as its image, a Unicode emoji as text. */
function ReactionEmoji({ emoji }: { emoji: string }) {
  const custom = parseCustomEmojiToken(emoji);
  return custom ? <CustomEmoji id={custom.id} name={custom.name} /> : <>{emoji}</>;
}

interface ReactionPillProps {
  emoji: string;
  /** Every reaction on the message with this emoji and of this kind. */
  reactions: readonly Reaction[];
  onToggle: () => void;
  /** A super reaction pill: drawn with the animated ring and sparkle, and bursts. */
  burst?: boolean;
  /** The message the pill sits under; a super pill plays realtime bursts announced for it. */
  messageId?: string;
}

const SHOW_DELAY_MS = 300;
/** Longest name the tooltip prints before cutting it with an ellipsis. */
const MAX_NAME_CHARS = 32;

function truncateName(name: string): string {
  const chars = Array.from(name);
  return chars.length > MAX_NAME_CHARS ? `${chars.slice(0, MAX_NAME_CHARS - 1).join('')}…` : name;
}

/**
 * One reaction under a message: the emoji and its count, toggling the
 * current user's reaction on click. Hover or keyboard focus (not the focus a
 * mouse click leaves behind) shows who reacted in a `.glass` tooltip above
 * the pill, styled like the shared `Tooltip`; the same sentence is the
 * button's accessible description, so screen readers and touch users (who
 * get no hover tooltip) still have it. Escape closes it either way.
 *
 * Reactor names come from the reaction rows the message already carries
 * (every read path and the `reaction_added` event attach the reacting user),
 * routed through the cross-instance user views so a remote user shows their
 * home instance's name rather than a stub's.
 *
 * A super reaction pill (`burst`) is a separate pill from the normal one of
 * the same emoji: an animated gradient ring and a sparkle mark it, its tooltip
 * and description say it is a super reaction, a super reaction added in real
 * time plays a burst at it, and hovering it plays a small one (throttled).
 * With reduced motion the ring holds still and no burst plays.
 */
export function ReactionPill({ emoji, reactions, onToggle, burst = false, messageId }: ReactionPillProps) {
  const { t } = useTranslation(['chat', 'common']);
  const fmt = useFormatters();
  const currentUser = useAuthStore((s) => s.user);
  const isMobile = useUIStore((s) => s.isMobile);
  const descriptionId = useId();
  const [open, setOpen] = useState(false);
  // A show is scheduled but its delay has not run out yet.
  const [pending, setPending] = useState(false);
  const showTimerRef = useRef<ReturnType<typeof setTimeout>>();
  const anchorRef = useRef<HTMLButtonElement>(null);
  const floatingRef = useRef<HTMLDivElement>(null);
  const portalContainer = usePortalContainer();
  const tooltipOpen = open && !isMobile;
  const { style } = useFloatingPosition(anchorRef, floatingRef, {
    placement: 'top',
    offset: 8,
    enabled: tooltipOpen,
  });

  useEffect(() => () => clearTimeout(showTimerRef.current), []);

  // Realtime bursts: a super reaction added while this pill is on screen,
  // whether the pill already existed or the add created it (see
  // utils/superReactionBursts.ts). Reactions loaded with the message never
  // announce, so they never play.
  useEffect(() => {
    if (!burst || !messageId) return;
    const play = () => {
      if (takeSuperReactionBurst(messageId, emoji)) playBurst(anchorRef.current, 'full');
    };
    play();
    return subscribeSuperReactionBursts(messageId, emoji, play);
  }, [burst, messageId, emoji]);

  const lastHoverBurstRef = useRef(0);
  const hoverBurst = () => {
    if (!burst) return;
    const now = Date.now();
    if (now - lastHoverBurstRef.current < HOVER_BURST_THROTTLE_MS) return;
    lastHoverBurstRef.current = now;
    playBurst(anchorRef.current, 'gentle');
  };

  const mine = reactions.some((r) => isOwnReaction(r, currentUser));

  const nameOf = (reaction: Reaction): string => {
    const user = reaction.user
      ?? useSpaceStore.getState().members.find((m) => m.userId === reaction.userId)?.user;
    if (!user) return t('common:states.unknown');
    const view = getCanonicalUserView(user);
    return truncateName(view.displayName || parseFederatedUsername(view.username).baseName);
  };

  const summary = summarizeReactors(reactions, (r) => isOwnReaction(r, currentUser), nameOf);
  const sentence = reactionSentence(summary, t, fmt);
  const superLabel = t('chat:message.reactions.superLabel');
  const description = burst ? `${superLabel}. ${sentence.text}` : sentence.text;
  const before = sentence.text.slice(0, sentence.namesStart);
  const names = sentence.text.slice(sentence.namesStart, sentence.namesStart + sentence.namesLength);
  const after = sentence.text.slice(sentence.namesStart + sentence.namesLength);

  const show = () => {
    clearTimeout(showTimerRef.current);
    setPending(true);
    showTimerRef.current = setTimeout(() => {
      setPending(false);
      setOpen(true);
    }, SHOW_DELAY_MS);
  };
  const hide = () => {
    clearTimeout(showTimerRef.current);
    setPending(false);
    setOpen(false);
  };

  // Escape dismisses the tooltip however it opened (WCAG 1.4.13), and cancels
  // one still waiting out its delay. A hovered pill does not have focus, so
  // its own keydown never sees the key; listen on the document while a show
  // is pending or the tooltip is open. It stays closed until the pointer or
  // focus leaves and comes back.
  const escapeArmed = pending || tooltipOpen;
  useEffect(() => {
    if (!escapeArmed) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      clearTimeout(showTimerRef.current);
      setPending(false);
      setOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [escapeArmed]);

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        onClick={onToggle}
        onMouseEnter={() => {
          show();
          hoverBurst();
        }}
        onMouseLeave={hide}
        onFocus={(e) => {
          if (e.currentTarget.matches(':focus-visible')) show();
        }}
        onBlur={hide}
        aria-pressed={mine}
        aria-describedby={descriptionId}
        data-super-reaction={burst ? 'true' : undefined}
        className={`glass-pill flex items-center gap-1.5 rounded-full h-6 px-2 text-[13px] leading-none cursor-pointer transition-[background-color,border-color,transform] duration-[120ms] ease-out active:scale-95 motion-reduce:active:scale-100 ${
          mine ? 'glass-pill-mine' : ''
        } ${burst ? 'reaction-pill-super' : ''}`}
      >
        <span className="text-[14px] leading-none" data-reaction-emoji><ReactionEmoji emoji={emoji} /></span>
        <span className={`text-meta font-semibold tabular-nums ${mine ? 'text-accent-amber' : 'text-txt-secondary'}`}>
          {fmt.formatNumber(reactions.length)}
        </span>
        {burst && <SparkleIcon size={11} className="reaction-pill-sparkle -ml-0.5" />}
      </button>
      <span id={descriptionId} className="sr-only">{description}</span>
      {tooltipOpen && createPortal(
        <div
          ref={floatingRef}
          role="tooltip"
          style={style}
          className="glass rounded-md px-2.5 py-1.5 flex items-center gap-2 max-w-[360px] pointer-events-none animate-fade-in"
        >
          <span className="text-[16px] leading-none flex-shrink-0"><ReactionEmoji emoji={emoji} /></span>
          <span className="flex flex-col min-w-0">
            {burst && (
              <span className="reaction-super-label flex items-center gap-1 text-[11px] leading-[14px] font-semibold uppercase tracking-wide">
                <SparkleIcon size={10} />
                {superLabel}
              </span>
            )}
            <span className="text-[13px] leading-[18px] text-txt-secondary [overflow-wrap:anywhere]">
              {before}
              <span className="font-medium text-txt-primary">{names}</span>
              {after}
            </span>
          </span>
        </div>,
        portalContainer,
      )}
    </>
  );
}

import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import type { SpaceEvent } from '@backspace/shared';
import { useChannelEvents } from '../../stores/eventStore';
import { useUIStore } from '../../stores/uiStore';
import { useVoiceStore } from '../../stores/voiceStore';
import { useFormatters } from '../../i18n/formatters';
import { useSharedSecondBeat } from '../../hooks/useSharedSecondBeat';
import { joinSessionChannel, sessionPhase } from '../../utils/spaceEventActions';

interface VoiceChannelEventBadgeProps {
  spaceId: string;
  channelId: string;
  /** The viewer may connect to the channel (CONNECT at channel scope). */
  canConnect: boolean;
  /** Extra classes for the row, so the desktop and phone lists can indent it their way. */
  className?: string;
}

/**
 * Under a voice channel: the session that is live there, or the next one
 * starting within the reminder window, with a one-click Join. Renders
 * nothing (and subscribes to no clock) when the channel has no session.
 */
export function VoiceChannelEventBadge({ spaceId, channelId, canConnect, className = '' }: VoiceChannelEventBadgeProps) {
  const events = useChannelEvents(spaceId, channelId);
  if (events.length === 0) return null;
  return <ActiveSessionRow spaceId={spaceId} channelId={channelId} events={events} canConnect={canConnect} className={className} />;
}

function ActiveSessionRow({
  spaceId,
  channelId,
  events,
  canConnect,
  className,
}: {
  spaceId: string;
  channelId: string;
  events: SpaceEvent[];
  canConnect: boolean;
  className: string;
}) {
  const { t } = useTranslation(['spaces']);
  const { formatRelativeTime } = useFormatters();
  const navigate = useNavigate();
  const openModal = useUIStore((s) => s.openModal);
  const inThisChannel = useVoiceStore((s) => s.currentVoiceChannelId === channelId && s.voiceConnectionStatus !== 'disconnected');
  const now = useSharedSecondBeat();

  const active = events
    .map((event) => ({ event, phase: sessionPhase(event, now) }))
    .find(({ phase }) => phase === 'live' || phase === 'soon');
  if (!active) return null;
  const { event, phase } = active;
  const live = phase === 'live';

  return (
    <div className={`flex items-center gap-1.5 min-w-0 ${className}`}>
      <button
        type="button"
        onClick={() => openModal('spaceEvents', { spaceId })}
        className={`glass-pill flex-1 min-w-0 flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium text-left transition-colors hover:bg-interactive-hover ${
          live ? 'text-accent-rose' : 'text-accent-amber'
        }`}
        aria-label={t('spaces:events.badge.openLabel', { title: event.title })}
      >
        <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${live ? 'bg-accent-rose animate-pulse motion-reduce:animate-none' : 'bg-accent-amber'}`} aria-hidden="true" />
        <span className="font-semibold uppercase tracking-wide flex-shrink-0">
          {live ? t('spaces:events.badge.live') : t('spaces:events.badge.soon', { relative: formatRelativeTime(event.startsAt, new Date(now)) })}
        </span>
        <span className="truncate text-txt-secondary">{event.title}</span>
      </button>
      {canConnect && !inThisChannel && (
        <button
          type="button"
          onClick={() => joinSessionChannel(spaceId, channelId, navigate)}
          className="btn-primary flex-shrink-0 px-2 py-0.5 rounded-full text-[11px]"
          aria-label={t('spaces:events.badge.joinLabel', { title: event.title })}
        >
          {t('spaces:events.badge.join')}
        </button>
      )}
    </div>
  );
}

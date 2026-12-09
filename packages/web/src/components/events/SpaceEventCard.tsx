import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import type { SpaceEvent, SpaceEventRsvpStatus } from '@backspace/shared';
import { SPACE_EVENT_RSVP_STATUSES } from '@backspace/shared/src/constants';
import { useFormatters } from '../../i18n/formatters';
import { describeError } from '../../i18n/errors';
import { useEventStore } from '../../stores/eventStore';
import { useUIStore } from '../../stores/uiStore';
import { hasPermissionBit, PermissionBits } from '../../utils/permissions';
import { joinSessionChannel, sessionPhase } from '../../utils/spaceEventActions';
import { ConfirmDialog } from '../ui/ConfirmDialog';

const RSVP_LABEL_KEYS = {
  going: 'spaces:events.rsvp.going',
  maybe: 'spaces:events.rsvp.maybe',
  declined: 'spaces:events.rsvp.declined',
} as const;

const RSVP_ACTIVE_CLASSES: Record<SpaceEventRsvpStatus, string> = {
  going: 'bg-accent-mint/20 text-accent-mint ring-1 ring-accent-mint/40',
  maybe: 'bg-accent-amber/20 text-accent-amber ring-1 ring-accent-amber/40',
  declined: 'bg-accent-rose/15 text-accent-rose ring-1 ring-accent-rose/40',
};

interface SpaceEventCardProps {
  event: SpaceEvent;
  /** The channel's name in the open space, or null when it is not loaded. */
  channelName: string | null;
  /** The viewer's `myPermissions` on the channel, from the space's own instance. */
  channelPermissions: string | undefined;
  now: number;
}

/**
 * One scheduled session in the Agenda: when, where, who is coming, the
 * viewer's own answer, and the manage actions the space's instance says the
 * viewer has (`canManage`).
 */
export function SpaceEventCard({ event, channelName, channelPermissions, now }: SpaceEventCardProps) {
  const { t } = useTranslation(['spaces', 'common']);
  const { formatScheduleDateTime, formatTime, formatRelativeTime } = useFormatters();
  const navigate = useNavigate();
  const setRsvp = useEventStore((s) => s.setRsvp);
  const cancelEvent = useEventStore((s) => s.cancelEvent);
  const openModal = useUIStore((s) => s.openModal);
  const [rsvpPending, setRsvpPending] = useState<SpaceEventRsvpStatus | 'clear' | null>(null);
  const [rsvpError, setRsvpError] = useState('');
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState('');

  const phase = sessionPhase(event, now);
  const canConnect = hasPermissionBit(channelPermissions, PermissionBits.CONNECT);
  const hostName = event.creator?.displayName || event.creator?.username || null;

  const answer = async (status: SpaceEventRsvpStatus) => {
    const next = event.myRsvp === status ? null : status;
    setRsvpPending(next ?? 'clear');
    setRsvpError('');
    try {
      await setRsvp(event.spaceId, event.id, next);
    } catch (err) {
      setRsvpError(describeError(err) || t('spaces:events.rsvp.failed'));
    } finally {
      setRsvpPending(null);
    }
  };

  const confirmCancelSession = async () => {
    setCancelling(true);
    setCancelError('');
    try {
      await cancelEvent(event.spaceId, event.id);
      setConfirmCancel(false);
    } catch (err) {
      setCancelError(describeError(err) || t('spaces:events.cancelFailed'));
      setConfirmCancel(false);
    } finally {
      setCancelling(false);
    }
  };

  return (
    <article
      className={`rounded-xl bg-surface-channel/70 border p-4 ${
        phase === 'live'
          ? 'border-accent-rose/40 shadow-[0_0_24px_rgb(var(--notification)/0.12)]'
          : phase === 'soon'
            ? 'border-marquee/40 shadow-[0_0_24px_rgb(var(--marquee)/0.08)]'
            : 'border-beam/[0.08]'
      }`}
      aria-label={event.title}
    >
      <header className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            {phase === 'live' && (
              <span className="label-caps glass-pill inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-accent-rose">
                <span className="w-1.5 h-1.5 rounded-full bg-accent-rose animate-pulse motion-reduce:animate-none" aria-hidden="true" />
                {t('spaces:events.live')}
              </span>
            )}
            {phase === 'soon' && (
              <span className="glass-pill inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums text-accent-amber">
                {t('spaces:events.startsRelative', { relative: formatRelativeTime(event.startsAt, new Date(now)) })}
              </span>
            )}
            <h3 className="font-display text-heading font-semibold text-txt-primary truncate">{event.title}</h3>
          </div>
          <p className="mt-1 text-xs text-txt-secondary tabular-nums">
            <time dateTime={new Date(event.startsAt).toISOString()}>{formatScheduleDateTime(event.startsAt, new Date(now))}</time>
            {event.endsAt !== null && (
              <span className="text-txt-tertiary">
                {' · '}
                {t('spaces:events.until', { time: formatTime(event.endsAt) })}
              </span>
            )}
          </p>
          <p className="mt-0.5 text-xs text-txt-tertiary flex items-center gap-1 min-w-0">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" className="flex-shrink-0" aria-hidden="true">
              <path d="M11 5L6 9H2V15H6L11 19V5ZM15.54 8.46C16.48 9.4 17 10.67 17 12S16.48 14.6 15.54 15.54L14.12 14.12C14.69 13.55 15 12.79 15 12S14.69 10.45 14.12 9.88L15.54 8.46Z" />
            </svg>
            <span className="truncate">{t('spaces:events.inChannel', { channel: channelName ?? t('spaces:events.unknownChannel') })}</span>
            {hostName && (
              <span className="truncate">
                {' · '}
                {t('spaces:events.hostedBy', { name: hostName })}
              </span>
            )}
          </p>
        </div>
        {(phase === 'live' || phase === 'soon') && canConnect && (
          <button
            type="button"
            onClick={() => joinSessionChannel(event.spaceId, event.channelId, navigate)}
            className="btn-primary flex-shrink-0 px-3.5 py-1.5 rounded-full text-xs"
            title={t('spaces:events.joinChannel')}
          >
            {t('spaces:events.join')}
          </button>
        )}
      </header>

      {event.description && (
        <p className="mt-2 text-sm text-txt-message whitespace-pre-wrap break-words">{event.description}</p>
      )}

      <div className="mt-3 flex items-center gap-3 text-xs text-txt-tertiary tabular-nums flex-wrap">
        <span className="text-accent-mint">{t('spaces:events.counts.going', { count: event.rsvpCounts.going })}</span>
        <span className="text-accent-amber">{t('spaces:events.counts.maybe', { count: event.rsvpCounts.maybe })}</span>
        <span>{t('spaces:events.counts.declined', { count: event.rsvpCounts.declined })}</span>
      </div>

      <div className="mt-2 flex items-center gap-2 flex-wrap">
        <span className="text-xs text-txt-secondary mr-1" id={`rsvp-label-${event.id}`}>{t('spaces:events.rsvp.label')}</span>
        <div className="flex items-center gap-1.5" role="group" aria-labelledby={`rsvp-label-${event.id}`}>
          {SPACE_EVENT_RSVP_STATUSES.map((status) => {
            const selected = event.myRsvp === status;
            return (
              <button
                key={status}
                type="button"
                aria-pressed={selected}
                disabled={rsvpPending !== null}
                onClick={() => answer(status)}
                title={selected ? t('spaces:events.rsvp.selectedHint') : undefined}
                className={`px-2.5 py-1 rounded-full text-xs font-medium transition-colors disabled:opacity-60 ${
                  selected ? RSVP_ACTIVE_CLASSES[status] : 'bg-surface-input text-txt-secondary hover:text-txt-primary hover:bg-interactive-hover'
                }`}
              >
                {t(RSVP_LABEL_KEYS[status])}
              </button>
            );
          })}
        </div>
        {event.canManage && (
          <div className="ml-auto flex items-center gap-1">
            <button
              type="button"
              onClick={() => openModal('spaceEventEditor', { spaceId: event.spaceId, eventId: event.id })}
              className="px-2.5 py-1 rounded-full text-xs text-txt-secondary hover:text-txt-primary hover:bg-interactive-hover transition-colors"
            >
              {t('spaces:events.edit')}
            </button>
            <button
              type="button"
              onClick={() => setConfirmCancel(true)}
              className="px-2.5 py-1 rounded-full text-xs text-txt-danger hover:bg-accent-rose/10 transition-colors"
            >
              {t('spaces:events.cancel')}
            </button>
          </div>
        )}
      </div>

      {(rsvpError || cancelError) && (
        <p className="mt-2 text-xs text-txt-danger" role="alert">{rsvpError || cancelError}</p>
      )}

      <ConfirmDialog
        isOpen={confirmCancel}
        onClose={() => { if (!cancelling) setConfirmCancel(false); }}
        onConfirm={confirmCancelSession}
        title={t('spaces:events.cancelConfirm.title')}
        description={t('spaces:events.cancelConfirm.description', { title: event.title })}
        confirmLabel={t('spaces:events.cancelConfirm.confirm')}
        variant="danger"
        loading={cancelling}
      />
    </article>
  );
}

import { useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { Channel, SpaceEvent } from '@backspace/shared';
import { Modal } from '../ui/Modal';
import { LoadingSpinner } from '../ui/LoadingSpinner';
import { EmptyState } from '../ui/EmptyState';
import { useUIStore } from '../../stores/uiStore';
import { useSpaceStore } from '../../stores/spaceStore';
import { isEventUpcoming, useEventStore, useSpaceEventsEntry, type SpaceEventsStatus } from '../../stores/eventStore';
import { describeError } from '../../i18n/errors';
import { useSharedSecondBeat } from '../../hooks/useSharedSecondBeat';
import { schedulableVoiceChannels } from '../../utils/spaceEventActions';
import { SpaceEventCard } from './SpaceEventCard';

/**
 * The Agenda of the open space: its upcoming and live scheduled sessions,
 * soonest first, each with RSVP buttons, plus "Schedule a session" for a
 * viewer who holds MANAGE_EVENTS on some voice channel. Requests go to the
 * space's own instance (eventStore), so a remote space's Agenda reads and
 * writes there.
 */
export function SpaceEventsModal() {
  const { t } = useTranslation(['spaces', 'common']);
  const activeModal = useUIStore((s) => s.activeModal);
  const modalData = useUIStore((s) => s.modalData);
  const closeModal = useUIStore((s) => s.closeModal);
  const openModal = useUIStore((s) => s.openModal);
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId);
  const channels = useSpaceStore((s) => s.channels);
  const channelPermissions = useSpaceStore((s) => s.channelPermissions);
  const loadSpaceEvents = useEventStore((s) => s.loadSpaceEvents);

  const isOpen = activeModal === 'spaceEvents';
  const spaceId = typeof modalData.spaceId === 'string' ? modalData.spaceId : currentSpaceId;
  const entry = useSpaceEventsEntry(isOpen ? spaceId : null);

  useEffect(() => {
    if (isOpen && spaceId) void loadSpaceEvents(spaceId);
  }, [isOpen, spaceId, loadSpaceEvents]);

  if (!isOpen || !spaceId) return null;
  return (
    <Modal isOpen onClose={closeModal} title={t('spaces:events.title')} maxWidth="max-w-xl" mobileStyle="fullscreen">
      <AgendaBody
        isOpenSpace={spaceId === currentSpaceId}
        entryStatus={entry?.status ?? 'idle'}
        entryError={entry?.error ?? null}
        events={entry?.events ?? []}
        channels={channels}
        channelPermissions={channelPermissions}
        onRetry={() => void loadSpaceEvents(spaceId)}
        onCreate={() => openModal('spaceEventEditor', { spaceId })}
      />
    </Modal>
  );
}

interface AgendaBodyProps {
  /** The channel list and permissions in spaceStore belong to this space. */
  isOpenSpace: boolean;
  entryStatus: SpaceEventsStatus;
  entryError: unknown;
  events: SpaceEvent[];
  channels: Channel[];
  channelPermissions: Map<string, string>;
  onRetry: () => void;
  onCreate: () => void;
}

function AgendaBody({ isOpenSpace, entryStatus, entryError, events, channels, channelPermissions, onRetry, onCreate }: AgendaBodyProps) {
  const { t } = useTranslation(['spaces', 'common']);
  // The live badges and "starts in" labels move with the clock.
  const now = useSharedSecondBeat();
  const upcoming = useMemo(() => events.filter((e) => isEventUpcoming(e, now)), [events, now]);
  const canCreate = isOpenSpace && schedulableVoiceChannels(channels, channelPermissions).length > 0;
  const channelNames = useMemo(() => new Map(channels.map((c) => [c.id, c.name])), [channels]);

  const createButton = canCreate ? (
    <button
      type="button"
      onClick={onCreate}
      className="btn-primary px-3.5 py-1.5 rounded-full text-sm"
    >
      <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
        <path d="M8 2a.75.75 0 01.75.75v4.5h4.5a.75.75 0 010 1.5h-4.5v4.5a.75.75 0 01-1.5 0v-4.5h-4.5a.75.75 0 010-1.5h4.5v-4.5A.75.75 0 018 2z" />
      </svg>
      {t('spaces:events.create')}
    </button>
  ) : null;

  if (entryStatus === 'unsupported') {
    return <p className="py-8 text-center text-sm text-txt-secondary">{t('spaces:events.unsupported')}</p>;
  }

  if (entryStatus === 'error' && upcoming.length === 0) {
    return (
      <div className="py-8 flex flex-col items-center gap-3 text-center" role="alert">
        <p className="text-sm text-txt-danger">{describeError(entryError) || t('spaces:events.loadFailed')}</p>
        <button
          type="button"
          onClick={onRetry}
          className="btn-quiet px-3.5 py-1.5 rounded-full bg-surface-input text-sm"
        >
          {t('spaces:events.retry')}
        </button>
      </div>
    );
  }

  if ((entryStatus === 'loading' || entryStatus === 'idle') && upcoming.length === 0) {
    return (
      <div className="py-10 flex flex-col items-center gap-3" role="status" aria-label={t('spaces:events.loading')}>
        <LoadingSpinner size={28} />
        <span className="text-xs text-txt-tertiary">{t('spaces:events.loading')}</span>
      </div>
    );
  }

  if (upcoming.length === 0) {
    return (
      <EmptyState
        icon={(
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M3.375 19.5h17.25m-17.25 0a1.125 1.125 0 01-1.125-1.125M3.375 19.5h1.5C5.496 19.5 6 18.996 6 18.375m-3.75.125v-1.5c0-.621.504-1.125 1.125-1.125m17.25 3.75h-1.5m1.5 0c.621 0 1.125-.504 1.125-1.125m-1.125 1.125v-1.5c0-.621-.504-1.125-1.125-1.125m0 3.75h-1.5A1.125 1.125 0 0118 18.375M3.375 4.5h17.25m-17.25 0c-.621 0-1.125.504-1.125 1.125M3.375 4.5h1.5C5.496 4.5 6 5.004 6 5.625m14.625-1.125h-1.5m1.5 0c.621 0 1.125.504 1.125 1.125m0 0v1.5c0 .621-.504 1.125-1.125 1.125M6 18.375V5.625m0 12.75v-1.5c0-.621.504-1.125 1.125-1.125h9.75c.621 0 1.125.504 1.125 1.125v1.5M6 5.625v1.5c0 .621.504 1.125 1.125 1.125h9.75C17.496 8.25 18 7.746 18 7.125v-1.5m0 12.75V5.625" />
          </svg>
        )}
        title={t('spaces:events.emptyTitle')}
        body={canCreate ? t('spaces:events.emptyBodyCanCreate') : t('spaces:events.emptyBody')}
        action={createButton}
      />
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {createButton && <div className="flex justify-end">{createButton}</div>}
      <ul className="flex flex-col gap-2.5">
        {upcoming.map((event) => (
          <li key={event.id}>
            <SpaceEventCard
              event={event}
              channelName={isOpenSpace ? channelNames.get(event.channelId) ?? null : null}
              channelPermissions={isOpenSpace ? channelPermissions.get(event.channelId) : undefined}
              now={now}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}

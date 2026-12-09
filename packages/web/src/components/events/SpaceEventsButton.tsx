import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useUIStore } from '../../stores/uiStore';
import { useEventStore, useSpaceEventsEntry } from '../../stores/eventStore';
import { useSharedSecondBeat } from '../../hooks/useSharedSecondBeat';
import { sessionPhase } from '../../utils/spaceEventActions';

interface SpaceEventsButtonProps {
  spaceId: string;
  className?: string;
}

/**
 * The Events (Agenda) entry in a space's header. Mounting it loads the
 * space's sessions from its own instance, which also feeds the live and
 * starting-soon badges on the voice channels; a dot marks a session that is
 * live or starts within the reminder window.
 */
export function SpaceEventsButton({ spaceId, className = '' }: SpaceEventsButtonProps) {
  const { t } = useTranslation(['spaces']);
  const openModal = useUIStore((s) => s.openModal);
  const loadSpaceEvents = useEventStore((s) => s.loadSpaceEvents);
  const entry = useSpaceEventsEntry(spaceId);

  useEffect(() => {
    void loadSpaceEvents(spaceId);
  }, [spaceId, loadSpaceEvents]);

  const events = entry?.events ?? [];
  return (
    <button
      type="button"
      onClick={() => openModal('spaceEvents', { spaceId })}
      className={`relative flex items-center justify-center text-txt-tertiary hover:text-txt-primary transition-all flex-shrink-0 ${className}`}
      title={t('spaces:events.headerButton')}
      aria-label={t('spaces:events.headerButton')}
    >
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} aria-hidden="true">
        <path strokeLinecap="round" strokeLinejoin="round" d="M6.75 3v2.25M17.25 3v2.25M3 18.75V7.5a2.25 2.25 0 012.25-2.25h13.5A2.25 2.25 0 0121 7.5v11.25m-18 0A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75m-18 0v-7.5A2.25 2.25 0 015.25 9h13.5A2.25 2.25 0 0121 11.25v7.5" />
      </svg>
      {events.length > 0 && <ActiveSessionDot events={events} />}
    </button>
  );
}

/** Split out so only a space with sessions subscribes to the clock. */
function ActiveSessionDot({ events }: { events: { startsAt: number; endsAt: number | null; cancelledAt: number | null }[] }) {
  const { t } = useTranslation(['spaces']);
  const now = useSharedSecondBeat();
  const phases = events.map((e) => sessionPhase(e, now));
  const live = phases.includes('live');
  const soon = phases.includes('soon');
  if (!live && !soon) return null;
  return (
    <span
      className={`absolute top-2 right-1.5 w-2 h-2 rounded-full ring-2 ring-surface-channel ${live ? 'bg-accent-rose' : 'bg-accent-amber'}`}
      role="img"
      aria-label={t('spaces:events.headerButtonLive')}
    />
  );
}

import { useTranslation } from 'react-i18next';
import { useCinemaStore } from '../../../stores/cinemaStore';

/**
 * Turns "Sala escura" (dark room) on or off. The choice is the persisted
 * preference itself, so it carries over to the next watch party or focused
 * screen share, and Appearance settings show the same switch.
 */
export function DarkRoomToggle({ className = '' }: { className?: string }) {
  const { t } = useTranslation('voice');
  const darkRoom = useCinemaStore((s) => s.darkRoom);
  const toggleDarkRoom = useCinemaStore((s) => s.toggleDarkRoom);
  const label = darkRoom ? t('cinema.darkRoom.disable') : t('cinema.darkRoom.enable');
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        toggleDarkRoom();
      }}
      aria-pressed={darkRoom}
      aria-label={label}
      title={label}
      className={`control-btn h-9 px-3 gap-1.5 text-xs font-semibold ${darkRoom ? 'control-btn-on' : ''} ${className}`}
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M12 3a9 9 0 1 0 9 9c0-.46-.04-.92-.1-1.36A5.39 5.39 0 0 1 12.36 3.1 9.3 9.3 0 0 0 12 3z" />
      </svg>
      <span className="hidden desktop:inline">{t('cinema.darkRoom.label')}</span>
    </button>
  );
}

import { useTranslation } from 'react-i18next';
import { Toggle } from '../../ui/Toggle';
import { useCinemaStore } from '../../../stores/cinemaStore';

/**
 * The dark room ("Sala escura") preference. A presentation choice of this
 * browser or app, so it lives in Appearance and in local storage
 * (`backspace-cinema`); the same switch sits on every cinema stage.
 */
export function DarkRoomSection() {
  const { t } = useTranslation('settings');
  const darkRoom = useCinemaStore((s) => s.darkRoom);
  const setDarkRoom = useCinemaStore((s) => s.setDarkRoom);
  return (
    <div>
      <span className="label-caps block text-txt-tertiary mb-1.5">
        {t('darkRoom.label')}
      </span>
      <div className="rounded-lg bg-white/[0.03] border border-white/[0.04] p-3.5 flex items-center gap-4">
        <p className="text-xs text-txt-tertiary flex-1">{t('darkRoom.description')}</p>
        <Toggle enabled={darkRoom} onChange={setDarkRoom} ariaLabel={t('darkRoom.toggle')} />
      </div>
    </div>
  );
}

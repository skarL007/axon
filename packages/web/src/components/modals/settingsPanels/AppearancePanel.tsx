import { useTranslation } from 'react-i18next';
import { LanguageSection } from './LanguageSection';
import { InterfaceScaleSection } from './InterfaceScaleSection';
import { ThemeSection } from './ThemeSection';
import { MotionSection } from './MotionSection';
import { DarkRoomSection } from './DarkRoomSection';
import { Toggle } from '../../ui/Toggle';
import { useResourceMonitorStore } from '../../../stores/resourceMonitorStore';
import { isElectron } from '../../../platform/platform';

/**
 * Presentation preferences that belong to this browser or app rather than to
 * the account: they are stored locally and they apply on the login screen,
 * before there is an account at all.
 */
export function AppearancePanel() {
  const { t } = useTranslation(['settings']);
  const monitorEnabled = useResourceMonitorStore((s) => s.enabled);
  const setMonitorEnabled = useResourceMonitorStore((s) => s.setEnabled);

  return (
    <div className="space-y-5">
      <h2 className="text-title font-semibold text-txt-primary mb-6">{t('settings:appearance.title')}</h2>
      <LanguageSection />
      <ThemeSection />
      <MotionSection />
      <InterfaceScaleSection />
      <DarkRoomSection />
      {!isElectron() && (
        <div className="rounded-lg bg-white/[0.03] border border-white/[0.04] p-3.5">
          <div className="flex items-center justify-between py-0.5">
            <div className="flex-1 mr-4">
              <div className="text-sm text-txt-primary">{t('settings:monitor.settings.label')}</div>
              <div className="text-xs text-txt-tertiary mt-0.5">
                {t('settings:monitor.settings.browserDescription')}
              </div>
            </div>
            <Toggle
              enabled={monitorEnabled}
              onChange={setMonitorEnabled}
              ariaLabel={t('settings:monitor.settings.label')}
            />
          </div>
        </div>
      )}
    </div>
  );
}

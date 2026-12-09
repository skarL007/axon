import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useStudyStore } from '../../stores/studyStore';
import { requestNotificationPermission } from '../../platform/notifications';
import { Toggle } from '../ui/Toggle';
import { StudyHudPicker } from './StudyRoomHud';
import type { StudySettings } from '../../study/studyModel';

type NumberKey = 'focusMinutes' | 'shortBreakMinutes' | 'longBreakMinutes' | 'roundsBeforeLongBreak' | 'dailyGoalMinutes' | 'streakMinimumMinutes';
type BoolKey = 'autoStartBreaks' | 'autoStartFocus' | 'chime' | 'notifications' | 'pureTime' | 'autoMuteInFocus' | 'shareStatus';

const NUMBERS: { key: NumberKey; min: number; max: number }[] = [
  { key: 'focusMinutes', min: 1, max: 240 },
  { key: 'shortBreakMinutes', min: 1, max: 60 },
  { key: 'longBreakMinutes', min: 1, max: 90 },
  { key: 'roundsBeforeLongBreak', min: 1, max: 12 },
  { key: 'dailyGoalMinutes', min: 10, max: 960 },
  { key: 'streakMinimumMinutes', min: 5, max: 480 },
];

const TOGGLES: BoolKey[] = ['autoStartBreaks', 'autoStartFocus', 'chime', 'notifications', 'pureTime', 'autoMuteInFocus', 'shareStatus'];

/** Timer lengths, goals and behaviour switches, collapsed by default. */
export function StudySettingsCard() {
  const { t } = useTranslation('study');
  const settings = useStudyStore((s) => s.settings);
  const updateSettings = useStudyStore((s) => s.updateSettings);
  const [open, setOpen] = useState(false);

  const setToggle = (key: BoolKey, value: boolean) => {
    if (key === 'notifications' && value) {
      void requestNotificationPermission().then((granted) => updateSettings({ notifications: granted }));
      return;
    }
    updateSettings({ [key]: value } as Partial<StudySettings>);
  };

  return (
    <section className="study-panel study-hud rounded-2xl bg-surface-channel border border-white/[0.05]" aria-labelledby="study-settings-title">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls="study-settings-body"
        className="w-full flex items-center justify-between p-5 text-left"
      >
        <h2 id="study-settings-title" className="text-base font-semibold text-txt-primary">{t('settings.title')}</h2>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" className={`text-txt-tertiary transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true">
          <path d="M7 10l5 5 5-5z" />
        </svg>
      </button>
      {open && (
        <div id="study-settings-body" className="px-5 pb-5 space-y-5">
          <div className="grid grid-cols-2 desktop:grid-cols-3 gap-3">
            {NUMBERS.map(({ key, min, max }) => (
              <label key={key} className="flex flex-col text-xs text-txt-tertiary">
                {t(`settings.${key}`)}
                <input
                  type="number"
                  min={min}
                  max={max}
                  value={settings[key]}
                  onChange={(e) => updateSettings({ [key]: Number(e.target.value) } as Partial<StudySettings>)}
                  className="input-standard mt-1 rounded-lg px-3 py-2 text-sm tabular-nums"
                />
              </label>
            ))}
          </div>
          <div className="space-y-1">
            {TOGGLES.map((key) => (
              <div key={key} className="flex items-center justify-between gap-3 py-1.5">
                <div className="min-w-0">
                  <div className="text-sm text-txt-primary">{t(`settings.${key}.label`)}</div>
                  <div className="text-[11px] text-txt-tertiary">{t(`settings.${key}.description`)}</div>
                </div>
                <Toggle enabled={settings[key]} onChange={(value) => setToggle(key, value)} ariaLabel={t(`settings.${key}.label`)} />
              </div>
            ))}
          </div>
          <div className={settings.chime ? '' : 'opacity-50'}>
            <div className="flex items-center justify-between mb-1.5">
              <label htmlFor="study-chime-volume" className="text-sm text-txt-primary">{t('settings.chimeVolume')}</label>
              <span className="text-xs text-txt-tertiary tabular-nums">{settings.chimeVolume}</span>
            </div>
            <input
              id="study-chime-volume"
              type="range"
              min={0}
              max={100}
              disabled={!settings.chime}
              value={settings.chimeVolume}
              onChange={(e) => updateSettings({ chimeVolume: Number(e.target.value) })}
              className="w-full accent-accent-primary"
            />
          </div>
          <div>
            <div className="label-caps text-txt-tertiary mb-2">{t('hud.title')}</div>
            <StudyHudPicker />
          </div>
        </div>
      )}
    </section>
  );
}

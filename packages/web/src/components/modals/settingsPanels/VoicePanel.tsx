import { useTranslation } from 'react-i18next';
import { useVoiceStore } from '../../../stores/voiceStore';
import { useUIStore } from '../../../stores/uiStore';
import { useFormatters } from '../../../i18n/formatters';
import { Toggle } from '../../ui/Toggle';
import { isCallMiniWindowSupported } from '../../../utils/callMiniWindow';
import { VideoSection } from './VideoSection';
import { CameraEffectsSection } from './CameraEffectsSection';
import { AudioInputSection } from './AudioInputSection';
import { AudioOutputSection } from './AudioOutputSection';

export function VoicePanel() {
  const { t } = useTranslation(['settings']);
  const f = useFormatters();
  const echoCancellation = useVoiceStore((s) => s.echoCancellation);
  const autoGainControl = useVoiceStore((s) => s.autoGainControl);
  const rnnoiseEnabled = useVoiceStore((s) => s.rnnoiseEnabled);
  const setEchoCancellation = useVoiceStore((s) => s.setEchoCancellation);
  const setAutoGainControl = useVoiceStore((s) => s.setAutoGainControl);
  const setRnnoiseEnabled = useVoiceStore((s) => s.setRnnoiseEnabled);
  const soundEffectVolume = useVoiceStore((s) => s.soundEffectVolume);
  const setSoundEffectVolume = useVoiceStore((s) => s.setSoundEffectVolume);
  const messageSoundAllChannels = useVoiceStore((s) => s.messageSoundAllChannels);
  const setMessageSoundAllChannels = useVoiceStore((s) => s.setMessageSoundAllChannels);
  const soundboardVolume = useVoiceStore((s) => s.soundboardVolume);
  const setSoundboardVolume = useVoiceStore((s) => s.setSoundboardVolume);
  const soundboardMuted = useVoiceStore((s) => s.soundboardMuted);
  const setSoundboardMuted = useVoiceStore((s) => s.setSoundboardMuted);
  const pipEnabled = useVoiceStore((s) => s.pipEnabled);
  const setPipEnabled = useVoiceStore((s) => s.setPipEnabled);
  const miniWindowOnLeave = useVoiceStore((s) => s.miniWindowOnLeave);
  const setMiniWindowOnLeave = useVoiceStore((s) => s.setMiniWindowOnLeave);
  const miniWindowSupported = isCallMiniWindowSupported();
  const duckEnabled = useVoiceStore((s) => s.streamAttenuationEnabled);
  const setDuckEnabled = useVoiceStore((s) => s.setStreamAttenuationEnabled);
  const duckStrength = useVoiceStore((s) => s.streamAttenuationStrength);
  const setDuckStrength = useVoiceStore((s) => s.setStreamAttenuationStrength);
  const duckOnSelf = useVoiceStore((s) => s.streamAttenuationOnSelf);
  const setDuckOnSelf = useVoiceStore((s) => s.setStreamAttenuationOnSelf);
  // The floating window is mounted only by the desktop layout (AppLayout), and
  // the mobile Voice settings screen renders this same panel, so the setting is
  // offered only where it has an effect.
  const isMobile = useUIStore((s) => s.isMobile);

  return (
    <div className="space-y-5">
      <h2 className="text-title font-semibold text-txt-primary mb-6">{t('settings:voice.title')}</h2>

      <AudioInputSection />
      <AudioOutputSection />

      <div>
        <div className="label-caps text-txt-tertiary mb-1.5">
          {t('settings:voice.volume.sectionTitle')}
        </div>
        <div className="rounded-lg bg-white/[0.03] border border-white/[0.04] p-3.5">
          <div className="py-1">
            <div className="flex items-center justify-between mb-2">
              <div className="text-sm text-txt-primary">{t('settings:voice.volume.soundEffects.label')}</div>
              <div className="text-xs text-txt-tertiary tabular-nums">{f.formatPercent(soundEffectVolume)}</div>
            </div>
            <input
              type="range"
              min={0}
              max={200}
              value={soundEffectVolume}
              onChange={(e) => setSoundEffectVolume(Number(e.target.value))}
              className="w-full h-1.5 rounded-full appearance-none cursor-pointer bg-surface-base [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:shadow-md"
              style={{
                background: `linear-gradient(to right, rgb(var(--accent-primary)) 0%, rgb(var(--accent-primary)) ${soundEffectVolume / 2}%, rgb(var(--interactive-muted)) ${soundEffectVolume / 2}%, rgb(var(--interactive-muted)) 100%)`,
              }}
            />
          </div>
          <div className="flex items-center justify-between py-2">
            <div className="flex-1 mr-4">
              <div className="text-sm text-txt-primary">{t('settings:voice.volume.messageSound.label')}</div>
              <div className="text-xs text-txt-tertiary">
                {t('settings:voice.volume.messageSound.description')}
              </div>
            </div>
            <Toggle
              enabled={messageSoundAllChannels}
              onChange={setMessageSoundAllChannels}
              ariaLabel={t('settings:voice.volume.messageSound.label')}
            />
          </div>
        </div>
      </div>

      <div>
        <div className="label-caps text-txt-tertiary mb-1.5">
          {t('settings:voice.soundboard.sectionTitle')}
        </div>
        <div className="rounded-lg bg-glass-highlight border border-glass-border p-3.5">
          <div className={`py-1 ${soundboardMuted ? 'opacity-50' : ''}`}>
            <div className="flex items-center justify-between mb-2">
              <label htmlFor="soundboard-volume" className="text-sm text-txt-primary">{t('settings:voice.soundboard.volume.label')}</label>
              <div className="text-xs text-txt-tertiary tabular-nums">{f.formatPercent(soundboardVolume)}</div>
            </div>
            <input
              id="soundboard-volume"
              type="range"
              min={0}
              max={100}
              value={soundboardVolume}
              disabled={soundboardMuted}
              onChange={(e) => setSoundboardVolume(Number(e.target.value))}
              className="w-full h-1.5 rounded-full appearance-none cursor-pointer disabled:cursor-not-allowed bg-surface-base [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-txt-primary [&::-webkit-slider-thumb]:shadow-md"
              style={{
                background: `linear-gradient(to right, rgb(var(--accent-primary)) 0%, rgb(var(--accent-primary)) ${soundboardVolume}%, rgb(var(--interactive-muted)) ${soundboardVolume}%, rgb(var(--interactive-muted)) 100%)`,
              }}
            />
            <div className="text-xs text-txt-tertiary mt-1.5">{t('settings:voice.soundboard.volume.description')}</div>
          </div>
          <div className="flex items-center justify-between py-2">
            <div className="flex-1 mr-4">
              <div className="text-sm text-txt-primary">{t('settings:voice.soundboard.mute.label')}</div>
              <div className="text-xs text-txt-tertiary">{t('settings:voice.soundboard.mute.description')}</div>
            </div>
            <Toggle
              enabled={soundboardMuted}
              onChange={setSoundboardMuted}
              ariaLabel={t('settings:voice.soundboard.mute.label')}
            />
          </div>
        </div>
      </div>

      <div>
        <div className="label-caps text-txt-tertiary mb-1.5">
          {t('settings:voice.streamDucking.sectionTitle')}
        </div>
        <div className="rounded-lg bg-white/[0.03] border border-white/[0.04] p-3.5">
          <div className="flex items-center justify-between py-2">
            <div className="flex-1 mr-4">
              <div className="text-sm text-txt-primary">{t('settings:voice.streamDucking.enabled.label')}</div>
              <div className="text-xs text-txt-tertiary">{t('settings:voice.streamDucking.enabled.description')}</div>
            </div>
            <Toggle
              enabled={duckEnabled}
              onChange={setDuckEnabled}
              ariaLabel={t('settings:voice.streamDucking.enabled.label')}
            />
          </div>
          <div className={`py-2 ${duckEnabled ? '' : 'opacity-50'}`}>
            <div className="flex items-center justify-between mb-2">
              <label htmlFor="stream-duck-strength" className="text-sm text-txt-primary">{t('settings:voice.streamDucking.strength.label')}</label>
              <div className="text-xs text-txt-tertiary tabular-nums">{f.formatPercent(duckStrength)}</div>
            </div>
            <input
              id="stream-duck-strength"
              type="range"
              min={0}
              max={100}
              step={5}
              value={duckStrength}
              disabled={!duckEnabled}
              onChange={(e) => setDuckStrength(Number(e.target.value))}
              className="w-full h-1.5 rounded-full appearance-none cursor-pointer disabled:cursor-not-allowed bg-surface-base [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-txt-primary [&::-webkit-slider-thumb]:shadow-md"
              style={{
                background: `linear-gradient(to right, rgb(var(--accent-primary)) 0%, rgb(var(--accent-primary)) ${duckStrength}%, rgb(var(--interactive-muted)) ${duckStrength}%, rgb(var(--interactive-muted)) 100%)`,
              }}
            />
            <div className="text-xs text-txt-tertiary mt-1.5">{t('settings:voice.streamDucking.strength.description')}</div>
          </div>
          <div className={`flex items-center justify-between py-2 ${duckEnabled ? '' : 'opacity-50'}`}>
            <div className="flex-1 mr-4">
              <div className="text-sm text-txt-primary">{t('settings:voice.streamDucking.onSelf.label')}</div>
              <div className="text-xs text-txt-tertiary">{t('settings:voice.streamDucking.onSelf.description')}</div>
            </div>
            <Toggle
              enabled={duckOnSelf}
              onChange={setDuckOnSelf}
              disabled={!duckEnabled}
              ariaLabel={t('settings:voice.streamDucking.onSelf.label')}
            />
          </div>
        </div>
      </div>

      {!isMobile && (
        <div>
          <div className="label-caps text-txt-tertiary mb-1.5">
            {t('settings:voice.pip.sectionTitle')}
          </div>
          <div className="rounded-lg bg-white/[0.03] border border-white/[0.04] p-3.5">
            <div className="flex items-center justify-between py-2">
              <div className="flex-1 mr-4">
                <div className="text-sm text-txt-primary">{t('settings:voice.pip.showOnSwitch.label')}</div>
                <div className="text-xs text-txt-tertiary">{t('settings:voice.pip.showOnSwitch.description')}</div>
              </div>
              <Toggle
                enabled={pipEnabled}
                onChange={setPipEnabled}
                ariaLabel={t('settings:voice.pip.showOnSwitch.label')}
              />
            </div>
            {miniWindowSupported && (
              <div className="flex items-center justify-between py-2">
                <div className="flex-1 mr-4">
                  <div className="text-sm text-txt-primary">{t('settings:voice.pip.miniWindowOnLeave.label')}</div>
                  <div className="text-xs text-txt-tertiary">{t('settings:voice.pip.miniWindowOnLeave.description')}</div>
                </div>
                <Toggle
                  enabled={miniWindowOnLeave}
                  onChange={setMiniWindowOnLeave}
                  ariaLabel={t('settings:voice.pip.miniWindowOnLeave.label')}
                />
              </div>
            )}
          </div>
        </div>
      )}

      <VideoSection />
      <CameraEffectsSection />

      <div>
        <div className="label-caps text-txt-tertiary mb-1.5">
          {t('settings:voice.processing.sectionTitle')}
        </div>
        <div className="rounded-lg bg-white/[0.03] border border-white/[0.04] p-3.5">
          <div className="flex items-center justify-between py-2">
            <div className="flex-1 mr-4">
              <div className="text-sm text-txt-primary">{t('settings:voice.processing.noiseSuppression.label')}</div>
              <div className="text-xs text-txt-tertiary">{t('settings:voice.processing.noiseSuppression.description')}</div>
            </div>
            <Toggle
              enabled={rnnoiseEnabled}
              onChange={setRnnoiseEnabled}
              ariaLabel={t('settings:voice.processing.noiseSuppression.label')}
            />
          </div>

          <div className="flex items-center justify-between py-2">
            <div className="flex-1 mr-4">
              <div className="text-sm text-txt-primary">{t('settings:voice.processing.echoCancellation.label')}</div>
              <div className="text-xs text-txt-tertiary">{t('settings:voice.processing.echoCancellation.description')}</div>
            </div>
            <Toggle
              enabled={echoCancellation}
              onChange={setEchoCancellation}
              ariaLabel={t('settings:voice.processing.echoCancellation.label')}
            />
          </div>

          <div className="flex items-center justify-between py-2">
            <div className="flex-1 mr-4">
              <div className="text-sm text-txt-primary">{t('settings:voice.processing.autoGain.label')}</div>
              <div className="text-xs text-txt-tertiary">{t('settings:voice.processing.autoGain.description')}</div>
            </div>
            <Toggle
              enabled={autoGainControl}
              onChange={setAutoGainControl}
              ariaLabel={t('settings:voice.processing.autoGain.label')}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

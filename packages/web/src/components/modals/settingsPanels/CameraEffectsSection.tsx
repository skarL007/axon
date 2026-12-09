import { useTranslation } from 'react-i18next';
import { CAMERA_EFFECTS, useCameraEffectsStore } from '../../../stores/cameraEffectsStore';
import { useVoiceStore } from '../../../stores/voiceStore';

export function CameraEffectsSection() {
  const { t } = useTranslation('settings');
  const effect = useCameraEffectsStore(s => s.effect);
  const setEffect = useCameraEffectsStore(s => s.setEffect);
  const isCameraOn = useVoiceStore(s => s.isCameraOn);
  return (
    <fieldset>
      <legend className="label-caps text-txt-category mb-2">{t('cameraEffects.label')}</legend>
      <p className="text-xs text-txt-secondary mb-3">{t('cameraEffects.description')}</p>
      <div className="grid grid-cols-2 gap-3">
        {CAMERA_EFFECTS.map(value => (
          <label key={value} className={`relative rounded-lg border p-3 ${effect === value ? 'border-focus bg-interactive-selected' : 'border-border-hard bg-surface-channel'} ${isCameraOn ? 'opacity-60' : 'cursor-pointer'}`}>
            <input type="radio" name="camera-effect" value={value} checked={effect === value} disabled={isCameraOn} onChange={() => setEffect(value)} className="absolute top-3 right-3 accent-accent-primary" />
            <span aria-hidden="true" className="block h-16 mb-2 rounded bg-surface-elevated" style={value === 'city' || value === 'studio' ? { backgroundImage: `url(/backgrounds/${value}.svg)`, backgroundSize: 'cover', backgroundPosition: 'center' } : undefined} />
            <span className="block text-sm text-txt-primary">{t(`cameraEffects.options.${value}`)}</span>
          </label>
        ))}
      </div>
      {isCameraOn && <p className="text-xs text-txt-warning mt-2">{t('cameraEffects.cameraOn')}</p>}
    </fieldset>
  );
}

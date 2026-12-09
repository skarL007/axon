import { useTranslation } from 'react-i18next';
import { useMotionStore } from '../../../stores/motionStore';
import { Toggle } from '../../ui/Toggle';

export function MotionSection() {
  const { t } = useTranslation('settings');
  const reducedMotion = useMotionStore(s => s.reducedMotion);
  const setReducedMotion = useMotionStore(s => s.setReducedMotion);
  return (
    <div>
      <span className="label-caps block text-txt-tertiary mb-1.5">{t('motion.label')}</span>
      <div className="rounded-lg bg-white/[0.03] border border-white/[0.04] p-3.5 flex items-center gap-4">
        <p className="text-xs text-txt-secondary flex-1">{t('motion.description')}</p>
        <Toggle enabled={reducedMotion} onChange={setReducedMotion} ariaLabel={t('motion.label')} />
      </div>
    </div>
  );
}

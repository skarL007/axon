import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSpaceStore } from '../../stores/spaceStore';
import { useUIStore } from '../../stores/uiStore';
import { Mascot } from '../ui/Mascot';
import { useMotionReduced } from '../../utils/motion';
import './firstSpace.css';

/** READY is authoritative. A slow or failed connection is not an empty account. */
export function FirstSpace() {
  const { t } = useTranslation('common');
  const ready = useSpaceStore(s => s.homeSpacesReady);
  const openModal = useUIStore(s => s.openModal);
  const reduce = useMotionReduced();
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (ready) return;
    const id = window.setTimeout(() => setLate(true), 10000);
    return () => window.clearTimeout(id);
  }, [ready]);

  if (!ready) return (
    <div className="first-space">
      {late ? (
        <div className="first-space-copy" role="alert">
          <p>{t('firstSpace.error')}</p>
          <button type="button" onClick={() => window.location.reload()}>{t('actions.retry')}</button>
        </div>
      ) : (
        <div role="status" aria-label={t('app.loading')} className="w-3/4 max-w-xs m-auto space-y-4">
          <div className="bg-surface-elevated h-28 w-28 mx-auto rounded-full" />
          <div className="bg-surface-elevated h-6 rounded-md" />
          <div className="bg-surface-elevated h-4 w-2/3 mx-auto rounded-md" />
        </div>
      )}
    </div>
  );

  return (
    <section className="first-space" aria-labelledby="first-space-title">
      <div className="first-space-scene">
        <div className="first-space-art" aria-hidden="true">
          <svg viewBox="0 0 280 210" fill="none" focusable="false">
            <g transform="rotate(-19 140 105)" stroke="currentColor">
              <ellipse cx="140" cy="105" rx="138" ry="65" opacity=".22" />
              <ellipse cx="140" cy="105" rx="122" ry="55" opacity=".38" strokeDasharray="2 8" />
              <circle cx="14" cy="78" r="3" fill="currentColor" />
              <circle cx="258" cy="139" r="3.5" />
            </g>
            <path d="M62 39l2 7 7 2-7 2-2 7-2-7-7-2 7-2ZM231 142l2 6 6 2-6 2-2 6-2-6-6-2 6-2Z" fill="currentColor" />
          </svg>
          {reduce ? <img alt="" src="/mascot/axo-poster.webp?v=14" /> :
            <Mascot state="idle" interactive className="h-full w-full" />}
        </div>
        <div className="first-space-copy">
          <h2 id="first-space-title" className="font-display">{t('firstSpace.title')}</h2>
          <p>{t('firstSpace.hint')}</p>
          <button type="button" onClick={() => openModal('joinSpace')}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 8V5h11v14H9v-3M3 12h12m-4-4 4 4-4 4" /></svg>
            {t('firstSpace.join')}
          </button>
          <button type="button" onClick={() => openModal('createSpace')}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M12 5v14" /></svg>
            {t('firstSpace.create')}
          </button>
        </div>
      </div>
    </section>
  );
}

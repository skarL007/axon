import { useEffect, useId } from 'react';
import ReactDOM from 'react-dom';
import { useTranslation } from 'react-i18next';
import { usePortalContainer } from '../../../hooks/usePortalContainer';
import { WatchTogetherForm } from './WatchTogetherForm';

interface WatchTogetherDialogProps {
  open: boolean;
  onClose: () => void;
}

/**
 * "Watch together" on desktop: `WatchTogetherForm` in a `.glass-modal` over a
 * `bg-black/50` scrim, portalled through `usePortalContainer` so it also opens
 * over the fullscreen call. Mobile shows the same form in the call's "More"
 * sheet (`MobileVoiceMoreSheet`).
 */
export function WatchTogetherDialog({ open, onClose }: WatchTogetherDialogProps) {
  const { t } = useTranslation('voice');
  const portalContainer = usePortalContainer();
  const headingId = useId();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [open, onClose]);

  if (!open) return null;

  return ReactDOM.createPortal(
    <div className="fixed inset-0 z-[10000] flex items-center justify-center animate-fade-in">
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        className="relative w-full max-w-[480px] mx-4 glass-modal rounded-xl animate-slide-up p-5"
      >
        <h3 id={headingId} className="text-lg font-semibold text-txt-primary">{t('cinema.dialog.title')}</h3>
        <WatchTogetherForm variant="modal" onClose={onClose} />
      </div>
    </div>,
    portalContainer,
  );
}

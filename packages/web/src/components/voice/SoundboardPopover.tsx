import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useFloatingPosition } from '../../hooks/useFloatingPosition';
import { usePortalContainer } from '../../hooks/usePortalContainer';
import { SoundboardCooldownStatus, SoundboardGrid } from './SoundboardGrid';

interface SoundboardPopoverProps {
  open: boolean;
  onClose: () => void;
  anchorRef: React.RefObject<HTMLElement | null>;
  /** The voice channel's space and the origin of the instance that hosts it. */
  spaceId: string;
  origin: string;
  /** Moderator mute, permission mute or no SPEAK here: the server would refuse every play. */
  restricted: boolean;
  /** The viewer may add sounds in this space. */
  canManage: boolean;
}

/**
 * The soundboard grid (popover tier), opened from the voice control bar. The
 * grid itself is `SoundboardGrid`, shared with the mobile "More" sheet; this
 * component only places it above its anchor and closes it on an outside
 * pointer or Escape.
 */
export function SoundboardPopover({ open, onClose, anchorRef, spaceId, origin, restricted, canManage }: SoundboardPopoverProps) {
  const { t } = useTranslation('voice');
  const popoverRef = useRef<HTMLDivElement>(null);
  const portalContainer = usePortalContainer();

  const { style } = useFloatingPosition(anchorRef, popoverRef, { placement: 'top', offset: 12, enabled: open });

  useEffect(() => {
    if (!open) return;
    const handlePointer = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node;
      if (anchorRef.current?.contains(target)) return;
      if (popoverRef.current && !popoverRef.current.contains(target)) onClose();
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('mousedown', handlePointer);
    document.addEventListener('touchstart', handlePointer, { passive: true });
    document.addEventListener('keydown', handleKey, true);
    return () => {
      document.removeEventListener('mousedown', handlePointer);
      document.removeEventListener('touchstart', handlePointer);
      document.removeEventListener('keydown', handleKey, true);
    };
  }, [open, onClose, anchorRef]);

  if (!open) return null;

  return createPortal(
    <div
      ref={popoverRef}
      style={style}
      role="dialog"
      aria-label={t('soundboard.title')}
      className="w-[min(340px,calc(100*var(--app-vw)-16px))] glass rounded-lg overflow-hidden"
    >
      <div className="px-3 py-2 border-b border-border-hard flex items-center gap-2">
        <div className="font-display text-[15px] font-semibold text-txt-primary flex-1">{t('soundboard.title')}</div>
        <SoundboardCooldownStatus origin={origin} />
      </div>
      <SoundboardGrid
        spaceId={spaceId}
        origin={origin}
        restricted={restricted}
        canManage={canManage}
        variant="popover"
        onRequestClose={onClose}
      />
    </div>,
    portalContainer,
  );
}

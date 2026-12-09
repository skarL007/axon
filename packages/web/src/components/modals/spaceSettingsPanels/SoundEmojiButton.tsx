import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { EmojiPicker } from '../../chat/EmojiPicker';
import { useFloatingPosition } from '../../../hooks/useFloatingPosition';
import { usePortalContainer } from '../../../hooks/usePortalContainer';
import { SPEAKER_ICON } from '../../voice/SoundboardGrid';

interface SoundEmojiButtonProps {
  emoji: string | null;
  onChange: (emoji: string | null) => void;
  disabled?: boolean;
  /** Accessible name of the button, e.g. "Emoji for Air horn". */
  label: string;
}

/**
 * The emoji of a soundboard sound: a button showing it (or the speaker glyph
 * when there is none) that opens the app's emoji picker in a popover, with a
 * way to clear the choice.
 */
export function SoundEmojiButton({ emoji, onChange, disabled = false, label }: SoundEmojiButtonProps) {
  const { t } = useTranslation(['spaces']);
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const portalContainer = usePortalContainer();
  const { style } = useFloatingPosition(anchorRef, popoverRef, { placement: 'bottom', offset: 6, enabled: open });

  useEffect(() => {
    if (!open) return;
    const handlePointer = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node;
      if (anchorRef.current?.contains(target)) return;
      if (popoverRef.current && !popoverRef.current.contains(target)) setOpen(false);
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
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
  }, [open]);

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={disabled}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={label}
        className="w-10 h-10 flex-shrink-0 rounded-lg bg-surface-input flex items-center justify-center hover:bg-interactive-hover disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
      >
        {emoji ? (
          <span className="text-[20px] leading-none">{emoji}</span>
        ) : (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" className="text-txt-tertiary" aria-hidden="true"><path d={SPEAKER_ICON} /></svg>
        )}
      </button>
      {open && createPortal(
        <div ref={popoverRef} style={style} role="dialog" aria-label={label} className="glass rounded-lg overflow-hidden">
          <EmojiPicker
            onEmojiSelect={(selected) => {
              onChange(selected.native);
              setOpen(false);
            }}
          />
          {emoji && (
            <div className="px-3 py-2 border-t border-border-hard">
              <button
                type="button"
                onClick={() => {
                  onChange(null);
                  setOpen(false);
                }}
                className="text-[12px] text-txt-secondary hover:text-txt-primary transition-colors"
              >
                {t('spaces:settings.soundboard.clearEmoji')}
              </button>
            </div>
          )}
        </div>,
        portalContainer,
      )}
    </>
  );
}

import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useWatchPartyStore } from '../../../stores/watchPartyStore';
import { WatchTogetherDialog } from './WatchTogetherDialog';
import { useCanWatchTogether } from '../voiceExtras';

interface WatchTogetherButtonProps {
  /** Class for the idle button. */
  className: string;
  /** Class while a watch party runs in this channel. */
  activeClassName: string;
  /** Icon size in px. */
  iconSize?: number;
}

/**
 * The "Watch together" entry in the call controls. Shown only in a space
 * voice channel: watch parties are state of a voice channel on its hosting
 * instance, and a DM call has no such channel. Idle it opens the start
 * dialog; during a party it opens the same dialog with replace and end.
 */
export function WatchTogetherButton({ className, activeClassName, iconSize = 20 }: WatchTogetherButtonProps) {
  const { t } = useTranslation('voice');
  const [open, setOpen] = useState(false);
  const inSpaceChannel = useCanWatchTogether();
  const active = useWatchPartyStore((s) => s.current !== null);
  const close = useCallback(() => setOpen(false), []);

  if (!inSpaceChannel) return null;

  const label = active ? t('cinema.watchTogetherActive') : t('cinema.watchTogether');
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        className={active ? activeClassName : className}
        title={label}
        aria-label={label}
      >
        <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M18 4l2 4h-3l-2-4h-2l2 4h-3l-2-4H8l2 4H7L5 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V4h-4z" />
        </svg>
      </button>
      <WatchTogetherDialog open={open} onClose={close} />
    </>
  );
}

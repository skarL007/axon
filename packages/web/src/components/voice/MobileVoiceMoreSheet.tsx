import { useEffect, useId, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useDragToClose } from '../../hooks/useDragToClose';
import { usePortalContainer } from '../../hooks/usePortalContainer';
import { useVisualViewportInset } from '../../hooks/useVisualViewportInset';
import { useWatchPartyStore } from '../../stores/watchPartyStore';
import { SoundboardCooldownStatus, SoundboardGrid, SPEAKER_ICON } from './SoundboardGrid';
import { WatchTogetherForm } from './cinema/WatchTogetherForm';
import { useCanWatchTogether, useSoundboardAccess } from './voiceExtras';

export type MobileVoiceMoreView = 'menu' | 'soundboard' | 'watchTogether';

interface MobileVoiceMoreSheetProps {
  onClose: () => void;
  /** Where the sheet opens; `menu` lists the extras. */
  initialView?: MobileVoiceMoreView;
}

const FILM_ICON = 'M18 4l2 4h-3l-2-4h-2l2 4h-3l-2-4H8l2 4H7L5 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V4h-4z';

/**
 * The call extras that do not fit the mobile control row: "Watch together"
 * and the soundboard, in one bottom sheet opened from the "More" button of
 * `MobileVoiceFullScreen`. The sheet starts on a short menu; each entry swaps
 * the sheet's body (a back arrow returns to the menu):
 *
 * - Watch together: `WatchTogetherForm`, the same form as the desktop dialog.
 *   Offered in space voice channels only, exactly like desktop.
 * - Soundboard: `SoundboardGrid` with touch-sized tiles, the cooldown ring in
 *   the header, and the shared loading / failed / empty states.
 *
 * Follows the mobile bottom-sheet pattern (mobile-ui.md): `glass-modal` over
 * a `bg-black/50` scrim at z-300/301, `animate-slide-up-sheet`, drag-to-close
 * on the handle and header, `--safe-bottom` padding. While the soft keyboard
 * is open (typing a link) the sheet rides on top of it.
 */
export function MobileVoiceMoreSheet({ onClose, initialView = 'menu' }: MobileVoiceMoreSheetProps) {
  const { t } = useTranslation('voice');
  const portalContainer = usePortalContainer();
  const headingId = useId();
  const soundboard = useSoundboardAccess();
  const canWatchTogether = useCanWatchTogether();
  const partyRunning = useWatchPartyStore((s) => s.current !== null);
  const [view, setView] = useState<MobileVoiceMoreView>(initialView);
  const { value: keyboardInset, keyboardOpen } = useVisualViewportInset();
  const { sheetStyle: dragStyle, handleProps: dragHandleProps, hasInteracted } = useDragToClose({ onClose });

  // An extra that stops being available (the call became a DM call, the
  // channel's space went away) takes its view with it.
  const viewAvailable = view === 'menu'
    || (view === 'soundboard' && soundboard !== null)
    || (view === 'watchTogether' && canWatchTogether);
  useEffect(() => {
    if (!viewAvailable) setView('menu');
  }, [viewAvailable]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      if (view === 'menu') onClose();
      else setView('menu');
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [view, onClose]);

  const shownView: MobileVoiceMoreView = viewAvailable ? view : 'menu';
  const title = shownView === 'soundboard'
    ? t('soundboard.title')
    : shownView === 'watchTogether'
      ? t('cinema.dialog.title')
      : t('mobileCall.more.title');

  return createPortal(
    <>
      <div className="fixed inset-0 z-[300] bg-black/50" onClick={onClose} data-testid="voice-more-backdrop" />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        className={`fixed left-0 right-0 z-[301] rounded-t-2xl glass-modal flex flex-col max-h-[calc(85*var(--app-dvh))] ${
          hasInteracted ? '' : 'animate-slide-up-sheet'
        }`}
        style={{
          bottom: keyboardOpen ? keyboardInset : 0,
          paddingBottom: keyboardOpen ? 0 : 'var(--safe-bottom)',
          ...dragStyle,
        }}
      >
        {/* Drag handle + header: the drag-to-close region. */}
        <div {...dragHandleProps} className="shrink-0 touch-none">
          <div className="w-10 h-1 bg-txt-tertiary/30 rounded-full mx-auto mt-2 mb-1" />
          <div className="flex min-h-12 items-center gap-2 px-4 pb-1">
            {shownView !== 'menu' && (
              <button
                type="button"
                onClick={() => setView('menu')}
                aria-label={t('mobileCall.more.back')}
                className="control-btn -ml-2 h-11 w-11"
              >
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 19.5L8.25 12l7.5-7.5" />
                </svg>
              </button>
            )}
            <h2 id={headingId} className="font-display text-heading font-semibold text-txt-primary flex-1 truncate">{title}</h2>
            {shownView === 'soundboard' && soundboard && <SoundboardCooldownStatus origin={soundboard.origin} size="touch" />}
          </div>
        </div>

        {shownView === 'menu' && (
          <div className="overflow-y-auto overscroll-contain px-2 pb-3 pt-1">
            {canWatchTogether && (
              <MoreRow
                icon={<path d={FILM_ICON} />}
                label={partyRunning ? t('cinema.watchTogetherActive') : t('cinema.watchTogether')}
                hint={partyRunning ? t('mobileCall.more.watchTogetherActiveHint') : t('mobileCall.more.watchTogetherHint')}
                live={partyRunning}
                onClick={() => setView('watchTogether')}
              />
            )}
            {soundboard && (
              <MoreRow
                icon={<path d={SPEAKER_ICON} />}
                label={t('soundboard.title')}
                hint={t('mobileCall.more.soundboardHint')}
                live={false}
                onClick={() => setView('soundboard')}
              />
            )}
          </div>
        )}

        {shownView === 'soundboard' && soundboard && (
          <SoundboardGrid
            spaceId={soundboard.spaceId}
            origin={soundboard.origin}
            restricted={soundboard.restricted}
            canManage={soundboard.canManage}
            variant="sheet"
            onRequestClose={onClose}
          />
        )}

        {shownView === 'watchTogether' && (
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4">
            <WatchTogetherForm variant="sheet" onClose={onClose} />
          </div>
        )}
      </div>
    </>,
    portalContainer,
  );
}

function MoreRow({ icon, label, hint, live, onClick }: {
  icon: ReactNode;
  label: string;
  hint: string;
  /** Something is running because of this entry: its disc is lit like `.control-btn-on`. */
  live: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full min-h-16 flex items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-interactive-hover active:bg-interactive-hover"
    >
      <span
        className={`control-btn control-btn-solid h-11 w-11 ${live ? 'control-btn-on' : ''}`}
        aria-hidden="true"
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">{icon}</svg>
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-body font-medium text-txt-primary">{label}</span>
        <span className="block text-meta text-txt-tertiary">{hint}</span>
      </span>
      <svg className="w-4 h-4 shrink-0 text-txt-tertiary" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
        <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
      </svg>
    </button>
  );
}

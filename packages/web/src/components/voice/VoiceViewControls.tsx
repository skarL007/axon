import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useVoiceViewStore, type VoiceLayoutMode, type VoiceVideoFit } from '../../stores/voiceViewStore';
import { useVoiceFocusMode } from '../../hooks/useVoiceFocusMode';
import { Toggle } from '../ui/Toggle';
import { StudyHudPicker } from '../study/StudyRoomHud';

const LAYOUT_ICON_PATHS: Record<VoiceLayoutMode, string> = {
  grid: 'M3 3h8v8H3V3zm0 10h8v8H3v-8zm10-10h8v8h-8V3zm0 10h8v8h-8v-8z',
  speaker: 'M2 3h20v12H2V3zm0 14h6v4H2v-4zm8 0h4v4h-4v-4zm6 0h6v4h-6v-4z',
  sidebar: 'M2 3h14v18H2V3zm16 0h4v5h-4V3zm0 6.5h4v5h-4v-5zm0 6.5h4v5h-4v-5z',
};

/** Focus mode keyboard shortcut, shown in the button's tooltip. */
const FOCUS_SHORTCUT = 'Ctrl+Shift+F';

const LAYOUTS: VoiceLayoutMode[] = ['grid', 'speaker', 'sidebar'];
const FITS: VoiceVideoFit[] = ['auto', 'fill', 'fit'];

/** True when a key event comes from a place where the user is typing. */
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT';
}

/**
 * Call header controls: the focus mode switch (hide both sidebars) and the
 * view menu (tile arrangement, video framing, video-only filter). Rendered in
 * the header of both voice channels and DM calls.
 */
export function VoiceViewControls() {
  const { t } = useTranslation(['voice', 'study']);
  const { focused, toggle } = useVoiceFocusMode();
  const layout = useVoiceViewStore((s) => s.layout);
  const videoFit = useVoiceViewStore((s) => s.videoFit);
  const hideNoVideo = useVoiceViewStore((s) => s.hideNoVideo);
  const focusAuto = useVoiceViewStore((s) => s.focusAuto);
  const setLayout = useVoiceViewStore((s) => s.setLayout);
  const setVideoFit = useVoiceViewStore((s) => s.setVideoFit);
  const setHideNoVideo = useVoiceViewStore((s) => s.setHideNoVideo);
  const setFocusAuto = useVoiceViewStore((s) => s.setFocusAuto);
  const [menuOpen, setMenuOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  // Ctrl+Shift+F toggles focus mode while the call is on screen.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || !e.shiftKey || e.altKey || e.code !== 'KeyF') return;
      if (isTypingTarget(e.target)) return;
      e.preventDefault();
      toggle();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggle]);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [menuOpen]);

  const focusLabel = focused ? t('view.focus.exit') : t('view.focus.enter');
  const btn = 'w-8 h-8 flex items-center justify-center transition-colors rounded-[6px] hover:bg-interactive-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary';

  return (
    <div ref={wrapperRef} className="relative flex items-center gap-1">
      <button
        type="button"
        onClick={toggle}
        className={`${btn} ${focused ? 'text-accent-primary' : 'text-txt-tertiary hover:text-txt-primary'}`}
        title={`${focusLabel} (${FOCUS_SHORTCUT})`}
        aria-label={focusLabel}
        aria-pressed={focused}
        aria-keyshortcuts="Control+Shift+F"
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          {focused
            ? <path d="M5 16h3v3h2v-5H5v2zm3-8H5v2h5V5H8v3zm6 11h2v-3h3v-2h-5v5zm2-11V5h-2v5h5V8h-3z" />
            : <path d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z" />}
        </svg>
      </button>
      <button
        type="button"
        onClick={() => setMenuOpen((open) => !open)}
        className={`${btn} ${menuOpen ? 'text-txt-primary bg-interactive-hover' : 'text-txt-tertiary hover:text-txt-primary'}`}
        title={t('view.button')}
        aria-label={t('view.button')}
        aria-haspopup="true"
        aria-expanded={menuOpen}
        aria-controls={menuOpen ? menuId : undefined}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d={LAYOUT_ICON_PATHS[layout]} />
        </svg>
      </button>

      {menuOpen && (
        <div
          id={menuId}
          role="dialog"
          aria-label={t('view.button')}
          className="glass absolute right-0 top-full mt-2 z-50 w-[320px] max-w-[calc(100*var(--app-vw)-32px)] max-h-[calc(100*var(--app-vh)-96px)] overflow-y-auto rounded-xl p-3 text-left shadow-xl animate-fade-in"
        >
          <div className="label-caps text-txt-tertiary mb-2">{t('view.layoutTitle')}</div>
          <div role="radiogroup" aria-label={t('view.layoutTitle')} className="grid grid-cols-3 gap-1.5 mb-3">
            {LAYOUTS.map((mode) => {
              const selected = layout === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  aria-label={t(`view.layout.${mode}.label`)}
                  onClick={() => setLayout(mode)}
                  title={t(`view.layout.${mode}.description`)}
                  className={`flex flex-col items-center gap-1.5 rounded-lg px-1 py-2.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary ${
                    selected
                      ? 'bg-accent-primary/20 text-txt-primary ring-1 ring-accent-primary/60'
                      : 'text-txt-secondary hover:bg-interactive-hover hover:text-txt-primary'
                  }`}
                >
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d={LAYOUT_ICON_PATHS[mode]} />
                  </svg>
                  <span className="font-medium">{t(`view.layout.${mode}.label`)}</span>
                </button>
              );
            })}
          </div>
          <p className="text-[11px] leading-snug text-txt-tertiary mb-3">{t(`view.layout.${layout}.description`)}</p>

          <div className="label-caps text-txt-tertiary mb-2">{t('view.videoFit.title')}</div>
          <div role="radiogroup" aria-label={t('view.videoFit.title')} className={`flex rounded-lg bg-surface-base p-0.5 ${videoFit === 'auto' ? 'mb-1.5' : 'mb-3'}`}>
            {FITS.map((fit) => (
              <button
                key={fit}
                type="button"
                role="radio"
                aria-checked={videoFit === fit}
                onClick={() => setVideoFit(fit)}
                className={`flex-1 rounded-md py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary ${
                  videoFit === fit ? 'bg-accent-primary text-white' : 'text-txt-secondary hover:text-txt-primary'
                }`}
              >
                {t(`view.videoFit.${fit}`)}
              </button>
            ))}
          </div>
          {videoFit === 'auto' && <p className="text-[11px] leading-snug text-txt-tertiary mb-3">{t('view.videoFit.autoHint')}</p>}

          <div className="space-y-1 border-t border-white/[0.06] pt-2">
            <div className="flex items-center justify-between gap-3 py-1.5">
              <div className="min-w-0">
                <div className="text-sm text-txt-primary">{t('view.hideNoVideo.label')}</div>
                <div className="text-[11px] leading-snug text-txt-tertiary">{t('view.hideNoVideo.description')}</div>
              </div>
              <Toggle enabled={hideNoVideo} onChange={setHideNoVideo} ariaLabel={t('view.hideNoVideo.label')} />
            </div>
            <div className="flex items-center justify-between gap-3 py-1.5">
              <div className="min-w-0">
                <div className="text-sm text-txt-primary">{t('view.focus.autoLabel')}</div>
                <div className="text-[11px] leading-snug text-txt-tertiary">{t('view.focus.autoDescription')}</div>
              </div>
              <Toggle enabled={focusAuto} onChange={setFocusAuto} ariaLabel={t('view.focus.autoLabel')} />
            </div>
          </div>

          <div className="border-t border-white/[0.06] pt-3 mt-2">
            <div className="label-caps text-txt-tertiary mb-2">{t('study:hud.title')}</div>
            <StudyHudPicker />
          </div>
        </div>
      )}
    </div>
  );
}

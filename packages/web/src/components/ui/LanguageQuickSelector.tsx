import React, { useEffect, useId, useRef, useState, type CSSProperties, type JSX } from 'react';
import { useTranslation } from 'react-i18next';
import { availableLanguages, getLanguage, setLanguage, type SupportedLanguage } from '../../i18n';

interface LanguageQuickSelectorProps {
  className?: string;
  /** Disable Electron frameless window dragging over this control. */
  noDrag?: boolean;
}

const NO_DRAG_STYLE = { WebkitAppRegion: 'no-drag' } as CSSProperties;

/**
 * Compact 10-language switcher for pre-auth and invite screens (`/join/:code`,
 * `/register`, `/login`, `/download`) across both browser and desktop launcher.
 * Every option displays its own native name so visitors can always find their
 * language regardless of the currently active locale.
 */
export function LanguageQuickSelector({ className = '', noDrag = false }: LanguageQuickSelectorProps): JSX.Element {
  const { t, i18n } = useTranslation(['common']);
  const [open, setOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listId = useId();

  const resolved = i18n.resolvedLanguage ?? getLanguage();
  const currentCode = (availableLanguages.some((l) => l.code === resolved)
    ? resolved
    : getLanguage()) as SupportedLanguage;
  const currentMeta = availableLanguages.find((l) => l.code === currentCode) ?? availableLanguages[0]!;

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (event: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const handleSelect = async (code: SupportedLanguage) => {
    setOpen(false);
    if (code === currentCode) {
      triggerRef.current?.focus();
      return;
    }
    setSwitching(true);
    try {
      await setLanguage(code);
    } finally {
      setSwitching(false);
      triggerRef.current?.focus();
    }
  };

  return (
    <div
      ref={containerRef}
      data-testid="language-quick-selector"
      style={noDrag ? NO_DRAG_STYLE : undefined}
      className={`relative inline-block text-left ${className}`}
    >
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        disabled={switching}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={[t('common:language.label'), currentMeta.nativeName].join(' · ')}
        title={t('common:language.label')}
        className="inline-flex items-center gap-2 h-8 px-3 rounded-full bg-[#0c1120]/85 hover:bg-[#131a30]/95 backdrop-blur-md border border-white/[0.12] hover:border-sky-400/50 text-xs font-medium text-txt-primary shadow-[0_10px_24px_-12px_rgba(0,0,0,0.8)] transition-all cursor-pointer disabled:opacity-60"
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className="text-sky-400 shrink-0"
        >
          <circle cx="12" cy="12" r="10" />
          <path d="M2 12h20" />
          <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
        </svg>
        <span lang={currentMeta.code} className="max-w-[140px] truncate">
          {currentMeta.nativeName}
        </span>
        <svg
          width="12"
          height="12"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className={`text-txt-tertiary transition-transform duration-150 shrink-0 ${open ? 'rotate-180' : ''}`}
        >
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>

      {open && (
        <div
          id={listId}
          role="listbox"
          aria-label={t('common:language.label')}
          className="absolute right-0 mt-2 w-52 max-h-80 overflow-y-auto rounded-xl bg-[#0b101f]/96 backdrop-blur-xl border border-white/[0.12] shadow-[0_18px_42px_-12px_rgba(0,0,0,0.88)] p-1.5 z-50"
        >
          {availableLanguages.map((language) => {
            const isSelected = language.code === currentCode;
            return (
              <button
                key={language.code}
                type="button"
                role="option"
                aria-selected={isSelected}
                data-language-code={language.code}
                lang={language.code}
                onClick={() => { void handleSelect(language.code); }}
                className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs transition-colors cursor-pointer text-left ${
                  isSelected
                    ? 'bg-sky-500/18 text-sky-200 font-semibold'
                    : 'text-txt-secondary hover:text-txt-primary hover:bg-white/[0.06] font-medium'
                }`}
              >
                <span className="truncate">{language.nativeName}</span>
                {isSelected && (
                  <svg
                    width="13"
                    height="13"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                    className="text-sky-400 shrink-0"
                  >
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

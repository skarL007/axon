import React, { useEffect, useCallback, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useUIStore } from '../../stores/uiStore';

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  children: React.ReactNode;
  maxWidth?: string;
  size?: 'settings';
  /** Mobile display style: 'fullscreen' fills the screen, 'sheet' anchors to bottom, 'default' stays centered */
  mobileStyle?: 'fullscreen' | 'sheet' | 'default';
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) => {
    if (el.getAttribute('aria-hidden') === 'true') return false;
    if (el.closest('[inert], [hidden]')) return false;
    const style = window.getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden';
  });
}

export function Modal({ isOpen, onClose, title, children, maxWidth = 'max-w-md', size, mobileStyle = 'default' }: ModalProps) {
  const { t } = useTranslation('common');
  const isMobile = useUIStore((s) => s.isMobile);
  const closeLabel = size === 'settings' ? t('chrome.closeSettings') : t('actions.close');
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const handleKeyDown = useCallback((e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      onClose();
      return;
    }
    if (e.key === 'Tab' && dialogRef.current) {
      const active = document.activeElement as HTMLElement | null;
      // Do not hijack focus from another dialog (e.g. ConfirmDialog) mounted above this modal.
      const activeDialog = active?.closest?.('[role="dialog"], [role="alertdialog"]');
      if (activeDialog && activeDialog !== dialogRef.current) return;

      const focusables = getFocusableElements(dialogRef.current);
      if (focusables.length === 0) {
        e.preventDefault();
        dialogRef.current.focus();
        return;
      }
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      if (e.shiftKey) {
        if (!active || active === first || active === dialogRef.current || !dialogRef.current.contains(active)) {
          e.preventDefault();
          last.focus();
        }
      } else if (!active || active === last || !dialogRef.current.contains(active)) {
        e.preventDefault();
        first.focus();
      }
    }
  }, [onClose]);

  useEffect(() => {
    if (!isOpen) return;
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    if (dialog && !dialog.contains(document.activeElement)) {
      dialog.focus();
    }
    return () => {
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && prev.isConnected && typeof prev.focus === 'function') {
        prev.focus();
      }
    };
  }, [isOpen]);

  useEffect(() => {
    if (isOpen) {
      document.addEventListener('keydown', handleKeyDown);
      return () => document.removeEventListener('keydown', handleKeyDown);
    }
  }, [isOpen, handleKeyDown]);

  if (!isOpen) return null;

  const dialogA11yProps = {
    ref: dialogRef,
    role: 'dialog' as const,
    'aria-modal': true as const,
    'aria-labelledby': title ? titleId : undefined,
    tabIndex: -1,
  };

  // Mobile fullscreen style
  if (isMobile && mobileStyle === 'fullscreen') {
    return (
      <div
        {...dialogA11yProps}
        className="fixed inset-0 z-[200] flex flex-col bg-surface-base animate-fade-in focus:outline-none"
      >
        {(title || size === 'settings') && (
          <div className="flex items-center justify-between gap-4 px-5 pt-5 flex-shrink-0" style={{ paddingTop: 'calc(16px + var(--safe-top))' }}>
            {title ? <h2 id={titleId} className="font-display text-title font-semibold text-txt-primary">{title}</h2> : <div />}
            <button
              type="button"
              onClick={onClose}
              className="-mr-1.5 w-10 h-10 flex items-center justify-center rounded-full text-txt-tertiary hover:text-txt-primary hover:bg-interactive-hover transition-colors shrink-0"
              aria-label={closeLabel}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M18.4 4L12 10.4L5.6 4L4 5.6L10.4 12L4 18.4L5.6 20L12 13.6L18.4 20L20 18.4L13.6 12L20 5.6L18.4 4Z" />
              </svg>
            </button>
          </div>
        )}
        <div className={`${size === 'settings' ? '' : 'p-4 overflow-y-auto scrollbar-thin'} flex-1 min-h-0`} style={size === 'settings' ? undefined : { paddingBottom: 'calc(16px + var(--safe-bottom))' }}>
          {children}
        </div>
      </div>
    );
  }

  // Mobile bottom sheet style
  if (isMobile && mobileStyle === 'sheet') {
    return (
      <div className="fixed inset-0 z-[200] flex items-end justify-center animate-fade-in">
        <div
          className="absolute inset-0 bg-black/50"
          onClick={onClose}
        />
        <div
          {...dialogA11yProps}
          className="relative w-full max-h-[calc(85*var(--app-vh))] flex flex-col glass-modal rounded-t-2xl animate-slide-up focus:outline-none"
          style={{ paddingBottom: 'var(--safe-bottom)' }}
        >
          {title && (
            <div className="flex items-center justify-between gap-4 px-5 pt-5 flex-shrink-0">
              <h2 id={titleId} className="font-display text-title font-semibold text-txt-primary">{title}</h2>
              <button
                type="button"
                onClick={onClose}
                className="-mr-1.5 rounded-full p-1.5 text-txt-tertiary hover:text-txt-primary hover:bg-interactive-hover transition-colors"
                aria-label={closeLabel}
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M18.4 4L12 10.4L5.6 4L4 5.6L10.4 12L4 18.4L5.6 20L12 13.6L18.4 20L20 18.4L13.6 12L20 5.6L18.4 4Z" />
                </svg>
              </button>
            </div>
          )}
          <div className="px-5 pt-4 pb-5 overflow-y-auto scrollbar-thin flex-1 min-h-0">
            {children}
          </div>
        </div>
      </div>
    );
  }

  // Settings size variant — large glass overlay for settings screens
  if (size === 'settings') {
    return (
      <div className="fixed inset-0 z-[200] flex items-center justify-center animate-fade-in">
        <div
          className="absolute inset-0 bg-black/50"
          onClick={onClose}
        />
        <div
          {...dialogA11yProps}
          className="relative w-[calc(94*var(--app-vw))] wide:w-[calc(90*var(--app-vw))] max-w-6xl h-[calc(88*var(--app-vh))] wide:h-[calc(85*var(--app-vh))] flex flex-col glass-modal rounded-xl animate-slide-up overflow-hidden focus:outline-none"
        >
          {/* Floating close button */}
          <button
            type="button"
            onClick={onClose}
            className="absolute top-3 right-3 z-10 w-10 h-10 flex items-center justify-center rounded-full bg-surface-elevated/60 backdrop-blur-sm text-txt-tertiary hover:text-txt-primary transition-colors"
            aria-label={closeLabel}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M18.4 4L12 10.4L5.6 4L4 5.6L10.4 12L4 18.4L5.6 20L12 13.6L18.4 20L20 18.4L13.6 12L20 5.6L18.4 4Z" />
            </svg>
          </button>
          {children}
        </div>
      </div>
    );
  }

  // Default centered dialog (desktop and mobile default)
  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center animate-fade-in">
      <div
        className="absolute inset-0 bg-black/50"
        onClick={onClose}
      />
      <div
        {...dialogA11yProps}
        className={`relative ${maxWidth} w-full mx-4 max-h-[calc(calc(100*var(--app-vh))-2rem)] flex flex-col glass-modal rounded-2xl animate-slide-up focus:outline-none`}
      >
        {title && (
          <div className="flex items-center justify-between gap-4 px-5 pt-5 flex-shrink-0">
            <h2 id={titleId} className="font-display text-title font-semibold text-txt-primary">{title}</h2>
            <button
              type="button"
              onClick={onClose}
              className="-mr-1.5 w-10 h-10 flex items-center justify-center rounded-full text-txt-tertiary hover:text-txt-primary hover:bg-interactive-hover transition-colors shrink-0"
              aria-label={closeLabel}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M18.4 4L12 10.4L5.6 4L4 5.6L10.4 12L4 18.4L5.6 20L12 13.6L18.4 20L20 18.4L13.6 12L20 5.6L18.4 4Z" />
              </svg>
            </button>
          </div>
        )}
        <div className="px-5 pt-4 pb-5 overflow-y-auto scrollbar-thin flex-1 min-h-0">
          {children}
        </div>
      </div>
    </div>
  );
}

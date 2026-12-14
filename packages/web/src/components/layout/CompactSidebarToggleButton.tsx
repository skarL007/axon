import React from 'react';
import { useTranslation } from 'react-i18next';
import { useUIStore } from '../../stores/uiStore';

/**
 * Collapses or expands the left space+channel rail on compact desktop/tablet
 * widths (iPad portrait and landscape, < 1120px). Hidden on mobile (MobileShell)
 * and wide desktop (>= 1120px) where the rail always sits beside content.
 */
export function CompactSidebarToggleButton() {
  const { t } = useTranslation('common');
  const toggleSidebar = useUIStore((s) => s.toggleSidebar);
  const sidebarOpen = Boolean(useUIStore((s) => s.sidebarOpen));

  return (
    <button
      type="button"
      onClick={() => toggleSidebar?.()}
      className={`hidden desktop:inline-flex wide:hidden w-9 h-9 flex-shrink-0 items-center justify-center rounded-[6px] transition-colors hover:bg-interactive-hover ${
        sidebarOpen ? 'text-txt-primary' : 'text-txt-tertiary hover:text-txt-secondary'
      }`}
      title={t('chrome.toggleSidebar')}
      aria-label={t('chrome.toggleSidebar')}
      aria-pressed={sidebarOpen}
    >
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden="true">
        <rect x="3" y="4" width="18" height="16" rx="2" />
        <path strokeLinecap="round" d="M9 4v16" />
      </svg>
    </button>
  );
}

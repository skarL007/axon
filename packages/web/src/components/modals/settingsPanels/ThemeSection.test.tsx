import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { ThemeSection } from './ThemeSection';
import { DEFAULT_THEME, migrateTheme, normalizeTheme, useThemeStore } from '../../../stores/themeStore';
import { initializeTheme } from '../../../platform/theme';

afterEach(() => {
  cleanup();
  useThemeStore.setState({ theme: DEFAULT_THEME });
  delete document.documentElement.dataset.theme;
});

describe('theme preference', () => {
  it('falls back to the cyberpunk theme for unknown stored values', () => {
    expect(normalizeTheme('cinema')).toBe('cinema');
    expect(normalizeTheme('solarized')).toBe('cyberpunk');
    expect(normalizeTheme(undefined)).toBe('cyberpunk');
  });

  it('moves values saved under the old cinema default to the new default, and keeps later choices', () => {
    expect(migrateTheme({ theme: 'cinema' }, 0)).toEqual({ theme: 'cyberpunk' });
    expect(migrateTheme(undefined, 0)).toEqual({ theme: 'cyberpunk' });
    expect(migrateTheme({ theme: 'cinema' }, 1)).toEqual({ theme: 'cinema' });
  });

  it('mirrors the chosen theme onto <html data-theme> and the theme-color meta', () => {
    const meta = document.createElement('meta');
    meta.name = 'theme-color';
    document.head.appendChild(meta);
    const stop = initializeTheme();
    try {
      expect(document.documentElement.dataset.theme).toBe('cyberpunk');
      useThemeStore.getState().setTheme('cinema');
      expect(document.documentElement.dataset.theme).toBe('cinema');
      expect(meta.content).toBe('#0f0d0b');
    } finally {
      stop();
      meta.remove();
    }
  });

  it('switches theme from the Appearance picker', () => {
    const { container } = render(<ThemeSection />);
    const cinema = container.querySelector('[data-theme-option="cinema"]');
    const cyberpunk = container.querySelector('[data-theme-option="cyberpunk"]');
    expect(cyberpunk?.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(cinema as Element);
    expect(useThemeStore.getState().theme).toBe('cinema');
    expect(cinema?.getAttribute('aria-checked')).toBe('true');
    expect(cyberpunk?.getAttribute('aria-checked')).toBe('false');
  });
});

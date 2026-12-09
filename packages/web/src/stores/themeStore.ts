import { create } from 'zustand';
import { persist } from 'zustand/middleware';

/**
 * Colour themes. `cinema` is Axon's original "Sessão de cinema" palette, the
 * defaults in globals.css `:root`; every other theme is a block of token
 * overrides under `html[data-theme="<id>"]`. Device-local, like interface
 * scale: applied before React mounts, so it holds on the login screen too.
 */
export const THEMES = ['cinema', 'cyberpunk', 'aurora', 'sakura'] as const;
export type ThemeId = (typeof THEMES)[number];

export const DEFAULT_THEME: ThemeId = 'cyberpunk';

export function normalizeTheme(value: unknown): ThemeId {
  return THEMES.find(theme => theme === value) ?? DEFAULT_THEME;
}

/** Browser chrome colour (`<meta name="theme-color">`) per theme: its --bg-base. */
export const THEME_CHROME_COLOR: Record<ThemeId, string> = {
  cinema: '#0f0d0b',
  cyberpunk: '#08080e',
  aurora: '#070d0e',
  sakura: '#0e090d',
};

interface ThemeState {
  theme: ThemeId;
  setTheme: (theme: ThemeId) => void;
}

/**
 * Version 0 is every value written while `cinema` was the default. The persist
 * middleware writes the hydrated state back on every load, so those values
 * record the old default rather than anyone's choice: they move to the
 * current default once.
 */
const THEME_STORAGE_VERSION = 1;

export function migrateTheme(stored: unknown, version: number): Pick<ThemeState, 'theme'> {
  if (version < 1) return { theme: DEFAULT_THEME };
  return { theme: normalizeTheme((stored as Partial<ThemeState> | undefined)?.theme) };
}

export const useThemeStore = create<ThemeState>()(persist(
  set => ({ theme: DEFAULT_THEME, setTheme: theme => set({ theme: normalizeTheme(theme) }) }),
  {
    name: 'backspace-theme',
    version: THEME_STORAGE_VERSION,
    migrate: migrateTheme,
    partialize: state => ({ theme: state.theme }),
    merge: (stored, current) => ({
      ...current,
      theme: normalizeTheme((stored as Partial<ThemeState> | undefined)?.theme),
    }),
  },
));

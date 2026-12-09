import { THEME_CHROME_COLOR, useThemeStore } from '../stores/themeStore';

/**
 * Mirrors the chosen theme onto `<html data-theme>` (the selector every theme
 * block in globals.css keys on) and onto the browser's theme-color, now and on
 * every change. Called from main.tsx before React mounts. Returns the
 * unsubscribe.
 */
export function initializeTheme(): () => void {
  const apply = () => {
    const { theme } = useThemeStore.getState();
    document.documentElement.dataset.theme = theme;
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (meta) meta.content = THEME_CHROME_COLOR[theme];
  };
  apply();
  return useThemeStore.subscribe(apply);
}

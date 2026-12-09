import { useTranslation } from 'react-i18next';
import { THEMES, useThemeStore, type ThemeId } from '../../../stores/themeStore';

/**
 * Sample of each theme for its picker card. Literal colours on purpose: a card
 * previews a theme that is not the active one, so it cannot read the tokens.
 * Keep in sync with the theme blocks in globals.css (--bg-base, --bg-channel,
 * --accent-primary, --focus-ring, --marquee).
 */
const THEME_SWATCHES: Record<ThemeId, { surface: string; panel: string; dots: string[] }> = {
  cinema: { surface: '#0f0d0b', panel: '#1d1915', dots: ['#a45e20', '#e8a54b', '#ecb468'] },
  cyberpunk: { surface: '#08080e', panel: '#0e1520', dots: ['#175873', '#78e0fa', '#f887c6'] },
  aurora: { surface: '#070d0e', panel: '#0c181a', dots: ['#166052', '#78e6c8', '#be96ff'] },
  sakura: { surface: '#0e090d', panel: '#1b1119', dots: ['#96305c', '#ffa8cc', '#ffc4a0'] },
};

export function ThemeSection() {
  const { t } = useTranslation('settings');
  const theme = useThemeStore(state => state.theme);
  const setTheme = useThemeStore(state => state.setTheme);
  return (
    <div>
      <span id="theme-label" className="label-caps block text-txt-tertiary mb-1.5">
        {t('theme.label')}
      </span>
      <div className="rounded-lg bg-white/[0.03] border border-white/[0.04] p-3.5">
        <p className="text-xs text-txt-tertiary mb-3">{t('theme.description')}</p>
        <div role="radiogroup" aria-labelledby="theme-label" className="grid grid-cols-1 desktop:grid-cols-2 gap-2">
          {THEMES.map(id => {
            const swatch = THEME_SWATCHES[id];
            const selected = id === theme;
            return (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={selected}
                data-theme-option={id}
                onClick={() => setTheme(id)}
                className={`flex items-center gap-3 rounded-md p-2.5 text-left transition-colors ${
                  selected
                    ? 'bg-interactive-selected ring-2 ring-marquee'
                    : 'bg-white/[0.02] hover:bg-interactive-hover ring-1 ring-white/[0.06]'
                }`}
              >
                <span
                  aria-hidden="true"
                  className="flex-shrink-0 w-12 h-9 rounded flex items-end gap-1 p-1.5"
                  style={{ background: `linear-gradient(135deg, ${swatch.surface} 0%, ${swatch.panel} 100%)` }}
                >
                  {swatch.dots.map(color => (
                    <span key={color} className="w-2 h-2 rounded-full" style={{ background: color, boxShadow: `0 0 6px ${color}` }} />
                  ))}
                </span>
                <span className="min-w-0">
                  <span className="block text-sm text-txt-primary font-medium">{t(`theme.options.${id}.name`)}</span>
                  <span className="block text-xs text-txt-tertiary">{t(`theme.options.${id}.description`)}</span>
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

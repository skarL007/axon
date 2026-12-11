import { describe, it, expect } from 'vitest';
import {
  DESKTOP_CATALOGS,
  resolveDesktopLanguage,
  translateDesktop,
  type DesktopLanguage,
} from './l10n';

// The module reads nothing from Electron at import time on purpose: the
// language is passed in, so the strings are testable in plain Node.

describe('resolveDesktopLanguage', () => {
  it('prefers the language the renderer reported', () => {
    expect(resolveDesktopLanguage('ru', 'de-DE')).toBe('ru');
  });

  it('falls back to the OS locale mapped to its base language', () => {
    expect(resolveDesktopLanguage(null, 'de-AT')).toBe('de');
    expect(resolveDesktopLanguage('nonsense', 'ru-RU')).toBe('ru');
  });

  it('falls back to English when neither is shipped', () => {
    expect(resolveDesktopLanguage(null, 'sv-SE')).toBe('en');
    expect(resolveDesktopLanguage(null, '')).toBe('en');
    expect(resolveDesktopLanguage('__proto__', 'ar-SA')).toBe('en');
    expect(resolveDesktopLanguage('../../etc/passwd', '')).toBe('en');
  });

  it('resolves all 10 shipped languages from regional OS locales', () => {
    expect(resolveDesktopLanguage(null, 'pt-BR')).toBe('pt-BR');
    expect(resolveDesktopLanguage(null, 'es-MX')).toBe('es');
    expect(resolveDesktopLanguage(null, 'fr-CA')).toBe('fr');
    expect(resolveDesktopLanguage(null, 'de-CH')).toBe('de');
    expect(resolveDesktopLanguage(null, 'it-IT')).toBe('it');
    expect(resolveDesktopLanguage(null, 'ja-JP')).toBe('ja');
    expect(resolveDesktopLanguage(null, 'ko-KR')).toBe('ko');
    expect(resolveDesktopLanguage(null, 'ru-RU')).toBe('ru');
    expect(resolveDesktopLanguage(null, 'zh-TW')).toBe('zh');
  });
});

describe('translateDesktop', () => {
  it('returns the string for the language', () => {
    expect(translateDesktop('en', 'tray.show')).toBe('Show Axon');
    expect(translateDesktop('ru', 'tray.show')).toBe('Показать Axon');
    expect(translateDesktop('de', 'tray.show')).toBe('Axon anzeigen');
    expect(translateDesktop('es', 'tray.show')).toBe('Mostrar Axon');
    expect(translateDesktop('fr', 'tray.show')).toBe('Afficher Axon');
    expect(translateDesktop('it', 'tray.show')).toBe('Mostra Axon');
    expect(translateDesktop('ja', 'tray.show')).toBe('Axon を表示');
    expect(translateDesktop('ko', 'tray.show')).toBe('Axon 표시');
  });

  it('interpolates a version into the download item', () => {
    expect(translateDesktop('en', 'update.downloadVersion', { version: '1.2.3' })).toBe('Download Axon 1.2.3…');
    expect(translateDesktop('de', 'update.downloadVersion', { version: '1.2.3' })).toBe('Axon 1.2.3 herunterladen…');
    expect(translateDesktop('ja', 'update.downloadVersion', { version: '1.2.3' })).toBe('Axon 1.2.3 をダウンロード…');
  });
});

describe('DESKTOP_CATALOGS', () => {
  it('ships all 10 languages with every English key and nothing extra', () => {
    expect(Object.keys(DESKTOP_CATALOGS).sort()).toEqual(
      ['de', 'en', 'es', 'fr', 'it', 'ja', 'ko', 'pt-BR', 'ru', 'zh'],
    );
    const english = Object.keys(DESKTOP_CATALOGS.en).sort();
    for (const language of Object.keys(DESKTOP_CATALOGS) as DesktopLanguage[]) {
      expect(Object.keys(DESKTOP_CATALOGS[language]).sort(), language).toEqual(english);
    }
  });

  it('uses the same placeholders in every language', () => {
    const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const key of Object.keys(DESKTOP_CATALOGS.en) as (keyof typeof DESKTOP_CATALOGS.en)[]) {
      const expected = placeholders(DESKTOP_CATALOGS.en[key]);
      for (const language of Object.keys(DESKTOP_CATALOGS) as DesktopLanguage[]) {
        expect(placeholders(DESKTOP_CATALOGS[language][key]), `${language}:${key}`).toEqual(expected);
      }
    }
  });
});

describe('Brazilian Portuguese', () => {
  it('is selected for every Portuguese OS locale and for a stored pt-BR choice', () => {
    expect(resolveDesktopLanguage(null, 'pt-BR')).toBe('pt-BR');
    expect(resolveDesktopLanguage(null, 'pt-PT')).toBe('pt-BR');
    expect(resolveDesktopLanguage(null, 'pt')).toBe('pt-BR');
    expect(resolveDesktopLanguage('pt-BR', 'en-US')).toBe('pt-BR');
  });

  it('translates the tray and update strings', () => {
    expect(translateDesktop('pt-BR', 'tray.quit')).toBe('Sair');
    expect(translateDesktop('pt-BR', 'update.downloadVersion', { version: '1.2.3' })).toBe('Baixar o Axon 1.2.3…');
  });
});

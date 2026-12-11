import { describe, it, expect } from 'vitest';
import { availableLanguages, isSupportedLanguage, pickLanguage, readPreviewLanguage, resolveSupportedLanguage, supportedLanguages } from './languages';

describe('resolveSupportedLanguage', () => {
  it('maps a regional tag to its base language when that base is shipped', () => {
    expect(resolveSupportedLanguage('ru-RU')).toBe('ru');
    expect(resolveSupportedLanguage('de-CH')).toBe('de');
  });

  it('is case-insensitive', () => {
    expect(resolveSupportedLanguage('EN-us')).toBe('en');
  });

  it('returns null for a language that is not shipped', () => {
    expect(resolveSupportedLanguage('sv')).toBeNull();
    expect(resolveSupportedLanguage('')).toBeNull();
    expect(resolveSupportedLanguage('__proto__')).toBeNull();
    expect(resolveSupportedLanguage('../../etc/passwd')).toBeNull();
  });
});

describe('pickLanguage', () => {
  const allReleased = new Set(['en', 'pt-BR', 'es', 'fr', 'de', 'it', 'ja', 'ko', 'ru', 'zh']);

  it('prefers the stored choice over the browser languages', () => {
    expect(pickLanguage('de', ['ru-RU'], allReleased)).toBe('de');
    expect(pickLanguage('ja', ['es-MX'], allReleased)).toBe('ja');
  });

  it('ignores a stored value that is not a shipped language', () => {
    expect(pickLanguage('sv', ['ru-RU'], allReleased)).toBe('ru');
    expect(pickLanguage('__proto__', ['es-ES'], allReleased)).toBe('es');
  });

  it('takes the first browser language that is shipped, in order', () => {
    expect(pickLanguage(null, ['sv-SE', 'de-DE', 'ru'], allReleased)).toBe('de');
    expect(pickLanguage(null, ['ar-SA', 'ko-KR', 'en'], allReleased)).toBe('ko');
  });

  it('falls back to English when nothing matches', () => {
    expect(pickLanguage(null, ['sv-SE', 'ar'])).toBe('en');
    expect(pickLanguage(null, [])).toBe('en');
  });
});

describe('availableLanguages', () => {
  it('offers every released language to users (10 languages)', () => {
    expect(availableLanguages.map((l) => l.code)).toEqual([
      'en', 'pt-BR', 'es', 'fr', 'de', 'it', 'ja', 'ko', 'ru', 'zh',
    ]);
  });

  it('never lets detection pick a language that is not released', () => {
    // The gate stays in place for the next language; exercise it with an
    // explicit released set so the test does not depend on the shipped flags.
    const englishOnly = new Set(['en']);
    expect(pickLanguage('ru', ['ru-RU'], englishOnly)).toBe('en');
    expect(pickLanguage(null, ['de-DE'], englishOnly)).toBe('en');
  });

  it('lets detection pick a released language', () => {
    expect(pickLanguage('ru', ['en'])).toBe('ru');
    expect(pickLanguage(null, ['de-DE'])).toBe('de');
    expect(pickLanguage(null, ['es-AR'])).toBe('es');
    expect(pickLanguage(null, ['fr-CA'])).toBe('fr');
    expect(pickLanguage(null, ['it-IT'])).toBe('it');
    expect(pickLanguage(null, ['ja-JP'])).toBe('ja');
    expect(pickLanguage(null, ['ko-KR'])).toBe('ko');
  });

  it('still lets code select any supported language explicitly', () => {
    expect(isSupportedLanguage('ru')).toBe(true);
    expect(isSupportedLanguage('es')).toBe(true);
    expect(isSupportedLanguage('ja')).toBe(true);
    expect(isSupportedLanguage('constructor')).toBe(false);
    expect(resolveSupportedLanguage('de-CH')).toBe('de');
  });
});

describe('supportedLanguages', () => {
  it('lists every language by its own name and text direction', () => {
    expect(supportedLanguages.map((l) => l.code)).toEqual([
      'en', 'pt-BR', 'es', 'fr', 'de', 'it', 'ja', 'ko', 'ru', 'zh',
    ]);
    for (const language of supportedLanguages) {
      expect(language.nativeName.length).toBeGreaterThan(0);
      expect(['ltr', 'rtl']).toContain(language.dir);
    }
  });
});

describe('readPreviewLanguage', () => {
  it('reads ?lang= in development so unreleased languages can be reviewed', () => {
    expect(readPreviewLanguage('?lang=de', true)).toBe('de');
    expect(readPreviewLanguage('?foo=1&lang=ru-RU', true)).toBe('ru');
    expect(readPreviewLanguage('?lang=fr-FR', true)).toBe('fr');
  });

  it('ignores the parameter in production builds', () => {
    expect(readPreviewLanguage('?lang=de', false)).toBeNull();
  });

  it('ignores values that are not shipped languages', () => {
    expect(readPreviewLanguage('?lang=sv', true)).toBeNull();
    expect(readPreviewLanguage('', true)).toBeNull();
  });
});

describe('Brazilian Portuguese', () => {
  it('maps every Portuguese tag onto the pt-BR catalog', () => {
    expect(resolveSupportedLanguage('pt')).toBe('pt-BR');
    expect(resolveSupportedLanguage('pt-BR')).toBe('pt-BR');
    expect(resolveSupportedLanguage('pt-br')).toBe('pt-BR');
    expect(resolveSupportedLanguage('PT-PT')).toBe('pt-BR');
  });

  it('is a supported, released language with its native name', () => {
    expect(isSupportedLanguage('pt-BR')).toBe(true);
    expect(isSupportedLanguage('pt')).toBe(false);
    expect(availableLanguages.find((l) => l.code === 'pt-BR')?.nativeName).toBe('Português (Brasil)');
  });

  it('is chosen by detection for pt, pt-BR and pt-PT browsers', () => {
    expect(pickLanguage(null, ['pt'])).toBe('pt-BR');
    expect(pickLanguage(null, ['pt-BR', 'en'])).toBe('pt-BR');
    expect(pickLanguage(null, ['pt-PT', 'en'])).toBe('pt-BR');
    expect(pickLanguage('pt-BR', ['en'])).toBe('pt-BR');
  });

  it('is previewable with ?lang=pt', () => {
    expect(readPreviewLanguage('?lang=pt', true)).toBe('pt-BR');
  });
});

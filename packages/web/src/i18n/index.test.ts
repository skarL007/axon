import { describe, it, expect, beforeEach, vi } from 'vitest';
import i18n, { initI18n, setLanguage, LANGUAGE_STORAGE_KEY } from './index';

const allReleased = new Set(['en', 'ru', 'de']);

beforeEach(() => {
  localStorage.clear();
  document.documentElement.lang = '';
  document.documentElement.dir = '';
});

describe('initI18n', () => {
  it('starts in the stored language and reflects it on the document', async () => {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, 'ru');
    await initI18n({ browserLanguages: ['en-US'], releasedLanguages: allReleased });
    expect(i18n.resolvedLanguage).toBe('ru');
    expect(document.documentElement.lang).toBe('ru');
    expect(document.documentElement.dir).toBe('ltr');
  });

  it('falls back to the browser language when nothing is stored', async () => {
    await initI18n({ browserLanguages: ['de-DE', 'en'], releasedLanguages: allReleased });
    expect(i18n.resolvedLanguage).toBe('de');
  });

  it('has the selected language loaded before it resolves', async () => {
    await initI18n({ browserLanguages: ['de'], releasedLanguages: allReleased });
    expect(i18n.hasResourceBundle('de', 'common')).toBe(true);
    expect(i18n.t('common:actions.cancel')).toBe('Abbrechen');
  });
});

describe('initI18n release gate', () => {
  it('ignores a stored unreleased language and starts in English', async () => {
    // Every shipped language is released now; keep the gate covered with an
    // explicit released set so the next language can rely on it.
    localStorage.setItem(LANGUAGE_STORAGE_KEY, 'ru');
    await initI18n({ browserLanguages: ['ru-RU'], releasedLanguages: new Set(['en']) });
    expect(i18n.resolvedLanguage).toBe('en');
  });
});

describe('initI18n preview', () => {
  it('shows an explicitly previewed language without persisting it', async () => {
    await initI18n({ browserLanguages: ['en'], previewLanguage: 'de' });
    expect(i18n.resolvedLanguage).toBe('de');
    expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBeNull();
  });
});

describe('setLanguage', () => {
  it('switches, persists, and updates the document', async () => {
    await initI18n({ browserLanguages: ['en'] });
    await setLanguage('ru');
    expect(i18n.resolvedLanguage).toBe('ru');
    expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe('ru');
    expect(document.documentElement.lang).toBe('ru');
    expect(i18n.t('common:actions.cancel')).toBe('Отмена');
  });

  it('falls back to English for a key the language has not translated', async () => {
    await initI18n({ browserLanguages: ['en'] });
    await setLanguage('de');
    i18n.addResource('en', 'common', 'test.onlyEnglish', 'English only');
    expect(i18n.t('common:test.onlyEnglish')).toBe('English only');
  });
});

describe('Brazilian Portuguese', () => {
  it('is picked for pt, pt-BR and pt-PT browsers and loads the pt-BR catalogs', async () => {
    for (const tag of ['pt', 'pt-BR', 'pt-PT']) {
      await initI18n({ browserLanguages: [tag, 'en'] });
      expect(i18n.resolvedLanguage, tag).toBe('pt-BR');
      expect(document.documentElement.lang).toBe('pt-BR');
      expect(i18n.hasResourceBundle('pt-BR', 'common')).toBe(true);
      expect(i18n.t('common:actions.cancel')).toBe('Cancelar');
    }
  });

  it('persists the picker choice under its full code and restores it', async () => {
    await initI18n({ browserLanguages: ['en'] });
    await setLanguage('pt-BR');
    expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe('pt-BR');
    await initI18n({ browserLanguages: ['en'] });
    expect(i18n.resolvedLanguage).toBe('pt-BR');
  });

  it('selects the plural form with the Portuguese rule (zero and one are singular)', async () => {
    await initI18n({ browserLanguages: ['pt-BR'] });
    expect(i18n.t('search:results.count', { count: 0 })).toBe('0 resultado');
    expect(i18n.t('search:results.count', { count: 1 })).toBe('1 resultado');
    expect(i18n.t('search:results.count', { count: 2 })).toBe('2 resultados');
    expect(i18n.t('search:results.count', { count: 1_000_000 })).toBe('1000000 de resultados');
  });
});

describe('10 shipped languages & Electron launcher bidirectional persistence', () => {
  it('loads all 10 shipped languages and updates document.documentElement.lang', async () => {
    const expectedCancel: Record<string, string> = {
      en: 'Cancel',
      'pt-BR': 'Cancelar',
      es: 'Cancelar',
      fr: 'Annuler',
      de: 'Abbrechen',
      it: 'Annulla',
      ja: 'キャンセル',
      ko: '취소',
      ru: 'Отмена',
      zh: '取消',
    };
    await initI18n({ browserLanguages: ['en'] });
    for (const [code, label] of Object.entries(expectedCancel)) {
      await setLanguage(code as Parameters<typeof setLanguage>[0]);
      expect(i18n.resolvedLanguage, code).toBe(code);
      expect(document.documentElement.lang, code).toBe(code);
      expect(localStorage.getItem(LANGUAGE_STORAGE_KEY), code).toBe(code);
      expect(i18n.t('common:actions.cancel'), code).toBe(label);
    }
  });

  it('hydrates from Electron launcher getLanguage() and persists to localStorage', async () => {
    const setLanguageIpc = vi.fn();
    const getLanguageIpc = vi.fn().mockResolvedValue('ja');
    (window as unknown as { backspace?: unknown }).backspace = {
      getLanguage: getLanguageIpc,
      setLanguage: setLanguageIpc,
    };
    try {
      await initI18n({ browserLanguages: ['en-US'] });
      expect(getLanguageIpc).toHaveBeenCalledTimes(1);
      expect(i18n.resolvedLanguage).toBe('ja');
      expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe('ja');
      expect(document.documentElement.lang).toBe('ja');
      expect(i18n.t('common:actions.cancel')).toBe('キャンセル');
    } finally {
      delete (window as unknown as { backspace?: unknown }).backspace;
    }
  });

  it('ignores malicious or unknown values from getLanguage() and setLanguage()', async () => {
    const getLanguageIpc = vi.fn().mockResolvedValue('__proto__');
    (window as unknown as { backspace?: unknown }).backspace = {
      getLanguage: getLanguageIpc,
    };
    try {
      await initI18n({ browserLanguages: ['es-ES'] });
      expect(i18n.resolvedLanguage).toBe('es');
      await setLanguage('../../etc/passwd' as Parameters<typeof setLanguage>[0]);
      expect(i18n.resolvedLanguage).toBe('es');
    } finally {
      delete (window as unknown as { backspace?: unknown }).backspace;
    }
  });
});

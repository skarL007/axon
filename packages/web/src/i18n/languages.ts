/**
 * The languages Backspace ships, and how a browser or stored preference is
 * mapped onto them. Adding a language is one entry here plus its catalogs
 * under `src/locales/<code>/`; see docs/systems/localization.md.
 */
export const supportedLanguages = [
  { code: 'en', nativeName: 'English', dir: 'ltr', released: true },
  // Brazilian Portuguese. Detection sends every pt-* tag here, European
  // Portuguese included: a pt-PT reader gets a language they can read rather
  // than English, and the picker names the variant so they know what they got.
  { code: 'pt-BR', nativeName: 'Português (Brasil)', dir: 'ltr', released: true },
  { code: 'es', nativeName: 'Español', dir: 'ltr', released: true },
  { code: 'fr', nativeName: 'Français', dir: 'ltr', released: true },
  { code: 'de', nativeName: 'Deutsch', dir: 'ltr', released: true },
  { code: 'it', nativeName: 'Italiano', dir: 'ltr', released: true },
  { code: 'ja', nativeName: '日本語', dir: 'ltr', released: true },
  { code: 'ko', nativeName: '한국어', dir: 'ltr', released: true },
  { code: 'ru', nativeName: 'Русский', dir: 'ltr', released: true },
  // Simplified Chinese. Detection sends every zh-* tag here, Traditional
  // included: a zh-TW reader gets a script they can read rather than English,
  // and the picker names the variant so they know what they got.
  { code: 'zh', nativeName: '简体中文', dir: 'ltr', released: true },
] as const satisfies readonly { code: string; nativeName: string; dir: 'ltr' | 'rtl'; released: boolean }[];

export type SupportedLanguage = (typeof supportedLanguages)[number]['code'];

export const DEFAULT_LANGUAGE: SupportedLanguage = 'en';

/** Kept from the community translation in PR #45 so its testers keep their choice. */
export const LANGUAGE_STORAGE_KEY = 'backspace-language';

export const supportedLanguageCodes: readonly SupportedLanguage[] = supportedLanguages.map((l) => l.code);

/** The languages users can pick and detection may choose. */
export const availableLanguages = supportedLanguages.filter((l) => l.released);

const releasedLanguageCodes: ReadonlySet<string> = new Set(availableLanguages.map((l) => l.code));

export function isSupportedLanguage(value: unknown): value is SupportedLanguage {
  return typeof value === 'string' && (supportedLanguageCodes as readonly string[]).includes(value);
}

/** `pt-BR` becomes `pt`: the language part of a BCP 47 tag, lower-cased. */
function baseOf(tag: string): string {
  return tag.trim().toLowerCase().split('-')[0] ?? '';
}

/**
 * Map a BCP 47 tag such as `de-CH` onto a shipped language, or null when the
 * base language is not shipped. An exact match (case-insensitive) wins, so
 * `pt-br` is `pt-BR`; otherwise the base language picks the first shipped
 * language that shares it. Regional variants are not distinguished beyond
 * that: a Swiss German user gets German, a Portuguese user from Portugal gets
 * Brazilian Portuguese.
 */
export function resolveSupportedLanguage(tag: string): SupportedLanguage | null {
  const wanted = tag.trim().toLowerCase();
  if (!wanted) return null;
  const exact = supportedLanguages.find((l) => l.code.toLowerCase() === wanted);
  if (exact) return exact.code;
  const base = baseOf(wanted);
  const sameBase = supportedLanguages.find((l) => baseOf(l.code) === base);
  return sameBase ? sameBase.code : null;
}

/**
 * Detection order: the stored choice, then the browser's languages in the
 * order the user ranked them, then English. Only released languages are
 * eligible; `released` exists so tests can exercise the others.
 */
export function pickLanguage(
  stored: string | null,
  browserLanguages: readonly string[],
  released: ReadonlySet<string> = releasedLanguageCodes,
): SupportedLanguage {
  if (isSupportedLanguage(stored) && released.has(stored)) return stored;
  for (const tag of browserLanguages) {
    const match = resolveSupportedLanguage(tag);
    if (match && released.has(match)) return match;
  }
  return DEFAULT_LANGUAGE;
}

export function getLanguageDirection(language: SupportedLanguage): 'ltr' | 'rtl' {
  return supportedLanguages.find((l) => l.code === language)?.dir ?? 'ltr';
}

/**
 * `?lang=de` on the URL previews a language regardless of its `released`
 * flag, for translators and reviewers. Development builds only: in
 * production the release gate is the whole point.
 */
export function readPreviewLanguage(search: string, isDev: boolean): SupportedLanguage | null {
  if (!isDev) return null;
  const value = new URLSearchParams(search).get('lang');
  return value ? resolveSupportedLanguage(value) : null;
}

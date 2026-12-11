export const GUEST_NICKNAME_MIN = 2;
export const GUEST_NICKNAME_MAX = 32;

const ADJECTIVES = [
  'Estelar',
  'Neon',
  'Ciano',
  'Solar',
  'Lunar',
  'Veloz',
  'Cosmico',
  'Boreal',
  'Sideral',
  'Platina',
  'Safira',
  'Orbital',
  'Turquesa',
  'Astral',
  'Prisma',
  'Vortex',
] as const;

const NOUNS = [
  'Axo',
  'Cometa',
  'Lobo',
  'Coruja',
  'Fenix',
  'Falcao',
  'Lince',
  'Raposa',
  'Tigre',
  'Dragao',
  'Polvo',
  'Pinguim',
  'Viajante',
  'Piloto',
  'Nauta',
  'Vigia',
] as const;

/**
 * Strips ASCII/Unicode control characters, zero-width/BiDi override formatting
 * characters, collapses repeated spaces, and trims.
 * Returns null when the input is empty or not a string.
 */
export function sanitizeGuestNickname(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > 0 ? cleaned : null;
}

export function isValidGuestNickname(nickname: string): boolean {
  return nickname.length >= GUEST_NICKNAME_MIN && nickname.length <= GUEST_NICKNAME_MAX;
}

/**
 * Generates a readable random guest nickname (e.g. `AxoNeon482`, `CometaCiano73`).
 */
export function generateRandomGuestNickname(rand: () => number = Math.random): string {
  const noun = NOUNS[Math.floor(rand() * NOUNS.length) % NOUNS.length] ?? 'Axo';
  const adj = ADJECTIVES[Math.floor(rand() * ADJECTIVES.length) % ADJECTIVES.length] ?? 'Neon';
  const num = 10 + Math.floor(rand() * 990);
  return `${noun}${adj}${num}`;
}

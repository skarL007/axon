// ─── Custom emoji ───────────────────────────────────────────────────────────
// Images a space uploads that its members use in messages and reactions, in
// any space or DM they write in. An emoji belongs to one space and lives on
// that space's own instance, which stores, serves and broadcasts it. See
// docs/systems/emoji.md.
//
// In text an emoji is a token in Discord's format: `<:name:id>` for a still
// image, `<a:name:id>` for an animated one. The token is plain message text:
// the server stores it as written and the client renders it as the image.
// A reaction stores the token as its emoji string.

/** Most custom emoji one space may hold. */
export const EMOJI_MAX_PER_SPACE = 200;
/** Largest accepted source image, in bytes (512 KiB). */
export const EMOJI_MAX_FILE_BYTES = 512 * 1024;
export const EMOJI_NAME_MIN_LENGTH = 2;
export const EMOJI_NAME_MAX_LENGTH = 32;
/** Stored images fit inside a square of this many pixels, aspect ratio kept. */
export const EMOJI_IMAGE_SIZE = 128;
/** Image containers the server accepts (verified from the bytes, not the name). */
export const EMOJI_FILE_FORMATS = ['png', 'gif', 'webp', 'jpeg'] as const;
/** `accept` attribute for the client's file picker. */
export const EMOJI_FILE_ACCEPT = 'image/png,image/gif,image/webp,image/jpeg,.png,.gif,.webp,.jpg,.jpeg';
/** MIME types the client accepts before upload (the server checks the bytes again). */
export const EMOJI_FILE_MIME_TYPES: readonly string[] = ['image/png', 'image/gif', 'image/webp', 'image/jpeg'];
/** Longest id a token may carry. Snowflakes are at most 20 digits. */
export const EMOJI_ID_MAX_LENGTH = 20;
/** Longest well-formed token: `<a:` + name + `:` + id + `>`. */
export const CUSTOM_EMOJI_TOKEN_MAX_LENGTH = 3 + EMOJI_NAME_MAX_LENGTH + 1 + EMOJI_ID_MAX_LENGTH + 1;
/** Longest Unicode emoji a reaction may carry, in UTF-16 code units (a ZWJ family sequence is 11, a tag flag 14). */
export const UNICODE_EMOJI_MAX_LENGTH = 32;

const NAME_PATTERN = /^[A-Za-z0-9_]+$/;
/** Source of the token pattern, for scanners that combine it with other alternatives. Groups: 1 = `a` or empty, 2 = name, 3 = id. */
export const CUSTOM_EMOJI_TOKEN_SOURCE = `<(a?):([A-Za-z0-9_]{${EMOJI_NAME_MIN_LENGTH},${EMOJI_NAME_MAX_LENGTH}}):(\\d{1,${EMOJI_ID_MAX_LENGTH}})>`;
const TOKEN_EXACT = new RegExp(`^${CUSTOM_EMOJI_TOKEN_SOURCE}$`);

/**
 * Global pattern for custom emoji tokens. Capture groups: 1 = `a` for an
 * animated emoji or empty, 2 = name, 3 = id. A shared instance carries
 * `lastIndex` between `exec` calls; prefer {@link customEmojiTokenPattern} or
 * `String.prototype.matchAll`, which copy it.
 */
export const CUSTOM_EMOJI_TOKEN_REGEX = new RegExp(CUSTOM_EMOJI_TOKEN_SOURCE, 'g');

/** A fresh global token pattern, safe to `exec` in a loop. */
export function customEmojiTokenPattern(): RegExp {
  return new RegExp(CUSTOM_EMOJI_TOKEN_SOURCE, 'g');
}

/** What a token says about its emoji. */
export interface CustomEmojiRef {
  name: string;
  id: string;
  animated: boolean;
}

/** A token found in text, with where it sits. */
export interface CustomEmojiTokenMatch extends CustomEmojiRef {
  /** The token as written. */
  token: string;
  index: number;
}

/** Whether `name` may name a custom emoji: 2–32 ASCII letters, digits or underscores. */
export function isValidEmojiName(name: string): boolean {
  return name.length >= EMOJI_NAME_MIN_LENGTH
    && name.length <= EMOJI_NAME_MAX_LENGTH
    && NAME_PATTERN.test(name);
}

/** The token of an emoji: `<:name:id>`, or `<a:name:id>` when it is animated. */
export function formatCustomEmoji(emoji: CustomEmojiRef): string {
  return `<${emoji.animated ? 'a' : ''}:${emoji.name}:${emoji.id}>`;
}

/** The emoji a whole string names when it is exactly one well-formed token, else null. */
export function parseCustomEmojiToken(token: string): CustomEmojiRef | null {
  if (token.length > CUSTOM_EMOJI_TOKEN_MAX_LENGTH) return null;
  const match = TOKEN_EXACT.exec(token);
  if (!match) return null;
  return { animated: match[1] === 'a', name: match[2] ?? '', id: match[3] ?? '' };
}

/** Every token in `text`, in order. Code spans are not special here; renderers skip them themselves. */
export function parseCustomEmojiTokens(text: string): CustomEmojiTokenMatch[] {
  const found: CustomEmojiTokenMatch[] = [];
  for (const match of text.matchAll(customEmojiTokenPattern())) {
    found.push({
      token: match[0],
      index: match.index ?? 0,
      animated: match[1] === 'a',
      name: match[2] ?? '',
      id: match[3] ?? '',
    });
  }
  return found;
}

const UNICODE_EMOJI_CHARS = /^[\p{Extended_Pictographic}\p{Emoji_Component}\p{Emoji_Modifier}‍︎️⃣]+$/u;
const UNICODE_EMOJI_ANCHOR = /[\p{Extended_Pictographic}\p{Regional_Indicator}⃣]/u;

/**
 * Whether `emoji` is a Unicode emoji: emoji code points and their joiners,
 * selectors, modifiers and keycaps only, at least one real pictograph (or flag
 * / keycap), and at most UNICODE_EMOJI_MAX_LENGTH code units. Plain digits,
 * letters and whitespace are refused.
 */
export function isUnicodeEmoji(emoji: string): boolean {
  if (emoji.length === 0 || emoji.length > UNICODE_EMOJI_MAX_LENGTH) return false;
  return UNICODE_EMOJI_CHARS.test(emoji) && UNICODE_EMOJI_ANCHOR.test(emoji);
}

/**
 * Whether `emoji` may be stored as a reaction: a Unicode emoji, or one
 * well-formed custom emoji token. The token's emoji need not exist here; it
 * may belong to a space of another instance.
 */
export function isValidReactionEmoji(emoji: unknown): emoji is string {
  if (typeof emoji !== 'string') return false;
  return isUnicodeEmoji(emoji) || parseCustomEmojiToken(emoji) !== null;
}

export interface SpaceEmoji {
  id: string;
  spaceId: string;
  /** 2–32 of `[A-Za-z0-9_]`, unique within the space ignoring case. */
  name: string;
  animated: boolean;
  /** Stored upload filename, served by `GET /api/uploads/:filename` on the space's instance. */
  filename: string;
  /** The uploader's id on the space's instance; null once that account is gone. */
  createdBy: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface CreateSpaceEmojiRequest {
  /** An unlinked image attachment the caller uploaded through `/api/files`. */
  attachmentId: string;
  name: string;
}

export interface UpdateSpaceEmojiRequest {
  name: string;
}

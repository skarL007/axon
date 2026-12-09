import {
  CUSTOM_EMOJI_TOKEN_SOURCE,
  EMOJI_NAME_MAX_LENGTH,
  EMOJI_NAME_MIN_LENGTH,
  formatCustomEmoji,
  isUnicodeEmoji,
  MAX_MESSAGE_LENGTH,
  type CustomEmojiRef,
} from '@backspace/shared';
import { isUnicodeEmojiShortcode, replaceEmojiShortcodes } from './emojiShortcodes';
import { splitGraphemes } from '../i18n/formatters';

/**
 * The one client scan for custom emoji tokens (`<:name:id>`, `<a:name:id>`)
 * in message content.
 *
 * Like mentions, a token counts only outside code: fenced blocks and inline
 * code spans are matched first and kept as written. The rendered message
 * (`MarkdownRenderer`), the reply preview (`InlineMessageText`), notifications
 * and the jumbo rule all go through this scan, so they agree on which tokens
 * are emoji.
 */

/** Code spans (fenced, then inline) or a custom emoji token. A new instance per scan, since the flag makes it stateful. */
function tokenScanner(): RegExp {
  return new RegExp(`(\`\`\`[\\s\\S]*?\`\`\`|\`[^\`]+\`)|${CUSTOM_EMOJI_TOKEN_SOURCE}`, 'g');
}

function refFromMatch(match: RegExpMatchArray): CustomEmojiRef | null {
  const name = match[3];
  const id = match[4];
  if (name === undefined || id === undefined) return null;
  return { name, id, animated: match[2] === 'a' };
}

export type CustomEmojiSegment =
  | { kind: 'text'; text: string }
  | { kind: 'emoji'; emoji: CustomEmojiRef; token: string };

/**
 * `content` cut into text and custom emoji segments, in order. Code stays
 * inside text segments exactly as written; empty text segments are left out.
 */
export function splitCustomEmojiTokens(content: string): CustomEmojiSegment[] {
  if (!content.includes('<')) return content ? [{ kind: 'text', text: content }] : [];
  const segments: CustomEmojiSegment[] = [];
  let textStart = 0;
  for (const match of content.matchAll(tokenScanner())) {
    const emoji = refFromMatch(match);
    if (!emoji) continue;
    const start = match.index ?? 0;
    if (start > textStart) segments.push({ kind: 'text', text: content.slice(textStart, start) });
    segments.push({ kind: 'emoji', emoji, token: match[0] });
    textStart = start + match[0].length;
  }
  if (textStart < content.length) segments.push({ kind: 'text', text: content.slice(textStart) });
  return segments;
}

/** `content` with each token outside code replaced by `replace(emoji)`; code and other text unchanged. */
export function replaceCustomEmojiTokens(content: string, replace: (emoji: CustomEmojiRef) => string): string {
  if (!content.includes('<')) return content;
  return content.replace(tokenScanner(), (whole: string, code: string | undefined, animated: string | undefined, name: string | undefined, id: string | undefined) => {
    if (code !== undefined || name === undefined || id === undefined) return whole;
    return replace({ name, id, animated: animated === 'a' });
  });
}

/** Content with every token outside code written as `:name:`, for surfaces that show plain text (notifications, titles). */
export function customEmojiTokensToText(content: string): string {
  return replaceCustomEmojiTokens(content, (emoji) => `:${emoji.name}:`);
}

/** Most emoji a message may hold and still be shown large. */
export const JUMBO_EMOJI_MAX = 27;

/**
 * Whether a message is only emoji, and few enough to be shown large: custom
 * emoji tokens, Unicode emoji and `:shortcodes:` that resolve to one, with
 * whitespace between them, 1 to {@link JUMBO_EMOJI_MAX} in all. Any other
 * character (code included) makes it ordinary text.
 */
export function isJumboEmojiContent(content: string): boolean {
  const trimmed = content.trim();
  if (!trimmed || trimmed.includes('`')) return false;
  let count = 0;
  const rest = trimmed.replace(new RegExp(CUSTOM_EMOJI_TOKEN_SOURCE, 'g'), () => {
    count += 1;
    return ' ';
  });
  if (count > JUMBO_EMOJI_MAX) return false;
  const unicode = replaceEmojiShortcodes(rest).replace(/\s+/g, '');
  for (const segment of splitGraphemes(unicode)) {
    if (!isUnicodeEmoji(segment)) return false;
    count += 1;
    if (count > JUMBO_EMOJI_MAX) return false;
  }
  return count > 0;
}

// ─── Composer: `:name:` → token ─────────────────────────────────────────────

/** What the composer may write a `:name:` as: the user's one emoji of that name, or nothing. */
export type CustomEmojiNameLookup = (name: string) => CustomEmojiRef | null;

/** Kept as written: code spans, tokens already in the text, and URLs. */
const COMPOSER_SKIP_SOURCE = `\`\`\`[\\s\\S]*?\`\`\`|\`[^\`]+\`|<a?:[A-Za-z0-9_]+:\\d+>|\\b[a-z][a-z0-9+.-]*:\\/\\/[^\\s<>]*|\\bwww\\.[^\\s<>]*`;
const COMPOSER_NAME_SOURCE = `:([A-Za-z0-9_]{${EMOJI_NAME_MIN_LENGTH},${EMOJI_NAME_MAX_LENGTH}}):`;

function isAsciiAlphanumeric(char: string | undefined): boolean {
  return char !== undefined && /^[A-Za-z0-9]$/.test(char);
}

/**
 * The text the composer sends: each `:name:` naming exactly one of the
 * user's custom emoji becomes that emoji's token. Names that are Unicode
 * shortcodes stay as typed (they render as that emoji), as do names with no
 * match or several, `:name:` inside code, URLs or an existing token, a
 * shortcode glued to a letter or digit (`a:b:c`), and a backslash-escaped
 * colon. When the converted text would be longer than a message may be, the
 * text is sent as typed.
 */
export function convertCustomEmojiShortcodes(content: string, lookup: CustomEmojiNameLookup): string {
  if (!content.includes(':')) return content;
  const pattern = new RegExp(`(${COMPOSER_SKIP_SOURCE})|${COMPOSER_NAME_SOURCE}`, 'gi');
  let out = '';
  let copiedUpTo = 0;
  let changed = false;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(content)) !== null) {
    if (match[0].length === 0) { pattern.lastIndex += 1; continue; }
    const name = match[2];
    if (match[1] !== undefined || name === undefined) continue;
    const start = match.index;
    const close = start + name.length + 1;
    const end = close + 1;
    const glued = isAsciiAlphanumeric(content[start - 1]) || isAsciiAlphanumeric(content[end]);
    const escaped = content[start - 1] === '\\';
    const emoji = glued || escaped || isUnicodeEmojiShortcode(name) ? null : lookup(name);
    if (!emoji) {
      // The closing colon may still open the next shortcode (`:x::party:`).
      pattern.lastIndex = close;
      continue;
    }
    out += content.slice(copiedUpTo, start) + formatCustomEmoji(emoji);
    copiedUpTo = end;
    changed = true;
  }
  if (!changed) return content;
  out += content.slice(copiedUpTo);
  return out.length <= MAX_MESSAGE_LENGTH ? out : content;
}

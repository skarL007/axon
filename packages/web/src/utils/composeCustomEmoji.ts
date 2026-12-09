import { parseCustomEmojiToken } from '@backspace/shared';
import { findCustomEmojiByName } from '../stores/emojiStore';
import { convertCustomEmojiShortcodes } from './customEmojiTokens';
import { isUnicodeEmojiShortcode } from './emojiShortcodes';

/**
 * Message text as the composer sends it: each `:name:` naming exactly one of
 * the user's custom emoji becomes that emoji's token (see
 * `convertCustomEmojiShortcodes` for what stays as typed).
 */
export function withCustomEmojiTokens(text: string): string {
  return convertCustomEmojiShortcodes(text, (name) => findCustomEmojiByName(name));
}

/**
 * What the composer inserts for an emoji picked in the picker. A custom
 * emoji goes in as the readable `:name:` when sending will turn that back
 * into the same emoji (its name is the user's only emoji of that name and
 * not a Unicode shortcode), and as its token otherwise. A Unicode emoji goes
 * in as itself.
 */
export function composerTextForPickedEmoji(native: string): string {
  const custom = parseCustomEmojiToken(native);
  if (!custom) return native;
  const unique = findCustomEmojiByName(custom.name);
  return unique?.id === custom.id && !isUnicodeEmojiShortcode(custom.name) ? `:${custom.name}:` : native;
}

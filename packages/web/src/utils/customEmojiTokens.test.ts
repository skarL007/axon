import { describe, it, expect } from 'vitest';
import {
  formatCustomEmoji,
  isValidEmojiName,
  isValidReactionEmoji,
  parseCustomEmojiToken,
  parseCustomEmojiTokens,
  CUSTOM_EMOJI_TOKEN_REGEX,
  type CustomEmojiRef,
} from '@backspace/shared';
import {
  convertCustomEmojiShortcodes,
  customEmojiTokensToText,
  isJumboEmojiContent,
  replaceCustomEmojiTokens,
  splitCustomEmojiTokens,
  JUMBO_EMOJI_MAX,
} from './customEmojiTokens';

const BLOB: CustomEmojiRef = { name: 'party_blob', id: '123456789012345678', animated: false };
const DANCE: CustomEmojiRef = { name: 'dance', id: '42', animated: true };

describe('shared token helpers', () => {
  it('formats and parses both token forms', () => {
    expect(formatCustomEmoji(BLOB)).toBe('<:party_blob:123456789012345678>');
    expect(formatCustomEmoji(DANCE)).toBe('<a:dance:42>');
    expect(parseCustomEmojiToken('<a:dance:42>')).toEqual(DANCE);
    expect(parseCustomEmojiToken('<:party_blob:123456789012345678>')).toEqual(BLOB);
  });

  it('refuses malformed tokens and anything around one', () => {
    for (const bad of ['<:a:1>', '<:bad name:1>', '<:name:abc>', '<b:name:1>', ' <:name:1>', '<:name:1>x', `<:name:${'1'.repeat(21)}>`, `<:${'x'.repeat(33)}:1>`]) {
      expect(parseCustomEmojiToken(bad)).toBeNull();
    }
  });

  it('finds every token in text with its position', () => {
    const text = 'hi <:party_blob:123456789012345678> and <a:dance:42>!';
    expect(parseCustomEmojiTokens(text)).toEqual([
      { ...BLOB, token: '<:party_blob:123456789012345678>', index: 3 },
      { ...DANCE, token: '<a:dance:42>', index: 40 },
    ]);
    // The shared global pattern is not left mid-scan.
    expect(CUSTOM_EMOJI_TOKEN_REGEX.lastIndex).toBe(0);
  });

  it('validates names', () => {
    expect(isValidEmojiName('ok')).toBe(true);
    expect(isValidEmojiName('Party_Blob_2')).toBe(true);
    expect(isValidEmojiName('a')).toBe(false);
    expect(isValidEmojiName('x'.repeat(33))).toBe(false);
    expect(isValidEmojiName('has space')).toBe(false);
    expect(isValidEmojiName('dash-name')).toBe(false);
    expect(isValidEmojiName('émoji')).toBe(false);
  });

  it('accepts a Unicode emoji or one token as a reaction, nothing else', () => {
    expect(isValidReactionEmoji('👍')).toBe(true);
    expect(isValidReactionEmoji('<a:dance:42>')).toBe(true);
    expect(isValidReactionEmoji('hello')).toBe(false);
    expect(isValidReactionEmoji('<a:dance:42><a:dance:42>')).toBe(false);
    expect(isValidReactionEmoji(7)).toBe(false);
  });
});

describe('splitCustomEmojiTokens', () => {
  it('cuts text and tokens in order', () => {
    expect(splitCustomEmojiTokens('a <a:dance:42> b')).toEqual([
      { kind: 'text', text: 'a ' },
      { kind: 'emoji', emoji: DANCE, token: '<a:dance:42>' },
      { kind: 'text', text: ' b' },
    ]);
  });

  it('keeps tokens inside inline code and fenced blocks as written', () => {
    const text = '`<a:dance:42>` and\n```\n<a:dance:42>\n```';
    expect(splitCustomEmojiTokens(text)).toEqual([{ kind: 'text', text }]);
  });

  it('gives an empty list for empty content', () => {
    expect(splitCustomEmojiTokens('')).toEqual([]);
  });
});

describe('replaceCustomEmojiTokens / customEmojiTokensToText', () => {
  it('replaces tokens outside code only', () => {
    expect(replaceCustomEmojiTokens('<a:dance:42> `<a:dance:42>`', (e) => `[${e.id}]`)).toBe('[42] `<a:dance:42>`');
  });

  it('writes tokens as :name: for plain-text surfaces', () => {
    expect(customEmojiTokensToText('yay <:party_blob:123456789012345678>')).toBe('yay :party_blob:');
  });
});

describe('isJumboEmojiContent', () => {
  it('is true for emoji-only messages: tokens, Unicode emoji and shortcodes', () => {
    expect(isJumboEmojiContent('<a:dance:42>')).toBe(true);
    expect(isJumboEmojiContent('👍 <:party_blob:123456789012345678> 🇧🇷')).toBe(true);
    expect(isJumboEmojiContent(':smile: 👨‍👩‍👧')).toBe(true);
  });

  it('is false with any other text, code, or nothing', () => {
    expect(isJumboEmojiContent('nice <a:dance:42>')).toBe(false);
    expect(isJumboEmojiContent('`<a:dance:42>`')).toBe(false);
    expect(isJumboEmojiContent('1')).toBe(false);
    expect(isJumboEmojiContent('   ')).toBe(false);
    expect(isJumboEmojiContent(':not_an_emoji_name:')).toBe(false);
  });

  it(`stops at ${JUMBO_EMOJI_MAX} emoji`, () => {
    expect(isJumboEmojiContent('👍'.repeat(JUMBO_EMOJI_MAX))).toBe(true);
    expect(isJumboEmojiContent('👍'.repeat(JUMBO_EMOJI_MAX + 1))).toBe(false);
    expect(isJumboEmojiContent('<a:dance:42>'.repeat(JUMBO_EMOJI_MAX + 1))).toBe(false);
  });
});

describe('convertCustomEmojiShortcodes', () => {
  const mine = new Map<string, CustomEmojiRef>([['party_blob', BLOB], ['dance', DANCE]]);
  const lookup = (name: string) => mine.get(name) ?? null;

  it('turns a :name: with exactly one match into its token', () => {
    expect(convertCustomEmojiShortcodes('hi :party_blob: :dance:', lookup))
      .toBe('hi <:party_blob:123456789012345678> <a:dance:42>');
    expect(convertCustomEmojiShortcodes(':dance::dance:', lookup)).toBe('<a:dance:42><a:dance:42>');
  });

  it('leaves unknown names, Unicode shortcodes, code, URLs, tokens and glued names as typed', () => {
    const smile = new Map<string, CustomEmojiRef>([['smile', { name: 'smile', id: '9', animated: false }]]);
    expect(convertCustomEmojiShortcodes(':smile:', (n) => smile.get(n) ?? null)).toBe(':smile:');
    for (const text of [':nobody:', '`:dance:`', '```\n:dance:\n```', 'https://x.example/:dance:', '<a:dance:42>', 'a:dance:', ':dance:b', '\\:dance:']) {
      expect(convertCustomEmojiShortcodes(text, lookup)).toBe(text);
    }
  });

  it('sends the text as typed when the tokens would make it too long', () => {
    const long = ':dance: '.repeat(450);
    expect(convertCustomEmojiShortcodes(long, lookup)).toBe(long);
  });
});

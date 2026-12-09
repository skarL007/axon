import React, { useRef, useEffect, useMemo } from 'react';
import Picker from '@emoji-mart/react';
import data from '@emoji-mart/data';
import type { EmojiMartData } from '@emoji-mart/data';
import { useTranslation } from 'react-i18next';
import { formatCustomEmoji } from '@backspace/shared';
import { SparkleIcon } from '../ui/SparkleIcon';
import { getEmojiIndex, useEmojiStore, type ResolvedCustomEmoji } from '../../stores/emojiStore';
import { useSpaceStore } from '../../stores/spaceStore';
import { getApiForOrigin } from '../../utils/crossStoreResolvers';

interface EmojiPickerProps {
  /**
   * The picked emoji. A Unicode emoji arrives as itself; a custom emoji
   * (only with `includeCustom`) as its `<:name:id>` token.
   */
  onEmojiSelect: (emoji: { native: string }) => void;
  /**
   * Mobile rendering: stretch the picker to fill its container width
   * (the parent bottom-sheet provides the viewport-wide bounds), use
   * larger touch targets, and let the picker's own scroll area expand
   * to consume the available height of the sheet.
   */
  mobile?: boolean;
  /**
   * Offer the user's custom emoji, one category per space (the current
   * space's first). Off for pickers whose value must be a Unicode emoji,
   * like a soundboard sound's.
   */
  includeCustom?: boolean;
  /**
   * Shown only when the picker adds a reaction (never in the composer): a
   * "Super reaction" switch above the emoji. `enabled` is whether the pick
   * adds a super reaction; the owner keeps that state and reads it on select.
   */
  superReaction?: {
    enabled: boolean;
    onChange: (enabled: boolean) => void;
  };
}

const UNICODE_CATEGORIES = ['frequent', 'people', 'nature', 'foods', 'activity', 'places', 'objects', 'symbols', 'flags'];

/** emoji-mart id of a custom emoji; never collides with a Unicode emoji's id. */
const MART_ID_PREFIX = 'bs_custom_';

interface MartCustomEmoji {
  id: string;
  name: string;
  keywords: string[];
  skins: Array<{ src: string }>;
}

interface MartCustomCategory {
  id: string;
  name: string;
  icon?: { src: string };
  emojis: MartCustomEmoji[];
}

/** What emoji-mart hands `onEmojiSelect`: `native` for a Unicode emoji, only `id` (and `src`) for a custom one. */
interface MartSelection {
  id?: string;
  native?: string;
}

export function spaceIconUrl(icon: string | null | undefined, origin: string): string | undefined {
  if (!icon) return undefined;
  if (icon.startsWith('http://') || icon.startsWith('https://')) return icon;
  if (icon.startsWith('/')) return origin ? `${origin.replace(/\/$/, '')}${icon}` : icon;
  return getApiForOrigin(origin).uploads.url(icon);
}

export function EmojiPicker({ onEmojiSelect, mobile = false, includeCustom = false, superReaction }: EmojiPickerProps) {
  const { t } = useTranslation('chat');
  const containerRef = useRef<HTMLDivElement>(null);
  const byOrigin = useEmojiStore((s) => s.byOrigin);
  const spaces = useSpaceStore((s) => s.spaces);
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId);

  // Prevent keyboard events from bubbling out (e.g. Enter submitting the chat input)
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const stop = (e: KeyboardEvent) => e.stopPropagation();
    el.addEventListener('keydown', stop);
    return () => el.removeEventListener('keydown', stop);
  }, []);

  const custom = useMemo(() => {
    const byMartId = new Map<string, ResolvedCustomEmoji>();
    const categories: MartCustomCategory[] = [];
    if (!includeCustom) return { categories, byMartId };
    const index = getEmojiIndex(byOrigin);
    const groups = new Map<string, ResolvedCustomEmoji[]>();
    for (const emoji of index.byId.values()) {
      const key = `${emoji.origin}\u0000${emoji.spaceId}`;
      const group = groups.get(key);
      if (group) group.push(emoji);
      else groups.set(key, [emoji]);
    }
    const ordered = [...groups.entries()].sort(([, a], [, b]) =>
      Number(b[0]?.spaceId === currentSpaceId) - Number(a[0]?.spaceId === currentSpaceId));
    for (const [, group] of ordered) {
      const first = group[0];
      if (!first) continue;
      const space = spaces.find((s) => s.id === first.spaceId && (s._instanceOrigin ?? '') === first.origin);
      const icon = spaceIconUrl(space?.icon, first.origin);
      categories.push({
        id: `bs_space_${categories.length}`,
        name: space?.name ?? first.spaceId,
        ...(icon ? { icon: { src: icon } } : {}),
        emojis: group.map((emoji) => {
          const martId = `${MART_ID_PREFIX}${emoji.id}`;
          byMartId.set(martId, emoji);
          return { id: martId, name: emoji.name, keywords: [emoji.name], skins: [{ src: emoji.url }] };
        }),
      });
    }
    return { categories, byMartId };
  }, [includeCustom, byOrigin, spaces, currentSpaceId]);

  // emoji-mart keeps every custom emoji it was ever given in its shared data
  // set, and the frequent row can name one; hide the ones the user no longer has.
  const staleCustomIds = useMemo(() => Object.keys((data as EmojiMartData).emojis)
    .filter((id) => id.startsWith(MART_ID_PREFIX) && !custom.byMartId.has(id)), [custom]);

  const handleSelect = (selection: MartSelection) => {
    if (selection.native) {
      onEmojiSelect({ native: selection.native });
      return;
    }
    const emoji = selection.id ? custom.byMartId.get(selection.id) : undefined;
    if (emoji) onEmojiSelect({ native: formatCustomEmoji(emoji) });
  };

  // emoji-mart's Picker computes its own internal width from
  // `perLine * emojiButtonSize` UNLESS `dynamicWidth` is set, in which case
  // it stretches to its parent's width. On mobile we want full-viewport.
  // The mobile sheet wraps this picker in `flex-1 min-h-0 flex flex-col`,
  // so we make the wrapper fill that space and tell the picker to expand.
  //
  // The `<em-emoji-picker>` custom element has no intrinsic stretch behavior:
  // even with `dynamicWidth: true` it ships with `display: flex` but no
  // `width: 100%`, so it shrinks to its perLine*emojiButtonSize content width
  // unless we force it to fill. The `emoji-picker-wrapper--mobile` modifier
  // applies that override (see globals.css) — desktop keeps the legacy
  // intrinsic-width sizing.
  const wrapperClass = mobile
    ? 'emoji-picker-wrapper emoji-picker-wrapper--mobile flex-1 min-h-0 w-full overflow-hidden'
    : 'emoji-picker-wrapper';

  // emoji-mart filters `categories` against the list it built on its first
  // run, which never holds custom categories added later; its default order is
  // the Unicode list below, so the prop is left out whenever custom emoji are
  // passed, and they follow the Unicode categories.
  const categoryProps = custom.categories.length > 0
    ? { custom: custom.categories }
    : { categories: UNICODE_CATEGORIES };

  return (
    <div ref={containerRef} className={wrapperClass}>
      {superReaction && (
        <button
          type="button"
          role="switch"
          aria-checked={superReaction.enabled}
          onClick={() => superReaction.onChange(!superReaction.enabled)}
          className={`w-full flex items-center gap-2 px-3 h-11 text-left border-b border-white/[0.06] transition-colors ${
            superReaction.enabled ? 'reaction-pill-super rounded-none' : 'hover:bg-interactive-hover'
          }`}
        >
          <SparkleIcon size={16} className={superReaction.enabled ? 'reaction-pill-sparkle' : 'text-txt-tertiary'} />
          <span className="flex flex-col min-w-0 flex-1">
            <span className={`text-[13px] font-semibold leading-[16px] ${superReaction.enabled ? 'text-txt-primary' : 'text-txt-secondary'}`}>
              {t('message.reactions.superLabel')}
            </span>
            <span className="text-[11px] leading-[14px] text-txt-tertiary truncate">{t('message.reactions.superHint')}</span>
          </span>
          <span
            aria-hidden="true"
            className={`relative inline-flex h-4 w-7 flex-shrink-0 rounded-full transition-colors ${
              superReaction.enabled ? 'bg-accent-lavender' : 'bg-white/[0.12]'
            }`}
          >
            <span
              className={`absolute top-0.5 h-3 w-3 rounded-full bg-white transition-transform ${
                superReaction.enabled ? 'translate-x-3.5' : 'translate-x-0.5'
              }`}
            />
          </span>
        </button>
      )}
      <Picker
        data={data}
        onEmojiSelect={handleSelect}
        theme="dark"
        set="native"
        skinTonePosition="search"
        previewPosition="none"
        navPosition="bottom"
        perLine={mobile ? 8 : 10}
        maxFrequentRows={2}
        emojiSize={mobile ? 28 : 24}
        emojiButtonSize={mobile ? 40 : 32}
        dynamicWidth={mobile ? true : false}
        exceptEmojis={staleCustomIds}
        {...categoryProps}
      />
    </div>
  );
}

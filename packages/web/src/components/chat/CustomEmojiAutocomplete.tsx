import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { EMOJI_NAME_MAX_LENGTH, EMOJI_NAME_MIN_LENGTH } from '@backspace/shared';
import { useFloatingPosition } from '../../hooks/useFloatingPosition';
import { usePortalContainer } from '../../hooks/usePortalContainer';
import { useUIStore } from '../../stores/uiStore';
import type { ResolvedCustomEmoji } from '../../stores/emojiStore';

export interface EmojiAutocompleteTrigger {
  /** Characters typed after `:` (minimum EMOJI_NAME_MIN_LENGTH). */
  query: string;
  /** Index of the opening `:` in the composer draft. */
  startIndex: number;
}

const TRIGGER_REGEX = new RegExp(`:([A-Za-z0-9_]{${EMOJI_NAME_MIN_LENGTH},${EMOJI_NAME_MAX_LENGTH}})$`);
const BLOCKED_PRECEDING_CHAR = /[A-Za-z0-9:/\\]/;

/**
 * Returns true when `position` in `text` sits inside an unclosed inline or
 * fenced code span (ignoring escaped backticks).
 */
function isInsideCodeSpan(text: string): boolean {
  let inFence = false;
  let inInline = false;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '\\' && !inFence && !inInline) {
      i += 1;
      continue;
    }
    if (!inInline && text.startsWith('```', i)) {
      inFence = !inFence;
      i += 2;
      continue;
    }
    if (!inFence && text[i] === '`') {
      inInline = !inInline;
    }
  }
  return inFence || inInline;
}

/**
 * Detect an active `:query` custom-emoji trigger directly before `cursorPos`.
 * Requires at least `EMOJI_NAME_MIN_LENGTH` (2) valid shortcode characters
 * after `:`, no whitespace, a clean word boundary (not glued to letters,
 * digits, URLs, escaped colons, or existing `<a?:name:id>` tokens), and
 * outside code spans.
 */
export function detectEmojiAutocompleteTrigger(
  value: string,
  cursorPos: number,
): EmojiAutocompleteTrigger | null {
  const safeCursor = Math.max(0, Math.min(cursorPos, value.length));
  const beforeCursor = value.slice(0, safeCursor);
  const match = TRIGGER_REGEX.exec(beforeCursor);
  if (!match || match[1] === undefined) return null;

  const startIndex = safeCursor - match[0].length;
  const charBefore = startIndex > 0 ? beforeCursor[startIndex - 1] : undefined;

  if (charBefore !== undefined && BLOCKED_PRECEDING_CHAR.test(charBefore)) {
    return null;
  }
  // Never trigger inside `<:name` or `<a:name` tokens already being typed/edited.
  if (charBefore === '<') return null;

  if (isInsideCodeSpan(beforeCursor.slice(0, startIndex))) {
    return null;
  }

  return {
    query: match[1],
    startIndex,
  };
}

/**
 * Rank and filter custom emoji candidates for `:query` autocomplete.
 * Exact matches come first, then prefix matches, then substring matches;
 * within each match tier, emojis from `currentSpaceId` are prioritized.
 */
export function filterCustomEmojiCandidates(
  all: readonly ResolvedCustomEmoji[],
  query: string,
  currentSpaceId: string | null,
  limit = 10,
): ResolvedCustomEmoji[] {
  const q = query.trim().toLowerCase();
  if (q.length < EMOJI_NAME_MIN_LENGTH || limit <= 0) return [];

  const seen = new Set<string>();
  const scored: Array<{ emoji: ResolvedCustomEmoji; rank: number; local: number; lower: string }> = [];

  for (const emoji of all) {
    if (seen.has(emoji.id)) continue;
    const lower = emoji.name.toLowerCase();
    let rank: number;
    if (lower === q) rank = 0;
    else if (lower.startsWith(q)) rank = 1;
    else if (lower.includes(q)) rank = 2;
    else continue;

    seen.add(emoji.id);
    scored.push({
      emoji,
      rank,
      local: currentSpaceId && emoji.spaceId === currentSpaceId ? 0 : 1,
      lower,
    });
  }

  scored.sort(
    (a, b) =>
      a.rank - b.rank ||
      a.local - b.local ||
      a.lower.localeCompare(b.lower) ||
      a.emoji.id.localeCompare(b.emoji.id),
  );

  return scored.slice(0, limit).map((entry) => entry.emoji);
}

interface CustomEmojiAutocompleteProps {
  candidates: ResolvedCustomEmoji[];
  selectedIndex: number;
  onSelect: (emoji: ResolvedCustomEmoji) => void;
  onHighlight?: (index: number) => void;
  anchorRef: React.RefObject<HTMLElement | null>;
  listboxId: string;
  optionIdPrefix: string;
  spaceNames: ReadonlyMap<string, string>;
}

interface EmojiListContentProps {
  candidates: ResolvedCustomEmoji[];
  selectedIndex: number;
  selectedRef: React.RefObject<HTMLDivElement>;
  onSelect: (emoji: ResolvedCustomEmoji) => void;
  onHighlight?: (index: number) => void;
  listboxId: string;
  optionIdPrefix: string;
  spaceNames: ReadonlyMap<string, string>;
  mobile: boolean;
}

function EmojiListContent({
  candidates,
  selectedIndex,
  selectedRef,
  onSelect,
  onHighlight,
  listboxId,
  optionIdPrefix,
  spaceNames,
  mobile,
}: EmojiListContentProps) {
  const { t } = useTranslation(['spaces', 'chat']);
  const rowSizing = mobile ? 'gap-3 px-3 py-2.5 min-h-[44px]' : 'gap-2.5 px-2.5 py-1.5';

  return (
    <>
      <div className="label-caps px-2.5 py-1.5 text-txt-tertiary" aria-hidden="true">
        {t('spaces:settings.emoji.title')}
      </div>
      <div
        id={listboxId}
        role="listbox"
        aria-label={t('spaces:settings.emoji.title')}
        className="pb-1"
      >
        {candidates.map((emoji, index) => {
          const isSelected = index === selectedIndex;
          const spaceName = spaceNames.get(`${emoji.origin}\u0000${emoji.spaceId}`);
          return (
            <div
              key={emoji.id}
              id={`${optionIdPrefix}-${index}`}
              ref={isSelected ? selectedRef : undefined}
              role="option"
              aria-selected={isSelected}
              onMouseDown={(e) => {
                // Keep focus inside the composer textarea while clicking a row.
                e.preventDefault();
              }}
              onMouseEnter={() => onHighlight?.(index)}
              onClick={() => onSelect(emoji)}
              className={`flex items-center mx-1 rounded cursor-pointer transition-colors ${rowSizing} ${
                isSelected ? 'bg-interactive-selected text-txt-primary' : 'hover:bg-interactive-hover'
              }`}
            >
              <img
                src={emoji.url}
                alt={`:${emoji.name}:`}
                draggable={false}
                decoding="async"
                className={`${mobile ? 'w-7 h-7' : 'w-6 h-6'} object-contain shrink-0 select-none`}
              />
              <span
                className={`${mobile ? 'text-[15px]' : 'text-[14px]'} font-medium text-txt-primary truncate`}
              >
                {`:${emoji.name}:`}
              </span>
              {emoji.animated && (
                <span
                  className="glass-pill px-1.5 py-0.5 rounded text-caps text-txt-secondary shrink-0"
                  title={t('spaces:settings.emoji.animated')}
                >
                  {t('spaces:settings.emoji.animated')}
                </span>
              )}
              {spaceName && (
                <span className="ml-auto pl-2 text-meta text-txt-tertiary truncate max-w-[110px] shrink-0">
                  {spaceName}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}

function DesktopEmojiAutocomplete(props: CustomEmojiAutocompleteProps) {
  const { candidates, selectedIndex, anchorRef } = props;
  const selectedRef = useRef<HTMLDivElement>(null);
  const floatingRef = useRef<HTMLDivElement>(null);
  const portalContainer = usePortalContainer();

  const { style } = useFloatingPosition(anchorRef, floatingRef, {
    placement: 'top',
    offset: 4,
    enabled: candidates.length > 0,
  });

  useEffect(() => {
    selectedRef.current?.scrollIntoView({ block: 'nearest' });
  }, [selectedIndex]);

  return createPortal(
    <div
      ref={floatingRef}
      style={style}
      className="w-[300px] max-w-[calc(100*var(--app-vw)-16px)]"
    >
      <div className="glass rounded-lg overflow-hidden max-h-[320px] overflow-y-auto scrollbar-thin">
        <EmojiListContent
          candidates={props.candidates}
          selectedIndex={props.selectedIndex}
          selectedRef={selectedRef}
          onSelect={props.onSelect}
          onHighlight={props.onHighlight}
          listboxId={props.listboxId}
          optionIdPrefix={props.optionIdPrefix}
          spaceNames={props.spaceNames}
          mobile={false}
        />
      </div>
    </div>,
    portalContainer,
  );
}

function MobileEmojiAutocomplete(props: CustomEmojiAutocompleteProps) {
  const { selectedIndex } = props;
  const selectedRef = useRef<HTMLDivElement>(null);
  const portalContainer = usePortalContainer();

  useEffect(() => {
    selectedRef.current?.scrollIntoView({ block: 'nearest' });
  }, [selectedIndex]);

  return createPortal(
    <>
      <div className="fixed inset-0 z-[300] bg-black/30 pointer-events-none" />
      <div
        className="fixed left-0 right-0 z-[301] rounded-t-2xl glass-modal animate-slide-up-sheet flex flex-col"
        style={{
          bottom: 'var(--keyboard-inset)',
          paddingBottom: 'var(--safe-bottom)',
          maxHeight: 'min(calc(50*var(--app-dvh)), calc(50*var(--app-vh)))',
        }}
      >
        <div className="w-10 h-1 bg-txt-tertiary/30 rounded-full mx-auto mt-2 mb-1 shrink-0" />
        <div className="flex-1 min-h-0 overflow-y-auto scrollbar-thin">
          <EmojiListContent
            candidates={props.candidates}
            selectedIndex={props.selectedIndex}
            selectedRef={selectedRef}
            onSelect={props.onSelect}
            onHighlight={props.onHighlight}
            listboxId={props.listboxId}
            optionIdPrefix={props.optionIdPrefix}
            spaceNames={props.spaceNames}
            mobile={true}
          />
        </div>
      </div>
    </>,
    portalContainer,
  );
}

export function CustomEmojiAutocomplete(props: CustomEmojiAutocompleteProps) {
  const isMobile = useUIStore((s) => s.isMobile);
  if (props.candidates.length === 0) return null;
  return isMobile ? <MobileEmojiAutocomplete {...props} /> : <DesktopEmojiAutocomplete {...props} />;
}

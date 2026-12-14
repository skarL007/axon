import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { WatchPartyQueueItem } from '@backspace/shared';
import {
  classifyWatchPartyInput,
  parseWatchPartyMultiLinks,
  WATCH_PARTY_MAX_BATCH_URLS,
  WATCH_PARTY_MAX_QUEUE_ITEMS,
  WATCH_PARTY_MAX_URL_LENGTH,
  youtubeThumbnailUrl,
  type ParsedWatchPartyMultiLinkValid,
} from '@backspace/shared/src/watchParty';
import { VOICE_CHROME_ATTR } from '../../../hooks/usePointerReveal';
import { useWatchPartyStore } from '../../../stores/watchPartyStore';
import { useAuthStore } from '../../../stores/authStore';
import { HttpError } from '../../../api/client';
import { describeError } from '../../../i18n/errors';
import { useSelfIdInChannel } from '../../../utils/channelUser';
import { Avatar } from '../../ui/Avatar';
import {
  addToWatchPartyQueue,
  clearWatchPartyQueue,
  removeFromWatchPartyQueue,
  reorderWatchPartyQueue,
  selectWatchPartyItem,
} from '../../../utils/watchPartyCommands';
import {
  toDraftWatchPartyLink,
  useWatchPartyContributor,
  watchPartyItemLabel,
  type DraftWatchPartyLink,
} from './watchPartyContributor';

interface WatchPartyPlaylistPanelProps {
  channelId: string;
  items: WatchPartyQueueItem[];
  currentIndex: number;
  isPlaying: boolean;
  activePlayerTitle: string | null;
  onSelectItem: (itemId: string) => void;
  onClose: () => void;
}

function ContributorBadgeAvatar({
  channelId,
  userId,
  fallbackName,
}: {
  channelId: string;
  userId: string;
  fallbackName?: string;
}) {
  const { t } = useTranslation('voice');
  const contributor = useWatchPartyContributor(channelId, userId, fallbackName);
  const label = contributor?.name ?? t('cinema.playlist.unknownContributor');
  return (
    <span title={label} className="inline-flex rounded-full ring-1 ring-black/70">
      <Avatar
        src={contributor?.avatar}
        name={label}
        size={18}
        userId={userId}
        user={contributor?.user}
        avatarColor={contributor?.avatarColor}
        decoration={false}
      />
    </span>
  );
}

function PlaylistRow({
  channelId,
  item,
  index,
  total,
  canReorder,
  isActive,
  isPlaying,
  activePlayerTitle,
  onSelect,
}: {
  channelId: string;
  item: WatchPartyQueueItem;
  index: number;
  total: number;
  canReorder: boolean;
  isActive: boolean;
  isPlaying: boolean;
  activePlayerTitle: string | null;
  onSelect: () => void;
}) {
  const { t } = useTranslation('voice');
  const contributor = useWatchPartyContributor(channelId, item.addedBy, item.addedByName);
  const contributorName = contributor?.name ?? t('cinema.playlist.unknownContributor');
  const thumb = youtubeThumbnailUrl(item.source);
  const title = item.source.title
    ?? (isActive ? activePlayerTitle : null)
    ?? watchPartyItemLabel(item.source, t('cinema.player.fallbackTitle'));

  return (
    <div
      className={`group flex items-center gap-2.5 rounded-xl px-2 py-2 transition-colors ${
        isActive
          ? 'bg-accent-primary/15 ring-1 ring-accent-primary/35'
          : 'hover:bg-white/[0.06]'
      }`}
    >
      <button
        type="button"
        onClick={onSelect}
        className="flex min-w-0 flex-1 items-center gap-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus rounded-lg"
      >
        <span className={`w-5 text-center text-[11px] font-semibold tabular-nums flex-shrink-0 ${isActive ? 'text-focus' : 'text-txt-tertiary'}`}>
          {isActive && isPlaying ? (
            <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" className="mx-auto" aria-hidden="true">
              <path d="M8 5v14l11-7z" />
            </svg>
          ) : (
            index + 1
          )}
        </span>

        <div className="relative h-10 w-16 flex-shrink-0 overflow-hidden rounded-md bg-black/60 ring-1 ring-white/10 flex items-center justify-center">
          {thumb ? (
            <img src={thumb} alt="" loading="lazy" className="h-full w-full object-cover" />
          ) : (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" className="text-txt-tertiary" aria-hidden="true">
              <path d="M18 4l2 4h-3l-2-4h-2l2 4h-3l-2-4H8l2 4H7L5 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V4h-4z" />
            </svg>
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 min-w-0">
            <p className={`truncate text-xs font-medium leading-snug ${isActive ? 'text-txt-primary' : 'text-txt-secondary group-hover:text-txt-primary'}`}>
              {title}
            </p>
            {isActive && (
              <span className="flex-shrink-0 rounded-full bg-accent-primary/25 px-1.5 py-px text-[9px] font-semibold text-txt-primary">
                {t('cinema.playlist.nowPlaying')}
              </span>
            )}
          </div>
          <div className="mt-1 flex items-center gap-1.5 min-w-0">
            <Avatar
              src={contributor?.avatar}
              name={contributorName}
              size={16}
              userId={item.addedBy}
              user={contributor?.user}
              avatarColor={contributor?.avatarColor}
              decoration={false}
            />
            <span
              className="truncate text-[11px] font-medium text-txt-secondary"
              style={contributor?.nameColor ? { color: contributor.nameColor } : undefined}
            >
              {contributorName}
            </span>
            {contributor?.isSelf && (
              <span className="flex-shrink-0 rounded bg-accent-primary/20 px-1.5 py-px text-[10px] font-semibold text-txt-primary">
                {t('cinema.playlist.youTag')}
              </span>
            )}
          </div>
        </div>
      </button>

      <div className="flex items-center gap-0.5 flex-shrink-0 opacity-80 group-hover:opacity-100 focus-within:opacity-100">
        {canReorder && total > 1 && (
          <>
            <button
              type="button"
              disabled={index === 0}
              onClick={() => reorderWatchPartyQueue(item.id, index - 1)}
              aria-label={t('cinema.playlist.moveUp')}
              title={t('cinema.playlist.moveUp')}
              className="w-8 h-8 wide:w-6 wide:h-6 rounded-md flex items-center justify-center text-txt-tertiary hover:text-txt-primary hover:bg-white/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-25 disabled:pointer-events-none transition-colors"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M7.41 15.41L12 10.83l4.59 4.58L18 14l-6-6-6 6z" />
              </svg>
            </button>
            <button
              type="button"
              disabled={index === total - 1}
              onClick={() => reorderWatchPartyQueue(item.id, index + 1)}
              aria-label={t('cinema.playlist.moveDown')}
              title={t('cinema.playlist.moveDown')}
              className="w-8 h-8 wide:w-6 wide:h-6 rounded-md flex items-center justify-center text-txt-tertiary hover:text-txt-primary hover:bg-white/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-25 disabled:pointer-events-none transition-colors"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M7.41 8.59L12 13.17l4.59-4.58L18 10l-6 6-6-6z" />
              </svg>
            </button>
          </>
        )}
        <button
          type="button"
          onClick={() => removeFromWatchPartyQueue(item.id)}
          aria-label={t('cinema.playlist.remove')}
          title={t('cinema.playlist.remove')}
          className="w-8 h-8 wide:w-6 wide:h-6 rounded-md flex items-center justify-center text-txt-tertiary hover:text-txt-danger hover:bg-accent-rose/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus transition-colors"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z" />
          </svg>
        </button>
      </div>
    </div>
  );
}

/**
 * Floating synchronized collaborative playlist drawer over the watch party
 * stage. Every participant in the voice call can inspect who added each track,
 * filter by their own picks, paste one or multiple links in batch, reorder,
 * select, or remove items in real time.
 */
export function WatchPartyPlaylistPanel({
  channelId,
  items,
  currentIndex,
  isPlaying,
  activePlayerTitle,
  onSelectItem,
  onClose,
}: WatchPartyPlaylistPanelProps) {
  const { t } = useTranslation(['voice', 'common']);
  const inputId = useId();
  const nextDraftIdRef = useRef(1);
  const [url, setUrl] = useState('');
  const [stagedLinks, setStagedLinks] = useState<DraftWatchPartyLink[]>([]);
  const [skippedInvalidCount, setSkippedInvalidCount] = useState(0);
  const [localError, setLocalError] = useState<string | null>(null);
  const [filterMode, setFilterMode] = useState<'all' | 'mine'>('all');

  const pendingQueueAdd = useWatchPartyStore((s) => s.pendingQueueAdd);
  const queueAddError = useWatchPartyStore((s) => s.queueAddError);
  const queueAddConfirmedAt = useWatchPartyStore((s) => s.queueAddConfirmedAt);
  const lastConfirmedRef = useRef<number | null>(queueAddConfirmedAt);

  const selfId = useSelfIdInChannel(channelId);
  const authUser = useAuthStore((s) => s.user);
  const isItemMine = useCallback(
    (addedBy: string): boolean => Boolean(
      (selfId && addedBy === selfId)
      || (authUser && (addedBy === authUser.id || addedBy === authUser.homeUserId)),
    ),
    [selfId, authUser],
  );

  useEffect(() => {
    useWatchPartyStore.getState().clearQueueAddState();
  }, []);

  useEffect(() => {
    if (queueAddConfirmedAt !== null && queueAddConfirmedAt !== lastConfirmedRef.current) {
      lastConfirmedRef.current = queueAddConfirmedAt;
      setUrl('');
      setStagedLinks([]);
      setSkippedInvalidCount(0);
      setLocalError(null);
    }
  }, [queueAddConfirmedAt]);

  const parsedInput = useMemo(() => parseWatchPartyMultiLinks(url), [url]);

  const uniqueContributors = useMemo(() => {
    const map = new Map<string, string | undefined>();
    for (const item of items) {
      if (!map.has(item.addedBy)) {
        map.set(item.addedBy, item.addedByName);
      }
    }
    return Array.from(map.entries()).map(([userId, fallbackName]) => ({ userId, fallbackName }));
  }, [items]);

  const showFilterPills = uniqueContributors.length > 1;
  const effectiveFilter: 'all' | 'mine' = showFilterPills ? filterMode : 'all';

  useEffect(() => {
    if (!showFilterPills && filterMode !== 'all') {
      setFilterMode('all');
    }
  }, [showFilterPills, filterMode]);

  const mineCount = useMemo(
    () => items.filter((item) => isItemMine(item.addedBy)).length,
    [items, isItemMine],
  );

  const visibleEntries = useMemo(
    () => items
      .map((item, idx) => ({ item, idx }))
      .filter(({ item }) => effectiveFilter === 'all' || isItemMine(item.addedBy)),
    [items, effectiveFilter, isItemMine],
  );

  const submitting = pendingQueueAdd !== null;
  const remainingSlots = Math.max(0, WATCH_PARTY_MAX_QUEUE_ITEMS - items.length);
  const full = remainingSlots <= 0;
  const serverError = queueAddError === null
    ? null
    : queueAddError === 'no_response'
      ? t('voice:cinema.dialog.noResponse')
      : describeError(new HttpError(0, queueAddError, undefined, queueAddError));
  const error = localError ?? serverError;

  const makeDrafts = (entries: readonly ParsedWatchPartyMultiLinkValid[]): DraftWatchPartyLink[] => {
    const ytFallback = t('voice:cinema.playlist.youtubeVideo');
    const plFallback = t('voice:cinema.dialog.youtubePlaylistBadge');
    const directFallback = t('voice:cinema.playlist.directVideo');
    return entries.map((entry) =>
      toDraftWatchPartyLink(entry, `panel-draft-${nextDraftIdRef.current++}`, ytFallback, plFallback, directFallback),
    );
  };

  const appendValidToStaged = (validEntries: readonly ParsedWatchPartyMultiLinkValid[], invalidCount: number) => {
    const cap = Math.min(WATCH_PARTY_MAX_BATCH_URLS, remainingSlots);
    const spaceLeft = Math.max(0, cap - stagedLinks.length);
    const accepted = validEntries.slice(0, spaceLeft);
    if (accepted.length > 0) {
      setStagedLinks((prev) => [...prev, ...makeDrafts(accepted)]);
    }
    if (invalidCount > 0) {
      setSkippedInvalidCount((prev) => prev + invalidCount);
    }
    setUrl('');
    setLocalError(null);
  };

  const handleInputChange = (nextValue: string) => {
    setLocalError(null);
    const parsed = parseWatchPartyMultiLinks(nextValue);
    if ((nextValue.includes('\n') || parsed.entries.length >= 2) && parsed.valid.length >= 1) {
      appendValidToStaged(parsed.valid, parsed.invalid.length);
      return;
    }
    setUrl(nextValue);
    if (stagedLinks.length === 0) {
      setSkippedInvalidCount(0);
    }
  };

  const handleStageCurrent = () => {
    if (submitting || full || url.trim().length === 0) return;
    if (parsedInput.valid.length > 0) {
      appendValidToStaged(parsedInput.valid, parsedInput.invalid.length);
      return;
    }
    const firstInvalid = parsedInput.invalid[0];
    if (firstInvalid?.reason === 'protected_service') {
      setLocalError(t('voice:cinema.dialog.protectedTitle'));
    } else if (firstInvalid?.reason === 'unsupported_youtube_url') {
      setLocalError(t('voice:cinema.dialog.unsupportedYoutube'));
    } else {
      setLocalError(t('voice:cinema.dialog.invalidUrl'));
    }
  };

  const submitAdd = () => {
    if (submitting || full) return;

    if (stagedLinks.length === 0 && parsedInput.entries.length <= 1) {
      const classified = classifyWatchPartyInput(url);
      if (!classified.ok) {
        if (classified.reason === 'protected_service') {
          setLocalError(t('voice:cinema.dialog.protectedTitle'));
        } else if (classified.reason === 'unsupported_youtube_url') {
          setLocalError(t('voice:cinema.dialog.unsupportedYoutube'));
        } else {
          setLocalError(t('voice:cinema.dialog.invalidUrl'));
        }
        return;
      }
      setLocalError(null);
      if (!addToWatchPartyQueue(url.trim(), undefined, { importPlaylist: true })) {
        setLocalError(t('voice:cinema.dialog.notInChannel'));
      }
      return;
    }

    const combinedUrls = [
      ...stagedLinks.map((item) => item.rawUrl),
      ...parsedInput.valid.map((item) => item.raw),
    ].slice(0, Math.min(WATCH_PARTY_MAX_BATCH_URLS, remainingSlots));

    if (combinedUrls.length === 0) {
      const firstInvalid = parsedInput.invalid[0];
      if (firstInvalid?.reason === 'protected_service') {
        setLocalError(t('voice:cinema.dialog.protectedTitle'));
      } else if (firstInvalid?.reason === 'unsupported_youtube_url') {
        setLocalError(t('voice:cinema.dialog.unsupportedYoutube'));
      } else {
        setLocalError(t('voice:cinema.dialog.invalidUrl'));
      }
      return;
    }

    if (parsedInput.invalid.length > 0) {
      setSkippedInvalidCount((prev) => prev + parsedInput.invalid.length);
    }
    setLocalError(null);
    const payload = combinedUrls.length === 1 ? combinedUrls[0]! : combinedUrls;
    if (!addToWatchPartyQueue(payload, undefined, { importPlaylist: true })) {
      setLocalError(t('voice:cinema.dialog.notInChannel'));
    }
  };

  const handleAdd = (e: FormEvent) => {
    e.preventDefault();
    submitAdd();
  };

  const handleTextareaKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Enter') return;
    if (e.metaKey || e.ctrlKey) {
      e.preventDefault();
      submitAdd();
      return;
    }
    if (!e.shiftKey) {
      e.preventDefault();
      if (stagedLinks.length > 0 && parsedInput.valid.length > 0) {
        handleStageCurrent();
      } else {
        submitAdd();
      }
    }
  };

  const totalPendingCount = stagedLinks.length + parsedInput.valid.length;
  const hasSubmitInput = stagedLinks.length > 0 || url.trim().length > 0;
  const addButtonLabel = submitting
    ? t('voice:cinema.playlist.adding')
    : stagedLinks.length > 0 || totalPendingCount > 1
      ? t('voice:cinema.playlist.addMany', { count: Math.max(1, totalPendingCount) })
      : t('voice:cinema.playlist.add');

  return (
    <div
      {...{ [VOICE_CHROME_ATTR]: '' }}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          onClose();
        }
        e.stopPropagation();
      }}
      role="region"
      aria-label={t('voice:cinema.playlist.title')}
      className="absolute right-3 bottom-24 z-[28] w-96 max-w-[calc(100%-1.5rem)] max-h-[calc(100%-8.5rem)] flex flex-col glass-modal rounded-2xl border border-white/[0.08] shadow-2xl overflow-hidden animate-fade-in"
    >
      <div className="flex items-center gap-2 px-3.5 py-2.5 border-b border-white/[0.07]">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" className="text-focus flex-shrink-0" aria-hidden="true">
          <path d="M4 10h12v2H4zm0-4h12v2H4zm0 8h8v2H4zm10 0v6l5-3z" />
        </svg>
        <h3 className="text-sm font-semibold text-txt-primary flex-1 truncate">
          {t('voice:cinema.playlist.title')}
          <span className="ml-1.5 text-xs font-normal tabular-nums text-txt-tertiary">
            {currentIndex + 1}/{items.length}
          </span>
        </h3>
        {items.length > 1 && (
          <button
            type="button"
            onClick={() => clearWatchPartyQueue()}
            className="text-[11px] font-medium text-txt-tertiary hover:text-txt-danger px-2 py-1 rounded-md hover:bg-accent-rose/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus transition-colors"
          >
            {t('voice:cinema.playlist.clear')}
          </button>
        )}
        <button
          type="button"
          onClick={onClose}
          aria-label={t('common:actions.close')}
          className="w-9 h-9 wide:w-7 wide:h-7 rounded-full flex items-center justify-center text-txt-tertiary hover:text-txt-primary hover:bg-white/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus transition-colors shrink-0"
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z" />
          </svg>
        </button>
      </div>

      {items.length > 0 && (
        <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-white/[0.06] bg-white/[0.02]">
          <div className="flex items-center gap-2 min-w-0">
            <div className="flex items-center -space-x-1.5 flex-shrink-0">
              {uniqueContributors.slice(0, 4).map((entry) => (
                <ContributorBadgeAvatar
                  key={entry.userId}
                  channelId={channelId}
                  userId={entry.userId}
                  fallbackName={entry.fallbackName}
                />
              ))}
            </div>
            <span className="truncate text-[11px] text-txt-secondary">
              {uniqueContributors.length > 1
                ? t('voice:cinema.playlist.contributorsCount', { count: uniqueContributors.length })
                : t('voice:cinema.playlist.collaborativeHint')}
            </span>
          </div>

          {showFilterPills && (
            <div className="flex items-center gap-1 flex-shrink-0" role="group" aria-label={t('voice:cinema.playlist.title')}>
              <button
                type="button"
                aria-pressed={effectiveFilter === 'all'}
                onClick={() => setFilterMode('all')}
                className={`rounded-full px-2 py-0.5 text-[10px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ${
                  effectiveFilter === 'all'
                    ? 'bg-accent-primary/25 text-txt-primary'
                    : 'text-txt-tertiary hover:text-txt-primary hover:bg-white/[0.06]'
                }`}
              >
                {t('voice:cinema.playlist.filterAll', { total: items.length })}
              </button>
              <button
                type="button"
                aria-pressed={effectiveFilter === 'mine'}
                onClick={() => setFilterMode('mine')}
                className={`rounded-full px-2 py-0.5 text-[10px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ${
                  effectiveFilter === 'mine'
                    ? 'bg-accent-primary/25 text-txt-primary'
                    : 'text-txt-tertiary hover:text-txt-primary hover:bg-white/[0.06]'
                }`}
              >
                {t('voice:cinema.playlist.filterMine', { total: mineCount })}
              </button>
            </div>
          )}
        </div>
      )}

      <form onSubmit={handleAdd} noValidate className="p-2.5 border-b border-white/[0.06]">
        <label htmlFor={inputId} className="sr-only">{t('voice:cinema.playlist.addMultiPlaceholder')}</label>
        <div className="flex items-start gap-1.5">
          <textarea
            id={inputId}
            rows={1}
            inputMode="url"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            maxLength={WATCH_PARTY_MAX_URL_LENGTH * 8}
            value={url}
            disabled={full}
            onChange={(e) => handleInputChange(e.target.value)}
            onKeyDown={handleTextareaKeyDown}
            placeholder={full ? t('voice:cinema.playlist.fullPlaceholder') : t('voice:cinema.playlist.addMultiPlaceholder')}
            className="input-search flex-1 min-w-0 min-h-[34px] max-h-[80px] rounded-lg px-2.5 py-1.5 text-xs resize-none leading-snug"
          />
          {!full && parsedInput.valid.length > 0 && stagedLinks.length < remainingSlots && (
            <button
              type="button"
              onClick={handleStageCurrent}
              disabled={submitting}
              aria-label={t('voice:cinema.playlist.stageLink')}
              title={t('voice:cinema.playlist.stageLink')}
              className="h-[34px] w-[34px] rounded-lg flex items-center justify-center text-txt-primary bg-interactive-hover hover:bg-interactive-selected focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus flex-shrink-0 transition-colors"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z" />
              </svg>
            </button>
          )}
          <button
            type="submit"
            disabled={submitting || full || !hasSubmitInput}
            className="btn-primary h-[34px] px-2.5 text-xs rounded-lg flex-shrink-0"
          >
            {addButtonLabel}
          </button>
        </div>

        {stagedLinks.length > 0 && (
          <div className="mt-2 rounded-lg border border-white/[0.08] bg-white/[0.03] overflow-hidden">
            <div className="flex items-center justify-between px-2 py-1 border-b border-white/[0.06]">
              <span className="text-[10px] font-semibold text-txt-secondary tabular-nums">
                {t('voice:cinema.dialog.selectedCount', { count: stagedLinks.length })}
              </span>
              <button
                type="button"
                onClick={() => {
                  setStagedLinks([]);
                  setSkippedInvalidCount(0);
                }}
                className="text-[10px] text-txt-tertiary hover:text-txt-danger transition-colors"
              >
                {t('voice:cinema.dialog.clearSelection')}
              </button>
            </div>
            <ul className="max-h-32 overflow-y-auto overscroll-contain divide-y divide-white/[0.05] p-1 space-y-0.5">
              {stagedLinks.map((draft) => (
                <li key={draft.id} className="flex items-center gap-2 rounded-md px-1 py-1">
                  <div className="h-7 w-12 flex-shrink-0 overflow-hidden rounded bg-black/60 ring-1 ring-white/10 flex items-center justify-center">
                    {draft.thumbnailUrl ? (
                      <img src={draft.thumbnailUrl} alt="" loading="lazy" className="h-full w-full object-cover" />
                    ) : (
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" className="text-txt-tertiary" aria-hidden="true">
                        <path d="M4 10h12v2H4zm0-4h12v2H4zm0 8h8v2H4zm10 0v6l5-3z" />
                      </svg>
                    )}
                  </div>
                  <span className="min-w-0 flex-1 truncate text-[11px] text-txt-primary">{draft.label}</span>
                  <button
                    type="button"
                    onClick={() => setStagedLinks((prev) => prev.filter((item) => item.id !== draft.id))}
                    aria-label={t('voice:cinema.dialog.removeFromSelection')}
                    title={t('voice:cinema.dialog.removeFromSelection')}
                    className="w-5 h-5 rounded flex items-center justify-center text-txt-tertiary hover:text-txt-danger hover:bg-accent-rose/15 flex-shrink-0 transition-colors"
                  >
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z" />
                    </svg>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {skippedInvalidCount > 0 && (
          <p role="status" className="mt-1.5 text-[11px] text-accent-amber leading-snug">
            {t('voice:cinema.dialog.invalidLinksSkipped', { count: skippedInvalidCount })}
          </p>
        )}
        {error && (
          <p role="alert" className="mt-1.5 text-[11px] text-txt-danger leading-snug">{error}</p>
        )}
      </form>

      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-2 space-y-1">
        {visibleEntries.length === 0 ? (
          <p className="py-6 text-center text-xs text-txt-tertiary">
            {t('voice:cinema.playlist.emptyMine')}
          </p>
        ) : (
          visibleEntries.map(({ item, idx }) => (
            <PlaylistRow
              key={item.id}
              channelId={channelId}
              item={item}
              index={idx}
              total={items.length}
              canReorder={effectiveFilter === 'all'}
              isActive={idx === currentIndex}
              isPlaying={isPlaying}
              activePlayerTitle={activePlayerTitle}
              onSelect={() => {
                selectWatchPartyItem(item.id);
                onSelectItem(item.id);
              }}
            />
          ))
        )}
      </div>
    </div>
  );
}

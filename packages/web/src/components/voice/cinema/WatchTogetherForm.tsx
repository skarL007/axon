import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  classifyWatchPartyInput,
  getWatchPartyQueue,
  parseWatchPartyMultiLinks,
  WATCH_PARTY_MAX_BATCH_URLS,
  WATCH_PARTY_MAX_QUEUE_ITEMS,
  WATCH_PARTY_MAX_TITLE_LENGTH,
  WATCH_PARTY_MAX_URL_LENGTH,
  type ParsedWatchPartyMultiLinkValid,
} from '@backspace/shared/src/watchParty';
import { useWatchPartyStore } from '../../../stores/watchPartyStore';
import { HttpError } from '../../../api/client';
import { describeError } from '../../../i18n/errors';
import { addToWatchPartyQueue, startWatchParty, stopWatchParty } from '../../../utils/watchPartyCommands';
import { openScreenShareSetup } from '../../../stores/screenShareSetupStore';
import { isElectron } from '../../../platform/platform';
import { browserCanCaptureDisplayAudio } from '../../../utils/systemAudioLoopback';
import { toDraftWatchPartyLink, type DraftWatchPartyLink } from './watchPartyContributor';

interface WatchTogetherFormProps {
  /** Closes the surface holding the form: after the server confirms, on end, on cancel. */
  onClose: () => void;
  /**
   * `modal`: the desktop dialog (focuses the link field, buttons in a row).
   * `sheet`: the mobile "More" sheet (no autofocus, so the keyboard only rises
   * when the user taps the field; full-width buttons with large touch targets).
   */
  variant: 'modal' | 'sheet';
}

/**
 * The "Watch together" form: paste one or multiple video / YouTube playlist
 * links, curate the pre-send list, and everyone in the voice channel plays the
 * queue in sync. Shared by `WatchTogetherDialog` (desktop) and the mobile
 * "More" sheet.
 */
export function WatchTogetherForm({ onClose, variant }: WatchTogetherFormProps) {
  const { t } = useTranslation(['voice', 'common']);
  const urlId = useId();
  const titleId = useId();
  const errorId = useId();
  const urlRef = useRef<HTMLTextAreaElement>(null);
  const nextDraftIdRef = useRef(1);
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [selectedLinks, setSelectedLinks] = useState<DraftWatchPartyLink[]>([]);
  const [skippedInvalidCount, setSkippedInvalidCount] = useState(0);
  const [limitNotice, setLimitNotice] = useState(false);
  const [importPlaylist, setImportPlaylist] = useState(true);
  const [localError, setLocalError] = useState<string | null>(null);
  const [addedNotice, setAddedNotice] = useState(false);
  const [protectedService, setProtectedService] = useState(false);

  const currentView = useWatchPartyStore((s) => s.current);
  const hasSession = currentView !== null;
  const sessionIsPlaying = currentView?.session.isPlaying ?? false;
  const queueLength = currentView ? getWatchPartyQueue(currentView.session).items.length : 0;
  const queueFull = queueLength >= WATCH_PARTY_MAX_QUEUE_ITEMS;

  const pendingStart = useWatchPartyStore((s) => s.pendingStart);
  const startError = useWatchPartyStore((s) => s.startError);
  const pendingQueueAdd = useWatchPartyStore((s) => s.pendingQueueAdd);
  const queueAddError = useWatchPartyStore((s) => s.queueAddError);
  const queueAddConfirmedAt = useWatchPartyStore((s) => s.queueAddConfirmedAt);
  const sessionId = currentView?.session.sessionId ?? null;

  const openedWithSession = useRef<string | null>(null);
  const lastConfirmedAddRef = useRef<number | null>(queueAddConfirmedAt);
  const sheet = variant === 'sheet';

  useEffect(() => {
    const store = useWatchPartyStore.getState();
    store.clearStartState();
    store.clearQueueAddState();
    openedWithSession.current = store.current?.session.sessionId ?? null;
    if (sheet) return;
    const focus = setTimeout(() => urlRef.current?.focus(), 0);
    return () => clearTimeout(focus);
  }, [sheet]);

  // The server confirmed: a session other than the one we opened over exists
  // and nothing is pending any more. (Adding to the queue keeps sessionId intact.)
  useEffect(() => {
    if (pendingStart === null && startError === null && sessionId !== null && sessionId !== openedWithSession.current) {
      onClose();
    }
  }, [pendingStart, startError, sessionId, onClose]);

  // Clear input and staged selection when a queued video/batch lands.
  useEffect(() => {
    if (queueAddConfirmedAt !== null && queueAddConfirmedAt !== lastConfirmedAddRef.current) {
      lastConfirmedAddRef.current = queueAddConfirmedAt;
      setUrl('');
      setTitle('');
      setSelectedLinks([]);
      setSkippedInvalidCount(0);
      setLimitNotice(false);
      setLocalError(null);
      setProtectedService(false);
      setAddedNotice(true);
    }
  }, [queueAddConfirmedAt]);

  const parsedInput = useMemo(() => parseWatchPartyMultiLinks(url), [url]);

  const previewClassification = useMemo(() => {
    if (selectedLinks.length > 0 || url.trim().length === 0 || parsedInput.entries.length > 1) return null;
    return classifyWatchPartyInput(url, title);
  }, [selectedLinks.length, url, title, parsedInput.entries.length]);

  const hasAttachedYoutubePlaylist = previewClassification?.ok === true
    && previewClassification.kind === 'media'
    && Boolean(previewClassification.value.youtubePlaylistId);
  const isPureYoutubePlaylist = previewClassification?.ok === true
    && previewClassification.kind === 'youtube_playlist';

  const isMultiMode = selectedLinks.length > 0 || parsedInput.valid.length > 1;
  const totalReadyCount = selectedLinks.length + parsedInput.valid.length;

  const submittingStart = pendingStart !== null;
  const submittingQueue = pendingQueueAdd !== null;
  const submitting = submittingStart || submittingQueue;

  const activeServerErrorCode = startError ?? queueAddError;
  const serverError = activeServerErrorCode === null
    ? null
    : activeServerErrorCode === 'no_response'
      ? t('voice:cinema.dialog.noResponse')
      : describeError(new HttpError(0, activeServerErrorCode, undefined, activeServerErrorCode));
  // The server refuses a protected service too (an older client may not have
  // checked), and that answer gets the same explanation as the local check.
  const isProtected = protectedService || activeServerErrorCode === 'watch_party_protected_service';
  const error = isProtected ? null : localError ?? serverError;
  const canShareTabAudio = isElectron() || browserCanCaptureDisplayAudio();

  const makeDrafts = (entries: readonly ParsedWatchPartyMultiLinkValid[]): DraftWatchPartyLink[] => {
    const ytFallback = t('voice:cinema.playlist.youtubeVideo');
    const plFallback = t('voice:cinema.dialog.youtubePlaylistBadge');
    const directFallback = t('voice:cinema.playlist.directVideo');
    return entries.map((entry) =>
      toDraftWatchPartyLink(entry, `draft-${nextDraftIdRef.current++}`, ytFallback, plFallback, directFallback),
    );
  };

  const appendValidToSelection = (validEntries: readonly ParsedWatchPartyMultiLinkValid[], invalidCount: number) => {
    const remaining = Math.max(0, WATCH_PARTY_MAX_BATCH_URLS - selectedLinks.length);
    const accepted = validEntries.slice(0, remaining);
    if (accepted.length < validEntries.length) {
      setLimitNotice(true);
    } else {
      setLimitNotice(false);
    }
    if (accepted.length > 0) {
      setSelectedLinks((prev) => [...prev, ...makeDrafts(accepted)]);
    }
    if (invalidCount > 0) {
      setSkippedInvalidCount((prev) => prev + invalidCount);
    }
    setUrl('');
    setLocalError(null);
    setProtectedService(false);
    setAddedNotice(false);
  };

  const handleUrlChange = (nextValue: string) => {
    setLocalError(null);
    setProtectedService(false);
    setAddedNotice(false);
    const parsed = parseWatchPartyMultiLinks(nextValue);
    // Automatically stage into interactive preview cards when the user pastes
    // multiple lines or multiple links at once.
    if ((nextValue.includes('\n') || parsed.entries.length >= 2) && parsed.valid.length >= 1) {
      appendValidToSelection(parsed.valid, parsed.invalid.length);
      return;
    }
    setUrl(nextValue);
    if (selectedLinks.length === 0) {
      setSkippedInvalidCount(0);
      setLimitNotice(false);
    }
  };

  const handleStageCurrentInput = () => {
    if (submitting || url.trim().length === 0) return;
    if (parsedInput.valid.length > 0) {
      appendValidToSelection(parsedInput.valid, parsedInput.invalid.length);
      return;
    }
    const firstInvalid = parsedInput.invalid[0];
    if (firstInvalid?.reason === 'protected_service') {
      setLocalError(null);
      setProtectedService(true);
    } else if (firstInvalid?.reason === 'unsupported_youtube_url') {
      setLocalError(t('voice:cinema.dialog.unsupportedYoutube'));
    } else {
      setLocalError(t('voice:cinema.dialog.invalidUrl'));
    }
  };

  const handleRemoveDraft = (id: string) => {
    setSelectedLinks((prev) => prev.filter((item) => item.id !== id));
    setLimitNotice(false);
  };

  const handleMoveDraft = (fromIndex: number, toIndex: number) => {
    setSelectedLinks((prev) => {
      if (toIndex < 0 || toIndex >= prev.length || fromIndex === toIndex) return prev;
      const next = [...prev];
      const [moved] = next.splice(fromIndex, 1);
      if (!moved) return prev;
      next.splice(toIndex, 0, moved);
      return next;
    });
  };

  const handleClearSelection = () => {
    setSelectedLinks([]);
    setSkippedInvalidCount(0);
    setLimitNotice(false);
  };

  const collectSubmissionUrls = (): { ok: true; urls: string[]; singleRaw?: string } | { ok: false } => {
    // Pure single-link path when no multi-link selection has been staged.
    if (selectedLinks.length === 0 && parsedInput.entries.length <= 1) {
      const classified = classifyWatchPartyInput(url, title);
      if (!classified.ok) {
        if (classified.reason === 'protected_service') {
          setLocalError(null);
          setProtectedService(true);
          return { ok: false };
        }
        setLocalError(classified.reason === 'unsupported_youtube_url'
          ? t('voice:cinema.dialog.unsupportedYoutube')
          : t('voice:cinema.dialog.invalidUrl'));
        return { ok: false };
      }
      setLocalError(null);
      setProtectedService(false);
      setAddedNotice(false);
      return { ok: true, urls: [url.trim()], singleRaw: url.trim() };
    }

    const combinedUrls = [
      ...selectedLinks.map((item) => item.rawUrl),
      ...parsedInput.valid.map((item) => item.raw),
    ].slice(0, WATCH_PARTY_MAX_BATCH_URLS);

    if (combinedUrls.length === 0) {
      const firstInvalid = parsedInput.invalid[0];
      if (firstInvalid?.reason === 'protected_service') {
        setLocalError(null);
        setProtectedService(true);
      } else if (firstInvalid?.reason === 'unsupported_youtube_url') {
        setLocalError(t('voice:cinema.dialog.unsupportedYoutube'));
      } else {
        setLocalError(t('voice:cinema.dialog.invalidUrl'));
      }
      return { ok: false };
    }

    if (parsedInput.invalid.length > 0) {
      setSkippedInvalidCount((prev) => prev + parsedInput.invalid.length);
    }
    setLocalError(null);
    setProtectedService(false);
    setAddedNotice(false);
    return { ok: true, urls: combinedUrls };
  };

  const runStart = () => {
    if (submitting) return;
    const collected = collectSubmissionUrls();
    if (!collected.ok) return;
    useWatchPartyStore.getState().clearQueueAddState();
    // Replacing an actively playing session keeps playback flowing instead of landing paused.
    const autoPlay = hasSession && sessionIsPlaying;
    const options = autoPlay || !importPlaylist ? { autoPlay, importPlaylist } : undefined;
    const payload = collected.urls.length === 1 ? collected.urls[0]! : collected.urls;
    const singleTitle = collected.urls.length === 1 ? title.trim() || undefined : undefined;
    if (!startWatchParty(payload, singleTitle, options)) {
      setLocalError(t('voice:cinema.dialog.notInChannel'));
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    runStart();
  };

  const handleAddToQueue = () => {
    if (submitting || !hasSession || queueFull) return;
    const collected = collectSubmissionUrls();
    if (!collected.ok) return;
    useWatchPartyStore.getState().clearStartState();
    const payload = collected.urls.length === 1 ? collected.urls[0]! : collected.urls;
    const singleTitle = collected.urls.length === 1 ? title.trim() || undefined : undefined;
    if (!addToWatchPartyQueue(payload, singleTitle, { importPlaylist })) {
      setLocalError(t('voice:cinema.dialog.notInChannel'));
    }
  };

  const handleTextareaKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Enter') return;
    if (e.metaKey || e.ctrlKey) {
      e.preventDefault();
      runStart();
      return;
    }
    if (!e.shiftKey) {
      e.preventDefault();
      if (selectedLinks.length > 0 && parsedInput.valid.length > 0) {
        handleStageCurrentInput();
      } else {
        runStart();
      }
    }
  };

  const handleStop = () => {
    stopWatchParty();
    onClose();
  };

  const hasSubmittableInput = selectedLinks.length > 0 || url.trim().length > 0;
  const submitLabel = submittingStart
    ? t('voice:cinema.dialog.starting')
    : isMultiMode && totalReadyCount > 0
      ? (hasSession
        ? t('voice:cinema.dialog.replaceQueue', { count: totalReadyCount })
        : t('voice:cinema.dialog.startQueue', { count: totalReadyCount }))
      : hasSession
        ? t('voice:cinema.dialog.replace')
        : t('voice:cinema.dialog.start');

  const queueLabel = submittingQueue
    ? t('voice:cinema.playlist.adding')
    : isMultiMode && totalReadyCount > 0
      ? t('voice:cinema.dialog.addBatchToQueue', { count: totalReadyCount })
      : t('voice:cinema.dialog.addToPlaylist');

  const inputClass = `input-standard w-full ${sheet ? 'py-3' : ''}`;
  const kindLabel = (kind: DraftWatchPartyLink['kind']) => {
    if (kind === 'youtube') return t('voice:cinema.playlist.youtubeVideo');
    if (kind === 'youtube_playlist') return t('voice:cinema.dialog.youtubePlaylistBadge');
    return t('voice:cinema.playlist.directVideo');
  };

  return (
    <form onSubmit={handleSubmit} noValidate>
      <p className="mt-1 text-sm text-txt-secondary leading-relaxed">{t('voice:cinema.dialog.description')}</p>

      <div className="mt-4 mb-1.5 flex items-center justify-between gap-2">
        <label htmlFor={urlId} className="label-caps text-txt-tertiary">
          {t('voice:cinema.dialog.urlLabel')}
        </label>
        <button
          type="button"
          onClick={handleStageCurrentInput}
          disabled={submitting || url.trim().length === 0 || selectedLinks.length >= WATCH_PARTY_MAX_BATCH_URLS}
          className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium text-txt-primary bg-interactive-hover hover:bg-interactive-selected focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-40 disabled:pointer-events-none transition-colors"
        >
          <span aria-hidden="true">+</span>
          {t('voice:cinema.dialog.addToSelection')}
        </button>
      </div>
      <textarea
        ref={urlRef}
        id={urlId}
        rows={sheet ? 2 : 3}
        inputMode="url"
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        maxLength={WATCH_PARTY_MAX_URL_LENGTH * 8}
        value={url}
        onChange={(e) => handleUrlChange(e.target.value)}
        onKeyDown={handleTextareaKeyDown}
        placeholder={t('voice:cinema.dialog.multiUrlPlaceholder')}
        aria-invalid={error !== null || isProtected}
        aria-describedby={error || isProtected ? errorId : undefined}
        className={`${inputClass} resize-none leading-snug`}
      />

      {selectedLinks.length > 0 && (
        <div className="mt-3 rounded-xl border border-white/[0.08] bg-white/[0.03] overflow-hidden">
          <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-white/[0.06]">
            <span className="text-xs font-semibold text-txt-primary tabular-nums">
              {t('voice:cinema.dialog.selectedCount', { count: selectedLinks.length })}
            </span>
            <button
              type="button"
              onClick={handleClearSelection}
              className="text-[11px] font-medium text-txt-tertiary hover:text-txt-danger px-1.5 py-0.5 rounded hover:bg-accent-rose/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus transition-colors"
            >
              {t('voice:cinema.dialog.clearSelection')}
            </button>
          </div>
          <ul className="max-h-48 overflow-y-auto overscroll-contain divide-y divide-white/[0.05] p-1.5 space-y-0.5">
            {selectedLinks.map((item, idx) => (
              <li
                key={item.id}
                className="flex items-center gap-2 rounded-lg px-1.5 py-1.5 hover:bg-white/[0.04] transition-colors"
              >
                <span className="w-4 text-center text-[11px] font-semibold tabular-nums text-txt-tertiary flex-shrink-0">
                  {idx + 1}
                </span>
                <div className="relative h-9 w-16 flex-shrink-0 overflow-hidden rounded-md bg-black/60 ring-1 ring-white/10 flex items-center justify-center">
                  {item.thumbnailUrl ? (
                    <img src={item.thumbnailUrl} alt="" loading="lazy" className="h-full w-full object-cover" />
                  ) : item.kind === 'youtube_playlist' ? (
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" className="text-focus" aria-hidden="true">
                      <path d="M4 10h12v2H4zm0-4h12v2H4zm0 8h8v2H4zm10 0v6l5-3z" />
                    </svg>
                  ) : (
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" className="text-txt-tertiary" aria-hidden="true">
                      <path d="M18 4l2 4h-3l-2-4h-2l2 4h-3l-2-4H8l2 4H7L5 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V4h-4z" />
                    </svg>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-medium text-txt-primary leading-snug">{item.label}</p>
                  <div className="flex items-center gap-1.5 mt-0.5 min-w-0">
                    <span className="flex-shrink-0 rounded bg-accent-primary/15 px-1.5 py-px text-[10px] font-medium text-txt-primary">
                      {kindLabel(item.kind)}
                    </span>
                    <span className="truncate text-[10px] text-txt-tertiary">{item.subLabel}</span>
                  </div>
                </div>
                <div className="flex items-center gap-0.5 flex-shrink-0">
                  {selectedLinks.length > 1 && (
                    <>
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => handleMoveDraft(idx, idx - 1)}
                        aria-label={t('voice:cinema.playlist.moveUp')}
                        title={t('voice:cinema.playlist.moveUp')}
                        className="w-6 h-6 rounded-md flex items-center justify-center text-txt-tertiary hover:text-txt-primary hover:bg-white/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-25 disabled:pointer-events-none transition-colors"
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                          <path d="M7.41 15.41L12 10.83l4.59 4.58L18 14l-6-6-6 6z" />
                        </svg>
                      </button>
                      <button
                        type="button"
                        disabled={idx === selectedLinks.length - 1}
                        onClick={() => handleMoveDraft(idx, idx + 1)}
                        aria-label={t('voice:cinema.playlist.moveDown')}
                        title={t('voice:cinema.playlist.moveDown')}
                        className="w-6 h-6 rounded-md flex items-center justify-center text-txt-tertiary hover:text-txt-primary hover:bg-white/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-25 disabled:pointer-events-none transition-colors"
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                          <path d="M7.41 8.59L12 13.17l4.59-4.58L18 10l-6 6-6-6z" />
                        </svg>
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => handleRemoveDraft(item.id)}
                    aria-label={t('voice:cinema.dialog.removeFromSelection')}
                    title={t('voice:cinema.dialog.removeFromSelection')}
                    className="w-6 h-6 rounded-md flex items-center justify-center text-txt-tertiary hover:text-txt-danger hover:bg-accent-rose/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus transition-colors"
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z" />
                    </svg>
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {skippedInvalidCount > 0 && (
        <p role="status" className="mt-2 text-xs text-accent-amber">
          {t('voice:cinema.dialog.invalidLinksSkipped', { count: skippedInvalidCount })}
        </p>
      )}
      {limitNotice && (
        <p role="status" className="mt-1.5 text-xs text-accent-amber">
          {t('voice:cinema.dialog.batchLimitReached', { max: WATCH_PARTY_MAX_BATCH_URLS })}
        </p>
      )}

      {!isMultiMode && hasAttachedYoutubePlaylist && (
        <label className="mt-2.5 flex items-center gap-2 text-xs text-txt-secondary cursor-pointer select-none">
          <input
            type="checkbox"
            checked={importPlaylist}
            onChange={(e) => setImportPlaylist(e.target.checked)}
            className="rounded border-white/20 bg-surface-base text-accent-primary focus:ring-focus"
          />
          <span>{t('voice:cinema.dialog.importPlaylistLabel')}</span>
        </label>
      )}

      {!isMultiMode && isPureYoutubePlaylist && (
        <p className="mt-2 text-xs text-accent-amber">{t('voice:cinema.dialog.playlistDetected')}</p>
      )}

      {!isMultiMode && !isPureYoutubePlaylist && (
        <>
          <label htmlFor={titleId} className="label-caps mt-3 block text-txt-tertiary mb-1.5">
            {t('voice:cinema.dialog.titleLabel')}
          </label>
          <input
            id={titleId}
            type="text"
            autoComplete="off"
            maxLength={WATCH_PARTY_MAX_TITLE_LENGTH}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t('voice:cinema.dialog.titlePlaceholder')}
            className={inputClass}
          />
        </>
      )}

      <p className="mt-3 text-xs text-txt-tertiary leading-relaxed">{t('voice:cinema.dialog.sourcesHint')}</p>
      {hasSession && (
        <p className="mt-2 text-xs text-accent-amber">
          {t('voice:cinema.dialog.replaceOrQueueNote', { count: queueLength })}
        </p>
      )}
      {addedNotice && !error && (
        <p role="status" className="mt-3 text-sm text-accent-emerald">{t('voice:cinema.dialog.addedToPlaylist')}</p>
      )}
      {error && (
        <p id={errorId} role="alert" className="mt-3 text-sm text-txt-danger">{error}</p>
      )}
      {isProtected && (
        <div id={errorId} role="alert" className="mt-3 rounded-lg bg-accent-amber/10 border border-accent-amber/20 px-3.5 py-3 text-xs text-txt-secondary leading-relaxed">
          <p className="text-sm font-semibold text-txt-primary">{t('voice:cinema.dialog.protectedTitle')}</p>
          <p className="mt-1">{t('voice:cinema.dialog.protectedBody')}</p>
          {canShareTabAudio ? (
            <>
              <p className="mt-1.5 text-txt-tertiary">{t('voice:cinema.dialog.protectedBlackNote')}</p>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  openScreenShareSetup('tab-audio');
                }}
                className="mt-2.5 py-2 px-3.5 text-sm font-medium text-txt-primary bg-interactive-hover hover:bg-interactive-selected rounded-lg transition-colors"
              >
                {t('voice:cinema.dialog.protectedShareTab')}
              </button>
            </>
          ) : (
            <p className="mt-1.5 text-txt-tertiary">{t('voice:cinema.dialog.protectedNoTabAudio')}</p>
          )}
        </div>
      )}

      {sheet ? (
        <div className="mt-5 flex flex-col gap-2">
          {hasSession && (
            <button
              type="button"
              onClick={handleAddToQueue}
              disabled={submitting || queueFull || !hasSubmittableInput}
              className="btn-primary min-h-12 w-full px-5 text-sm rounded-xl"
            >
              {queueLabel}
            </button>
          )}
          <button
            type="submit"
            disabled={submitting || !hasSubmittableInput}
            className={hasSession
              ? 'min-h-12 w-full px-5 text-sm font-medium text-txt-primary bg-interactive-hover active:bg-interactive-selected rounded-xl transition-colors disabled:opacity-50'
              : 'btn-primary min-h-12 w-full px-5 text-sm rounded-xl'}
          >
            {submitLabel}
          </button>
          {hasSession && (
            <button
              type="button"
              onClick={handleStop}
              className="min-h-12 w-full px-4 text-sm font-medium text-txt-danger bg-accent-rose/10 active:bg-accent-rose/20 rounded-xl transition-colors"
            >
              {t('voice:cinema.dialog.stop')}
            </button>
          )}
        </div>
      ) : (
        <div className="mt-5 flex flex-wrap items-center gap-2.5">
          {hasSession && (
            <button
              type="button"
              onClick={handleStop}
              className="py-2.5 px-3.5 text-sm font-medium text-txt-danger bg-accent-rose/10 hover:bg-accent-rose/20 rounded-lg transition-colors"
            >
              {t('voice:cinema.dialog.stop')}
            </button>
          )}
          <div className="flex-1" />
          <button
            type="button"
            onClick={onClose}
            className="py-2.5 px-3.5 text-sm font-medium text-txt-secondary bg-interactive-hover hover:bg-interactive-selected rounded-lg transition-colors"
          >
            {t('common:actions.cancel')}
          </button>
          {hasSession && (
            <button
              type="button"
              onClick={handleAddToQueue}
              disabled={submitting || queueFull || !hasSubmittableInput}
              className="py-2.5 px-4 text-sm font-medium text-txt-primary bg-interactive-hover hover:bg-interactive-selected rounded-lg transition-colors disabled:opacity-50"
            >
              {queueLabel}
            </button>
          )}
          <button
            type="submit"
            disabled={submitting || !hasSubmittableInput}
            className="btn-primary py-2.5 px-4 text-sm rounded-lg"
          >
            {submitLabel}
          </button>
        </div>
      )}
    </form>
  );
}

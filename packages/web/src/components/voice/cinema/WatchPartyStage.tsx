import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { WatchPartySource } from '@backspace/shared';
import {
  activeWatchPartyTrackKey,
  getWatchPartyQueue,
  WATCH_PARTY_MAX_POSITION_SEC,
  youtubeVideoId,
} from '@backspace/shared/src/watchParty';
import { useFormatters } from '../../../i18n/formatters';
import { useWatchPartyStore, type WatchPartyView } from '../../../stores/watchPartyStore';
import { useCinemaStore } from '../../../stores/cinemaStore';
import { duckedPlayerVolume } from '../../../audio/streamDucking';
import { useVoiceStore } from '../../../stores/voiceStore';
import { useUIStore } from '../../../stores/uiStore';
import { CINEMA_REVEAL_IDLE_MS, usePointerReveal } from '../../../hooks/usePointerReveal';
import { useChannelUser } from '../../../utils/channelUser';
import { userDisplayName } from '../../../utils/identity';
import { Avatar } from '../../ui/Avatar';
import {
  nextWatchParty,
  pauseWatchParty,
  playWatchParty,
  prevWatchParty,
  seekWatchParty,
  setWatchPartyRate,
  stopWatchParty,
} from '../../../utils/watchPartyCommands';
import type { CinemaPlayer } from './cinemaPlayer';
import { CinemaStageFrame } from './CinemaStageFrame';
import { WatchPartyControls } from './WatchPartyControls';
import { WatchPartyPlaylistPanel } from './WatchPartyPlaylistPanel';
import { HtmlVideoSurface, YouTubeSurface, type CinemaPlayerFailure } from './WatchPartySurfaces';
import { useWatchPartyPlayback } from './useWatchPartyPlayback';
import { useWatchPartyContributor } from './watchPartyContributor';

/** How long "Paused by Mira" stays under the title. */
const ACTION_NOTE_MS = 4_000;
/** Arrow keys on the focused stage jump this far. */
const KEY_SEEK_STEP_SEC = 10;

const FAILURE_KEYS = {
  youtubeUnavailable: 'voice:cinema.player.youtubeUnavailable',
  youtubeNotFound: 'voice:cinema.player.youtubeNotFound',
  youtubeEmbedBlocked: 'voice:cinema.player.youtubeEmbedBlocked',
  unsupported: 'voice:cinema.player.unsupported',
  loadFailed: 'voice:cinema.player.loadFailed',
} as const satisfies Record<CinemaPlayerFailure, string>;

/** A readable name for a direct url when no title was given: the file name, else the host. */
function titleFromUrl(source: WatchPartySource): string | null {
  if (source.kind !== 'url') return null;
  try {
    const url = new URL(source.url);
    const last = url.pathname.split('/').filter(Boolean).pop();
    if (last && last.includes('.')) return decodeURIComponent(last);
    return url.hostname;
  } catch {
    return null;
  }
}

function youtubeId(source: WatchPartySource): string | null {
  if (source.kind !== 'youtube') return null;
  try {
    return youtubeVideoId(new URL(source.url));
  } catch {
    return null;
  }
}

/**
 * The watch party on the voice view's stage: the local player, the shared
 * controls, the synchronized playlist panel, the status overlays and the
 * floating reactions.
 *
 * Controls follow the cinema idle rule: shown on pointer movement or a key
 * press, hidden after three seconds without either while the video plays,
 * and always shown while it is paused, ended, failed, waiting for a click,
 * or while the playlist panel is open.
 */
export function WatchPartyStage({ view }: { view: WatchPartyView }) {
  const { t } = useTranslation(['voice', 'common']);
  const { formatDuration, formatNumber } = useFormatters();
  const { session, origin, channelId } = view;
  const trackKey = activeWatchPartyTrackKey(session);
  const { items: queueItems, currentIndex } = getWatchPartyQueue(session);
  const activeItem = queueItems[currentIndex]!;
  const hasPrev = currentIndex > 0;
  const hasNext = currentIndex < queueItems.length - 1;
  const nextItem = hasNext ? queueItems[currentIndex + 1] ?? null : null;

  // Player, failure and fetched title are tagged by trackKey so switching
  // tracks immediately drops the previous track's state on the very first
  // render (preventing stale/destroyed players from ever reaching tick()).
  const [playerEntry, setPlayerEntry] = useState<{ trackKey: string; player: CinemaPlayer } | null>(null);
  const [failureEntry, setFailureEntry] = useState<{ trackKey: string; failure: CinemaPlayerFailure } | null>(null);
  const [titleEntry, setTitleEntry] = useState<{ trackKey: string; title: string } | null>(null);
  const [playlistOpen, setPlaylistOpen] = useState(false);

  const player = playerEntry?.trackKey === trackKey ? playerEntry.player : null;
  const failure = failureEntry?.trackKey === trackKey ? failureEntry.failure : null;
  const playerTitle = titleEntry?.trackKey === trackKey ? titleEntry.title : null;

  const stageRef = useRef<HTMLDivElement>(null);
  const autoAdvancedTrackRef = useRef<string | null>(null);
  const playback = useWatchPartyPlayback(player, session, origin, trackKey);
  const revealed = usePointerReveal(stageRef, true, CINEMA_REVEAL_IDLE_MS, true);

  const videoId = youtubeId(session.source);

  // YouTube knows the title once the video has loaded, which is also when the
  // duration becomes known.
  useEffect(() => {
    if (!player || playback.durationSec === null) return;
    const fetched = player.getTitle();
    if (fetched) setTitleEntry({ trackKey, title: fetched });
  }, [player, playback.durationSec, trackKey]);

  // Reset the auto-advance guard when switching tracks or seeking back from the end.
  useEffect(() => {
    autoAdvancedTrackRef.current = null;
  }, [trackKey]);

  useEffect(() => {
    if (!playback.ended && playback.durationSec !== null && playback.currentTimeSec < playback.durationSec - 2) {
      autoAdvancedTrackRef.current = null;
    }
  }, [playback.ended, playback.currentTimeSec, playback.durationSec]);

  const triggerAutoAdvance = useCallback((endedTrackKey: string) => {
    if (endedTrackKey !== trackKey) return;
    if (!hasNext || !session.isPlaying) return;
    if (autoAdvancedTrackRef.current === endedTrackKey) return;
    autoAdvancedTrackRef.current = endedTrackKey;
    nextWatchParty({ expectedItemId: activeItem.id, autoAdvance: true });
  }, [trackKey, hasNext, session.isPlaying, activeItem.id]);

  // Auto-advance when the synced live position passes the video's duration.
  useEffect(() => {
    if (playback.ended && hasNext && session.isPlaying) {
      triggerAutoAdvance(trackKey);
    }
  }, [playback.ended, hasNext, session.isPlaying, trackKey, triggerAutoAdvance]);

  const starter = useChannelUser(channelId, session.startedBy);
  const lastAction = useWatchPartyStore((s) => s.lastAction);
  const lastActor = useChannelUser(channelId, lastAction?.actorId ?? null);
  const [noteVisible, setNoteVisible] = useState(false);
  useEffect(() => {
    if (!lastAction) {
      setNoteVisible(false);
      return;
    }
    setNoteVisible(true);
    const timer = setTimeout(() => setNoteVisible(false), ACTION_NOTE_MS);
    return () => clearTimeout(timer);
  }, [lastAction]);

  const handlePlayer = useCallback((forTrackKey: string | null, next: CinemaPlayer | null) => {
    setPlayerEntry(forTrackKey && next ? { trackKey: forTrackKey, player: next } : null);
  }, []);

  const handleFailure = useCallback((forTrackKey: string, next: CinemaPlayerFailure) => {
    setFailureEntry({ trackKey: forTrackKey, failure: next });
  }, []);

  const handleSurfaceEnded = useCallback((endedTrackKey: string) => {
    triggerAutoAdvance(endedTrackKey);
  }, [triggerAutoAdvance]);

  const localPosition = (): number => player?.getCurrentTime() ?? playback.currentTimeSec;

  const togglePlay = () => {
    if (playback.ended) {
      playWatchParty(0);
      playback.resumeWithGesture();
      return;
    }
    if (session.isPlaying) {
      pauseWatchParty(localPosition());
    } else {
      playWatchParty(localPosition());
      // Start inside this click, which the autoplay policy accepts.
      playback.resumeWithGesture();
    }
  };

  const handleNext = () => {
    if (!hasNext) return;
    nextWatchParty();
  };

  const handlePrev = () => {
    if (!hasPrev) return;
    prevWatchParty();
  };

  const seekBy = (deltaSec: number) => {
    const limit = playback.durationSec ?? WATCH_PARTY_MAX_POSITION_SEC;
    seekWatchParty(Math.min(limit, Math.max(0, localPosition() + deltaSec)));
  };

  const handleShieldPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (playlistOpen) {
      setPlaylistOpen(false);
      return;
    }
    // A tap on a touch screen only reveals the controls; a click toggles.
    if (e.pointerType === 'mouse' && e.button === 0) togglePlay();
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    switch (e.key) {
      case ' ':
      case 'k':
        e.preventDefault();
        togglePlay();
        break;
      case 'ArrowLeft':
        e.preventDefault();
        seekBy(-KEY_SEEK_STEP_SEC);
        break;
      case 'ArrowRight':
        e.preventDefault();
        seekBy(KEY_SEEK_STEP_SEC);
        break;
      case 'N':
        if (e.shiftKey && hasNext) {
          e.preventDefault();
          handleNext();
        }
        break;
      case 'P':
        if (e.shiftKey && hasPrev) {
          e.preventDefault();
          handlePrev();
        }
        break;
      case 'm': {
        e.preventDefault();
        const cinema = useCinemaStore.getState();
        cinema.setPlayerMuted(!cinema.playerMuted);
        break;
      }
      case 'Escape':
        if (playlistOpen) {
          e.preventDefault();
          setPlaylistOpen(false);
        }
        break;
      default:
        break;
    }
  };

  const title = session.source.title ?? playerTitle ?? titleFromUrl(session.source) ?? t('voice:cinema.player.fallbackTitle');
  const nextTitle = nextItem
    ? nextItem.source.title ?? titleFromUrl(nextItem.source) ?? t('voice:cinema.player.fallbackTitle')
    : null;
  const starterName = starter ? userDisplayName(starter.user) : null;
  const activeContributor = useWatchPartyContributor(channelId, activeItem.addedBy, activeItem.addedByName);
  const nextContributor = useWatchPartyContributor(channelId, nextItem?.addedBy ?? null, nextItem?.addedByName);
  const activeContributorName = activeContributor?.name
    ?? (activeItem.addedBy === session.startedBy ? starterName : null);
  const actorName = lastActor ? userDisplayName(lastActor.user) : null;
  const note = (() => {
    if (!noteVisible || !lastAction || !actorName) return null;
    switch (lastAction.action) {
      case 'play': return t('voice:cinema.player.lastAction.play', { name: actorName });
      case 'pause': return t('voice:cinema.player.lastAction.pause', { name: actorName });
      case 'seek': return t('voice:cinema.player.lastAction.seek', { name: actorName, time: formatDuration(session.positionSec) });
      case 'rate': return t('voice:cinema.player.lastAction.rate', { name: actorName, rate: formatNumber(session.playbackRate) });
      case 'next': return t('voice:cinema.player.lastAction.next', { name: actorName });
      case 'prev': return t('voice:cinema.player.lastAction.prev', { name: actorName });
      case 'select': return t('voice:cinema.player.lastAction.select', { name: actorName });
      case 'queue_add': return t('voice:cinema.player.lastAction.queueAdd', { name: actorName });
      case 'queue_remove': return t('voice:cinema.player.lastAction.queueRemove', { name: actorName });
      case 'queue_reorder': return t('voice:cinema.player.lastAction.queueReorder', { name: actorName });
      case 'queue_clear': return t('voice:cinema.player.lastAction.queueClear', { name: actorName });
      case 'stop': return null;
    }
  })();

  // Why the film may be quiet: the user's own mute (or volume 0), or the
  // call lowering it while someone talks. Each one is shown, never silent.
  const playerMuted = useCinemaStore((s) => s.playerMuted);
  const playerVolume = useCinemaStore((s) => s.playerVolume);
  const talkingDuck = useVoiceStore((s) => s.mediaDuck < 1);
  const soundOff = playerMuted || playerVolume === 0 || playback.playerSilent;

  const turnSoundOn = () => {
    const cinema = useCinemaStore.getState();
    const volume = cinema.playerVolume === 0 ? 50 : cinema.playerVolume;
    cinema.setPlayerMuted(false);
    if (cinema.playerVolume === 0) cinema.setPlayerVolume(volume);
    // Straight on the player, inside the click: an embed the browser muted
    // accepts an unmute only from a gesture, and an effect runs after it.
    player?.setVolume(duckedPlayerVolume(volume, useVoiceStore.getState().mediaDuck), false);
    // Inside this click, so a player the browser kept silent may start its sound.
    if (session.isPlaying) playback.resumeWithGesture();
  };

  const loading = player === null && failure === null;
  const controlsVisible = revealed || playlistOpen || !session.isPlaying || playback.ended || playback.needsGesture || failure !== null;
  const unplayable = failure !== null || (session.source.kind === 'youtube' && videoId === null);
  const showDuckedNote = !unplayable && !soundOff && talkingDuck && session.isPlaying;

  return (
    <CinemaStageFrame>
      <div
        ref={stageRef}
        tabIndex={0}
        onKeyDown={handleKeyDown}
        onDoubleClick={() => useUIStore.getState().toggleVoiceFullscreen()}
        aria-label={t('voice:cinema.player.stageLabel', { title })}
        className={`relative h-full w-full overflow-hidden rounded-xl bg-black focus-visible:ring-2 focus-visible:ring-focus ${controlsVisible ? '' : 'cursor-none'}`}
      >
        {videoId !== null ? (
          <YouTubeSurface
            trackKey={trackKey}
            videoId={videoId}
            startAtSec={session.positionSec}
            shouldPlay={session.isPlaying}
            onPlayer={handlePlayer}
            onFailure={handleFailure}
            onEnded={handleSurfaceEnded}
          />
        ) : session.source.kind === 'url' ? (
          <HtmlVideoSurface
            key={trackKey}
            trackKey={trackKey}
            url={session.source.url}
            onPlayer={handlePlayer}
            onFailure={handleFailure}
            onEnded={handleSurfaceEnded}
          />
        ) : null}

        {/* Click shield: the players have no controls of their own, and a click
            on the video toggles playback for the whole channel. */}
        <div aria-hidden="true" className="absolute inset-0 z-[5]" onPointerUp={handleShieldPointerUp} />

        {/* Title, playlist position, who started it, and the latest change.
            The opaque top stop covers YouTube's native paused title strip (~64px)
            so its channel avatar and title never bleed behind our overlay. */}
        <div
          className={`pointer-events-none absolute inset-x-0 top-0 z-20 min-h-[96px] px-4 pt-3 pb-12 bg-gradient-to-b from-black via-black via-70% to-transparent transition-opacity duration-300 motion-reduce:transition-none ${
            controlsVisible ? 'opacity-100' : 'opacity-0'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            <p className="font-display text-heading font-semibold text-txt-primary truncate">{title}</p>
            {queueItems.length > 1 && (
              <span className="flex-shrink-0 rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-medium tabular-nums text-txt-secondary">
                {currentIndex + 1}/{queueItems.length}
              </span>
            )}
            {activeContributorName && (
              <span className="flex-shrink-0 inline-flex items-center gap-1.5 rounded-full bg-white/10 px-2 py-0.5 text-[11px] text-txt-primary max-w-[40%]">
                <Avatar
                  src={activeContributor?.avatar}
                  name={activeContributorName}
                  size={16}
                  userId={activeItem.addedBy}
                  user={activeContributor?.user}
                  avatarColor={activeContributor?.avatarColor}
                  decoration={false}
                />
                <span
                  className="truncate font-medium"
                  style={activeContributor?.nameColor ? { color: activeContributor.nameColor } : undefined}
                >
                  {activeContributorName}
                </span>
                {activeContributor?.isSelf && (
                  <span className="flex-shrink-0 rounded bg-accent-primary/25 px-1 py-px text-[9px] font-semibold text-txt-primary">
                    {t('voice:cinema.playlist.youTag')}
                  </span>
                )}
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-txt-secondary truncate">
            {note
              ?? (nextTitle
                ? (nextContributor?.name
                  ? t('voice:cinema.playlist.upNextBy', { title: nextTitle, name: nextContributor.name })
                  : t('voice:cinema.playlist.upNext', { title: nextTitle }))
                : starterName
                  ? t('voice:cinema.player.startedBy', { name: starterName })
                  : t('voice:cinema.player.watchingTogether'))}
          </p>
        </div>

        {loading && !unplayable && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 pointer-events-none">
            <div className="w-8 h-8 rounded-full border-2 border-beam/15 border-t-accent-amber animate-spin motion-reduce:animate-none" />
            <p className="text-sm text-txt-secondary">{t('voice:cinema.player.loading')}</p>
          </div>
        )}

        {unplayable && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 p-6">
            <p className="max-w-sm text-center text-sm text-txt-secondary pointer-events-none">
              {t(FAILURE_KEYS[failure ?? 'loadFailed'])}
            </p>
            {hasNext && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handleNext();
                }}
                onPointerUp={(e) => e.stopPropagation()}
                className="pointer-events-auto glass-pill rounded-full px-4 py-2 text-xs font-semibold text-txt-primary hover:bg-white/[0.12] transition-colors"
              >
                {t('voice:cinema.playlist.skipToNext')}
              </button>
            )}
          </div>
        )}

        {!unplayable && playback.needsGesture && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              playback.resumeWithGesture();
            }}
            className="absolute inset-0 z-[25] flex flex-col items-center justify-center gap-2 bg-black/55 text-txt-primary"
          >
            <span className="w-16 h-16 rounded-full bg-accent-primary text-white ring-1 ring-beam/25 flex items-center justify-center shadow-[0_0_40px_rgb(var(--marquee)/0.35)]">
              <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M8 5v14l11-7z" />
              </svg>
            </span>
            <span className="text-sm font-semibold">{t('voice:cinema.player.clickToSync')}</span>
            <span className="text-xs text-txt-secondary">{t('voice:cinema.player.clickToSyncHint')}</span>
          </button>
        )}

        {!unplayable && !playback.needsGesture && !loading && soundOff && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              turnSoundOn();
            }}
            className="absolute left-3 bottom-24 z-[26] h-9 px-3.5 rounded-full glass-pill flex items-center gap-2 text-sm font-medium text-txt-primary hover:bg-white/[0.12] focus-visible:ring-2 focus-visible:ring-focus transition-colors"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M16.5 12A4.5 4.5 0 0 0 14 7.97v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51A8.8 8.8 0 0 0 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3L3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06a8.99 8.99 0 0 0 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4L9.91 6.09 12 8.18V4z" />
            </svg>
            {t('voice:cinema.player.soundOffAction')}
          </button>
        )}

        {/* Always mounted so a screen reader announces the text change; only the chip is shown per speech. */}
        <div aria-live="polite" className="pointer-events-none absolute left-3 bottom-24 z-[26]">
          {showDuckedNote && (
            <div className="h-7 px-2.5 rounded-full bg-black/70 flex items-center gap-1.5 text-[11px] font-medium text-white/85 animate-fade-in">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02z" />
              </svg>
              {t('voice:cinema.player.duckedNote')}
            </div>
          )}
        </div>

        {!unplayable && playback.ended && !hasNext && (
          <div className="pointer-events-none absolute inset-x-0 top-1/2 z-10 -translate-y-1/2 text-center">
            <p className="font-display text-title font-semibold text-txt-primary">{t('voice:cinema.player.ended')}</p>
          </div>
        )}

        {playlistOpen && (
          <WatchPartyPlaylistPanel
            channelId={channelId}
            items={queueItems}
            currentIndex={currentIndex}
            isPlaying={session.isPlaying && !playback.ended}
            activePlayerTitle={playerTitle}
            onSelectItem={() => {
              setPlaylistOpen(false);
            }}
            onClose={() => setPlaylistOpen(false)}
          />
        )}

        <WatchPartyControls
          visible={controlsVisible}
          isPlaying={session.isPlaying && !playback.ended}
          ended={playback.ended}
          currentTimeSec={playback.currentTimeSec}
          durationSec={playback.durationSec}
          playbackRate={session.playbackRate}
          queueLength={queueItems.length}
          hasPrev={hasPrev}
          hasNext={hasNext}
          playlistOpen={playlistOpen}
          onTogglePlay={togglePlay}
          onPrev={handlePrev}
          onNext={handleNext}
          onTogglePlaylist={() => setPlaylistOpen((open) => !open)}
          onSeek={(positionSec) => seekWatchParty(positionSec)}
          onRate={(rate) => setWatchPartyRate(rate)}
          onStop={() => stopWatchParty()}
        />
      </div>
    </CinemaStageFrame>
  );
}

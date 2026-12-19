import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { WATCH_PARTY_RATES } from '@backspace/shared/src/watchParty';
import { useFormatters } from '../../../i18n/formatters';
import { useCinemaStore } from '../../../stores/cinemaStore';
import { useUIStore } from '../../../stores/uiStore';
import { VOICE_CHROME_ATTR } from '../../../hooks/usePointerReveal';
import { CinemaReactionBar } from './CinemaReactions';
import { DarkRoomToggle } from './DarkRoomToggle';
import { CinemaAudienceControls } from './CinemaAudience';

interface WatchPartyControlsProps {
  visible: boolean;
  isPlaying: boolean;
  ended: boolean;
  currentTimeSec: number;
  durationSec: number | null;
  playbackRate: number;
  queueLength: number;
  hasPrev: boolean;
  hasNext: boolean;
  playlistOpen: boolean;
  onTogglePlay: () => void;
  onPrev: () => void;
  onNext: () => void;
  onTogglePlaylist: () => void;
  onSeek: (positionSec: number) => void;
  onRate: (rate: number) => void;
  onStop: () => void;
}

// The shared stage control (.control-btn), so the player bar matches the
// voice bar and the audience toggles.
const iconBtn = 'control-btn w-10 h-10 wide:w-9 wide:h-9';

/**
 * The watch party's own controls. Everything that changes what the group sees
 * (play/pause, prev/next, seek, speed, stop) is a command to the server; volume
 * and mute are this viewer's alone and stay local.
 *
 * The bar is a `.glass-bubble`, the tier for persistent floating controls. It
 * carries `data-voice-chrome` so resting the pointer on it keeps it revealed,
 * and `focus-within` keeps it up while a keyboard user is inside it.
 */
export function WatchPartyControls({
  visible,
  isPlaying,
  ended,
  currentTimeSec,
  durationSec,
  playbackRate,
  queueLength,
  hasPrev,
  hasNext,
  playlistOpen,
  onTogglePlay,
  onPrev,
  onNext,
  onTogglePlaylist,
  onSeek,
  onRate,
  onStop,
}: WatchPartyControlsProps) {
  const { t } = useTranslation(['voice', 'common']);
  const { formatDuration, formatNumber } = useFormatters();
  const volume = useCinemaStore((s) => s.playerVolume);
  const muted = useCinemaStore((s) => s.playerMuted);
  const setVolume = useCinemaStore((s) => s.setPlayerVolume);
  const setMuted = useCinemaStore((s) => s.setPlayerMuted);
  const voiceFullscreen = useUIStore((s) => s.voiceFullscreen);
  const toggleVoiceFullscreen = useUIStore((s) => s.toggleVoiceFullscreen);
  // While dragging, the bar shows where the thumb is; the seek is sent on release.
  const [scrubSec, setScrubSec] = useState<number | null>(null);
  const [reactionsOpen, setReactionsOpen] = useState(false);

  useEffect(() => {
    if (!visible) setReactionsOpen(false);
  }, [visible]);

  const shownTime = scrubSec ?? currentTimeSec;
  const canSeek = durationSec !== null;
  const commitScrub = () => {
    if (scrubSec === null) return;
    onSeek(scrubSec);
    setScrubSec(null);
  };
  const elapsed = canSeek && durationSec ? Math.max(0, Math.min(100, 100 * shownTime / durationSec)) : 0;
  const silent = muted || volume === 0;
  const playLabel = isPlaying ? t('voice:cinema.player.pause') : t('voice:cinema.player.play');

  return (
    <div
      {...{ [VOICE_CHROME_ATTR]: '' }}
      onClick={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      className={`absolute inset-x-3 bottom-3 z-20 flex flex-col gap-2 transition-opacity duration-300 motion-reduce:transition-none focus-within:opacity-100 ${
        visible ? 'opacity-100' : 'opacity-0 pointer-events-none'
      }`}
    >
      {reactionsOpen && (
        <div className={`self-center glass-pill rounded-full px-1.5 py-1 ${visible ? 'pointer-events-auto' : 'pointer-events-none'}`}>
          <CinemaReactionBar />
        </div>
      )}
      <div className={`film-dock glass-bubble rounded-2xl px-3 py-2 ${visible ? 'pointer-events-auto' : 'pointer-events-none'}`}>
        <div className="flex items-center gap-3">
          <span className="text-[11px] tabular-nums text-txt-secondary w-14 text-right flex-shrink-0">{formatDuration(shownTime)}</span>
          <input
            type="range"
            min={0}
            max={durationSec ?? 0}
            step={0.1}
            value={canSeek ? Math.min(shownTime, durationSec ?? 0) : 0}
            disabled={!canSeek}
            aria-label={t('voice:cinema.player.seek')}
            aria-valuetext={formatDuration(shownTime)}
            onChange={(e) => setScrubSec(Number(e.target.value))}
            onPointerUp={commitScrub}
            onKeyUp={commitScrub}
            onBlur={commitScrub}
            className="cinema-range flex-1 min-w-0"
            style={{ backgroundSize: `${elapsed}% 4px, 100% 4px` }}
          />
          <span className="text-[11px] tabular-nums text-txt-tertiary w-14 flex-shrink-0">
            {durationSec !== null ? formatDuration(durationSec) : ''}
          </span>
        </div>

        <div className="mt-1 flex flex-wrap items-center justify-between wide:justify-start gap-1.5 min-w-0">
          {queueLength > 1 && (
            <button
              type="button"
              onClick={onPrev}
              disabled={!hasPrev}
              className={`${iconBtn} text-txt-primary disabled:opacity-35 disabled:pointer-events-none`}
              aria-label={t('voice:cinema.player.previous')}
              title={t('voice:cinema.player.previous')}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M6 6h2v12H6zm3.5 6l8.5 6V6z" />
              </svg>
            </button>
          )}

          <button type="button" onClick={onTogglePlay} className={`film-play ${iconBtn} text-txt-primary`} aria-label={ended ? t('voice:cinema.player.replay') : playLabel} title={ended ? t('voice:cinema.player.replay') : playLabel}>
            {ended ? (
              <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M12 5V1L7 6l5 5V7c3.31 0 6 2.69 6 6s-2.69 6-6 6-6-2.69-6-6H4c0 4.42 3.58 8 8 8s8-3.58 8-8-3.58-8-8-8z" />
              </svg>
            ) : isPlaying ? (
              <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" />
              </svg>
            ) : (
              <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M8 5v14l11-7z" />
              </svg>
            )}
          </button>

          {queueLength > 1 && (
            <button
              type="button"
              onClick={onNext}
              disabled={!hasNext}
              className={`${iconBtn} text-txt-primary disabled:opacity-35 disabled:pointer-events-none`}
              aria-label={t('voice:cinema.player.next')}
              title={t('voice:cinema.player.next')}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z" />
              </svg>
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              if (!silent) {
                setMuted(true);
                return;
              }
              setMuted(false);
              // Unmuting a slider left at zero would still be silent.
              if (volume === 0) setVolume(50);
            }}
            className={iconBtn}
            aria-label={silent ? t('voice:cinema.player.unmute') : t('voice:cinema.player.mute')}
            title={silent ? t('voice:cinema.player.unmute') : t('voice:cinema.player.mute')}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M3 9v6h4l5 5V4L7 9H3z" />
              {silent
                ? <path d="M16.5 12l2.5-2.5 1.06 1.06L17.56 13l2.5 2.5-1.06 1.06L16.5 14.06 14 16.56l-1.06-1.06L15.44 13l-2.5-2.44L14 9.5z" />
                : <path d="M16.5 12A4.5 4.5 0 0 0 14 7.97v8.05A4.5 4.5 0 0 0 16.5 12zM14 3.23v2.06a7 7 0 0 1 0 13.42v2.06A9 9 0 0 0 14 3.23z" />}
            </svg>
          </button>
          <input
            type="range"
            min={0}
            max={100}
            step={1}
            value={muted ? 0 : volume}
            aria-label={t('voice:cinema.player.volume')}
            onChange={(e) => {
              const next = Number(e.target.value);
              setVolume(next);
              if (next > 0 && muted) setMuted(false);
            }}
            className="cinema-range w-20 hidden desktop:block"
            style={{ backgroundSize: `${silent ? 0 : volume}% 4px, 100% 4px` }}
          />

          <div className="hidden wide:block flex-1" />

          <button
            type="button"
            onClick={onTogglePlaylist}
            aria-expanded={playlistOpen}
            className={`relative ${iconBtn} ${playlistOpen ? 'control-btn-open' : ''}`}
            aria-label={queueLength > 1 ? [t('voice:cinema.playlist.open'), formatNumber(queueLength)].join(' · ') : t('voice:cinema.playlist.open')}
            title={t('voice:cinema.playlist.open')}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M4 10h12v2H4zm0-4h12v2H4zm0 8h8v2H4zm10 0v6l5-3z" />
            </svg>
            {queueLength > 1 && (
              <span className="pointer-events-none absolute -top-0.5 -right-0.5 min-w-4 h-4 px-1 rounded-full bg-accent-amber text-[10px] font-bold leading-4 text-black tabular-nums">
                {formatNumber(queueLength)}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setReactionsOpen((open) => !open)}
            aria-expanded={reactionsOpen}
            className={`${iconBtn} ${reactionsOpen ? 'control-btn-open' : ''}`}
            aria-label={t('voice:cinema.reactions.open')}
            title={t('voice:cinema.reactions.open')}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm0 18a8 8 0 1 1 0-16 8 8 0 0 1 0 16zm-3.5-9a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zm7 0a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM12 17.5c2.33 0 4.31-1.46 5.11-3.5H6.89c.8 2.04 2.78 3.5 5.11 3.5z" />
            </svg>
          </button>

          <label className="flex items-center flex-shrink-0">
            <span className="sr-only">{t('voice:cinema.player.rate')}</span>
            <select
              value={playbackRate}
              onChange={(e) => onRate(Number(e.target.value))}
              title={t('voice:cinema.player.rate')}
              className="input-embedded min-h-[36px] wide:min-h-0 h-9 wide:h-8 rounded-full px-2 text-xs text-txt-secondary hover:bg-interactive-hover cursor-pointer"
            >
              {WATCH_PARTY_RATES.map((rate) => (
                <option key={rate} value={rate}>{t('voice:cinema.player.rateValue', { rate: formatNumber(rate) })}</option>
              ))}
            </select>
          </label>

          <CinemaAudienceControls buttonClassName={iconBtn} />

          <DarkRoomToggle />

          <button
            type="button"
            onClick={toggleVoiceFullscreen}
            className={iconBtn}
            aria-label={voiceFullscreen ? t('voice:controls.exitFullscreen') : t('voice:controls.fullscreen')}
            title={voiceFullscreen ? t('voice:controls.exitFullscreen') : t('voice:controls.fullscreen')}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              {voiceFullscreen
                ? <path d="M5 16h3v3h2v-5H5v2zm3-8H5v2h5V5H8v3zm6 11h2v-3h3v-2h-5v5zm2-11V5h-2v5h5V8h-3z" />
                : <path d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z" />}
            </svg>
          </button>

          <button
            type="button"
            onClick={onStop}
            className={`${iconBtn} !text-txt-danger hover:!bg-accent-rose/15`}
            aria-label={t('voice:cinema.player.stop')}
            title={t('voice:cinema.player.stop')}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M6 6h12v12H6z" />
            </svg>
          </button>
        </div>
      </div>
    </div>
  );
}

import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SOUNDBOARD_PLAY_REFILL_MS, type SoundboardSound } from '@backspace/shared';
import type { ErrorCode } from '@backspace/shared/src/errors';
import { EmptyState } from '../ui/EmptyState';
import { useSoundboardStore, soundboardKey } from '../../stores/soundboardStore';
import { useVoiceStore } from '../../stores/voiceStore';
import { useSpaceStore } from '../../stores/spaceStore';
import { useUIStore } from '../../stores/uiStore';
import { useFormatters } from '../../i18n/formatters';
import { requestSoundboardPlay } from '../../utils/soundboardPlayback';
import { filterSounds, SOUNDBOARD_SEARCH_THRESHOLD } from '../../utils/soundboardFile';

export const SPEAKER_ICON = 'M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z';

/** Milliseconds left on this origin's play cooldown, re-rendering every 100 ms while it runs. */
export function useCooldownRemaining(origin: string): number {
  const until = useSoundboardStore((s) => s.cooldownUntil[origin] ?? 0);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (until <= Date.now()) return;
    const timer = window.setInterval(() => {
      const t = Date.now();
      setNow(t);
      if (t >= until) window.clearInterval(timer);
    }, 100);
    return () => window.clearInterval(timer);
  }, [until]);
  return Math.max(0, until - now);
}

/**
 * The cooldown countdown: a ring that empties over one refill interval (the
 * time one play takes to come back) and the seconds left. Nothing while plays
 * are available. Shown in the header of whichever surface holds the grid.
 */
export function SoundboardCooldownStatus({ origin, size = 'compact' }: { origin: string; size?: 'compact' | 'touch' }) {
  const { t } = useTranslation('voice');
  const f = useFormatters();
  const cooldownMs = useCooldownRemaining(origin);
  if (cooldownMs <= 0) return null;
  const fraction = Math.min(1, cooldownMs / SOUNDBOARD_PLAY_REFILL_MS);
  const ring = size === 'touch' ? 18 : 14;
  return (
    <div
      className={`flex items-center gap-1.5 text-txt-warning tabular-nums ${size === 'touch' ? 'text-meta' : 'text-[11px]'}`}
      role="status"
    >
      <svg width={ring} height={ring} viewBox="0 0 36 36" aria-hidden="true">
        <circle cx="18" cy="18" r="15" fill="none" stroke="rgb(var(--interactive-muted))" strokeWidth="4" />
        <circle
          cx="18" cy="18" r="15" fill="none" stroke="rgb(var(--accent-amber))" strokeWidth="4"
          strokeDasharray={`${fraction * 94.25} 94.25`} transform="rotate(-90 18 18)" strokeLinecap="round"
        />
      </svg>
      {t('soundboard.cooldown', { seconds: f.formatNumber(Math.ceil(cooldownMs / 100) / 10) })}
    </div>
  );
}

interface SoundboardGridProps {
  /** The voice channel's space and the origin of the instance that hosts it. */
  spaceId: string;
  origin: string;
  /** Moderator mute, permission mute or no SPEAK here: the server would refuse every play. */
  restricted: boolean;
  /** The viewer may add sounds in this space. */
  canManage: boolean;
  /**
   * `popover`: the desktop grid under the voice bar, sized for a pointer.
   * `sheet`: the mobile bottom sheet, with large touch targets; the sheet owns
   * the scrolling, so the grid fills it instead of capping its own height.
   */
  variant: 'popover' | 'sheet';
  /** Closes the surface holding the grid (before Space Settings opens over it). */
  onRequestClose: () => void;
}

/**
 * The soundboard's content: the search field above twelve sounds, the
 * restriction / refusal / listener-muted notes, and the grid, or its loading,
 * failed and empty states. Mounting it loads the space's list. A tap asks the
 * space's instance to play the sound for the whole channel; nothing plays
 * here until the server broadcasts it back, so the player hears the same thing
 * at the same moment as everyone else (sounds.md, "Playing a sound").
 */
export function SoundboardGrid({ spaceId, origin, restricted, canManage, variant, onRequestClose }: SoundboardGridProps) {
  const { t } = useTranslation(['voice', 'errors']);
  const searchRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const touch = variant === 'sheet';

  const entry = useSoundboardStore((s) => s.bySpace[soundboardKey(origin, spaceId)]);
  const load = useSoundboardStore((s) => s.load);
  const lastRefusal = useSoundboardStore((s) => s.lastRefusal);
  const clearRefusal = useSoundboardStore((s) => s.clearRefusal);
  const listenerMuted = useVoiceStore((s) => s.soundboardMuted);
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId);
  const openModal = useUIStore((s) => s.openModal);
  const cooldownMs = useCooldownRemaining(origin);

  useEffect(() => {
    setQuery('');
    clearRefusal();
    load(origin, spaceId).catch(() => { /* the error state renders below */ });
  }, [origin, spaceId, load, clearRefusal]);

  const sounds = useMemo(() => entry?.sounds ?? [], [entry]);
  const showSearch = sounds.length > SOUNDBOARD_SEARCH_THRESHOLD;
  const visible = useMemo(() => (showSearch ? filterSounds(sounds, query) : sounds), [showSearch, sounds, query]);

  // A pointer user can type at once. On a phone, focusing the field would
  // raise the keyboard over the grid the user came to tap.
  useEffect(() => {
    if (!touch && showSearch) searchRef.current?.focus();
  }, [touch, showSearch]);

  const coolingDown = cooldownMs > 0;
  const disabled = restricted || coolingDown;

  const handlePlay = (sound: SoundboardSound) => {
    if (disabled) return;
    clearRefusal();
    requestSoundboardPlay(sound);
  };

  const handleManage = () => {
    onRequestClose();
    openModal('spaceSettings', { tab: 'soundboard' });
  };

  const refusalText = (code: ErrorCode): string => {
    switch (code) {
      case 'soundboard_not_in_voice': return t('errors:soundboard_not_in_voice');
      case 'soundboard_voice_restricted': return t('errors:soundboard_voice_restricted');
      case 'soundboard_sound_not_found': return t('errors:soundboard_sound_not_found');
      default: return t('errors:generic');
    }
  };
  const refusal = lastRefusal && lastRefusal.code !== 'soundboard_cooldown' ? refusalText(lastRefusal.code) : null;

  const loading = !entry || (entry.status === 'loading' && sounds.length === 0);
  const failed = entry?.status === 'error' && sounds.length === 0;

  const inset = touch ? 'mx-4' : 'mx-3';
  const noteText = touch ? 'text-meta' : 'text-[12px]';

  return (
    <div className={touch ? 'flex min-h-0 flex-1 flex-col' : undefined}>
      {showSearch && (
        <div className={touch ? 'px-4 pt-1' : 'px-3 pt-3'}>
          <input
            ref={searchRef}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('voice:soundboard.searchPlaceholder')}
            aria-label={t('voice:soundboard.searchPlaceholder')}
            className={`input-search w-full ${touch ? 'py-2.5' : ''}`}
          />
        </div>
      )}

      {restricted && (
        <p className={`${inset} mt-3 rounded-md bg-accent-amber/10 px-2.5 py-2 ${noteText} text-txt-warning`}>{t('voice:soundboard.restricted')}</p>
      )}
      {refusal && (
        <p className={`${inset} mt-3 rounded-md bg-accent-rose/10 px-2.5 py-2 ${noteText} text-txt-danger`} role="alert">{refusal}</p>
      )}
      {listenerMuted && !restricted && (
        <p className={`${inset} mt-3 ${touch ? 'text-meta' : 'text-[11px]'} text-txt-tertiary`}>{t('voice:soundboard.listenerMuted')}</p>
      )}

      <div
        className={touch
          ? 'min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-3 pb-4'
          : 'p-3 max-h-[min(360px,calc(var(--app-vh)*50))] overflow-y-auto scrollbar-thin'}
      >
        {loading ? (
          <div className={`py-6 text-center ${touch ? 'text-sm' : 'text-[13px]'} text-txt-tertiary`} role="status">{t('voice:soundboard.loading')}</div>
        ) : failed ? (
          <div className="py-4 text-center space-y-2">
            <p className={`${touch ? 'text-sm' : 'text-[13px]'} text-txt-secondary`}>{t('voice:soundboard.loadFailed')}</p>
            <button
              type="button"
              onClick={() => { load(origin, spaceId, { force: true }).catch(() => { /* shown above */ }); }}
              className={`btn-quiet rounded-full bg-surface-input ${touch ? 'min-h-11 px-5 text-sm' : 'px-3 py-1.5 text-[12px]'}`}
            >
              {t('voice:soundboard.retry')}
            </button>
          </div>
        ) : sounds.length === 0 ? (
          <EmptyState
            compact={!touch}
            icon={<svg width={touch ? 26 : 20} height={touch ? 26 : 20} viewBox="0 0 24 24" fill="currentColor"><path d={SPEAKER_ICON} /></svg>}
            title={t('voice:soundboard.empty.title')}
            body={t('voice:soundboard.empty.body')}
            action={canManage && currentSpaceId === spaceId ? (
              <button
                type="button"
                onClick={handleManage}
                className={`btn-primary rounded-full ${touch ? 'min-h-11 px-5 text-sm' : 'px-3 py-1.5 text-[12px]'}`}
              >
                {t('voice:soundboard.empty.manage')}
              </button>
            ) : undefined}
          />
        ) : visible.length === 0 ? (
          <div className={`py-6 text-center ${touch ? 'text-sm' : 'text-[13px]'} text-txt-tertiary`}>{t('voice:soundboard.noResults', { query: query.trim() })}</div>
        ) : (
          <div className={`grid grid-cols-3 ${touch ? 'gap-3' : 'gap-2'}`}>
            {visible.map((sound) => (
              <button
                key={sound.id}
                type="button"
                onClick={() => handlePlay(sound)}
                disabled={disabled}
                aria-label={t('voice:soundboard.playAria', { name: sound.name })}
                title={sound.name}
                className={`flex flex-col items-center justify-center ring-1 ring-beam/[0.05] bg-surface-input/60 transition-[background-color,box-shadow,transform,opacity] ${
                  touch ? 'min-h-[88px] gap-1.5 rounded-xl px-2 py-3' : 'min-h-[64px] gap-1 rounded-lg px-2 py-2.5'
                } ${
                  disabled ? 'opacity-50 cursor-not-allowed' : 'hover:bg-marquee/10 hover:ring-marquee/30 active:scale-95 active:bg-marquee/10 active:ring-marquee/30 motion-reduce:active:scale-100'
                }`}
              >
                {sound.emoji ? (
                  <span className={`${touch ? 'text-[30px]' : 'text-[22px]'} leading-none`} aria-hidden="true">{sound.emoji}</span>
                ) : (
                  <svg width={touch ? 28 : 22} height={touch ? 28 : 22} viewBox="0 0 24 24" fill="currentColor" className="text-txt-tertiary" aria-hidden="true"><path d={SPEAKER_ICON} /></svg>
                )}
                <span className={`w-full truncate text-center text-txt-secondary ${touch ? 'text-[13px]' : 'text-[12px]'}`}>{sound.name}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

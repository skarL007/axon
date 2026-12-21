import React, { memo, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { RADIO_STATIONS, useStudyStore, displayTargetMs, isFocusPhase, timerElapsedMs } from '../../stores/studyStore';
import { useVoiceStore } from '../../stores/voiceStore';
import { useUIStore } from '../../stores/uiStore';
import { duckedPlayerVolume, duckPlayerMultiplier, isAnyoneTalking, useHeldTalking } from '../../audio/streamDucking';
import { loadYouTubeIframeApi, YOUTUBE_PLAYER_HOST, YouTubePlayerState, type YouTubePlayer } from '../../utils/youtubeIframeApi';
import { formatClock } from '../../study/studyModel';
import { isStudyMiniWindowSupported, openStudyMiniWindow } from './StudyMiniView';
import { resetStudyTimer, skipStudyPhase, toggleStudyTimer } from '../../study/studyRoomControl';
import { useStudyPeersStore } from '../../study/studyChannel';
import { changeRadio, RADIO_SEEK_TOLERANCE_SEC, setRadioPositionProvider } from '../../study/studyRadioSync';
import { useCallStageVisible } from '../../hooks/useVoiceFocusMode';
import { EqualizerBars, StudyRing, StudyRoundDots } from './StudyRing';

const RAMP_STEP_MS = 50;
/** Lofi Girl's channel: its current live stream stands in when a station id has ended. */
const LOFI_GIRL_CHANNEL_ID = 'UCSJ4gkVC6NrvII8umztf0Ow';
/** A stream that has not started playing this long after play is treated as gone. */
const START_WATCHDOG_MS = 12_000;

export function radioVideoId(station: string, customVideoId: string | null): string | null {
  if (station === 'custom') return customVideoId;
  return RADIO_STATIONS.find((s) => s.id === station)?.videoId ?? null;
}

type DockCorner = 'tl' | 'tr' | 'bl' | 'br';
const DOCK_CORNER_KEY = 'axon-study-dock-corner';

/** The corner is a per-viewer convenience, so it lives in localStorage. */
function readCorner(): DockCorner {
  try {
    const value = localStorage.getItem(DOCK_CORNER_KEY);
    return value === 'tl' || value === 'tr' || value === 'bl' || value === 'br' ? value : 'br';
  } catch {
    return 'br';
  }
}

function writeCorner(corner: DockCorner): void {
  try {
    localStorage.setItem(DOCK_CORNER_KEY, corner);
  } catch {
    // Storage blocked: the corner simply resets next time.
  }
}

/**
 * The floating study dock: the radio player (a YouTube live stream, kept
 * mounted so music survives navigation) and a timer pill. Shown while music
 * plays or a timer runs; the radio dips while people talk in a call.
 */
export const StudyRadioPlayer = memo(function StudyRadioPlayer() {
  const { t } = useTranslation('study');
  const navigate = useNavigate();
  const location = useLocation();
  const isMobile = useUIStore((s) => s.isMobile);
  const radio = useStudyStore((s) => s.radio);
  const timer = useStudyStore((s) => s.timer);
  const settings = useStudyStore((s) => s.settings);
  const roomActive = useStudyPeersStore((s) => s.room !== null);
  const radioSeek = useStudyPeersStore((s) => s.radioSeek);
  const stageVisible = useCallStageVisible();
  const subject = useStudyStore((s) => s.currentSubject);
  const participants = useVoiceStore((s) => s.participants);
  const speakingIds = useVoiceStore((s) => s.speakingParticipantIds);
  const participantMutes = useVoiceStore((s) => s.participantMutes);
  const streamAttenuationEnabled = useVoiceStore((s) => s.streamAttenuationEnabled);
  const streamAttenuationStrength = useVoiceStore((s) => s.streamAttenuationStrength);
  const streamAttenuationOnSelf = useVoiceStore((s) => s.streamAttenuationOnSelf);
  const outputVolume = useVoiceStore((s) => s.outputVolume);
  const isDeafened = useVoiceStore((s) => s.isDeafened);
  const [collapsed, setCollapsed] = useState(false);
  const [corner, setCorner] = useState<DockCorner>(readCorner);
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const dragOffsetRef = useRef<{ dx: number; dy: number } | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
    };
  }, []);

  // Dragging: the dock follows the pointer, then snaps to the nearest corner.
  const onDragStart = (e: React.PointerEvent<HTMLDivElement>) => {
    const card = e.currentTarget.parentElement;
    if (!card || e.button !== 0) return;
    dragCleanupRef.current?.();
    const rect = card.getBoundingClientRect();
    dragOffsetRef.current = { dx: e.clientX - rect.left, dy: e.clientY - rect.top };
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const move = (ev: PointerEvent) => {
      const offset = dragOffsetRef.current;
      if (!offset) return;
      setDrag({ x: ev.clientX - offset.dx, y: ev.clientY - offset.dy });
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      dragOffsetRef.current = null;
      dragCleanupRef.current = null;
    };
    const up = (ev: PointerEvent) => {
      cleanup();
      setDrag(null);
      const next: DockCorner = `${ev.clientY < window.innerHeight / 2 ? 't' : 'b'}${ev.clientX < window.innerWidth / 2 ? 'l' : 'r'}` as DockCorner;
      setCorner(next);
      writeCorner(next);
    };
    const cancel = () => {
      cleanup();
      setDrag(null);
    };
    dragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
  };
  const [error, setError] = useState(false);
  /** The station's own id failed: play the channel's current live instead. */
  const [fallback, setFallback] = useState(false);
  const [, setTick] = useState(0);

  const containerRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<YouTubePlayer | null>(null);
  const readyRef = useRef(false);
  const [playerReadyTick, setPlayerReadyTick] = useState(0);
  const currentVolumeRef = useRef(0);
  const [activated, setActivated] = useState(false);

  const videoId = radioVideoId(radio.station, radio.customVideoId);
  if (radio.playing && !activated) setActivated(true);
  const canFallBack = radio.station !== 'custom';
  const [fallbackFor, setFallbackFor] = useState(videoId);
  if (fallbackFor !== videoId) {
    // A new station gets its own id first.
    setFallbackFor(videoId);
    setFallback(false);
  }
  const failRef = useRef<() => void>(() => undefined);
  failRef.current = () => {
    if (canFallBack && !fallback) setFallback(true);
    else setError(true);
  };

  // Talking in the call lowers the music, respecting the shared Voice & Video
  // call-media attenuation settings (enabled, strength, and "also when I speak").
  const talking = isAnyoneTalking(participants, speakingIds, streamAttenuationOnSelf, participantMutes);
  const heldTalking = useHeldTalking(talking);
  const duckFactor = duckPlayerMultiplier(
    streamAttenuationEnabled && radio.duckInCalls,
    heldTalking,
    streamAttenuationStrength,
  );
  const outputScale = isDeafened ? 0 : Math.max(0, Math.min(1, outputVolume / 100));
  const scaledRadioVolume = outputScale === 0 ? 0 : Math.round(radio.volume * outputScale);
  const targetVolume = duckedPlayerVolume(scaledRadioVolume, duckFactor);
  const effectiveTarget = radio.playing ? targetVolume : 0;

  // ── Player lifecycle: created on first play, rebuilt when the station changes ──
  useEffect(() => {
    const container = containerRef.current;
    if (!activated || !videoId || !container) return;
    let disposed = false;
    readyRef.current = false;
    setError(false);
    const mount = document.createElement('div');
    container.appendChild(mount);
    loadYouTubeIframeApi()
      .then((api) => {
        if (disposed) return;
        playerRef.current = new api.Player(mount, {
          host: YOUTUBE_PLAYER_HOST,
          // The embed's "live_stream" id with a channel plays that channel's current live.
          videoId: fallback ? 'live_stream' : videoId,
          width: '100%',
          height: '100%',
          playerVars: {
            ...(fallback ? { channel: LOFI_GIRL_CHANNEL_ID } : {}),
            autoplay: 1,
            controls: 0,
            disablekb: 1,
            fs: 0,
            iv_load_policy: 3,
            playsinline: 1,
            rel: 0,
            enablejsapi: 1,
            origin: window.location.origin,
          },
          events: {
            onReady: (event) => {
              if (disposed) return;
              readyRef.current = true;
              currentVolumeRef.current = 0;
              event.target.setVolume(0);
              if (useStudyStore.getState().radio.playing) event.target.playVideo();
              setPlayerReadyTick((n) => n + 1);
            },
            onError: () => {
              if (!disposed) failRef.current();
            },
          },
        });
      })
      .catch(() => {
        if (!disposed) setError(true);
      });
    // An ended live often loads without an error event and simply never
    // plays; the watchdog catches that.
    const watchdog = window.setTimeout(() => {
      if (disposed || !useStudyStore.getState().radio.playing) return;
      const state = readyRef.current ? playerRef.current?.getPlayerState() : undefined;
      if (state !== YouTubePlayerState.PLAYING && state !== YouTubePlayerState.BUFFERING) failRef.current();
    }, START_WATCHDOG_MS);
    return () => {
      disposed = true;
      window.clearTimeout(watchdog);
      readyRef.current = false;
      try {
        playerRef.current?.destroy();
      } catch {
        // The iframe may already be gone; nothing to release.
      }
      playerRef.current = null;
      mount.remove();
      container.replaceChildren();
    };
  }, [activated, videoId, fallback]);

  // ── In step with the call ──
  // The sync asks the player where a YouTube link is, and a change from the
  // call carries where it should be: more than a couple of seconds off, it
  // seeks. The live stations are already at the live edge for everyone.
  useEffect(() => {
    setRadioPositionProvider(() => {
      const player = playerRef.current;
      return player && readyRef.current ? player.getCurrentTime() : null;
    });
    return () => setRadioPositionProvider(null);
  }, []);
  useEffect(() => {
    if (!radioSeek || radio.station !== 'custom' || !radio.playing) return;
    const align = () => {
      const player = playerRef.current;
      if (!player || !readyRef.current) return false;
      const target = radioSeek.positionSec + (Date.now() - radioSeek.at) / 1000;
      try {
        if (Math.abs(player.getCurrentTime() - target) > RADIO_SEEK_TOLERANCE_SEC) player.seekTo(target, true);
      } catch {
        // Player torn down mid-check; the next change aligns it.
      }
      return true;
    };
    if (align()) return;
    // The player for a new link is still loading: try again until it is ready.
    const id = window.setInterval(() => {
      if (align()) window.clearInterval(id);
    }, 500);
    return () => window.clearInterval(id);
  }, [radioSeek, radio.station, radio.playing, videoId]);

  // ── Play / pause ──
  useEffect(() => {
    const player = playerRef.current;
    if (!player || !readyRef.current) return;
    if (radio.playing) player.playVideo();
    else player.pauseVideo();
  }, [radio.playing]);

  // ── Smooth volume (fade in on play, dips while people talk) ──
  // Runs only while ramping toward `effectiveTarget` and clears itself as soon
  // as playback is idle or volume has settled.
  useEffect(() => {
    if (!activated || !readyRef.current || !playerRef.current) return;
    if (Math.abs(effectiveTarget - currentVolumeRef.current) < 0.5) return;
    const id = window.setInterval(() => {
      const player = playerRef.current;
      if (!player || !readyRef.current) {
        window.clearInterval(id);
        return;
      }
      const current = currentVolumeRef.current;
      if (Math.abs(effectiveTarget - current) < 0.5) {
        window.clearInterval(id);
        return;
      }
      // Down fast (a voice starts), up slowly (the room goes quiet).
      const step = effectiveTarget < current ? 6 : 1.5;
      const next = effectiveTarget < current
        ? Math.max(effectiveTarget, current - step)
        : Math.min(effectiveTarget, current + step);
      currentVolumeRef.current = next;
      try {
        player.setVolume(Math.round(next));
      } catch {
        // Player torn down between ticks.
      }
      if (Math.abs(effectiveTarget - next) < 0.5) {
        currentVolumeRef.current = effectiveTarget;
        window.clearInterval(id);
      }
    }, RAMP_STEP_MS);
    return () => window.clearInterval(id);
  }, [activated, effectiveTarget, playerReadyTick]);

  // ── Timer pill refresh ──
  useEffect(() => {
    if (timer.status !== 'running') return;
    const id = window.setInterval(() => setTick((n) => (n + 1) % 1_000_000), 500);
    return () => window.clearInterval(id);
  }, [timer.status]);

  // Over the call stage the room HUD shows the timer, so the dock keeps to the radio.
  const timerActive = timer.status !== 'idle' && !(stageVisible && roomActive);
  const visible = radio.playing || timerActive || (activated && error);
  const onStudyPage = location.pathname === '/study';
  const now = Date.now();
  const elapsed = timerElapsedMs(timer, now);
  const target = displayTargetMs(timer, settings);
  const remaining = target === null ? null : Math.max(0, target - elapsed);
  const clock = formatClock(remaining ?? elapsed);
  const progress = target ? elapsed / target : (elapsed % 3_600_000) / 3_600_000;
  const focus = isFocusPhase(timer);
  const running = timer.status === 'running';
  const phaseLabel = timer.mode === 'pomodoro' ? t(`phase.${timer.phase}`) : t(`mode.${timer.mode}`);
  const stationLabel = radio.station === 'custom' ? t('radio.station.custom') : t(`radio.station.${radio.station}`);
  const radioStatus = error
    ? t('radio.error')
    : fallback && radio.playing
      ? t('radio.fallback')
      : radio.playing
        ? (heldTalking && radio.duckInCalls ? t('radio.ducked') : t('radio.live'))
        : t('radio.paused');
  const every = Math.max(1, settings.roundsBeforeLongBreak);
  const toggleTimer = () => toggleStudyTimer();
  const toggleLabel = running ? t('actions.pause') : timer.status === 'paused' ? t('actions.resume') : t('actions.start');
  const cornerClass = drag
    ? ''
    : {
      tl: 'left-4 top-16',
      tr: 'right-4 top-16',
      bl: isMobile ? 'left-3 bottom-24' : 'left-4 bottom-24',
      br: isMobile ? 'right-3 bottom-24' : 'right-4 bottom-4',
    }[corner];
  const dragStyle = drag ? { left: drag.x, top: drag.y, transition: 'none' } : undefined;
  const glow = focus
    ? 'shadow-[0_18px_48px_-18px_rgb(var(--study-focus)/0.55)]'
    : 'shadow-[0_18px_48px_-18px_rgb(var(--study-break)/0.5)]';
  const iconBtn = 'w-8 h-8 rounded-full flex items-center justify-center text-txt-tertiary hover:text-txt-primary hover:bg-white/[0.06] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary';

  const playIcon = (size: number) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      {running ? <path d="M7 5h3.5v14H7zm6.5 0H17v14h-3.5z" /> : <path d="M8 5.5v13l10.5-6.5z" />}
    </svg>
  );

  return (
    <div
      className={`fixed z-[60] transition-[top,bottom,left,right] duration-300 ease-out motion-reduce:transition-none ${cornerClass} ${visible ? '' : 'pointer-events-none'}`}
      {...(!visible ? { inert: '' } : {})}
      aria-hidden={!visible || undefined}
      style={dragStyle}
    >
      <div
        className={`glass-bubble study-hud ${focus ? '' : 'study-on-break'} rounded-[22px] ring-1 ring-white/[0.07] overflow-hidden transition-[opacity,transform,width] duration-300 ease-out motion-reduce:transition-none ${glow} ${
          visible ? 'opacity-100 translate-y-0 scale-100' : 'opacity-0 translate-y-3 scale-[0.98]'
        } ${collapsed ? 'w-auto' : 'w-[288px]'}`}
        role="region"
        aria-label={t('dock.label')}
      >
        {/* Drag handle: drop the dock in any corner. */}
        <div
          onPointerDown={onDragStart}
          className="group/drag flex justify-center pt-1.5 pb-0.5 cursor-grab active:cursor-grabbing touch-none"
          title={t('dock.drag')}
          aria-hidden="true"
        >
          <span className="h-1 w-8 rounded-full bg-white/15 group-hover/drag:bg-white/30 transition-colors" />
        </div>

        {/* The player stays mounted; collapsing only hides it from view. */}
        <div className={`relative mx-2 overflow-hidden rounded-2xl bg-black transition-[height,opacity] duration-300 motion-reduce:transition-none ${collapsed || !radio.playing ? 'h-0 opacity-0' : 'h-[148px] opacity-100'}`}>
          <div ref={containerRef} className="absolute inset-0 [&_iframe]:h-full [&_iframe]:w-full pointer-events-none" />
          <div className="absolute inset-x-0 bottom-0 px-3 pb-2 pt-8 bg-gradient-to-t from-black/85 via-black/40 to-transparent pointer-events-none">
            <div className="flex items-center gap-2 text-white">
              <span className="text-study-focus"><EqualizerBars active={radio.playing && !error} /></span>
              <span className="min-w-0 flex-1 truncate text-xs font-semibold">{stationLabel}</span>
            </div>
            <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-white/70">
              {radio.playing && !error && <span className="h-1.5 w-1.5 rounded-full bg-study-focus animate-pulse motion-reduce:animate-none" aria-hidden="true" />}
              <span className="truncate">{radioStatus}</span>
            </div>
          </div>
        </div>

        {collapsed ? (
          <div className="flex items-center gap-2 pl-2 pr-1.5 pb-2 pt-1">
            {timerActive ? (
              <button
                type="button"
                onClick={toggleTimer}
                className="flex items-center gap-2 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
                aria-label={`${phaseLabel} ${clock}. ${toggleLabel}`}
                title={toggleLabel}
              >
                <StudyRing progress={progress} size={30} stroke={3} focus={focus}>
                  <span className={focus ? 'text-study-focus' : 'text-study-break'}>{playIcon(12)}</span>
                </StudyRing>
                <span className={`study-clock font-display text-lg font-semibold text-txt-primary ${focus ? '' : 'study-on-break'}`}>{clock}</span>
              </button>
            ) : (
              <span className="flex items-center gap-2 pl-1 text-xs font-semibold text-txt-secondary">
                <span className="text-study-focus"><EqualizerBars active={radio.playing && !error} /></span>
                {t('radio.title')}
              </span>
            )}
            {timerActive && (
              <button
                type="button"
                onClick={() => resetStudyTimer()}
                className={`${iconBtn} hover:!text-txt-danger hover:bg-notification/15`}
                title={roomActive ? t('room.end') : t('actions.reset')}
                aria-label={roomActive ? t('room.end') : t('actions.reset')}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 7h10v10H7z" /></svg>
              </button>
            )}
            <button type="button" onClick={() => setCollapsed(false)} className={iconBtn} title={t('dock.expand')} aria-label={t('dock.expand')} aria-expanded={false}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 14l5-5 5 5z" /></svg>
            </button>
          </div>
        ) : (
          <>
            {timerActive && (
              <div className="flex items-center gap-3 px-3 pt-2.5">
                <button
                  type="button"
                  onClick={toggleTimer}
                  className="rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary transition-transform active:scale-95"
                  aria-label={`${phaseLabel} ${clock}. ${toggleLabel}`}
                  title={toggleLabel}
                >
                  <StudyRing progress={progress} size={54} stroke={4} focus={focus}>
                    <span className={`flex h-9 w-9 items-center justify-center rounded-full ${focus ? 'bg-study-focus/15 text-study-focus' : 'bg-study-break/15 text-study-break'}`}>
                      {playIcon(16)}
                    </span>
                  </StudyRing>
                </button>
                <div className="min-w-0 flex-1">
                  <div className={`study-clock font-display text-[30px] leading-none font-semibold tracking-tight text-txt-primary ${focus ? '' : 'study-on-break'}`}>{clock}</div>
                  <div className="mt-1.5 flex items-center gap-2 min-w-0">
                    <span className={`study-tag text-[10px] font-bold uppercase tracking-[0.14em] ${focus ? 'text-study-focus' : 'text-study-break'}`}>{phaseLabel}</span>
                    {timer.mode === 'pomodoro' && <StudyRoundDots done={timer.completedRounds % every} total={every} focus={focus} />}
                  </div>
                  {(subject || timer.status === 'paused' || timer.suspended) && (
                    <div className="mt-1 truncate text-[11px] text-txt-tertiary">
                      {timer.suspended ? t('timer.heldHidden') : timer.status === 'paused' ? t('timer.paused') : subject}
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-0.5 flex-shrink-0">
                  <button type="button" onClick={() => skipStudyPhase()} className={iconBtn} title={timer.mode === 'pomodoro' ? t('actions.skip') : t('actions.finish')} aria-label={timer.mode === 'pomodoro' ? t('actions.skip') : t('actions.finish')}>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z" /></svg>
                  </button>
                  <button
                    type="button"
                    onClick={() => resetStudyTimer()}
                    className={`${iconBtn} hover:!text-txt-danger hover:bg-notification/15`}
                    title={roomActive ? t('room.end') : t('actions.reset')}
                    aria-label={roomActive ? t('room.end') : t('actions.reset')}
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 7h10v10H7z" /></svg>
                  </button>
                </div>
              </div>
            )}

            <div className={`flex items-center gap-1 px-2 pb-2 ${timerActive ? 'pt-2 mt-2 border-t border-white/[0.06]' : 'pt-1'}`}>
              <button
                type="button"
                onClick={() => {
                  if (radio.playing) setError(false);
                  changeRadio({ playing: !radio.playing });
                }}
                className={`h-8 pl-2 pr-3 rounded-full flex items-center gap-1.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary ${
                  radio.playing ? 'bg-study-focus/15 text-study-focus hover:bg-study-focus/25' : 'text-txt-secondary hover:text-txt-primary hover:bg-white/[0.06]'
                }`}
                aria-pressed={radio.playing}
                title={radio.playing ? t('radio.pause') : t('radio.play')}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  {radio.playing ? <path d="M7 5h3.5v14H7zm6.5 0H17v14h-3.5z" /> : <path d="M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z" />}
                </svg>
                {radio.playing ? t('radio.pause') : t('radio.title')}
              </button>
              <span className="flex-1" />
              {isStudyMiniWindowSupported() && (
                <button type="button" onClick={() => void openStudyMiniWindow()} className={iconBtn} title={t('dock.popOut')} aria-label={t('dock.popOut')}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M19 11h-8v6h8v-6zm4 8V4.98C23 3.88 22.1 3 21 3H3c-1.1 0-2 .88-2 1.98V19c0 1.1.9 2 2 2h18c1.1 0 2-.9 2-2zm-2 .02H3V4.97h18v14.05z" />
                  </svg>
                </button>
              )}
              {!onStudyPage && (
                <button type="button" onClick={() => navigate('/study')} className={iconBtn} title={t('dock.open')} aria-label={t('dock.open')}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M19 19H5V5h7V3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14c1.1 0 2-.9 2-2v-7h-2v7zM14 3v2h3.59l-9.83 9.83 1.41 1.41L19 6.41V10h2V3h-7z" />
                  </svg>
                </button>
              )}
              <button type="button" onClick={() => setCollapsed(true)} className={iconBtn} title={t('dock.collapse')} aria-label={t('dock.collapse')} aria-expanded>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 10l5 5 5-5z" /></svg>
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
});

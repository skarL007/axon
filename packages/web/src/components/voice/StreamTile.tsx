import { streamAudioHint } from '../../utils/screenShareSignal';
import React, { useRef, useEffect, useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useFormatters } from '../../i18n/formatters';
import { Avatar } from '../ui/Avatar';
import { useVoiceStore } from '../../stores/voiceStore';
import { useUIStore } from '../../stores/uiStore';
import { useContextMenuStore, type ContextMenuItem } from '../../stores/contextMenuStore';
import { getActiveRoom, setStreamSubscription } from '../../hooks/useLiveKit';
import { stopScreenShare, changeScreenShare, effectiveScreenShareConfig } from '../../utils/screenShare';
import { openScreenShareSetup } from '../../stores/screenShareSetupStore';
import { isElectron } from '../../platform/platform';
import { browserCanCaptureDisplayAudio } from '../../utils/systemAudioLoopback';
import { useStreamHostLimits } from '../../utils/streamHostLimits';
import { DEFAULT_STREAMING_LIMITS } from '../../stores/settingsStore';
import { encodeStreamWatch } from '../../utils/streamWatchProtocol';
import { AudioManager } from '../../audio/AudioManager';
import { getSfxVolume } from '../../utils/sfx';
import { ScreenShareSettingsPopover } from './ScreenShareSettingsPopover';
import { StreamAudioControls } from './StreamAudioControls';
import { useVoiceParticipantMeta } from '../../hooks/useVoiceParticipantMeta';
import type { StreamTile as StreamTileType } from '../../hooks/useLiveKit';
import type { TrackStatsSnapshot } from '../../hooks/useTrackStats';
import {
  classifyStreamHealth,
  useStreamHealthWarning,
} from '../../hooks/useStreamHealthWarning';
import { useCallMiniWindowStore } from '../../utils/callMiniWindow';
import {
  adoptExistingVideoPip,
  isExclusiveCameraPopoutSupported,
  isSeparateCameraWindowSupported,
  isTargetPoppedOut,
  openDedicatedCameraWindow,
  releaseTileVideoElement,
  toggleExclusiveCameraPip,
  useCameraPipStore,
} from '../../utils/cameraPip';

interface StreamTileProps {
  tile: StreamTileType;
  large?: boolean;
  stats: TrackStatsSnapshot | null;
  /** True when mounted inside StreamCinemaStage (which renders its own cinema audio bar). */
  inCinemaStage?: boolean;
}

const STREAM_HEALTH_KEYS = {
  publisherNetwork: 'voice:streamDiagnostics.publisherNetwork',
  publisherCpu: 'voice:streamDiagnostics.publisherCpu',
  viewerNetwork: 'voice:streamDiagnostics.viewerNetwork',
  reconnecting: 'voice:streamDiagnostics.reconnecting',
  unknown: 'voice:streamDiagnostics.unknown',
} as const;

function finitePositiveRounded(value: number | undefined): number | null {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return null;
  return Math.round(value);
}

/** Wrapper component for stream quality settings — needs its own state + close guard. */
function StreamQualityItem() {
  const { t } = useTranslation(['voice', 'common']);
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const setCloseGuard = useContextMenuStore((s) => s.setCloseGuard);
  const savedConfig = useVoiceStore((s) => s.screenShareConfig);
  const { limits } = useStreamHostLimits();
  // The label names what the stream uses, not the saved choice a host may cap.
  const screenShareConfig = effectiveScreenShareConfig(savedConfig, limits ?? DEFAULT_STREAMING_LIMITS);

  return (
    <div className="p-3">
      <div className="label-caps text-txt-tertiary mb-2">
        {t('voice:stream.quality')}
      </div>
      <div className="relative">
        <button
          ref={btnRef}
          onClick={() => {
            const n = !open;
            setOpen(n);
            setCloseGuard(n);
          }}
          className="w-full flex items-center justify-between px-2 py-1.5 text-sm text-txt-secondary hover:bg-interactive-hover rounded transition-colors"
        >
          <span>{t('voice:stream.qualityValue', { height: screenShareConfig.height, fps: screenShareConfig.fps })}</span>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
            <path d="M7 10l5 5 5-5z" />
          </svg>
        </button>
        {open && (
          <ScreenShareSettingsPopover
            open={open}
            onClose={() => {
              setOpen(false);
              setCloseGuard(false);
            }}
            anchorRef={btnRef}
          />
        )}
      </div>
    </div>
  );
}

/** Wrapper component for the sharer's own local stream volume slider. */
function LocalStreamVolumeItem() {
  const { t } = useTranslation(['voice', 'common']);
  const f = useFormatters();
  const localVolume = useVoiceStore((s) => s.localStreamVolume);
  const setLocalVolume = useVoiceStore((s) => s.setLocalStreamVolume);
  const setLocalMuted = useVoiceStore((s) => s.setLocalStreamMuted);

  return (
    <div className="p-3">
      <div className="label-caps text-txt-tertiary mb-2">
        {t('voice:stream.localVolume')}
      </div>
      <div className="flex items-center gap-2">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" className="text-txt-tertiary flex-shrink-0">
          <path d="M3 9v6h4l5 5V4L7 9H3z" />
        </svg>
        <input
          type="range"
          min="0"
          max="100"
          value={localVolume}
          onChange={(e) => {
            const next = parseInt(e.target.value, 10);
            setLocalVolume(next);
            if (next > 0) setLocalMuted(false);
          }}
          className="flex-1 min-w-0 accent-accent-primary h-1"
        />
        <span className="text-xs text-txt-secondary min-w-[32px] flex-shrink-0 text-right">
          {f.formatPercent(localVolume)}
        </span>
      </div>
    </div>
  );
}

/** Wrapper component for stream volume slider — needs store subscription. */
function StreamVolumeItem({ userId }: { userId: string }) {
  const { t } = useTranslation(['voice', 'common']);
  const f = useFormatters();
  const streamVolume = useVoiceStore((s) => s.streamVolumes.get(userId) ?? 100);
  const setStreamVolume = useVoiceStore((s) => s.setStreamVolume);

  return (
    <div className="p-3">
      <div className="label-caps text-txt-tertiary mb-2">
        {t('voice:stream.volume')}
      </div>
      <div className="flex items-center gap-2">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" className="text-txt-tertiary flex-shrink-0">
          <path d="M3 9v6h4l5 5V4L7 9H3z" />
        </svg>
        <input
          type="range"
          min="0"
          max="200"
          value={streamVolume}
          onChange={(e) => setStreamVolume(userId, parseInt(e.target.value))}
          className="flex-1 min-w-0 accent-accent-primary h-1"
        />
        <span className="text-xs text-txt-secondary min-w-[32px] flex-shrink-0 text-right">
          {f.formatPercent(streamVolume)}
        </span>
      </div>
    </div>
  );
}

/** Wrapper component for stream attenuation controls — needs store subscription. */
function StreamAttenuationItem() {
  const { t } = useTranslation(['voice', 'common']);
  const f = useFormatters();
  const streamAttenuationEnabled = useVoiceStore((s) => s.streamAttenuationEnabled);
  const streamAttenuationStrength = useVoiceStore((s) => s.streamAttenuationStrength);
  const setAttenuationEnabled = useVoiceStore((s) => s.setStreamAttenuationEnabled);
  const setAttenuationStrength = useVoiceStore((s) => s.setStreamAttenuationStrength);

  return (
    <div>
      <div className="py-1.5">
        <button
          onClick={() => setAttenuationEnabled(!streamAttenuationEnabled)}
          className="w-full text-left px-2 py-1.5 mx-1.5 text-sm rounded-sm flex items-center gap-2 text-txt-secondary hover:bg-accent-primary hover:text-white"
          style={{ width: 'calc(100% - 12px)' }}
        >
          <span className="flex-1">{t('voice:stream.attenuation')}</span>
          <div
            className={`w-4 h-4 rounded border flex items-center justify-center transition-colors ${
              streamAttenuationEnabled
                ? 'bg-accent-primary border-accent-primary'
                : 'border-txt-tertiary'
            }`}
          >
            {streamAttenuationEnabled && (
              <svg width="10" height="10" viewBox="0 0 24 24" fill="white">
                <path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z" />
              </svg>
            )}
          </div>
        </button>
      </div>
      {streamAttenuationEnabled && (
        <div className="p-3 pt-0">
          <div className="label-caps text-txt-tertiary mb-2">
            {t('voice:stream.attenuationStrength')}
          </div>
          <div className="flex items-center gap-2">
            <input
              type="range"
              min="0"
              max="100"
              value={streamAttenuationStrength}
              onChange={(e) => setAttenuationStrength(parseInt(e.target.value))}
              className="flex-1 min-w-0 accent-accent-primary h-1"
            />
            <span className="text-xs text-txt-secondary min-w-[32px] flex-shrink-0 text-right">
              {f.formatPercent(streamAttenuationStrength)}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Handles a deliberate viewer watch / stop-watch action: plays the local
 * feedback cue on the viewer's OWN machine and notifies the streamer so their
 * streamer-side watcher set updates.
 *
 * Called only from explicit user-action sites (the "Watch Stream" button and
 * the watch/stop context-menu items) — never from automatic teardown paths
 * (streamer stops sharing, participant disconnect), which must stay silent on
 * the viewer side. The local cue is played directly rather than derived from a
 * `watchingStreams` diff precisely so those teardown paths don't trigger it.
 *
 * The cue plays unconditionally (independent of the data-channel round-trip to
 * the streamer), so the viewer gets identical feedback on every platform —
 * Safari and the Electron desktop app alike.
 */
function handleViewerWatchToggle(streamerUserId: string, watching: boolean): void {
  AudioManager.getInstance().playSound(
    watching ? 'stream_user_joined' : 'stream_user_left',
    { volume: getSfxVolume() },
  );
  const room = getActiveRoom();
  if (!room) return;
  const payload = encodeStreamWatch({ type: 'stream_watch', target: streamerUserId, watching });
  // Reliable delivery; data channels are room-scoped and small (under 1KB).
  void room.localParticipant.publishData(payload, { reliable: true });
}

export function StreamTile({ tile, large, stats, inCinemaStage = false }: StreamTileProps) {
  const { t } = useTranslation(['voice', 'common']);
  const videoRef = useRef<HTMLVideoElement>(null);

  const watchingStreams = useVoiceStore((s) => s.watchingStreams);

  const { participant } = tile;
  const isLocal = participant.isLocal;
  const userId = participant.userId;
  const avatarUserId = participant.homeUserId ?? userId;
  const { displayName, avatar, user } = useVoiceParticipantMeta(participant);

  const isWatching = watchingStreams.has(userId);
  const streamVolume = useVoiceStore((s) => s.streamVolumes.get(userId) ?? 100);
  const streamMuted = useVoiceStore((s) => s.streamMutes.get(userId) ?? false);
  // An unwatched stream's audio is not subscribed, so the publication, not the track, says it has sound.
  const audioHint = isLocal
    ? null
    : streamAudioHint({
      streamHasAudio: participant.hasScreenAudioPublication === true || participant.screenAudioTrack !== null,
      watching: isWatching,
      volume: streamVolume,
      muted: streamMuted,
    });
  const streamDucking = useVoiceStore((s) => s.streamDuckingActive);
  const localStreamAudioMode = useVoiceStore((s) => s.localStreamAudioMode);
  const localStreamDucking = useVoiceStore((s) => s.localStreamDuckingActive);
  const voiceConnectionStatus = useVoiceStore((s) => s.voiceConnectionStatus);
  const localConnectionQuality = useVoiceStore((s) => s.connectionQuality);
  const publisherConnectionQuality = useVoiceStore((s) => s.connectionQualities.get(participant.identity) ?? 'unknown');

  const liveScreenTrack = tile.screenTrack?.readyState === 'live' ? tile.screenTrack : null;
  const liveLkScreenTrack = liveScreenTrack ? tile.lkScreenTrack : null;
  const videoPipTarget = useCameraPipStore((s) => s.target);
  const miniWindowOpen = useCallMiniWindowStore((s) => s.pipWindow !== null);
  const miniWindowLockedTarget = useCallMiniWindowStore((s) => s.lockedTarget);
  const hasVideo = liveScreenTrack !== null;
  const canPopout = hasVideo && isWatching && liveLkScreenTrack !== null && isExclusiveCameraPopoutSupported();
  const isPoppedOut = isTargetPoppedOut(
    videoPipTarget,
    miniWindowOpen,
    miniWindowLockedTarget,
    participant.identity,
    'screen',
  );

  // Quality badge state: the raw dimensions, rendered through the catalog so a language switch relabels them.
  const [qualityBadge, setQualityBadge] = useState<{ height: number; fps: number | null } | null>(null);

  const openContextMenu = useContextMenuStore((s) => s.open);

  const screenStat = stats?.videoTracks.find((track) =>
    track.source === 'screen_share'
    && (isLocal
      ? track.direction === 'send'
      // Matched on LiveKit identity, never on username: a replicated federated
      // user can share a username with a local one, and matching by name would
      // attribute one participant's degradation to the other.
      : track.direction === 'recv' && track.participantIdentity === participant.identity),
  );
  const healthCandidate = classifyStreamHealth({
    reconnecting: voiceConnectionStatus === 'reconnecting',
    isLocal,
    publisherConnectionQuality,
    localConnectionQuality,
    outboundReason: isLocal ? screenStat?.qualityLimitation ?? null : null,
    packetLoss: screenStat?.packetLoss ?? null,
    jitter: screenStat?.jitter ?? null,
    freezeCountDelta: screenStat?.freezeCountDelta ?? null,
  });
  const healthWarning = useStreamHealthWarning(healthCandidate, stats);

  // --- VIDEO --- use LiveKit's track.attach() to register the element
  // with the adaptive stream observer (enables SFU layer switching by viewport size).
  // Preserve native PiP elements across grid<->stage and channel transitions.
  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl) return;
    if (liveLkScreenTrack) {
      const target = { identity: participant.identity, kind: 'screen' as const };
      liveLkScreenTrack.attach(videoEl);
      const onEnterPip = (ev: Event) => {
        const pipWin = (ev as Event & { pictureInPictureWindow?: PictureInPictureWindow }).pictureInPictureWindow ?? null;
        adoptExistingVideoPip(videoEl, liveLkScreenTrack, target, pipWin);
      };
      videoEl.addEventListener('enterpictureinpicture', onEnterPip);
      return () => {
        videoEl.removeEventListener('enterpictureinpicture', onEnterPip);
        if (!releaseTileVideoElement(videoEl, liveLkScreenTrack, target)) {
          liveLkScreenTrack.detach(videoEl);
        }
      };
    } else {
      videoEl.srcObject = null;
    }
  }, [liveLkScreenTrack, participant.identity]);

  // Quality badge (poll every 3s)
  useEffect(() => {
    if (!liveScreenTrack) {
      setQualityBadge(null);
      return;
    }
    const update = () => {
      const settings = liveScreenTrack.getSettings();
      const h = finitePositiveRounded(settings.height);
      const fps = finitePositiveRounded(settings.frameRate);
      if (h !== null && fps !== null) {
        setQualityBadge({ height: h, fps });
      } else if (h !== null) {
        setQualityBadge({ height: h, fps: null });
      } else {
        setQualityBadge(null);
      }
    };
    update();
    const interval = setInterval(update, 3000);
    return () => clearInterval(interval);
  }, [liveScreenTrack]);

  // Force re-render on track end
  const [, forceUpdate] = useState(0);
  useEffect(() => {
    if (!tile.screenTrack) return;
    const onEnded = () => forceUpdate((n) => n + 1);
    tile.screenTrack.addEventListener('ended', onEnded);
    return () => tile.screenTrack?.removeEventListener('ended', onEnded);
  }, [tile.screenTrack]);

  const tileHasAudio = participant.hasScreenAudioPublication === true || participant.screenAudioTrack !== null;

  // --- CONTEXT MENU ---
  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();

      const items: ContextMenuItem[] = [];

      if (canPopout && liveLkScreenTrack) {
        const pipTarget = { identity: participant.identity, kind: 'screen' as const };
        items.push({
          key: 'stream-pip-toggle',
          type: 'action',
          label: isPoppedOut ? t('voice:miniWindow.closeStream') : t('voice:miniWindow.openStream'),
          icon: React.createElement('svg', { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'currentColor', className: 'flex-shrink-0' },
            React.createElement('path', { d: 'M19 11h-8v6h8v-6zm4 8V4.98C23 3.88 22.1 3 21 3H3c-1.1 0-2 .88-2 1.98V19c0 1.1.9 2 2 2h18c1.1 0 2-.9 2-2zm-2 .02H3V4.97h18v14.05z' }),
          ),
          onClick: () => {
            void toggleExclusiveCameraPip(pipTarget, liveLkScreenTrack, videoRef.current);
          },
        });
        if (typeof window !== 'undefined' && !window.backspace && isSeparateCameraWindowSupported()) {
          items.push({
            key: 'stream-separate-window',
            type: 'action',
            label: t('voice:miniWindow.openStreamWindow'),
            icon: React.createElement('svg', { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'currentColor', className: 'flex-shrink-0' },
              React.createElement('path', { d: 'M19 19H5V5h7V3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14c1.1 0 2-.9 2-2v-7h-2v7zM14 3v2h3.59l-9.83 9.83 1.41 1.41L19 6.41V10h2V3h-7z' }),
            ),
            onClick: () => {
              void openDedicatedCameraWindow(pipTarget);
            },
          });
        }
        items.push({ key: 'stream-pip-sep', type: 'separator' });
      }

      if (isLocal) {
        // Local stream: stop, change, quality
        items.push({
          key: 'stop-streaming',
          type: 'action',
          label: t('voice:stream.stop'),
          danger: true,
          icon: React.createElement('svg', { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'currentColor', className: 'flex-shrink-0' },
            React.createElement('path', { d: 'M21 3H3c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h7v2H8v2h8v-2h-2v-2h7c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm0 14H3V5h18v12z' }),
            React.createElement('line', { x1: 4, y1: 4, x2: 20, y2: 20, stroke: 'currentColor', strokeWidth: 2 }),
          ),
          onClick: async () => {
            const room = getActiveRoom();
            if (room) {
              await stopScreenShare(room);
            }
          },
        });
        items.push({
          key: 'change-stream',
          type: 'action',
          label: t('voice:stream.change'),
          icon: React.createElement('svg', { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'currentColor', className: 'flex-shrink-0' },
            React.createElement('path', { d: 'M17.65 6.35C16.2 4.9 14.21 4 12 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08c-.82 2.33-3.04 4-5.65 4-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z' }),
          ),
          onClick: async () => {
            const room = getActiveRoom();
            if (room) {
              await changeScreenShare(room);
            }
          },
        });
        items.push({ key: 'quality-sep', type: 'separator' });
        items.push({
          key: 'stream-quality',
          type: 'custom',
          render: () => React.createElement(StreamQualityItem),
        });
        if (useVoiceStore.getState().localStreamAudioMode !== 'none') {
          items.push({ key: 'local-audio-sep', type: 'separator' });
          items.push({
            key: 'local-mute-stream',
            type: 'checkbox',
            label: t('voice:stream.localMute'),
            subscribe: useVoiceStore.subscribe,
            getChecked: () => useVoiceStore.getState().localStreamMuted,
            onChange: (checked) => useVoiceStore.getState().setLocalStreamMuted(checked),
          });
          items.push({
            key: 'local-stream-volume',
            type: 'custom',
            render: () => React.createElement(LocalStreamVolumeItem),
          });
          items.push({ key: 'local-attenuation-sep', type: 'separator' });
          items.push({
            key: 'local-stream-attenuation',
            type: 'custom',
            render: () => React.createElement(StreamAttenuationItem),
          });
        } else if (tileHasAudio && !isElectron()) {
          items.push({ key: 'local-audio-tab-sep', type: 'separator' });
          if (browserCanCaptureDisplayAudio()) {
            items.push({
              key: 'switch-to-tab-audio',
              type: 'action',
              label: t('voice:stream.switchToTabShare'),
              icon: React.createElement('svg', { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'currentColor', className: 'flex-shrink-0' },
                React.createElement('path', { d: 'M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02z' }),
              ),
              onClick: async () => {
                const room = getActiveRoom();
                if (room) await stopScreenShare(room);
                useVoiceStore.getState().setScreenShareConfig({ shareAudio: true });
                openScreenShareSetup('tab-audio');
              },
            });
          }
          items.push({
            key: 'get-axon-desktop',
            type: 'action',
            label: t('voice:stream.useDesktopApp'),
            icon: React.createElement('svg', { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'currentColor', className: 'flex-shrink-0' },
              React.createElement('path', { d: 'M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z' }),
            ),
            onClick: () => {
              useUIStore.getState().openModal('userSettings', { tab: 'desktop' });
            },
          });
        }
      } else {
        // Remote stream: watch/unwatch, mute, volume, attenuation
        const currentIsWatching = useVoiceStore.getState().watchingStreams.has(userId);
        const identity = participant.identity;

        if (currentIsWatching) {
          items.push({
            key: 'stop-watching',
            type: 'action',
            label: t('voice:stream.stopWatching'),
            icon: React.createElement('svg', { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'currentColor', className: 'flex-shrink-0' },
              React.createElement('path', { d: 'M12 7c2.76 0 5 2.24 5 5 0 .65-.13 1.26-.36 1.83l2.92 2.92c1.51-1.26 2.7-2.89 3.43-4.75-1.73-4.39-6-7.5-11-7.5-1.4 0-2.74.25-3.98.7l2.16 2.16C10.74 7.13 11.35 7 12 7zM2 4.27l2.28 2.28.46.46C3.08 8.3 1.78 10.02 1 12c1.73 4.39 6 7.5 11 7.5 1.55 0 3.03-.3 4.38-.84l.42.42L19.73 22 21 20.73 3.27 3 2 4.27zM7.53 9.8l1.55 1.55c-.05.21-.08.43-.08.65 0 1.66 1.34 3 3 3 .22 0 .44-.03.65-.08l1.55 1.55c-.67.33-1.41.53-2.2.53-2.76 0-5-2.24-5-5 0-.79.2-1.53.53-2.2zm4.31-.78l3.15 3.15.02-.16c0-1.66-1.34-3-3-3l-.17.01z' }),
            ),
            onClick: () => {
              useVoiceStore.getState().unwatchStream(userId);
              setStreamSubscription(getActiveRoom(), identity, false);
              handleViewerWatchToggle(userId, false);
            },
          });
        } else {
          items.push({
            key: 'watch-stream',
            type: 'action',
            label: t('voice:stream.watch'),
            icon: React.createElement('svg', { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'currentColor', className: 'flex-shrink-0' },
              React.createElement('path', { d: 'M12 4.5C7 4.5 2.73 7.61 1 12c1.73 4.39 6 7.5 11 7.5s9.27-3.11 11-7.5c-1.73-4.39-6-7.5-11-7.5zM12 17c-2.76 0-5-2.24-5-5s2.24-5 5-5 5 2.24 5 5-2.24 5-5 5zm0-8c-1.66 0-3 1.34-3 3s1.34 3 3 3 3-1.34 3-3-1.34-3-3-3z' }),
            ),
            onClick: () => {
              useVoiceStore.getState().watchStream(userId);
              setStreamSubscription(getActiveRoom(), identity, true);
              handleViewerWatchToggle(userId, true);
            },
          });
        }

        items.push({ key: 'watch-sep', type: 'separator' });

        // Mute Stream checkbox
        items.push({
          key: 'mute-stream',
          type: 'checkbox',
          label: t('voice:stream.mute'),
          subscribe: useVoiceStore.subscribe,
          getChecked: () => useVoiceStore.getState().streamMutes.get(userId) ?? false,
          onChange: (checked) => useVoiceStore.getState().setStreamMute(userId, checked),
        });

        items.push({ key: 'vol-sep', type: 'separator' });

        // Stream volume slider
        items.push({
          key: 'stream-volume',
          type: 'custom',
          render: () => React.createElement(StreamVolumeItem, { userId }),
        });

        items.push({ key: 'attenuation-sep', type: 'separator' });

        // Stream attenuation controls
        items.push({
          key: 'stream-attenuation',
          type: 'custom',
          render: () => React.createElement(StreamAttenuationItem),
        });
      }

      openContextMenu({ x: e.clientX, y: e.clientY }, items);
    },
    [isLocal, userId, participant.identity, canPopout, isPoppedOut, liveLkScreenTrack, tileHasAudio, openContextMenu, t],
  );

  const handleWatch = useCallback(() => {
    void AudioManager.getInstance().resumeContext?.();
    useVoiceStore.getState().watchStream(userId);
    setStreamSubscription(getActiveRoom(), participant.identity, true);
    handleViewerWatchToggle(userId, true);
  }, [userId, participant.identity]);

  const tileDuckingActive = isLocal
    ? (localStreamAudioMode !== 'none' && localStreamDucking)
    : (isWatching && tileHasAudio && !streamMuted && streamVolume > 0 && streamDucking);

  return (
    <div
      data-context-menu
      className={`relative bg-surface-base rounded-xl overflow-hidden flex items-center justify-center group transition-all duration-200 ring-1 ring-white/[0.06] hover:ring-white/10 ${
        'h-full w-full'
      }`}
      onContextMenu={handleContextMenu}
    >
      {hasVideo && isWatching ? (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          disablePictureInPicture={false}
          className="w-full h-full object-contain bg-black"
        />
      ) : (
        <div data-testid="stream-tile-placeholder" className={`w-full h-full min-h-0 flex items-center justify-center bg-surface-channel ${large ? 'px-4 py-6' : 'px-4 pt-9 pb-3'}`}>
          <div className={large ? 'flex flex-col items-center gap-3 min-w-0' : 'flex w-full max-w-[280px] min-w-0 items-center gap-3'}>
            <div className="relative flex-shrink-0">
              <Avatar src={avatar} name={displayName} size={large ? 80 : 44} userId={avatarUserId} user={user ?? undefined} />
            </div>
            <div className={`${large ? 'text-center' : 'text-left flex-1'} min-w-0`}>
              <p className={`text-txt-primary font-semibold ${large ? 'text-sm' : 'text-xs leading-tight line-clamp-2'}`}>
                {t('voice:stream.isStreaming', { name: displayName })}
              </p>
              {!isLocal && (
                <button
                  onClick={handleWatch}
                  aria-label={t('voice:stream.watch')}
                  className={`${large ? 'mt-2 px-4 py-1.5' : 'mt-2 w-full min-h-7 px-3 py-1 text-[11px]'} whitespace-nowrap bg-accent-primary hover:bg-accent-primary/80 rounded text-white font-semibold transition-colors`}
                >
                  {t(large ? 'voice:stream.watch' : 'voice:stream.watchShort')}
                </button>
              )}
              {audioHint === 'watch' && (
                <p data-testid="stream-has-sound" className="mt-1.5 text-[11px] text-txt-secondary">
                  {t('voice:stream.hasSound')}
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* LIVE badge — top left */}
      <div className="absolute top-2 left-2 px-1.5 py-0.5 bg-accent-rose rounded text-[11px] font-bold text-white uppercase tracking-wide">
        {t('voice:badges.live')}
      </div>

      {/* Ducking cue: the stream audio is lowered while someone talks. */}
      {/* A stream the viewer silenced says so, with the one click that undoes it. Never starts sound by itself. */}
      {audioHint === 'soundOff' && (
        <button
          type="button"
          data-testid="stream-sound-off"
          onClick={(e) => {
            e.stopPropagation();
            const store = useVoiceStore.getState();
            store.setStreamMute(userId, false);
            if ((store.streamVolumes.get(userId) ?? 100) === 0) store.setStreamVolume(userId, 100);
          }}
          className="absolute bottom-2 left-2 z-10 h-7 px-3 rounded-full glass-pill flex items-center gap-1.5 text-xs font-medium text-txt-primary hover:bg-white/[0.12] focus-visible:ring-2 focus-visible:ring-focus transition-colors"
        >
          {t('voice:stream.soundOffAction')}
        </button>
      )}

      {tileDuckingActive && audioHint !== 'soundOff' && (
        <div
          data-testid="stream-ducking-badge"
          className={`absolute ${hasVideo && isWatching ? 'bottom-11' : 'bottom-2'} left-2 z-10 h-6 px-2 rounded-full bg-black/70 flex items-center gap-1 text-[11px] font-medium text-white/85 pointer-events-none animate-fade-in`}
          role="status"
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02z" />
          </svg>
          {t('voice:stream.ducking')}
        </div>
      )}

      {/* Stream status — in focus mode this is the visual peer of the Grid
          action: same top edge, height, radius, and surface treatment. */}
      {(healthWarning || (qualityBadge && hasVideo)) && (
        <div className={`absolute top-2 left-20 ${large ? 'right-24' : 'right-2'} flex items-start justify-end gap-1.5 pointer-events-none`}>
          {healthWarning && (
            <div className={`${large ? 'h-7 rounded-lg' : 'rounded'} min-w-0 max-w-full px-2 bg-black/75 border border-status-idle/40 flex items-center text-[10px] leading-[15px] text-white/90 truncate`}>
              {t(STREAM_HEALTH_KEYS[healthWarning])}
            </div>
          )}
          {qualityBadge && hasVideo && (
            <div data-testid="stream-quality-badge" className={`${large ? 'h-7 px-3 rounded-lg' : 'px-1.5 py-0.5 rounded'} flex-shrink-0 bg-black/60 flex items-center text-[10px] font-bold text-white/70 uppercase tracking-wide`}>
              {qualityBadge.fps !== null
                ? t('voice:stream.qualityValue', { height: qualityBadge.height, fps: qualityBadge.fps })
                // i18n-check: allow-literal "720p" is the format's name and reads the same in every language
                : <>{qualityBadge.height}p</>}
            </div>
          )}
        </div>
      )}

      {/* Bottom overlay */}
      {hasVideo && isWatching && <div data-testid="stream-tile-caption" className="absolute bottom-0 left-0 right-0 px-3 py-2 bg-gradient-to-t from-black/70 via-black/30 to-transparent">
        <div className="flex items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-1.5 min-w-0">
            {/* Screen icon */}
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="currentColor"
              className="text-white/70 flex-shrink-0"
            >
              <path d="M21 3H3c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h7v2H8v2h8v-2h-2v-2h7c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm0 14H3V5h18v12z" />
            </svg>
            <span
              className={`font-semibold text-white truncate ${large ? 'text-base' : 'text-[13px]'}`}
            >
              {displayName}
            </span>
            {isLocal && (
              <span className="text-[10px] text-white/40 font-medium">{t('voice:badges.you')}</span>
            )}
          </div>
          <div className="flex items-center gap-1.5 flex-shrink-0">
            {!inCinemaStage && (
              <StreamAudioControls
                participant={participant}
                compact={!large}
                showAttenuation={Boolean(large)}
                className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 [@media(any-pointer:coarse)]:opacity-100 transition-opacity duration-150 bg-black/55 rounded-full px-1.5 py-0.5"
              />
            )}
            {canPopout && (
              <button
                type="button"
                data-testid="stream-pip-button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (liveLkScreenTrack) {
                    void toggleExclusiveCameraPip(
                      { identity: participant.identity, kind: 'screen' },
                      liveLkScreenTrack,
                      videoRef.current,
                    );
                  }
                }}
                aria-pressed={isPoppedOut}
                aria-label={isPoppedOut ? t('voice:miniWindow.closeStream') : t('voice:miniWindow.openStream')}
                title={isPoppedOut ? t('voice:miniWindow.closeStream') : t('voice:miniWindow.openStream')}
                className={`flex-shrink-0 w-7 h-7 rounded-lg flex items-center justify-center transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ${
                  isPoppedOut
                    ? 'opacity-100 bg-accent-primary text-white shadow-md'
                    : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 [@media(any-pointer:coarse)]:opacity-100 bg-black/60 hover:bg-black/80 text-white/85 hover:text-white'
                }`}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M19 11h-8v6h8v-6zm4 8V4.98C23 3.88 22.1 3 21 3H3c-1.1 0-2 .88-2 1.98V19c0 1.1.9 2 2 2h18c1.1 0 2-.9 2-2zm-2 .02H3V4.97h18v14.05z" />
                </svg>
              </button>
            )}
          </div>
        </div>
      </div>}
    </div>
  );
}

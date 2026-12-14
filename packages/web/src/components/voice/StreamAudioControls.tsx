import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useFormatters } from '../../i18n/formatters';
import { useVoiceStore } from '../../stores/voiceStore';
import { useUIStore } from '../../stores/uiStore';
import { openScreenShareSetup } from '../../stores/screenShareSetupStore';
import { useFloatingPosition } from '../../hooks/useFloatingPosition';
import { getActiveRoom, type ParticipantInfo } from '../../hooks/useLiveKit';
import { stopScreenShare } from '../../utils/screenShare';
import { isElectron } from '../../platform/platform';
import { browserCanCaptureDisplayAudio } from '../../utils/systemAudioLoopback';

export interface StreamAudioControlsProps {
  participant: ParticipantInfo;
  /** Tight layout for grid tiles, mini-window, and PiP. */
  compact?: boolean;
  /** Include the quick attenuation popover button (enabled/strength/onSelf). */
  showAttenuation?: boolean;
  /** Optional class applied to the outer container. */
  className?: string;
}

/**
 * On-screen stream audio bar (Mute + Volume slider + quick Attenuation popover),
 * giving screen shares (tab, window, or full screen — for both viewers and the
 * sharer when local audio control is available) full parity with Watch Party.
 */
export function StreamAudioControls({
  participant,
  compact = false,
  showAttenuation = true,
  className = '',
}: StreamAudioControlsProps) {
  const { t } = useTranslation(['voice', 'common']);
  const f = useFormatters();
  const [attenuationOpen, setAttenuationOpen] = useState(false);
  const [browserLimitOpen, setBrowserLimitOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const browserLimitTriggerRef = useRef<HTMLButtonElement>(null);
  const browserLimitPopoverRef = useRef<HTMLDivElement>(null);
  const { style: browserLimitStyle } = useFloatingPosition(
    browserLimitTriggerRef,
    browserLimitPopoverRef,
    { placement: 'top', offset: 8, enabled: browserLimitOpen },
  );

  const isLocal = participant.isLocal;
  const userId = participant.userId;

  const isWatching = useVoiceStore((s) => s.watchingStreams.has(userId));
  const remoteVolume = useVoiceStore((s) => s.streamVolumes.get(userId) ?? 100);
  const remoteMuted = useVoiceStore((s) => s.streamMutes.get(userId) ?? false);
  const setStreamVolume = useVoiceStore((s) => s.setStreamVolume);
  const setStreamMute = useVoiceStore((s) => s.setStreamMute);

  const localVolume = useVoiceStore((s) => s.localStreamVolume);
  const localMuted = useVoiceStore((s) => s.localStreamMuted);
  const localAudioMode = useVoiceStore((s) => s.localStreamAudioMode);
  const setLocalStreamVolume = useVoiceStore((s) => s.setLocalStreamVolume);
  const setLocalStreamMuted = useVoiceStore((s) => s.setLocalStreamMuted);

  const attenuationEnabled = useVoiceStore((s) => s.streamAttenuationEnabled);
  const attenuationStrength = useVoiceStore((s) => s.streamAttenuationStrength);
  const attenuationOnSelf = useVoiceStore((s) => s.streamAttenuationOnSelf);
  const setAttenuationEnabled = useVoiceStore((s) => s.setStreamAttenuationEnabled);
  const setAttenuationStrength = useVoiceStore((s) => s.setStreamAttenuationStrength);
  const setAttenuationOnSelf = useVoiceStore((s) => s.setStreamAttenuationOnSelf);

  const remoteDucking = useVoiceStore((s) => s.streamDuckingActive);
  const localDucking = useVoiceStore((s) => s.localStreamDuckingActive);

  useEffect(() => {
    if (!attenuationOpen && !browserLimitOpen) return;
    const ownerDoc = rootRef.current?.ownerDocument ?? document;
    const ownerWin = ownerDoc.defaultView ?? window;
    const onPointerDown = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node;
      const inRoot = rootRef.current?.contains(target) ?? false;
      const inBrowserPopover = browserLimitPopoverRef.current?.contains(target) ?? false;
      if (!inRoot && !inBrowserPopover) {
        setAttenuationOpen(false);
        setBrowserLimitOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setAttenuationOpen(false);
        setBrowserLimitOpen(false);
      }
    };
    ownerWin.addEventListener('mousedown', onPointerDown);
    ownerWin.addEventListener('touchstart', onPointerDown, { passive: true });
    ownerWin.addEventListener('keydown', onKeyDown);
    return () => {
      ownerWin.removeEventListener('mousedown', onPointerDown);
      ownerWin.removeEventListener('touchstart', onPointerDown);
      ownerWin.removeEventListener('keydown', onKeyDown);
    };
  }, [attenuationOpen, browserLimitOpen]);

  const hasAudio = participant.hasScreenAudioPublication === true || participant.screenAudioTrack !== null;
  if (!hasAudio) return null;
  if (!isLocal && !isWatching) return null;

  // Browser sharing an OS window or full screen cannot suppress OS playback.
  // Surface an interactive guidance popover with 1-click switch to Tab share
  // or direct link to download Axon Desktop (which uses native WASAPI control).
  // On Electron (e.g. macOS/Linux without native mixer hook), omit browser-only guidance.
  if (isLocal && localAudioMode === 'none') {
    if (isElectron()) return null;
    const canSwitchToTab = browserCanCaptureDisplayAudio();
    const handleSwitchToTab = async () => {
      setBrowserLimitOpen(false);
      const room = getActiveRoom();
      if (room) {
        await stopScreenShare(room);
      }
      useVoiceStore.getState().setScreenShareConfig({ shareAudio: true });
      openScreenShareSetup('tab-audio');
    };
    const handleOpenDesktopDownload = () => {
      setBrowserLimitOpen(false);
      useUIStore.getState().openModal('userSettings', { tab: 'desktop' });
    };
    const portalTarget = rootRef.current?.ownerDocument.body ?? document.body;

    return (
      <div
        ref={rootRef}
        data-pip-action="audio"
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
        className={`relative flex items-center ${className}`}
      >
        <button
          ref={browserLimitTriggerRef}
          type="button"
          data-testid="stream-audio-controls-unavailable"
          onClick={() => setBrowserLimitOpen((open) => !open)}
          aria-expanded={browserLimitOpen}
          aria-label={t('voice:stream.browserLimitTitle')}
          title={t('voice:stream.localAudioUnavailableBrowser')}
          className={`flex items-center gap-1.5 rounded-full transition-colors text-accent-amber/90 hover:text-accent-amber ${
            compact ? 'justify-center w-7 h-7' : 'px-2.5 h-8 text-[11px] font-medium'
          }`}
        >
          <svg width={compact ? 14 : 15} height={compact ? 14 : 15} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className="flex-shrink-0">
            <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-6h2v6zm0-8h-2V7h2v2z" />
          </svg>
          {!compact && (
            <span className="max-w-[160px] truncate">{t('voice:stream.browserLimitBadge')}</span>
          )}
        </button>

        {browserLimitOpen && createPortal(
          <div
            ref={browserLimitPopoverRef}
            data-testid="stream-audio-browser-limit-popover"
            role="dialog"
            aria-label={t('voice:stream.browserLimitTitle')}
            style={browserLimitStyle}
            onClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            className="w-72 rounded-xl glass-bubble border border-white/10 p-3 shadow-2xl z-[220] text-left space-y-2.5"
          >
            <div className="text-xs font-semibold text-white">
              {t('voice:stream.browserLimitTitle')}
            </div>
            <p className="text-[11px] leading-relaxed text-white/75">
              {t('voice:stream.localAudioUnavailableBrowser')}
            </p>
            <div className="flex flex-col gap-1.5 pt-0.5">
              {canSwitchToTab && (
                <button
                  type="button"
                  data-testid="stream-audio-switch-tab-btn"
                  onClick={() => void handleSwitchToTab()}
                  className="w-full px-2.5 py-1.5 rounded-lg bg-accent-primary hover:bg-accent-primary/85 text-white text-xs font-medium transition-colors text-center"
                >
                  {t('voice:stream.switchToTabShare')}
                </button>
              )}
              <button
                type="button"
                data-testid="stream-audio-get-desktop-btn"
                onClick={handleOpenDesktopDownload}
                className="w-full px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-white/90 text-xs font-medium transition-colors text-center"
              >
                {t('voice:stream.useDesktopApp')}
              </button>
            </div>
          </div>,
          portalTarget,
        )}
      </div>
    );
  }

  const volume = isLocal ? localVolume : remoteVolume;
  const muted = isLocal ? localMuted : remoteMuted;
  const maxVolume = isLocal ? 100 : 200;
  const silent = muted || volume === 0;
  const isDuckingNow = isLocal ? localDucking : (remoteDucking && !silent);

  const applyVolume = (next: number) => {
    if (isLocal) {
      setLocalStreamVolume(next);
      if (next > 0 && localMuted) setLocalStreamMuted(false);
    } else {
      setStreamVolume(userId, next);
      if (next > 0 && remoteMuted) setStreamMute(userId, false);
    }
  };

  const toggleMute = () => {
    if (isLocal) {
      if (!silent) {
        setLocalStreamMuted(true);
      } else {
        setLocalStreamMuted(false);
        if (localVolume === 0) setLocalStreamVolume(100);
      }
    } else if (!silent) {
      setStreamMute(userId, true);
    } else {
      setStreamMute(userId, false);
      if (remoteVolume === 0) setStreamVolume(userId, 100);
    }
  };

  const muteLabel = isLocal
    ? (silent ? t('voice:stream.localUnmute') : t('voice:stream.localMute'))
    : (silent ? t('voice:stream.unmute') : t('voice:stream.mute'));
  const volumeLabel = isLocal ? t('voice:stream.localVolume') : t('voice:stream.volume');
  const btnSize = compact ? 'w-7 h-7' : 'w-8 h-8';
  const iconSize = compact ? 15 : 17;

  return (
    <div
      ref={rootRef}
      data-pip-action="audio"
      data-testid="stream-audio-controls"
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      className={`relative flex items-center ${compact ? 'gap-1' : 'gap-1.5'} ${className}`}
    >
      <button
        type="button"
        data-testid="stream-audio-mute-btn"
        onClick={toggleMute}
        aria-label={muteLabel}
        title={muteLabel}
        aria-pressed={silent}
        className={`control-btn ${btnSize} flex-shrink-0 ${silent ? 'text-accent-rose' : 'text-white/90 hover:text-white'}`}
      >
        <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M3 9v6h4l5 5V4L7 9H3z" />
          {silent
            ? <path d="M16.5 12l2.5-2.5 1.06 1.06L17.56 13l2.5 2.5-1.06 1.06L16.5 14.06 14 16.56l-1.06-1.06L15.44 13l-2.5-2.44L14 9.5z" />
            : <path d="M16.5 12A4.5 4.5 0 0 0 14 7.97v8.05A4.5 4.5 0 0 0 16.5 12zM14 3.23v2.06a7 7 0 0 1 0 13.42v2.06A9 9 0 0 0 14 3.23z" />}
        </svg>
      </button>

      <input
        type="range"
        data-testid="stream-audio-volume-slider"
        min={0}
        max={maxVolume}
        step={1}
        value={muted ? 0 : volume}
        aria-label={volumeLabel}
        title={`${volumeLabel}: ${f.formatPercent(muted ? 0 : volume)}`}
        onChange={(e) => applyVolume(Number(e.target.value))}
        className={`cinema-range cursor-pointer ${compact ? 'w-14' : 'w-20'}`}
      />

      {!compact && (
        <span className="text-[11px] font-medium tabular-nums text-white/80 min-w-[34px] text-right select-none">
          {f.formatPercent(muted ? 0 : volume)}
        </span>
      )}

      {showAttenuation && (
        <button
          type="button"
          data-testid="stream-audio-attenuation-btn"
          onClick={() => setAttenuationOpen((open) => !open)}
          aria-expanded={attenuationOpen}
          aria-label={t('voice:stream.attenuation')}
          title={`${t('voice:stream.attenuation')} (${attenuationEnabled ? f.formatPercent(attenuationStrength) : t('common:off', { defaultValue: 'Off' })})`}
          className={`relative control-btn ${btnSize} flex-shrink-0 ${
            attenuationOpen
              ? 'control-btn-open'
              : attenuationEnabled
                ? 'text-accent-primary hover:text-white'
                : 'text-white/55 hover:text-white'
          }`}
        >
          <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M3 10v4h3l4 4V6L6 10H3zm13.5 2c0-1.45-.84-2.7-2.06-3.3v6.6c1.22-.6 2.06-1.85 2.06-3.3zM18 16l3-3h-2V7h-2v6h-2l3 3z" />
          </svg>
          {isDuckingNow && (
            <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-status-online animate-pulse" />
          )}
        </button>
      )}

      {showAttenuation && attenuationOpen && (
        <div
          data-testid="stream-audio-attenuation-popover"
          className="absolute bottom-full right-0 mb-2 w-64 max-w-[calc(calc(100*var(--app-vw))-1rem)] rounded-xl glass-bubble border border-white/10 p-3 shadow-2xl z-30 text-left"
        >
          <div className="flex items-center justify-between gap-2 mb-2.5">
            <span className="text-xs font-semibold text-white">
              {t('voice:stream.attenuation')}
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={attenuationEnabled}
              aria-label={t('voice:stream.attenuation')}
              onClick={() => setAttenuationEnabled(!attenuationEnabled)}
              className={`w-8 h-4.5 rounded-full transition-colors p-0.5 flex items-center ${
                attenuationEnabled ? 'bg-accent-primary justify-end' : 'bg-white/20 justify-start'
              }`}
            >
              <span className="w-3.5 h-3.5 rounded-full bg-white shadow" />
            </button>
          </div>

          <div className={`space-y-2.5 ${attenuationEnabled ? '' : 'opacity-45 pointer-events-none'}`}>
            <div>
              <div className="flex items-center justify-between text-[11px] text-white/75 mb-1">
                <span>{t('voice:stream.attenuationStrength')}</span>
                <span className="tabular-nums font-medium text-white">{f.formatPercent(attenuationStrength)}</span>
              </div>
              <input
                type="range"
                data-testid="stream-audio-attenuation-slider"
                min={0}
                max={100}
                step={5}
                value={attenuationStrength}
                disabled={!attenuationEnabled}
                aria-label={t('voice:stream.attenuationStrength')}
                onChange={(e) => setAttenuationStrength(Number(e.target.value))}
                className="cinema-range w-full cursor-pointer"
              />
            </div>

            <label className="flex items-center justify-between gap-2 text-[11px] text-white/80 cursor-pointer select-none">
              <span>{t('voice:stream.attenuationOnSelf')}</span>
              <input
                type="checkbox"
                checked={attenuationOnSelf}
                disabled={!attenuationEnabled}
                onChange={(e) => setAttenuationOnSelf(e.target.checked)}
                className="accent-accent-primary rounded cursor-pointer"
              />
            </label>
          </div>
        </div>
      )}
    </div>
  );
}

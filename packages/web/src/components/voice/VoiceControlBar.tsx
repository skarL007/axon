import React, { useEffect, useState, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useVoiceStore } from '../../stores/voiceStore';
import { useUIStore } from '../../stores/uiStore';
import { useAuthStore } from '../../stores/authStore';
import { useSpaceStore, getChannelOrigin, getMyUserIdForOrigin } from '../../stores/spaceStore';
import { ScreenShareSettingsPopover } from './ScreenShareSettingsPopover';
import { RecordingPopover } from './RecordingPopover';
import { useRecordingStore } from '../../stores/recordingStore';
import { SoundboardPopover } from './SoundboardPopover';
import { SPEAKER_ICON } from './SoundboardGrid';
import { useSoundboardAccess } from './voiceExtras';
import { hasPermissionBit, PermissionBits } from '../../utils/permissions';
import { handleMuteAction, handleDeafenAction, handleCameraAction, handleScreenShareAction, handleDisconnectAction } from '../../utils/voiceActions';
import { VOICE_CHROME_ATTR } from '../../hooks/usePointerReveal';
import { WatchTogetherButton } from './cinema/WatchTogetherButton';
import { StudyRoomButton } from '../study/StudyRoomHud';
import { useCallMiniWindowStore, isCallMiniWindowSupported, openCallMiniWindow, closeCallMiniWindow } from '../../utils/callMiniWindow';

// The voice bar's buttons are the shared stage controls (.control-btn in
// globals.css) on matte discs, so they read as one system with the watch
// party bar and the audience toggles.
const btnBase = 'control-btn control-btn-solid w-10 h-10';
const btnDefault = btnBase;
const btnOpen = `${btnBase} control-btn-open`;
const btnOn = `${btnBase} control-btn-on`;
const btnAlert = `${btnBase} control-btn-alert`;
const btnHeld = `${btnBase} control-btn-held`;

/**
 * `revealed` is the idle-reveal state, owned by MainContent because it
 * watches the voice container the pointer actually moves over. It drives the
 * bar in fullscreen, and also while docked when `idleChrome` is set (dark
 * room, where the controls hide after three seconds without input). Otherwise
 * it is ignored while docked, where plain hover on the voice panel is the
 * right model.
 */
export function VoiceControlBar({ revealed = false, idleChrome = false }: { revealed?: boolean; idleChrome?: boolean }) {
  const { t } = useTranslation(['voice', 'common']);
  const isMuted = useVoiceStore((s) => s.isMuted);
  const isDeafened = useVoiceStore((s) => s.isDeafened);
  const isCameraOn = useVoiceStore((s) => s.isCameraOn);
  const isScreenSharing = useVoiceStore((s) => s.isScreenSharing);
  const voiceChatOpen = useUIStore((s) => s.voiceChatOpen);
  const toggleVoiceChat = useUIStore((s) => s.toggleVoiceChat);
  const voiceFullscreen = useUIStore((s) => s.voiceFullscreen);
  const toggleVoiceFullscreen = useUIStore((s) => s.toggleVoiceFullscreen);
  const miniWindowOpen = useCallMiniWindowStore((s) => s.pipWindow !== null);
  const miniWindowSupported = isCallMiniWindowSupported();
  const currentVoiceChannelId = useVoiceStore((s) => s.currentVoiceChannelId);
  const myUser = useAuthStore((s) => s.user);
  const spaceId = useSpaceStore((s) => currentVoiceChannelId ? s.channelToSpaceMap.get(currentVoiceChannelId) : null);
  const myOriginId = useSpaceStore((s) => currentVoiceChannelId ? getMyUserIdForOrigin(getChannelOrigin(currentVoiceChannelId)) : s.members.find(m => m.userId === myUser?.id)?.userId ?? myUser?.id);
  const spaceMutedUserIds = useVoiceStore((s) => s.spaceMutedUserIds);
  const spaceDeafenedUserIds = useVoiceStore((s) => s.spaceDeafenedUserIds);
  const isSpaceMuted = !!(myOriginId && spaceId && spaceMutedUserIds.has(`${spaceId}:${myOriginId}`));
  const isSpaceDeafened = !!(myOriginId && spaceId && spaceDeafenedUserIds.has(`${spaceId}:${myOriginId}`));
  const activeDmCall = useVoiceStore((s) => s.activeDmCall);
  const channelPerms = useSpaceStore((s) => currentVoiceChannelId ? s.channelPermissions.get(currentVoiceChannelId) : undefined);
  const isDmCall = !!activeDmCall;
  const canSpeak = isDmCall || hasPermissionBit(channelPerms, PermissionBits.SPEAK);
  const canStream = isDmCall || hasPermissionBit(channelPerms, PermissionBits.STREAM);
  // The soundboard belongs to the voice channel's space and is played through
  // that space's instance, so it is offered in space channels only (the same
  // rule the mobile "More" sheet reads, see voiceExtras.ts).
  const soundboard = useSoundboardAccess();
  const [soundboardOpen, setSoundboardOpen] = useState(false);
  const soundboardBtnRef = useRef<HTMLButtonElement>(null);
  const closeSoundboard = React.useCallback(() => setSoundboardOpen(false), []);
  // Screen recorder: a local capture saved on this device, independent of the
  // call and of the stream above.
  const recordingPhase = useRecordingStore((s) => s.phase);
  const isRecording = recordingPhase === 'recording' || recordingPhase === 'saving';
  const [recordOpen, setRecordOpen] = useState(false);
  const recordBtnRef = useRef<HTMLButtonElement>(null);
  const closeRecord = React.useCallback(() => setRecordOpen(false), []);
  // The screen-share button is the single entry point to stream settings:
  // idle → opens the OS/Electron source picker; live → opens the settings
  // popover (quality controls + the red stop action).
  const [shareMenuOpen, setShareMenuOpen] = useState(false);
  const shareBtnRef = useRef<HTMLButtonElement>(null);

  // An open share menu pins the bar: the popover hangs off it, so letting the
  // idle timer pull it away would take the menu with it.
  const fullscreenVisibility = revealed || shareMenuOpen || soundboardOpen || recordOpen
    ? 'opacity-100'
    : 'opacity-0 focus-within:opacity-100 [@media(hover:none)]:opacity-100 [@media(any-pointer:coarse)]:opacity-100';
  const containerClassName = voiceFullscreen
    ? `pointer-events-none absolute inset-x-0 bottom-0 z-20 h-24 flex items-end justify-center px-3 pb-6 transition-opacity duration-300 ease-out ${fullscreenVisibility}`
    : idleChrome
      ? `absolute bottom-4 inset-x-3 z-20 flex justify-center pointer-events-none transition-opacity duration-300 ease-out motion-reduce:transition-none ${revealed || shareMenuOpen || soundboardOpen || recordOpen ? 'opacity-100' : 'opacity-0 focus-within:opacity-100 [@media(hover:none)]:opacity-100 [@media(any-pointer:coarse)]:opacity-100'}`
      : 'absolute bottom-4 inset-x-3 z-20 flex justify-center pointer-events-none opacity-0 translate-y-4 group-hover/voice:opacity-100 group-hover/voice:translate-y-0 focus-within:opacity-100 focus-within:translate-y-0 [@media(hover:none)]:opacity-100 [@media(hover:none)]:translate-y-0 [@media(any-pointer:coarse)]:opacity-100 [@media(any-pointer:coarse)]:translate-y-0 transition-all duration-300 ease-out';

  const handleMute = React.useCallback(() => {
    handleMuteAction(isSpaceMuted, isSpaceDeafened);
  }, [isSpaceMuted, isSpaceDeafened]);

  const handleDeafen = React.useCallback(() => {
    handleDeafenAction(isSpaceDeafened);
  }, [isSpaceDeafened]);

  const handleCamera = () => handleCameraAction();

  const handleScreenShare = () => {
    if (isScreenSharing) {
      setShareMenuOpen((open) => !open);
      return;
    }
    handleScreenShareAction();
  };

  const handleStopSharing = () => {
    setShareMenuOpen(false);
    handleScreenShareAction();
  };

  // A share that ends outside the menu (OS "Stop sharing" bar, track loss,
  // keybind) must not leave a stale settings popover anchored to the button.
  useEffect(() => {
    if (!isScreenSharing) setShareMenuOpen(false);
  }, [isScreenSharing]);

  // Leaving or switching the voice channel takes the soundboard with it.
  useEffect(() => {
    setSoundboardOpen(false);
  }, [currentVoiceChannelId]);

  const handleDisconnect = () => handleDisconnectAction();

  const handleFullscreen = () => {
    toggleVoiceFullscreen();
  };

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && voiceFullscreen) {
        useUIStore.getState().setVoiceFullscreen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [voiceFullscreen]);

  return (
    <div
      data-testid="voice-control-overlay"
      className={containerClassName}
      {...(voiceFullscreen || idleChrome ? { [VOICE_CHROME_ATTR]: '' } : {})}
    >
      <div className="call-dock pointer-events-auto flex flex-wrap items-center justify-center gap-1.5 max-w-full rounded-2xl wide:rounded-full px-3 py-2 glass-bubble">
        {/* Mute */}
        <button
          type="button"
          onClick={handleMute}
          aria-pressed={isMuted || isDeafened || isSpaceMuted || isSpaceDeafened}
          className={(isSpaceMuted || isSpaceDeafened)
            ? btnHeld
            : isMuted || isDeafened
              ? btnAlert
              : btnDefault
          }
          aria-label={(isSpaceMuted || isSpaceDeafened)
            ? (isMuted ? t('voice:controls.spaceMutedSelfMuted') : t('voice:badges.spaceMuted'))
            : isMuted ? t('voice:controls.unmuteShortcut') : t('voice:controls.muteShortcut')}
          title={(isSpaceMuted || isSpaceDeafened)
            ? (isMuted ? t('voice:controls.spaceMutedSelfMuted') : t('voice:badges.spaceMuted'))
            : isMuted ? t('voice:controls.unmuteShortcut') : t('voice:controls.muteShortcut')}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
            <path d="M12 14c1.66 0 3-1.34 3-3V5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3z" />
            <path d="M17 11c0 2.76-2.24 5-5 5s-5-2.24-5-5H5c0 3.53 2.61 6.43 6 6.92V21h2v-3.08c3.39-.49 6-3.39 6-6.92h-2z" />
            {(isMuted || isDeafened || isSpaceMuted || isSpaceDeafened) && <line x1="3" y1="3" x2="21" y2="21" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />}
          </svg>
        </button>

        {/* Deafen */}
        <button
          type="button"
          onClick={handleDeafen}
          aria-pressed={isDeafened || isSpaceDeafened}
          className={isSpaceDeafened
            ? btnHeld
            : isDeafened
              ? btnAlert
              : btnDefault
          }
          aria-label={isSpaceDeafened ? t('voice:badges.spaceDeafened') : isDeafened ? t('voice:controls.undeafenShortcut') : t('voice:controls.deafenShortcut')}
          title={isSpaceDeafened ? t('voice:badges.spaceDeafened') : isDeafened ? t('voice:controls.undeafenShortcut') : t('voice:controls.deafenShortcut')}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
            <path d="M12 3c-4.97 0-9 4.03-9 9v7c0 1.1.9 2 2 2h2v-7H5v-2c0-3.87 3.13-7 7-7s7 3.13 7 7v2h-2v7h2c1.1 0 2-.9 2-2v-7c0-4.97-4.03-9-9-9z" />
            {(isDeafened || isSpaceDeafened) && <line x1="3" y1="3" x2="21" y2="21" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />}
          </svg>
        </button>

        {/* Camera */}
        {canSpeak && (
          <button
            type="button"
            onClick={handleCamera}
            className={isCameraOn ? btnOn : btnDefault}
            aria-label={isCameraOn ? t('voice:controls.cameraOff') : t('voice:controls.cameraOn')}
            title={isCameraOn ? t('voice:controls.cameraOff') : t('voice:controls.cameraOn')}
          >
            {isCameraOn ? (
              <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
                <path d="M17 10.5V7C17 6.45 16.55 6 16 6H4C3.45 6 3 6.45 3 7V17C3 17.55 3.45 18 4 18H16C16.55 18 17 17.55 17 17V13.5L21 17.5V6.5L17 10.5Z" />
              </svg>
            ) : (
              <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
                <path d="M17 10.5V7C17 6.45 16.55 6 16 6H4C3.45 6 3 6.45 3 7V17C3 17.55 3.45 18 4 18H16C16.55 18 17 17.55 17 17V13.5L21 17.5V6.5L17 10.5Z" />
                <line x1="2" y1="2" x2="22" y2="22" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
              </svg>
            )}
          </button>
        )}

        {/* Screen Share — picker when idle, settings + stop menu when live */}
        {canStream && (
          <>
            <button
              type="button"
              ref={shareBtnRef}
              onClick={handleScreenShare}
              // Idle the button starts a share; live it toggles a menu, so it
              // only claims a popup in the state where it actually opens one.
              aria-haspopup={isScreenSharing ? 'dialog' : undefined}
              aria-expanded={isScreenSharing ? shareMenuOpen : undefined}
              className={isScreenSharing ? btnOn : btnDefault}
              aria-label={isScreenSharing ? t('voice:controls.shareOptions') : t('voice:controls.shareScreen')}
              title={isScreenSharing ? t('voice:controls.shareOptions') : t('voice:controls.shareScreen')}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
                <path d="M20 18C21.1 18 22 17.1 22 16V6C22 4.9 21.1 4 20 4H4C2.9 4 2 4.9 2 6V16C2 17.1 2.9 18 4 18H0V20H24V18H20ZM4 6H20V16H4V6Z" />
                <path d="M15 11L11 14V12H9V10H11V8L15 11Z" />
              </svg>
            </button>
            <ScreenShareSettingsPopover
              open={shareMenuOpen && isScreenSharing}
              onClose={() => setShareMenuOpen(false)}
              anchorRef={shareBtnRef}
              onStopSharing={handleStopSharing}
            />
          </>
        )}

        {/* Record screen — saved locally, nothing is uploaded */}
        <button
          type="button"
          ref={recordBtnRef}
          onClick={() => setRecordOpen((open) => !open)}
          aria-haspopup="dialog"
          aria-expanded={recordOpen}
          className={isRecording ? btnAlert : recordOpen ? btnOpen : btnDefault}
          aria-label={isRecording ? t('voice:recording.recordingTitle') : t('voice:recording.open')}
          title={isRecording ? t('voice:recording.recordingTitle') : t('voice:recording.open')}
          data-testid="record-button"
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <circle cx="12" cy="12" r="9" />
            <circle cx="12" cy="12" r="4.5" fill="currentColor" stroke="none" className={isRecording ? 'animate-pulse motion-reduce:animate-none' : undefined} />
          </svg>
        </button>
        <RecordingPopover open={recordOpen} onClose={closeRecord} anchorRef={recordBtnRef} />

        {/* Soundboard — the space's sounds, played for the whole channel */}
        {soundboard && (
          <>
            <button
              type="button"
              ref={soundboardBtnRef}
              onClick={() => setSoundboardOpen((open) => !open)}
              aria-haspopup="dialog"
              aria-expanded={soundboardOpen}
              className={soundboardOpen ? btnOpen : btnDefault}
              aria-label={t('voice:soundboard.open')}
              title={t('voice:soundboard.open')}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d={SPEAKER_ICON} />
              </svg>
            </button>
            <SoundboardPopover
              open={soundboardOpen}
              onClose={closeSoundboard}
              anchorRef={soundboardBtnRef}
              spaceId={soundboard.spaceId}
              origin={soundboard.origin}
              restricted={soundboard.restricted}
              canManage={soundboard.canManage}
            />
          </>
        )}
        {/* Watch together — space voice channels only */}
        <WatchTogetherButton className={btnDefault} activeClassName={btnOn} />

        {/* Group study — one pomodoro for everyone in the call */}
        <StudyRoomButton className={btnDefault} activeClassName={btnOn} />

        {/* Separator */}
        <div className="w-px h-6 bg-beam/10 mx-1" />

        {/* Chat Toggle */}
        <button
          type="button"
          onClick={toggleVoiceChat}
          className={voiceChatOpen ? btnOpen : btnDefault}
          aria-label={t('voice:controls.toggleChat')}
          title={t('voice:controls.toggleChat')}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
            <path d="M20 2H4c-1.1 0-1.99.9-1.99 2L2 22l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zM6 9h12v2H6V9zm8 5H6v-2h8v2zm4-6H6V6h12v2z" />
          </svg>
        </button>

        {/* Call mini window: pops the call out into an always-on-top window */}
        {miniWindowSupported && (
          <button
            type="button"
            onClick={() => {
              if (miniWindowOpen) closeCallMiniWindow();
              else void openCallMiniWindow('manual');
            }}
            className={miniWindowOpen ? btnOpen : btnDefault}
            aria-label={miniWindowOpen ? t('voice:miniWindow.close') : t('voice:miniWindow.open')}
            title={miniWindowOpen ? t('voice:miniWindow.close') : t('voice:miniWindow.open')}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
              <path d="M19 11h-8v6h8v-6zm4 8V4.98C23 3.88 22.1 3 21 3H3c-1.1 0-2 .88-2 1.98V19c0 1.1.9 2 2 2h18c1.1 0 2-.9 2-2zm-2 .02H3V4.97h18v14.05z" />
            </svg>
          </button>
        )}

        {/* Fullscreen Toggle */}
        <button
          type="button"
          onClick={handleFullscreen}
          className={voiceFullscreen ? btnOpen : btnDefault}
          aria-label={voiceFullscreen ? t('voice:controls.exitFullscreen') : t('voice:controls.fullscreen')}
          title={voiceFullscreen ? t('voice:controls.exitFullscreen') : t('voice:controls.fullscreen')}
        >
          {voiceFullscreen ? (
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
              <path d="M5 16h3v3h2v-5H5v2zm3-8H5v2h5V5H8v3zm6 11h2v-3h3v-2h-5v5zm2-11V5h-2v5h5V8h-3z" />
            </svg>
          ) : (
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
              <path d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z" />
            </svg>
          )}
        </button>

        {/* Separator */}
        <div className="w-px h-6 bg-beam/10 mx-1" />

        {/* Disconnect */}
        <button
          type="button"
          onClick={handleDisconnect}
          className="control-btn control-btn-leave w-10 h-10"
          aria-label={t('voice:controls.disconnect')}
          title={t('voice:controls.disconnect')}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
            <path d="M12 9C10.4 9 8.85 9.25 7.4 9.72V12.82C7.4 13.22 7.17 13.56 6.84 13.72C5.86 14.21 4.97 14.84 4.18 15.57C4 15.75 3.75 15.85 3.48 15.85C3.2 15.85 2.95 15.74 2.77 15.56L0.29 13.08C0.11 12.9 0 12.65 0 12.38C0 12.1 0.11 11.85 0.29 11.67C3.34 8.78 7.46 7 12 7S20.66 8.78 23.71 11.67C23.89 11.85 24 12.1 24 12.38C24 12.65 23.89 12.9 23.71 13.08L21.23 15.56C21.05 15.74 20.8 15.85 20.52 15.85C20.25 15.85 20 15.75 19.82 15.57C19.03 14.84 18.14 14.21 17.16 13.72C16.83 13.56 16.6 13.22 16.6 12.82V9.72C15.15 9.25 13.6 9 12 9Z" />
          </svg>
        </button>
      </div>
    </div>
  );
}

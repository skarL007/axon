import { useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useVoiceStore } from '../../stores/voiceStore';
import { useAuthStore } from '../../stores/authStore';
import { useSpaceStore, getChannelOrigin, getMyUserIdForOrigin } from '../../stores/spaceStore';
import { hasPermissionBit, PermissionBits } from '../../utils/permissions';
import { handleMuteAction, handleCameraAction, handleDisconnectAction } from '../../utils/voiceActions';
import {
  useCallMiniWindowStore,
  isCallMiniWindowSupported,
  openCallMiniWindow,
  closeCallMiniWindow,
  focusMainWindow,
  attachToMiniWindow,
  setEnterPictureInPictureHandler,
} from '../../utils/callMiniWindow';
import {
  closeCameraPip,
  replaceActiveVideoPipTrack,
  useCameraPipStore,
} from '../../utils/cameraPip';
import { useVoiceParticipantMeta } from '../../hooks/useVoiceParticipantMeta';
import { Avatar } from '../ui/Avatar';
import { EMPTY_PARTICIPANT, selectPipStream } from './PictureInPicture';
import { StreamAudioControls } from './StreamAudioControls';
import { StudyMiniStrip, StudyMiniView } from '../study/StudyMiniView';

const btnBase = 'control-btn control-btn-solid w-9 h-9';
const btnDefault = btnBase;
const btnOn = `${btnBase} control-btn-on`;
const btnAlert = `${btnBase} control-btn-alert`;
const btnHeld = `${btnBase} control-btn-held`;

function setWindowDocumentTitle(win: Window, title: string): void {
  win.document.title = title;
}

/**
 * Owns the call mini window (see utils/callMiniWindow.ts): opens it when the
 * user leaves the app during a call, folds an automatically opened one away
 * when they return, closes it when the call ends, and portals the call view
 * into it while it is open. Mounted once by AppLayout; renders nothing in the
 * main document.
 *
 * Triggers for "the user left":
 * - Browser: the `enterpictureinpicture` media-session action, fired by
 *   Chromium on a tab switch while the page captures mic or camera.
 * - Desktop app: `backspace:window-hidden`, dispatched by the main process on
 *   minimize and close-to-tray with user activation attached.
 */
export function CallMiniWindow() {
  const currentVoiceChannelId = useVoiceStore((s) => s.currentVoiceChannelId);
  const activeDmCall = useVoiceStore((s) => s.activeDmCall);
  const miniWindowOnLeave = useVoiceStore((s) => s.miniWindowOnLeave);
  const pipWindow = useCallMiniWindowStore((s) => s.pipWindow);
  const content = useCallMiniWindowStore((s) => s.content);
  const lockedTarget = useCallMiniWindowStore((s) => s.lockedTarget);
  const inCall = currentVoiceChannelId !== null || activeDmCall !== null;
  const autoEnabled = inCall && miniWindowOnLeave && isCallMiniWindowSupported();

  // Browser trigger. Registered only while it should act, so outside a call
  // (or with the setting off) Chromium does not offer automatic PiP at all.
  useEffect(() => {
    if (!autoEnabled) return;
    const registered = setEnterPictureInPictureHandler(() => {
      void openCallMiniWindow('auto');
    });
    if (!registered) return;
    return () => {
      setEnterPictureInPictureHandler(null);
    };
  }, [autoEnabled]);

  // Desktop trigger.
  useEffect(() => {
    if (!autoEnabled) return;
    const onHidden = () => {
      void openCallMiniWindow('auto');
    };
    window.addEventListener('backspace:window-hidden', onHidden);
    return () => window.removeEventListener('backspace:window-hidden', onHidden);
  }, [autoEnabled]);

  // Coming back folds away a window the app opened by itself; one the user
  // opened with the button stays until they close it.
  useEffect(() => {
    if (!pipWindow) return;
    const foldIfAuto = () => {
      if (useCallMiniWindowStore.getState().origin === 'auto') closeCallMiniWindow();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') foldIfAuto();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('backspace:window-shown', foldIfAuto);
    window.addEventListener('focus', foldIfAuto);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('backspace:window-shown', foldIfAuto);
      window.removeEventListener('focus', foldIfAuto);
    };
  }, [pipWindow]);

  // A call window closes with the call; a study window stays (the timer is
  // not tied to a call). Ending the call while studying keeps the window.
  useEffect(() => {
    if (!inCall && pipWindow && content === 'call') closeCallMiniWindow();
  }, [inCall, pipWindow, content]);

  // Closing the main page (reload, logout navigation) takes the window along.
  useEffect(() => () => {
    closeCallMiniWindow();
    closeCameraPip();
  }, []);

  let view: ReactNode = null;
  if (pipWindow) {
    if (content === 'study') {
      view = <StudyMiniView />;
    } else if (inCall) {
      view = (
        <>
          <CallMiniWindowView />
          {lockedTarget === null && <StudyMiniStrip />}
        </>
      );
    }
  }

  return (
    <>
      <CameraPipController inCall={inCall} />
      {pipWindow && view ? createPortal(view, pipWindow.document.body) : null}
    </>
  );
}

/**
 * Keeps an active native HTMLVideoElement Picture-in-Picture session synced
 * with the live voice store: hot-swaps renegotiated tracks and exits PiP
 * cleanly when the call ends or the popped-out camera/stream stops.
 */
function CameraPipController({ inCall }: { inCall: boolean }) {
  const target = useCameraPipStore((s) => s.target);
  const participants = useVoiceStore((s) => s.participants);
  const voiceConnectionStatus = useVoiceStore((s) => s.voiceConnectionStatus);

  useEffect(() => {
    if (!target) return;
    if (!inCall) {
      closeCameraPip();
      return;
    }
    const participant = participants.find((p) => p.identity === target.identity);
    const nextLkTrack = participant
      ? (target.kind === 'screen' ? participant.lkScreenTrack : participant.lkVideoTrack)
      : null;
    if (nextLkTrack) {
      replaceActiveVideoPipTrack(nextLkTrack);
    } else if (voiceConnectionStatus !== 'reconnecting') {
      closeCameraPip();
    }
  }, [target, inCall, participants, voiceConnectionStatus]);

  return null;
}

function CallMiniWindowView() {
  const { t } = useTranslation(['voice']);
  const navigate = useNavigate();
  const videoRef = useRef<HTMLVideoElement>(null);

  const currentVoiceChannelId = useVoiceStore((s) => s.currentVoiceChannelId);
  const activeDmCall = useVoiceStore((s) => s.activeDmCall);
  const participants = useVoiceStore((s) => s.participants);
  const focusedParticipantId = useVoiceStore((s) => s.focusedParticipantId);
  const watchingStreams = useVoiceStore((s) => s.watchingStreams);
  const speakingParticipantIds = useVoiceStore((s) => s.speakingParticipantIds);
  const isMuted = useVoiceStore((s) => s.isMuted);
  const isDeafened = useVoiceStore((s) => s.isDeafened);
  const isCameraOn = useVoiceStore((s) => s.isCameraOn);
  const spaceMutedUserIds = useVoiceStore((s) => s.spaceMutedUserIds);
  const spaceDeafenedUserIds = useVoiceStore((s) => s.spaceDeafenedUserIds);
  const myUser = useAuthStore((s) => s.user);
  const channels = useSpaceStore((s) => s.channels);
  const channelToSpaceMap = useSpaceStore((s) => s.channelToSpaceMap);
  const spaceId = useSpaceStore((s) => currentVoiceChannelId ? s.channelToSpaceMap.get(currentVoiceChannelId) : null);
  const myOriginId = useSpaceStore((s) => currentVoiceChannelId ? getMyUserIdForOrigin(getChannelOrigin(currentVoiceChannelId)) : s.members.find(m => m.userId === myUser?.id)?.userId ?? myUser?.id);
  const channelPerms = useSpaceStore((s) => currentVoiceChannelId ? s.channelPermissions.get(currentVoiceChannelId) : undefined);

  const isSpaceMuted = !!(myOriginId && spaceId && spaceMutedUserIds.has(`${spaceId}:${myOriginId}`));
  const isSpaceDeafened = !!(myOriginId && spaceId && spaceDeafenedUserIds.has(`${spaceId}:${myOriginId}`));
  const canSpeak = activeDmCall !== null || hasPermissionBit(channelPerms, PermissionBits.SPEAK);
  const lockedTarget = useCallMiniWindowStore((s) => s.lockedTarget);
  const setLockedTarget = useCallMiniWindowStore((s) => s.setLockedTarget);
  const pipWindow = useCallMiniWindowStore((s) => s.pipWindow);

  const lockedParticipant = useMemo(
    () => (lockedTarget ? participants.find((p) => p.identity === lockedTarget.identity) ?? null : null),
    [lockedTarget, participants],
  );

  const selectedStream = useMemo(() => {
    if (lockedTarget) {
      if (!lockedParticipant) return null;
      if (lockedTarget.kind === 'screen' && lockedParticipant.screenTrack && lockedParticipant.lkScreenTrack) {
        return { participant: lockedParticipant, track: lockedParticipant.screenTrack, type: 'screen' as const };
      }
      if (lockedTarget.kind === 'camera' && lockedParticipant.videoTrack && lockedParticipant.lkVideoTrack) {
        return { participant: lockedParticipant, track: lockedParticipant.videoTrack, type: 'camera' as const };
      }
      return null;
    }
    return selectPipStream(participants, focusedParticipantId, watchingStreams);
  }, [lockedTarget, lockedParticipant, participants, focusedParticipantId, watchingStreams]);

  // Without video, stay locked to the chosen participant if locked, else show whoever is talking.
  const displayParticipant = useMemo(() => {
    if (lockedTarget) return lockedParticipant;
    if (selectedStream) return selectedStream.participant;
    const speaking = participants.find(p => !p.isLocal && speakingParticipantIds.has(p.identity));
    if (speaking) return speaking;
    return participants.find(p => !p.isLocal) ?? participants[0] ?? null;
  }, [lockedTarget, lockedParticipant, selectedStream, participants, speakingParticipantIds]);

  const { displayName, avatar, user } = useVoiceParticipantMeta(displayParticipant ?? EMPTY_PARTICIPANT);

  // Give a locked camera/stream window a clear OS title for alt-tab and 2nd monitors.
  useEffect(() => {
    if (!pipWindow || pipWindow.closed) return;
    setWindowDocumentTitle(
      pipWindow,
      lockedTarget && displayParticipant
        ? `${displayName} — ${document.title}`
        : document.title,
    );
  }, [pipWindow, lockedTarget, displayParticipant, displayName]);

  const channelLabel = useMemo(() => {
    if (currentVoiceChannelId) {
      return channels.find(c => c.id === currentVoiceChannelId)?.name ?? t('voice:status.voiceChannel');
    }
    return t('voice:status.dmCall');
  }, [currentVoiceChannelId, channels, t]);

  const lkTrack = selectedStream
    ? (selectedStream.type === 'screen'
        ? selectedStream.participant.lkScreenTrack
        : selectedStream.participant.lkVideoTrack)
    : null;

  // Keeps the stream subscribed while the main page is hidden; see attachToMiniWindow.
  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl || !lkTrack) return;
    return attachToMiniWindow(lkTrack, videoEl);
  }, [lkTrack]);

  const handleMute = useCallback(() => {
    handleMuteAction(isSpaceMuted, isSpaceDeafened);
  }, [isSpaceMuted, isSpaceDeafened]);

  const handleCamera = useCallback(() => {
    void handleCameraAction();
  }, []);

  const handleBackToApp = useCallback(() => {
    if (activeDmCall) {
      navigate(`/channels/@me/${activeDmCall.dmChannelId}`);
    } else if (currentVoiceChannelId) {
      const callSpaceId = channelToSpaceMap.get(currentVoiceChannelId);
      if (callSpaceId) navigate(`/channels/${callSpaceId}/${currentVoiceChannelId}`);
    }
    focusMainWindow();
    closeCallMiniWindow();
  }, [activeDmCall, currentVoiceChannelId, channelToSpaceMap, navigate]);

  const isSpeaking = displayParticipant !== null && speakingParticipantIds.has(displayParticipant.identity);
  const nameLabel = displayParticipant
    ? (displayParticipant.isLocal ? `${displayName} ${t('voice:badges.you')}` : displayName)
    : channelLabel;
  const micHeld = isSpaceMuted || isSpaceDeafened;

  const isExclusiveCamera = lockedTarget !== null;
  const exclusiveChromeClass = isExclusiveCamera && lkTrack
    ? 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity duration-150'
    : '';

  return (
    <div
      data-testid={isExclusiveCamera ? 'call-mini-window-locked' : 'call-mini-window'}
      className="relative w-screen h-screen overflow-hidden bg-surface-channel text-txt-primary select-none group"
    >
      {lkTrack ? (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className={`absolute inset-0 w-full h-full ${selectedStream?.type === 'screen' ? 'object-contain bg-black' : 'object-cover'}`}
        />
      ) : (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 pb-10">
          {displayParticipant && (
            <div className="relative flex">
              <Avatar
                src={avatar}
                name={displayName}
                size={72}
                userId={displayParticipant.homeUserId ?? displayParticipant.userId}
                user={user ?? undefined}
              />
              {isSpeaking && (
                <div className="absolute -inset-1 rounded-full ring-2 ring-status-online animate-pulse" />
              )}
            </div>
          )}
          {isExclusiveCamera && (
            <span className="text-xs text-txt-secondary">
              {t(lockedTarget.kind === 'screen' ? 'voice:miniWindow.streamEnded' : 'voice:miniWindow.cameraOffWaiting')}
            </span>
          )}
        </div>
      )}

      {/* Header: who and where, plus unlock (when locked), back-to-app and close.
          It is also the drag handle of the desktop app's frameless window. */}
      <div className={`absolute inset-x-0 top-0 flex items-start gap-2 px-3 pt-2 pb-6 bg-gradient-to-b from-black/70 to-transparent [-webkit-app-region:drag] ${exclusiveChromeClass}`}>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            {selectedStream?.type === 'screen' && (
              <span className="px-1.5 py-0.5 bg-accent-rose rounded text-[10px] font-bold text-white uppercase tracking-wide">
                {t('voice:badges.live')}
              </span>
            )}
            <span className="text-white text-xs font-semibold truncate">{nameLabel}</span>
            {isSpeaking && <span className="w-2 h-2 rounded-full bg-status-online flex-shrink-0 animate-pulse" />}
          </div>
          <div className="text-white/60 text-[10px] truncate">{channelLabel}</div>
        </div>
        {isExclusiveCamera && (
          <button
            type="button"
            data-testid="mini-window-unlock"
            onClick={() => setLockedTarget(null)}
            className="w-7 h-7 flex-shrink-0 rounded-full [-webkit-app-region:no-drag] bg-black/50 hover:bg-black/70 flex items-center justify-center text-white/80 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus transition-colors"
            title={t('voice:miniWindow.showAllCall')}
            aria-label={t('voice:miniWindow.showAllCall')}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M3 3h8v8H3V3zm0 10h8v8H3v-8zm10-10h8v8h-8V3zm0 10h8v8h-8v-8z" />
            </svg>
          </button>
        )}
        <button
          onClick={handleBackToApp}
          className="w-7 h-7 flex-shrink-0 rounded-full [-webkit-app-region:no-drag] bg-black/50 hover:bg-black/70 flex items-center justify-center text-white/80 hover:text-white transition-colors"
          title={t('voice:miniWindow.backToApp')}
          aria-label={t('voice:miniWindow.backToApp')}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
            <path d="M21 11V3h-8l3.29 3.29-10 10L3 13v8h8l-3.29-3.29 10-10z" />
          </svg>
        </button>
        <button
          onClick={closeCallMiniWindow}
          className="w-7 h-7 flex-shrink-0 rounded-full [-webkit-app-region:no-drag] bg-black/50 hover:bg-black/70 flex items-center justify-center text-white/80 hover:text-white transition-colors"
          title={t('voice:miniWindow.close')}
          aria-label={t('voice:miniWindow.close')}
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
            <path d="M18.4 4L12 10.4L5.6 4L4 5.6L10.4 12L4 18.4L5.6 20L12 13.6L18.4 20L20 18.4L13.6 12L20 5.6L18.4 4Z" />
          </svg>
        </button>
      </div>

      {/* Call controls */}
      <div className={`absolute inset-x-0 bottom-2 flex justify-center ${exclusiveChromeClass}`}>
        <div className="flex items-center gap-1.5 rounded-full px-2.5 py-1.5 glass-bubble">
          <button
            onClick={handleMute}
            className={micHeld ? btnHeld : isMuted || isDeafened ? btnAlert : btnDefault}
            title={micHeld
              ? (isMuted ? t('voice:controls.spaceMutedSelfMuted') : t('voice:badges.spaceMuted'))
              : isMuted ? t('voice:controls.unmute') : t('voice:controls.mute')}
            aria-label={isMuted ? t('voice:controls.unmute') : t('voice:controls.mute')}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
              <path d="M12 14c1.66 0 3-1.34 3-3V5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3z" />
              <path d="M17 11c0 2.76-2.24 5-5 5s-5-2.24-5-5H5c0 3.53 2.61 6.43 6 6.92V21h2v-3.08c3.39-.49 6-3.39 6-6.92h-2z" />
              {(isMuted || isDeafened || micHeld) && <line x1="3" y1="3" x2="21" y2="21" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />}
            </svg>
          </button>

          {canSpeak && (
            <button
              onClick={handleCamera}
              className={isCameraOn ? btnOn : btnDefault}
              title={isCameraOn ? t('voice:controls.cameraOff') : t('voice:controls.cameraOn')}
              aria-label={isCameraOn ? t('voice:controls.cameraOff') : t('voice:controls.cameraOn')}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                <path d="M17 10.5V7C17 6.45 16.55 6 16 6H4C3.45 6 3 6.45 3 7V17C3 17.55 3.45 18 4 18H16C16.55 18 17 17.55 17 17V13.5L21 17.5V6.5L17 10.5Z" />
                {!isCameraOn && <line x1="2" y1="2" x2="22" y2="22" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />}
              </svg>
            </button>
          )}

          {selectedStream?.type === 'screen' && (
            <StreamAudioControls
              participant={selectedStream.participant}
              compact
              showAttenuation={false}
              className="pr-1 border-r border-white/10"
            />
          )}

          <button
            onClick={handleDisconnectAction}
            className="control-btn control-btn-leave w-9 h-9"
            title={t('voice:controls.disconnect')}
            aria-label={t('voice:controls.disconnect')}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
              <path d="M12 9C10.4 9 8.85 9.25 7.4 9.72V12.82C7.4 13.22 7.17 13.56 6.84 13.72C5.86 14.21 4.97 14.84 4.18 15.57C4 15.75 3.75 15.85 3.48 15.85C3.2 15.85 2.95 15.74 2.77 15.56L0.29 13.08C0.11 12.9 0 12.65 0 12.38C0 12.1 0.11 11.85 0.29 11.67C3.34 8.78 7.46 7 12 7S20.66 8.78 23.71 11.67C23.89 11.85 24 12.1 24 12.38C24 12.65 23.89 12.9 23.71 13.08L21.23 15.56C21.05 15.74 20.8 15.85 20.52 15.85C20.25 15.85 20 15.75 19.82 15.57C19.03 14.84 18.14 14.21 17.16 13.72C16.83 13.56 16.6 13.22 16.6 12.82V9.72C15.15 9.25 13.6 9 12 9Z" />
            </svg>
          </button>
        </div>
      </div>
    </div>
  );
}

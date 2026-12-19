import React, { useRef, useEffect, useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { ProfileAvatar } from '../ui/ProfileAvatar';
import { useVoiceStore } from '../../stores/voiceStore';
import { useContextMenuStore, type ContextMenuItem } from '../../stores/contextMenuStore';
import { buildVoiceModMenuItems, VolumeSliderItem } from './voiceMenuItems';
import { useSpaceStore } from '../../stores/spaceStore';
import { useVoiceParticipantMeta } from '../../hooks/useVoiceParticipantMeta';
import { getActiveRoom, setCameraSubscription } from '../../hooks/useLiveKit';
import type { UserTile } from '../../hooks/useLiveKit';
import { resolveVideoFit, useVoiceViewStore, type VoiceVideoFit } from '../../stores/voiceViewStore';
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

interface VoiceUserProps {
  tile: UserTile;
  large?: boolean;
  /** `auto` fills the tile only when the camera's shape matches it; the stage always shows all of it. */
  fit?: VoiceVideoFit;
}

export function VoiceUser({ tile, large, fit = 'auto' }: VoiceUserProps) {
  const { t } = useTranslation(['voice', 'common']);
  const videoRef = useRef<HTMLVideoElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [boxAspect, setBoxAspect] = useState<number | null>(null);
  const videoAspect = useVoiceViewStore((s) => s.videoAspects.get(tile.participant.identity) ?? null);
  const setVideoAspect = useVoiceViewStore((s) => s.setVideoAspect);

  const { participant } = tile;
  const isDeafened = useVoiceStore((s) => s.isDeafened);
  const currentVoiceChannelId = useVoiceStore((s) => s.currentVoiceChannelId);
  const activeDmCall = useVoiceStore((s) => s.activeDmCall);
  const isSpeaking = useVoiceStore((s) => s.speakingParticipantIds.has(participant.identity));
  const spaceMutedUserIds = useVoiceStore((s) => s.spaceMutedUserIds);
  const spaceDeafenedUserIds = useVoiceStore((s) => s.spaceDeafenedUserIds);
  const permissionMutedUserIds = useVoiceStore((s) => s.permissionMutedUserIds);
  const unwatchedCameras = useVoiceStore((s) => s.unwatchedCameras);
  const participantMutes = useVoiceStore((s) => s.participantMutes);
  const spaceId = useSpaceStore((s) => currentVoiceChannelId ? s.channelToSpaceMap.get(currentVoiceChannelId) : null);
  const videoPipTarget = useCameraPipStore((s) => s.target);
  const miniWindowOpen = useCallMiniWindowStore((s) => s.pipWindow !== null);
  const miniWindowLockedTarget = useCallMiniWindowStore((s) => s.lockedTarget);

  const openContextMenu = useContextMenuStore((s) => s.open);

  const [, forceUpdate] = useState(0);

  const isLocal = participant.isLocal;
  const avatarUserId = participant.homeUserId ?? participant.userId;
  const { displayName, avatar, user } = useVoiceParticipantMeta(participant);

  // --- VIDEO & UI ---

  const activeVideoTrack = tile.videoTrack;
  const hasVideo = activeVideoTrack !== null;
  const canPopout = hasVideo && tile.lkVideoTrack !== null && isExclusiveCameraPopoutSupported();
  const isPoppedOut = isTargetPoppedOut(
    videoPipTarget,
    miniWindowOpen,
    miniWindowLockedTarget,
    participant.identity,
    'camera',
  );

  // Force re-render when tracks end/mute
  useEffect(() => {
    if (!tile.videoTrack) return;
    const onEnded = () => forceUpdate((n) => n + 1);
    tile.videoTrack.addEventListener('ended', onEnded);
    return () => tile.videoTrack?.removeEventListener('ended', onEnded);
  }, [tile.videoTrack]);

  // Attach Video — use LiveKit's track.attach() to register the element
  // with the adaptive stream observer (enables SFU layer switching by viewport size).
  // If the user pops this <video> out via browser native PiP (e.g. Opera Video Popout),
  // hand ownership to cameraPip so switching grid<->stage or channels never kills it.
  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl) return;
    const lkTrack = tile.lkVideoTrack;
    if (lkTrack) {
      const target = { identity: participant.identity, kind: 'camera' as const };
      lkTrack.attach(videoEl);
      const onEnterPip = (ev: Event) => {
        const pipWin = (ev as Event & { pictureInPictureWindow?: PictureInPictureWindow }).pictureInPictureWindow ?? null;
        adoptExistingVideoPip(videoEl, lkTrack, target, pipWin);
      };
      videoEl.addEventListener('enterpictureinpicture', onEnterPip);
      return () => {
        videoEl.removeEventListener('enterpictureinpicture', onEnterPip);
        if (!releaseTileVideoElement(videoEl, lkTrack, target)) {
          lkTrack.detach(videoEl);
        }
      };
    } else {
      videoEl.srcObject = null;
    }
  }, [tile.lkVideoTrack, participant.identity]);

  // The tile's own shape, for the smart framing.
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const measure = () => {
      const { width, height } = box.getBoundingClientRect();
      setBoxAspect(width > 0 && height > 0 ? width / height : null);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

  // The camera's real shape (it can change mid-call: a phone turned on its
  // side, a camera switching resolution), shared so the grid can follow it.
  const tileIdentity = participant.identity;
  const readVideoAspect = useCallback(() => {
    const video = videoRef.current;
    if (video && video.videoWidth > 0 && video.videoHeight > 0) setVideoAspect(tileIdentity, video.videoWidth / video.videoHeight);
  }, [tileIdentity, setVideoAspect]);
  useEffect(() => {
    if (!hasVideo) setVideoAspect(tileIdentity, null);
  }, [hasVideo, tileIdentity, setVideoAspect]);

  const objectFit = large ? 'contain' : resolveVideoFit(fit, videoAspect, boxAspect);

  // Context Menu — works in both server voice channels and DM calls,
  // plus local camera pop-out when video is active.
  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      const inAnyCall = currentVoiceChannelId !== null || activeDmCall !== null;
      if (!isLocal && !inAnyCall) return;
      if (isLocal && !canPopout) return;
      e.preventDefault();
      e.stopPropagation();

      const targetUserId = participant.userId;
      const items: ContextMenuItem[] = [];

      // Exclusive camera floating window / separate 2nd-monitor window actions
      if (canPopout && tile.lkVideoTrack) {
        const pipTarget = { identity: participant.identity, kind: 'camera' as const };
        const lkTrack = tile.lkVideoTrack;
        items.push({
          key: 'camera-pip-toggle',
          type: 'action',
          label: isPoppedOut ? t('voice:miniWindow.closeCamera') : t('voice:miniWindow.openCamera'),
          icon: React.createElement('svg', { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'currentColor', className: 'flex-shrink-0' },
            React.createElement('path', { d: 'M19 11h-8v6h8v-6zm4 8V4.98C23 3.88 22.1 3 21 3H3c-1.1 0-2 .88-2 1.98V19c0 1.1.9 2 2 2h18c1.1 0 2-.9 2-2zm-2 .02H3V4.97h18v14.05z' }),
          ),
          onClick: () => {
            void toggleExclusiveCameraPip(pipTarget, lkTrack, videoRef.current);
          },
        });
        if (typeof window !== 'undefined' && !window.backspace && isSeparateCameraWindowSupported()) {
          items.push({
            key: 'camera-separate-window',
            type: 'action',
            label: t('voice:miniWindow.openCameraWindow'),
            icon: React.createElement('svg', { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'currentColor', className: 'flex-shrink-0' },
              React.createElement('path', { d: 'M19 19H5V5h7V3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14c1.1 0 2-.9 2-2v-7h-2v7zM14 3v2h3.59l-9.83 9.83 1.41 1.41L19 6.41V10h2V3h-7z' }),
            ),
            onClick: () => {
              void openDedicatedCameraWindow(pipTarget);
            },
          });
        }
      }

      if (isLocal) {
        if (items.length > 0) openContextMenu({ x: e.clientX, y: e.clientY }, items);
        return;
      }

      if (items.length > 0) {
        items.push({ key: 'pip-sep', type: 'separator' });
      }

      // Build moderation items (server voice channels only)
      const modItems = currentVoiceChannelId
        ? buildVoiceModMenuItems(targetUserId, currentVoiceChannelId)
        : [];
      items.push(...modItems);

      // Separator after mod items
      if (modItems.length > 0) {
        items.push({ key: 'mod-end-sep', type: 'separator' });
      }

      // Camera watch/unwatch
      const targetParticipant = useVoiceStore.getState().participants.find((p) => p.userId === targetUserId);
      const targetHasCamera = targetParticipant?.isCameraOn ?? false;
      const isCameraUnwatched = useVoiceStore.getState().unwatchedCameras.has(targetUserId);

      if (targetHasCamera) {
        items.push({
          key: 'camera-toggle',
          type: 'action',
          label: isCameraUnwatched ? t('voice:participantMenu.watchCamera') : t('voice:participantMenu.stopWatchingCamera'),
          icon: React.createElement('svg', { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'currentColor', className: 'flex-shrink-0' },
            ...(isCameraUnwatched
              ? [React.createElement('path', { key: 'cam', d: 'M17 10.5V7c0-.55-.45-1-1-1H2c-.55 0-1 .45-1 1v10c0 .55.45 1 1 1h14c.55 0 1-.45 1-1v-3.5l4 4v-11l-4 4z' })]
              : [
                  React.createElement('path', { key: 'cam', d: 'M17 10.5V7c0-.55-.45-1-1-1H2c-.55 0-1 .45-1 1v10c0 .55.45 1 1 1h14c.55 0 1-.45 1-1v-3.5l4 4v-11l-4 4z' }),
                  React.createElement('line', { key: 'slash', x1: 1, y1: 1, x2: 23, y2: 23, stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' }),
                ]),
          ),
          onClick: () => {
            const room = getActiveRoom();
            const identity = targetParticipant?.identity;
            if (isCameraUnwatched) {
              useVoiceStore.getState().rewatchCamera(targetUserId);
              if (identity) setCameraSubscription(room, identity, true);
            } else {
              useVoiceStore.getState().unwatchCamera(targetUserId);
              if (identity) setCameraSubscription(room, identity, false);
            }
          },
        });
        items.push({ key: 'camera-sep', type: 'separator' });
      }

      // Mute User checkbox
      items.push({
        key: 'mute-user',
        type: 'checkbox',
        label: t('voice:participantMenu.muteUser'),
        subscribe: useVoiceStore.subscribe,
        getChecked: () => useVoiceStore.getState().participantMutes.get(targetUserId) ?? false,
        onChange: (checked) => useVoiceStore.getState().setParticipantMute(targetUserId, checked),
      });

      items.push({ key: 'vol-sep', type: 'separator' });

      // Volume slider (custom, needs store subscription via wrapper component)
      items.push({
        key: 'volume',
        type: 'custom',
        render: () => React.createElement(VolumeSliderItem, { userId: targetUserId }),
      });

      openContextMenu({ x: e.clientX, y: e.clientY }, items);
    },
    [
      isLocal,
      currentVoiceChannelId,
      activeDmCall,
      canPopout,
      isPoppedOut,
      tile.lkVideoTrack,
      participant.identity,
      participant.userId,
      openContextMenu,
      t,
    ],
  );

  return (
    <div
      ref={boxRef}
      data-context-menu
      data-speaking={isSpeaking || undefined}
      data-camera={hasVideo ? 'on' : 'off'}
      className={`call-tile relative bg-surface-base rounded-xl overflow-hidden flex items-center justify-center group transition-all duration-200 ${
        isSpeaking
          ? 'speaking-ring'
          : 'ring-1 ring-beam/[0.07] hover:ring-beam/[0.14]'
      } h-full w-full`}
      onContextMenu={handleContextMenu}
    >
      {hasVideo ? (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          disablePictureInPicture={false}
          onLoadedMetadata={readVideoAspect}
          onResize={readVideoAspect}
          className={`w-full h-full ${objectFit === 'contain' ? 'object-contain bg-black' : 'object-cover'}`}
        />
      ) : (
        <div className="call-portrait w-full h-full flex flex-col items-center justify-center gap-3 bg-surface-channel">
          <div className="relative flex">
            <ProfileAvatar
              src={avatar}
              name={displayName}
              size={large ? 100 : 64}
              userId={avatarUserId}
              user={user ?? undefined}
            />
            {isSpeaking && (
              <div aria-hidden="true" className="call-halo absolute -inset-1.5 rounded-full ring-[3px] ring-status-online" />
            )}
          </div>
        </div>
      )}

      {canPopout && (
        <button
          type="button"
          data-testid="camera-pip-button"
          onClick={(e) => {
            e.stopPropagation();
            if (tile.lkVideoTrack) {
              void toggleExclusiveCameraPip(
                { identity: participant.identity, kind: 'camera' },
                tile.lkVideoTrack,
                videoRef.current,
              );
            }
          }}
          aria-pressed={isPoppedOut}
          aria-label={isPoppedOut ? t('voice:miniWindow.closeCamera') : t('voice:miniWindow.openCamera')}
          title={isPoppedOut ? t('voice:miniWindow.closeCamera') : t('voice:miniWindow.openCamera')}
          className={`absolute ${large ? 'top-4 left-4' : 'top-2 right-2'} z-10 w-7 h-7 rounded-lg flex items-center justify-center transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ${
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

      <div className="call-caption absolute bottom-0 left-0 right-0 px-3 py-2 bg-gradient-to-t from-black/70 via-black/30 to-transparent">
        <div className="flex items-center justify-between">
          <div className="call-identity flex items-center gap-1.5 min-w-0">
            {isSpeaking && (
              <svg className="call-wave" aria-hidden="true" viewBox="0 0 20 16" width="20" height="16" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
                <path d="M2 7v2m4-5v8m4-10v12m4-9v6m4-4v2" />
              </svg>
            )}
            <span
              className={`font-semibold text-white truncate ${large ? 'text-base' : 'text-[13px]'}`}
            >
              {displayName}
            </span>
            {isLocal && (
              <span className="text-[11px] text-white/80 font-medium shrink-0">
                {t('voice:badges.you')}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1 flex-shrink-0">
            {(() => {
              const isSpaceMutedUser = spaceId ? spaceMutedUserIds.has(`${spaceId}:${participant.userId}`) : false;
              const isSpaceDeafenedUser = spaceId ? spaceDeafenedUserIds.has(`${spaceId}:${participant.userId}`) : false;
              const isPermissionMutedUser = spaceId ? permissionMutedUserIds.has(`${spaceId}:${participant.userId}`) : false;
              const effectivelyMuted = participant.isMuted || isSpaceMutedUser || isSpaceDeafenedUser || isPermissionMutedUser;
              const effectivelyDeafened = (isLocal ? isDeafened : participant.isDeafened) || isSpaceDeafenedUser;
              return (
                <>
                  {effectivelyMuted && (
                    <div className={`w-5 h-5 ${(isSpaceMutedUser || isSpaceDeafenedUser || isPermissionMutedUser) ? 'bg-accent-amber/90' : 'bg-accent-rose/90'} rounded-full flex items-center justify-center`}>
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="white">
                        <path d="M12 2C10.9 2 10 2.9 10 4V12C10 13.1 10.9 14 12 14C13.1 14 14 13.1 14 12V4C14 2.9 13.1 2 12 2Z" />
                        <line
                          x1="3"
                          y1="3"
                          x2="21"
                          y2="21"
                          stroke="white"
                          strokeWidth="2"
                        />
                      </svg>
                    </div>
                  )}
                  {effectivelyDeafened && (
                    <div className={`w-5 h-5 ${isSpaceDeafenedUser ? 'bg-accent-amber/90' : 'bg-accent-rose/90'} rounded-full flex items-center justify-center`}>
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="white">
                        <path d="M12 3c-4.97 0-9 4.03-9 9v7c0 1.1.9 2 2 2h2v-7H5v-2c0-3.87 3.13-7 7-7s7 3.13 7 7v2h-2v7h2c1.1 0 2-.9 2-2v-7c0-4.97-4.03-9-9-9z" />
                        <line
                          x1="3"
                          y1="3"
                          x2="21"
                          y2="21"
                          stroke="white"
                          strokeWidth="2"
                        />
                      </svg>
                    </div>
                  )}
                  {!isLocal && participant.isCameraOn && (
                    <div className="w-5 h-5 bg-white/20 rounded-full flex items-center justify-center">
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="white">
                        <path d="M17 10.5V7c0-.55-.45-1-1-1H2c-.55 0-1 .45-1 1v10c0 .55.45 1 1 1h14c.55 0 1-.45 1-1v-3.5l4 4v-11l-4 4z" />
                        {unwatchedCameras.has(participant.userId) && (
                          <line x1="1" y1="1" x2="23" y2="23" stroke="white" strokeWidth="2" strokeLinecap="round" />
                        )}
                      </svg>
                    </div>
                  )}
                  {!isLocal && participantMutes.get(participant.userId) && (
                    <div className="w-5 h-5 bg-white/20 rounded-full flex items-center justify-center" title={t('voice:badges.locallyMuted')}>
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="white">
                        <path d="M3 9v6h4l5 5V4L7 9H3z" />
                        <line x1="17" y1="7" x2="23" y2="13" stroke="white" strokeWidth="2" strokeLinecap="round" />
                        <line x1="23" y1="7" x2="17" y2="13" stroke="white" strokeWidth="2" strokeLinecap="round" />
                      </svg>
                    </div>
                  )}
                </>
              );
            })()}
          </div>
        </div>
      </div>
    </div>
  );
}

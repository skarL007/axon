import React, { useEffect } from 'react';
import { useVoiceStore } from '../../stores/voiceStore';
import { useSpaceStore, getChannelOrigin, getMyUserIdForOrigin } from '../../stores/spaceStore';
import { useAudioTrackPlayer } from '../../hooks/useAudioTrackPlayer';
import type { ParticipantInfo } from '../../hooks/useLiveKit';
import { useLocalScreenSignal } from '../../hooks/useLocalScreenSignal';
import {
  duckMultiplier,
  duckPlayerMultiplier,
  isAnyoneTalking,
  streamVolumeToGain,
  useHeldTalking,
} from '../../audio/streamDucking';
import { isLocalTabAudioSuppressed } from '../../utils/screenShare';
import {
  getNativeSystemAudioCaptureId,
  nativeSystemAudioLocalGainSupported,
  setNativeSystemAudioLocalGain,
} from '../../utils/nativeSystemAudio';

/**
 * Manages a Web Audio pipeline for a single audio track.
 * Renders a muted <audio> element as a Chrome keep-alive for the WebRTC track.
 * All actual audio output goes through Web Audio (GainNode -> ctx.destination).
 */
function AudioTrackElement({
  track,
  globalVolume,
  perSourceVolume,
  perceptualSourceScale = false,
  isDeafened,
  isMuted,
  duck = 1,
}: {
  track: MediaStreamTrack | null;
  globalVolume: number;
  perSourceVolume: number;
  /** Use perceptual power taper below 100% for media/stream sliders. */
  perceptualSourceScale?: boolean;
  isDeafened: boolean;
  isMuted: boolean;
  /** Stream ducking multiplier (1 = untouched), ramped by the player. */
  duck?: number;
}) {
  const globalScale = globalVolume / 100;
  const sourceScale = perceptualSourceScale
    ? streamVolumeToGain(perSourceVolume)
    : perSourceVolume / 100;
  const finalVolume = globalScale * sourceScale;

  const shouldMute = isDeafened || isMuted;

  const audioRef = useAudioTrackPlayer({
    track,
    volume: finalVolume,
    muted: shouldMute,
    duck,
  });

  // The <audio> element is always muted — it serves only as a Chrome
  // keep-alive so Chrome continues processing the WebRTC track.
  // Real audio output goes through the Web Audio pipeline.
  return <audio ref={audioRef} autoPlay playsInline data-backspace="keepalive" />;
}

/**
 * Always-mounted component that manages Web Audio pipelines
 * for every remote participant's mic and screen audio tracks, plus local
 * monitoring / native Windows session volume modulation for the sharer's own
 * shared browser tab, window, or screen.
 *
 * Rendered in AppLayout alongside PictureInPicture and SoundController.
 * Never unmounts during navigation, so audio persists even when
 * VoiceGrid / VoiceUser / StreamTile are not rendered.
 *
 * All audio is routed through the Web Audio API (GainNodes connected
 * to a shared AudioContext.destination). Muted <audio> elements serve
 * as Chrome keep-alives for WebRTC tracks but produce no sound.
 */
export function GlobalAudioRenderer() {
  const participants = useVoiceStore((s) => s.participants);
  const isDeafenedIntent = useVoiceStore((s) => s.isDeafened);
  const spaceDeafenedUserIds = useVoiceStore((s) => s.spaceDeafenedUserIds);
  const currentVoiceChannelId = useVoiceStore((s) => s.currentVoiceChannelId);
  const outputVolume = useVoiceStore((s) => s.outputVolume);
  const participantVolumes = useVoiceStore((s) => s.participantVolumes);
  const streamVolumes = useVoiceStore((s) => s.streamVolumes);
  const participantMutes = useVoiceStore((s) => s.participantMutes);
  const streamMutes = useVoiceStore((s) => s.streamMutes);
  const localStreamVolume = useVoiceStore((s) => s.localStreamVolume);
  const localStreamMuted = useVoiceStore((s) => s.localStreamMuted);
  const watchingStreams = useVoiceStore((s) => s.watchingStreams);
  const streamAttenuationEnabled = useVoiceStore((s) => s.streamAttenuationEnabled);
  const streamAttenuationStrength = useVoiceStore((s) => s.streamAttenuationStrength);
  const streamAttenuationOnSelf = useVoiceStore((s) => s.streamAttenuationOnSelf);
  const speakingParticipantIds = useVoiceStore((s) => s.speakingParticipantIds);

  // Compute effective deafened: user intent || server enforcement
  const spaceId = useSpaceStore((s) => currentVoiceChannelId ? s.channelToSpaceMap.get(currentVoiceChannelId) : null);
  const myOriginId = currentVoiceChannelId ? getMyUserIdForOrigin(getChannelOrigin(currentVoiceChannelId)) : undefined;
  const spaceKey = (spaceId && myOriginId) ? `${spaceId}:${myOriginId}` : '';
  const isDeafened = isDeafenedIntent || spaceDeafenedUserIds.has(spaceKey);

  // Media ducking: while anyone talks (you too, unless turned off), shared
  // screen audio and the watch-party player dip so the conversation stays on top, and it comes back
  // once the call has been quiet for a moment. Detection is the local
  // SpeakingDetector, so it reacts within ~50 ms of a voice starting.
  const talking = isAnyoneTalking(participants, speakingParticipantIds, streamAttenuationOnSelf, participantMutes);
  const heldTalking = useHeldTalking(talking);

  // The level of the screen audio this user publishes, for the streamer's
  // "is my sound arriving" indicator (StreamQualityControls).
  const localParticipant = participants.find((p) => p.isLocal);
  const localScreenAudioTrack = localParticipant?.screenAudioTrack ?? null;
  const localSurface = (localParticipant?.screenTrack?.getSettings() as { displaySurface?: string } | undefined)?.displaySurface ?? null;
  useLocalScreenSignal(localScreenAudioTrack, localSurface);

  // Detect whether Axon can control local volume & ducking for the sharer's own share:
  // - Windows desktop native loopback: adjusts the target app/system Windows audio session.
  // - Browser tab share with suppressLocalAudioPlayback: monitors locally through Web Audio.
  const hasNativeLocalGain = nativeSystemAudioLocalGainSupported()
    && getNativeSystemAudioCaptureId(localScreenAudioTrack) !== null;
  const hasBrowserTabLocalMonitor = !hasNativeLocalGain && isLocalTabAudioSuppressed(localScreenAudioTrack);
  const localAudioMode: 'none' | 'browser-tab' | 'desktop-native' = hasNativeLocalGain
    ? 'desktop-native'
    : hasBrowserTabLocalMonitor
      ? 'browser-tab'
      : 'none';

  // Only render remote audio for remote participants
  const remoteParticipants = participants.filter((p) => !p.isLocal);
  const hearingStream = remoteParticipants.some((p) => p.screenAudioTrack && watchingStreams.has(p.userId));
  const ducking = streamAttenuationEnabled && hearingStream && heldTalking && streamAttenuationStrength > 0;
  const localDucking = streamAttenuationEnabled
    && localAudioMode !== 'none'
    && heldTalking
    && streamAttenuationStrength > 0
    && !isDeafened
    && !localStreamMuted
    && localStreamVolume > 0;

  // Linear dB gain for Web Audio streams & Windows Core Audio session modulation.
  const streamDuck = duckMultiplier(streamAttenuationEnabled, heldTalking, streamAttenuationStrength);
  // Perceptual 0..1 factor for 0–100 players (YouTube Watch Party & Study Radio).
  const playerDuck = duckPlayerMultiplier(streamAttenuationEnabled, heldTalking, streamAttenuationStrength);

  useEffect(() => {
    useVoiceStore.getState().setLocalStreamAudioMode(localAudioMode);
  }, [localAudioMode]);
  useEffect(() => {
    useVoiceStore.getState().setStreamDuckingActive(ducking);
  }, [ducking]);
  useEffect(() => {
    useVoiceStore.getState().setLocalStreamDuckingActive(localDucking);
  }, [localDucking]);
  // The same dip for the rest of the call's media (the watch-party player
  // reads it), whether or not a shared screen is playing.
  useEffect(() => {
    useVoiceStore.getState().setMediaDuck(playerDuck);
  }, [playerDuck]);

  // Windows desktop native loopback: modulate the shared app / system Windows session locally.
  useEffect(() => {
    if (localAudioMode !== 'desktop-native' || !localScreenAudioTrack) return;
    const userScale = (isDeafened || localStreamMuted || localStreamVolume <= 0)
      ? 0
      : streamVolumeToGain(localStreamVolume);
    const targetGain = Math.max(0, Math.min(1, userScale * streamDuck));
    setNativeSystemAudioLocalGain(localScreenAudioTrack, targetGain);
  }, [localAudioMode, localScreenAudioTrack, isDeafened, localStreamMuted, localStreamVolume, streamDuck]);

  // Ensure Windows session volume restores to 1.0 whenever the native track ends or swaps.
  useEffect(() => {
    if (localAudioMode !== 'desktop-native' || !localScreenAudioTrack) return;
    return () => {
      setNativeSystemAudioLocalGain(localScreenAudioTrack, 1);
    };
  }, [localAudioMode, localScreenAudioTrack]);

  useEffect(() => () => {
    useVoiceStore.getState().setStreamDuckingActive(false);
    useVoiceStore.getState().setLocalStreamDuckingActive(false);
    useVoiceStore.getState().setLocalStreamAudioMode('none');
    useVoiceStore.getState().setMediaDuck(1);
  }, []);

  return (
    <>
      {/* Local browser-tab monitor: plays suppressed tab audio for the sharer with volume + ducking */}
      {localAudioMode === 'browser-tab' && localScreenAudioTrack && (
        <AudioTrackElement
          key={`local-screen:${localScreenAudioTrack.id}`}
          track={localScreenAudioTrack}
          globalVolume={outputVolume}
          perSourceVolume={localStreamVolume}
          perceptualSourceScale
          isDeafened={isDeafened}
          isMuted={localStreamMuted}
          duck={streamDuck}
        />
      )}

      {remoteParticipants.map((p: ParticipantInfo) => {
        const micVolume = participantVolumes.get(p.userId) ?? 100;
        const isMicMuted = participantMutes.get(p.userId) ?? false;
        const streamVol = streamVolumes.get(p.userId) ?? 100;
        const isStreamMuted = streamMutes.get(p.userId) ?? false;

        return (
          <React.Fragment key={p.identity}>
            {/* Mic audio */}
            {p.audioTrack && (
              <AudioTrackElement
                track={p.audioTrack}
                globalVolume={outputVolume}
                perSourceVolume={micVolume}
                isDeafened={isDeafened}
                isMuted={isMicMuted}
              />
            )}

            {/* Screen share audio — only when user opted in to watch */}
            {p.screenAudioTrack && watchingStreams.has(p.userId) && (
              <AudioTrackElement
                track={p.screenAudioTrack}
                globalVolume={outputVolume}
                perSourceVolume={streamVol}
                perceptualSourceScale
                isDeafened={isDeafened}
                isMuted={isStreamMuted}
                duck={streamDuck}
              />
            )}
          </React.Fragment>
        );
      })}
    </>
  );
}

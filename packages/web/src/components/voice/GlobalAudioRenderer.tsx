import React, { useEffect } from 'react';
import { useVoiceStore } from '../../stores/voiceStore';
import { useSpaceStore, getChannelOrigin, getMyUserIdForOrigin } from '../../stores/spaceStore';
import { useAudioTrackPlayer } from '../../hooks/useAudioTrackPlayer';
import type { ParticipantInfo } from '../../hooks/useLiveKit';
import { useLocalScreenSignal } from '../../hooks/useLocalScreenSignal';
import { duckMultiplier, isAnyoneTalking, useHeldTalking } from '../../audio/streamDucking';

/**
 * Manages a Web Audio pipeline for a single audio track.
 * Renders a muted <audio> element as a Chrome keep-alive for the WebRTC track.
 * All actual audio output goes through Web Audio (GainNode -> ctx.destination).
 */
function AudioTrackElement({
  track,
  globalVolume,
  perSourceVolume,
  isDeafened,
  isMuted,
  duck = 1,
}: {
  track: MediaStreamTrack | null;
  globalVolume: number;
  perSourceVolume: number;
  isDeafened: boolean;
  isMuted: boolean;
  /** Stream ducking multiplier (1 = untouched), ramped by the player. */
  duck?: number;
}) {
  const globalScale = globalVolume / 100;
  const sourceScale = perSourceVolume / 100;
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
 * for every remote participant's mic and screen audio tracks.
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
  const localSurface = (localParticipant?.screenTrack?.getSettings() as { displaySurface?: string } | undefined)?.displaySurface ?? null;
  useLocalScreenSignal(localParticipant?.screenAudioTrack ?? null, localSurface);

  // Only render audio for remote participants
  const remoteParticipants = participants.filter((p) => !p.isLocal);
  const hearingStream = remoteParticipants.some((p) => p.screenAudioTrack && watchingStreams.has(p.userId));
  const ducking = streamAttenuationEnabled && hearingStream && heldTalking && streamAttenuationStrength > 0;
  const streamDuck = duckMultiplier(streamAttenuationEnabled, heldTalking, streamAttenuationStrength);

  useEffect(() => {
    useVoiceStore.getState().setStreamDuckingActive(ducking);
  }, [ducking]);
  // The same dip for the rest of the call's media (the watch-party player
  // reads it), whether or not a shared screen is playing.
  useEffect(() => {
    useVoiceStore.getState().setMediaDuck(streamDuck);
  }, [streamDuck]);
  useEffect(() => () => {
    useVoiceStore.getState().setStreamDuckingActive(false);
    useVoiceStore.getState().setMediaDuck(1);
  }, []);

  return (
    <>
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

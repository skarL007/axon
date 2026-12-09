import type { ParticipantInfo } from '../hooks/useLiveKit';

/**
 * The "audience" of the cinema stage: the participants whose cameras are on,
 * shown as a filmstrip of small live tiles beside a watch party or a focused
 * screen share. Pure, so the visibility rules are tested on their own.
 * See docs/systems/voice.md "Cinema Mode", "Audience strip".
 */

export interface CinemaAudience {
  /** Participants with a live camera this client is watching, in participant order. */
  onCamera: ParticipantInfo[];
  /** Everyone else in the call: camera off, camera not live yet, or a camera this viewer stopped watching. */
  offCameraCount: number;
}

/**
 * A participant is in the strip when their camera is on **and** a live video
 * track is attached here: the same test `deriveGridTiles` uses for a camera
 * tile, so the strip never shows a black box for a camera that is still
 * negotiating or has ended. A remote camera the viewer opted out of (the
 * "Stop Watching Camera" menu item, `unwatchedCameras`) stays out, since it is
 * unsubscribed and costs no bandwidth. The local camera is shown too, as the
 * viewer's own seat in the audience.
 */
export function cinemaAudience(
  participants: readonly ParticipantInfo[],
  unwatchedCameras: ReadonlySet<string>,
): CinemaAudience {
  const onCamera: ParticipantInfo[] = [];
  for (const participant of participants) {
    const live = participant.isCameraOn
      && participant.videoTrack?.readyState === 'live'
      && participant.lkVideoTrack !== null;
    const optedOut = !participant.isLocal && unwatchedCameras.has(participant.userId);
    if (live && !optedOut) onCamera.push(participant);
  }
  return { onCamera, offCameraCount: participants.length - onCamera.length };
}

/**
 * Whether the strip is drawn: there is a stage, the viewer has not turned the
 * strip off, and at least one camera is on. Without a camera there is nothing
 * to look at, and the stage keeps its full size.
 */
export function shouldShowCinemaAudience(
  hasStage: boolean,
  audienceEnabled: boolean,
  audience: CinemaAudience,
): boolean {
  return hasStage && audienceEnabled && audience.onCamera.length > 0;
}

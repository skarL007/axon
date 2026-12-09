import { describe, it, expect } from 'vitest';
import type { ParticipantInfo } from '../hooks/useLiveKit';
import { cinemaAudience, shouldShowCinemaAudience } from './cinemaAudience';

function participant(id: string, camera: 'live' | 'ended' | 'off' | 'no-track', isLocal = false): ParticipantInfo {
  const videoTrack = camera === 'live' || camera === 'ended'
    ? ({ readyState: camera } as unknown as MediaStreamTrack)
    : null;
  return {
    identity: `${id}:${id}`,
    userId: id,
    username: id,
    homeUserId: null,
    isMuted: false,
    isDeafened: false,
    isCameraOn: camera !== 'off',
    isScreenSharing: false,
    isLocal,
    audioTrack: null,
    videoTrack,
    screenTrack: null,
    screenAudioTrack: null,
    lkVideoTrack: videoTrack ? ({} as ParticipantInfo['lkVideoTrack']) : null,
    lkScreenTrack: null,
    cachedUser: null,
  };
}

describe('cinemaAudience', () => {
  it('seats only live cameras, in participant order, and counts everyone else', () => {
    const people = [
      participant('me', 'live', true),
      participant('ada', 'off'),
      participant('bob', 'live'),
      participant('cy', 'ended'),
      participant('dee', 'no-track'),
    ];
    const audience = cinemaAudience(people, new Set());
    expect(audience.onCamera.map((p) => p.userId)).toEqual(['me', 'bob']);
    expect(audience.offCameraCount).toBe(3);
  });

  it('leaves out a remote camera the viewer stopped watching, never the local one', () => {
    const people = [participant('me', 'live', true), participant('bob', 'live')];
    const audience = cinemaAudience(people, new Set(['bob', 'me']));
    expect(audience.onCamera.map((p) => p.userId)).toEqual(['me']);
    expect(audience.offCameraCount).toBe(1);
  });
});

describe('shouldShowCinemaAudience', () => {
  const withCamera = cinemaAudience([participant('bob', 'live'), participant('ada', 'off')], new Set());
  const noCamera = cinemaAudience([participant('ada', 'off')], new Set());

  it('needs a stage, the strip switched on, and at least one camera', () => {
    expect(shouldShowCinemaAudience(true, true, withCamera)).toBe(true);
    expect(shouldShowCinemaAudience(false, true, withCamera)).toBe(false);
    expect(shouldShowCinemaAudience(true, false, withCamera)).toBe(false);
    expect(shouldShowCinemaAudience(true, true, noCamera)).toBe(false);
  });
});

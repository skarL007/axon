import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../audio/AudioManager', () => ({ AudioManager: { getInstance: () => ({}) } }));
import { pickStageTile } from '../stageSpeaker';
import { gridTileAspect, resolveVideoFit, resolveVoiceFocus, VOICE_FOCUS_AUTO_MAX_WIDTH } from '../../../stores/voiceViewStore';
import { DUCK_FLOOR, DUCK_LINEAR_FLOOR, DUCK_MAX_ATTENUATION_DB, duckedPlayerVolume, duckMultiplier, duckPlayerMultiplier, isAnyoneTalking, useRampedValue } from '../../../audio/streamDucking';
import { act, renderHook } from '@testing-library/react';
import type { GridTile, ParticipantInfo } from '../../../hooks/useLiveKit';

function participant(identity: string, isLocal = false): ParticipantInfo {
  return {
    identity, userId: identity, username: identity, homeUserId: null, isMuted: false, isDeafened: false,
    isCameraOn: false, isScreenSharing: false, isLocal, audioTrack: null, videoTrack: null, screenTrack: null,
    screenAudioTrack: null, lkVideoTrack: null, lkScreenTrack: null, cachedUser: null,
  };
}

const camera = {} as MediaStreamTrack;
const user = (p: ParticipantInfo, video = false): GridTile => ({ kind: 'user', key: p.identity, participant: p, videoTrack: video ? camera : null, audioTrack: null, lkVideoTrack: null });
const stream = (p: ParticipantInfo): GridTile => ({ kind: 'stream', key: `${p.identity}:stream`, participant: p, screenTrack: null, screenAudioTrack: null, lkScreenTrack: null });

describe('pickStageTile', () => {
  const me = participant('me', true);
  const ana = participant('ana');
  const bia = participant('bia');

  it("puts someone else's screen share first", () => {
    expect(pickStageTile([user(me), user(ana), stream(bia), user(bia)], 'ana:x')?.key).toBe('bia:stream');
  });

  it('prefers the last speaker over a camera, and a camera over your own share', () => {
    const tiles = [user(me), stream(me), user(ana, true), user(bia)];
    expect(pickStageTile(tiles, 'bia')?.key).toBe('bia');
    expect(pickStageTile(tiles, null)?.key).toBe('ana');
    expect(pickStageTile([user(me), stream(me), user(bia)], null)?.key).toBe('me:stream');
  });
});

describe('resolveVoiceFocus', () => {
  it('follows the window width unless the user chose', () => {
    expect(resolveVoiceFocus(null, true, VOICE_FOCUS_AUTO_MAX_WIDTH - 1)).toBe(true);
    expect(resolveVoiceFocus(null, true, VOICE_FOCUS_AUTO_MAX_WIDTH)).toBe(false);
    expect(resolveVoiceFocus(null, false, 800)).toBe(false);
    expect(resolveVoiceFocus(false, true, 800)).toBe(false);
    expect(resolveVoiceFocus(true, false, 1920)).toBe(true);
  });
});

describe('stream ducking', () => {
  const me = participant('me', true);
  const ana = participant('ana');

  it('counts your voice only when asked and ignores people you muted', () => {
    expect(isAnyoneTalking([me, ana], new Set(['me']), false)).toBe(false);
    expect(isAnyoneTalking([me, ana], new Set(['me']), true)).toBe(true);
    expect(isAnyoneTalking([me, ana], new Set(['ana']), false, new Map([['ana', true]]))).toBe(false);
    expect(isAnyoneTalking([me, ana], new Set(['ana']), false)).toBe(true);
  });

  it('turns the strength into a gain multiplier', () => {
    const expected60 = Math.pow(10, -(0.6 * DUCK_MAX_ATTENUATION_DB) / 20);
    expect(duckMultiplier(true, true, 60)).toBeCloseTo(expected60, 4);
    expect(duckMultiplier(true, false, 60)).toBe(1);
    expect(duckMultiplier(false, true, 60)).toBe(1);
    expect(duckMultiplier(true, true, 150)).toBe(DUCK_LINEAR_FLOOR);
    expect(duckMultiplier(true, true, 100)).toBe(DUCK_LINEAR_FLOOR);
    expect(duckMultiplier(true, true, 95)).toBeCloseTo(Math.pow(10, -(0.95 * DUCK_MAX_ATTENUATION_DB) / 20), 4);
    expect(duckMultiplier(true, true, Number.NaN)).toBe(1);
    expect(DUCK_LINEAR_FLOOR).toBe(0.04);
    expect(DUCK_FLOOR).toBe(0.08);
    expect(duckPlayerMultiplier(true, true, 100)).toBe(DUCK_FLOOR);
  });
});

describe('the media gain ramp (watch party)', () => {
  it('dips fast and comes back slowly', () => {
    vi.useFakeTimers();
    const step = (n: number) => {
      for (let i = 0; i < n; i += 1) act(() => { vi.advanceTimersByTime(50); });
    };
    const { result, rerender } = renderHook(({ target }) => useRampedValue(target), { initialProps: { target: 1 } });
    rerender({ target: 0.4 });
    step(3);
    expect(result.current).toBeCloseTo(0.4);
    rerender({ target: 1 });
    step(4);
    expect(result.current).toBeCloseTo(0.6);
    step(10);
    expect(result.current).toBe(1);
    vi.useRealTimers();
  });
});

describe('smart video framing', () => {
  it('fills only when the camera has the shape of the tile', () => {
    expect(resolveVideoFit('auto', 16 / 9, 16 / 9)).toBe('cover');
    expect(resolveVideoFit('auto', 16 / 9, 1.7)).toBe('cover');
    // A 4:3 webcam in a 16:9 tile, or a phone held upright: shown whole.
    expect(resolveVideoFit('auto', 4 / 3, 16 / 9)).toBe('contain');
    expect(resolveVideoFit('auto', 9 / 16, 16 / 9)).toBe('contain');
    expect(resolveVideoFit('auto', null, 16 / 9)).toBe('cover');
    expect(resolveVideoFit('fill', 9 / 16, 16 / 9)).toBe('cover');
    expect(resolveVideoFit('fit', 16 / 9, 16 / 9)).toBe('contain');
  });

  it('shapes the grid tiles like the cameras on show', () => {
    expect(gridTileAspect([])).toBeCloseTo(16 / 9);
    expect(gridTileAspect([4 / 3, 4 / 3, 16 / 9])).toBeCloseTo(4 / 3);
    expect(gridTileAspect([4 / 3, 16 / 9])).toBeCloseTo((4 / 3 + 16 / 9) / 2);
    expect(gridTileAspect([0.1])).toBeCloseTo(9 / 16);
  });
});

describe('duckedPlayerVolume', () => {
  it('keeps a quiet but audible volume when the user volume is low', () => {
    expect(duckedPlayerVolume(100, DUCK_FLOOR)).toBe(8);
    expect(duckedPlayerVolume(5, DUCK_FLOOR)).toBe(1);
    expect(duckedPlayerVolume(1, 0.01)).toBe(1);
  });

  it('never rounds a non-zero volume to zero at the floor', () => {
    expect(duckedPlayerVolume(1, 0.08)).toBe(1);
    expect(duckedPlayerVolume(0, 0.08)).toBe(0);
    expect(duckedPlayerVolume(0, 0)).toBe(0);
  });

  it('stays zero only when the user volume is zero', () => {
    expect(duckedPlayerVolume(0, 1)).toBe(0);
    expect(duckedPlayerVolume(60, 1)).toBe(60);
  });
});

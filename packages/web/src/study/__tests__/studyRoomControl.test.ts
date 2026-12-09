import { describe, it, expect, beforeEach, vi } from 'vitest';

const published: Uint8Array[] = [];
let activeRoomRef: {
  localParticipant: {
    identity: string;
    publishData: (payload: Uint8Array) => Promise<void>;
  };
} | null = {
  localParticipant: {
    identity: 'me:alice',
    publishData: (payload: Uint8Array) => {
      published.push(payload);
      return Promise.resolve();
    },
  },
};

const fakeRoom = activeRoomRef;

vi.mock('../../hooks/useLiveKit', () => ({ getActiveRoom: () => activeRoomRef }));
vi.mock('../../audio/AudioManager', () => ({ AudioManager: { getInstance: () => ({}) } }));

const { useVoiceStore } = await import('../../stores/voiceStore');
const { useStudyStore } = await import('../../stores/studyStore');
const { parseStudyMessage, receiveStudyMessage, setStaleRoomResponder, useStudyPeersStore } = await import('../studyChannel');
const { encodeRoomMessage, startRoom } = await import('../studyRoom');
const control = await import('../studyRoomControl');
const { MINUTE_MS, DEFAULT_STUDY_SETTINGS } = await import('../studyModel');

function lastSent() {
  const raw = published[published.length - 1];
  return raw ? parseStudyMessage(raw) : null;
}

describe('the room session in a call', () => {
  let unsubscribe: () => void = () => {};

  beforeEach(() => {
    unsubscribe();
    control.clearRoomEndRetry();
    setStaleRoomResponder(null);
    activeRoomRef = fakeRoom;
    published.length = 0;
    useStudyPeersStore.getState().clear();
    useStudyStore.setState({ sessions: [] });
    useStudyStore.getState().updateSettings({ ...DEFAULT_STUDY_SETTINGS });
    useStudyStore.getState().setMode('pomodoro');
    useVoiceStore.setState({ currentVoiceChannelId: 'room-1', activeDmCall: null });
    // What StudyController does: your timer follows the room session.
    unsubscribe = useStudyPeersStore.subscribe((state, prev) => {
      if (state.room !== prev.room) control.mirrorRoomToTimer(prev.room, state.room);
    });
  });

  it('starting the timer in a call starts a session for everyone', () => {
    control.startStudyTimer();
    const sent = lastSent();
    expect(sent).toMatchObject({ type: 'study_room', rev: 1, state: 'running', phase: 'focus' });
    expect(useStudyPeersStore.getState().room?.by).toBe('me:alice');
    expect(useStudyStore.getState().timer).toMatchObject({ mode: 'pomodoro', phase: 'focus', status: 'running' });
  });

  it('someone else pausing the session pauses your timer, and you can resume it', () => {
    control.startStudyTimer();
    const now = Date.now();
    const theirs = { ...startRoom({ focusMinutes: 25, shortBreakMinutes: 5, longBreakMinutes: 15, roundsBeforeLongBreak: 4 }, now), running: false, remainingMs: 20 * MINUTE_MS };
    receiveStudyMessage(encodeRoomMessage({ ...theirs, rev: 2, by: 'bob' }, 2, 'bob', now), 'bob');
    expect(useStudyStore.getState().timer.status).toBe('paused');
    expect(control.isStudyTimerRunning()).toBe(false);

    control.toggleStudyTimer();
    expect(lastSent()).toMatchObject({ rev: 3, state: 'running' });
    expect(useStudyStore.getState().timer.status).toBe('running');
  });

  it('ending the session resets everyone, leaving the call keeps your timer', () => {
    control.startStudyTimer();
    control.resetStudyTimer();
    expect(lastSent()).toMatchObject({ rev: 2, state: 'ended' });
    expect(useStudyStore.getState().timer.status).toBe('idle');

    control.startStudyTimer();
    useVoiceStore.setState({ currentVoiceChannelId: null });
    useStudyPeersStore.getState().clear();
    expect(useStudyStore.getState().timer.status).toBe('running');
  });

  it('alone, the timer is yours and nothing is sent', () => {
    useVoiceStore.setState({ currentVoiceChannelId: null, activeDmCall: null });
    control.startStudyTimer();
    expect(published).toHaveLength(0);
    expect(useStudyStore.getState().timer.status).toBe('running');
    expect(useStudyStore.getState().timer.fromRoom).toBe(false);
    expect(useStudyPeersStore.getState().room).toBeNull();
  });

  it('clears room and local timer even if LiveKit is temporarily detached when ending', () => {
    control.startStudyTimer();
    expect(useStudyPeersStore.getState().room).not.toBeNull();
    expect(useStudyStore.getState().timer.fromRoom).toBe(true);

    // Simulate LiveKit briefly reconnecting (no active room ref).
    activeRoomRef = null;
    control.resetStudyTimer();
    expect(useStudyPeersStore.getState().room).toBeNull();
    expect(useStudyStore.getState().timer.status).toBe('idle');
  });

  it('works in DM calls and resends an ended tombstone to heal stale peers', () => {
    vi.useFakeTimers();
    try {
      useVoiceStore.setState({
        currentVoiceChannelId: null,
        activeDmCall: { dmChannelId: 'dm-1' } as never,
      });
      setStaleRoomResponder(() => control.shareRoomSession());

      control.startStudyTimer();
      expect(useStudyPeersStore.getState().room).not.toBeNull();
      published.length = 0;

      control.resetStudyTimer();
      expect(useStudyPeersStore.getState().room).toBeNull();
      expect(published).toHaveLength(1);
      expect(lastSent()).toMatchObject({ type: 'study_room', rev: 2, state: 'ended' });

      // Redundant ended broadcast fires once after 600ms.
      vi.advanceTimersByTime(650);
      expect(published).toHaveLength(2);
      expect(lastSent()).toMatchObject({ type: 'study_room', rev: 2, state: 'ended' });

      // A peer who missed rev=2 sends a stale rev=1 heartbeat: anti-entropy immediately replies with rev=2 ended.
      const now = Date.now();
      const stale = { ...startRoom({ focusMinutes: 25, shortBreakMinutes: 5, longBreakMinutes: 15, roundsBeforeLongBreak: 4 }, now), rev: 1, by: 'bob' };
      receiveStudyMessage(encodeRoomMessage(stale, 1, 'bob', now), 'bob');
      expect(useStudyPeersStore.getState().room).toBeNull();
      expect(published).toHaveLength(3);
      expect(lastSent()).toMatchObject({ type: 'study_room', rev: 2, state: 'ended' });
    } finally {
      vi.useRealTimers();
    }
  });
});

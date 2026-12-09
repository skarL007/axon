import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const published: Uint8Array[] = [];
const fakeRoom = {
  localParticipant: {
    identity: 'me:lucas',
    publishData: (payload: Uint8Array) => {
      published.push(payload);
      return Promise.resolve();
    },
  },
};

vi.mock('../../hooks/useLiveKit', () => ({
  getActiveRoom: () => fakeRoom,
}));
vi.mock('../../audio/AudioManager', () => ({
  AudioManager: { getInstance: () => ({ setOutputDevice: vi.fn(), setVolume: vi.fn() }) },
}));
vi.mock('./StudyRadioPlayer', () => ({
  StudyRadioPlayer: () => null,
}));

import { useStudyStore } from '../../stores/studyStore';
import { useVoiceStore } from '../../stores/voiceStore';
import { DEFAULT_STUDY_SETTINGS } from '../../study/studyModel';
import { encodeRoomMessage, startRoom } from '../../study/studyRoom';
import { parseStudyMessage, receiveStudyMessage, useStudyPeersStore } from '../../study/studyChannel';
import { clearRoomEndRetry, startStudyTimer } from '../../study/studyRoomControl';
import { StudyController } from './StudyController';
import { StudyGroupCard } from './StudyGroupCard';
import { StudyHudPicker, StudyRoomButton, StudyRoomHud } from './StudyRoomHud';
import { StudyTimerCard } from './StudyTimerCard';

beforeEach(() => {
  clearRoomEndRetry();
  published.length = 0;
  useStudyPeersStore.getState().clear();
  useStudyStore.setState({ sessions: [] });
  useStudyStore.getState().updateSettings({ ...DEFAULT_STUDY_SETTINGS });
  useStudyStore.getState().setMode('pomodoro');
  useVoiceStore.setState({
    currentVoiceChannelId: 'vc-1',
    activeDmCall: null,
    participants: [
      { identity: 'me:lucas', userId: '1', username: 'lucas', isLocal: true } as never,
    ],
  });
});

afterEach(() => {
  cleanup();
  clearRoomEndRetry();
  vi.useRealTimers();
  useStudyPeersStore.getState().clear();
  useVoiceStore.setState({ currentVoiceChannelId: null, activeDmCall: null, participants: [] });
});

describe('exiting group study mode', () => {
  it('StudyRoomButton opens a control popover when active and ends group study in 1 click (even with hidden HUD)', () => {
    useStudyStore.getState().updateSettings({ hudStyle: 'hidden' });
    render(
      <MemoryRouter>
        <StudyController />
        <StudyRoomButton className="idle" activeClassName="active" />
        <StudyRoomHud />
      </MemoryRouter>,
    );

    const btn = screen.getByRole('button', { name: /start group study|começar estudo em grupo/i });
    act(() => { fireEvent.click(btn); });
    expect(useStudyPeersStore.getState().room).not.toBeNull();
    // HUD is hidden by user preference, so the call bar button is the primary control.
    expect(screen.queryByRole('region', { name: /room study session|sessão de estudo da sala/i })).toBeNull();

    // Clicking the glowing button again opens the popover instead of trapping in pause/resume.
    act(() => { fireEvent.click(btn); });
    const popover = screen.getByTestId('study-room-popover');
    expect(popover).toBeInTheDocument();

    // Clicking "End for everyone" ends the room in 1 click and closes the popover.
    const endBtn = screen.getByRole('button', { name: /end for everyone|encerrar para todos/i });
    act(() => { fireEvent.click(endBtn); });
    expect(useStudyPeersStore.getState().room).toBeNull();
    expect(useStudyStore.getState().timer.status).toBe('idle');
    expect(screen.queryByTestId('study-room-popover')).toBeNull();
  });

  it('StudyRoomHud ends group study immediately on the first click of the stop button', () => {
    render(
      <MemoryRouter>
        <StudyController />
        <StudyRoomHud />
      </MemoryRouter>,
    );
    act(() => { startStudyTimer(); });
    expect(useStudyPeersStore.getState().room).not.toBeNull();

    const stopBtn = screen.getByRole('button', { name: /end for everyone|encerrar para todos/i });
    act(() => { fireEvent.click(stopBtn); });
    expect(useStudyPeersStore.getState().room).toBeNull();
    expect(useStudyStore.getState().timer.status).toBe('idle');
  });

  it('StudyHudPicker exposes a 1-click end button whenever a room session is active', () => {
    render(
      <MemoryRouter>
        <StudyController />
        <StudyHudPicker />
      </MemoryRouter>,
    );
    expect(screen.queryByRole('button', { name: /end for everyone|encerrar para todos/i })).toBeNull();

    act(() => { startStudyTimer(); });
    const endBtn = screen.getByRole('button', { name: /end for everyone|encerrar para todos/i });
    act(() => { fireEvent.click(endBtn); });
    expect(useStudyPeersStore.getState().room).toBeNull();
  });

  it('StudyGroupCard renders the active session and 1-click end button during DM calls', () => {
    useVoiceStore.setState({
      currentVoiceChannelId: null,
      activeDmCall: { dmChannelId: 'dm-1' } as never,
    });
    render(
      <MemoryRouter>
        <StudyController />
        <StudyGroupCard />
      </MemoryRouter>,
    );
    act(() => { startStudyTimer(); });
    expect(useStudyPeersStore.getState().room).not.toBeNull();

    const endBtn = screen.getByRole('button', { name: /end for everyone|encerrar para todos/i });
    act(() => { fireEvent.click(endBtn); });
    expect(useStudyPeersStore.getState().room).toBeNull();
    expect(useStudyStore.getState().timer.status).toBe('idle');
  });

  it('StudyTimerCard shows an explicit 1-click end button while in a group study session', () => {
    render(
      <MemoryRouter>
        <StudyController />
        <StudyTimerCard />
      </MemoryRouter>,
    );
    act(() => { startStudyTimer(); });
    const endButtons = screen.getAllByRole('button', { name: /end for everyone|encerrar para todos/i });
    expect(endButtons.length).toBeGreaterThanOrEqual(2);

    act(() => { fireEvent.click(endButtons[endButtons.length - 1]!); });
    expect(useStudyPeersStore.getState().room).toBeNull();
    expect(useStudyStore.getState().timer.status).toBe('idle');
  });

  it('does not auto-resurrect group study when rejoining a call with a paused or previous-room timer', () => {
    vi.useFakeTimers();
    useVoiceStore.setState({ currentVoiceChannelId: null, activeDmCall: null });

    // Case 1: paused solo pomodoro must never auto-start group study on join.
    useStudyStore.getState().start();
    useStudyStore.getState().pause();
    expect(useStudyStore.getState().timer.status).toBe('paused');

    const { unmount } = render(<StudyController />);
    act(() => { useVoiceStore.setState({ currentVoiceChannelId: 'vc-1' }); });
    act(() => { vi.advanceTimersByTime(2500); });
    expect(useStudyPeersStore.getState().room).toBeNull();

    // Case 2: timer inherited from a previous group room must never auto-resurrect group study after rejoining.
    act(() => { startStudyTimer(); });
    expect(useStudyPeersStore.getState().room).not.toBeNull();
    expect(useStudyStore.getState().timer.fromRoom).toBe(true);

    // Leave the call (forgets room, personal timer keeps running with fromRoom: true).
    act(() => { useVoiceStore.setState({ currentVoiceChannelId: null }); });
    expect(useStudyPeersStore.getState().room).toBeNull();
    expect(useStudyStore.getState().timer.status).toBe('running');

    // Rejoin the call: must NOT silently re-activate group study mode.
    act(() => { useVoiceStore.setState({ currentVoiceChannelId: 'vc-1' }); });
    act(() => { vi.advanceTimersByTime(2500); });
    expect(useStudyPeersStore.getState().room).toBeNull();

    unmount();
  });

  it('replies with an ended tombstone via StudyController when a stale peer keeps broadcasting an old revision', () => {
    vi.useFakeTimers();
    render(<StudyController />);
    act(() => { startStudyTimer(); });
    published.length = 0;

    // End the room at rev=2.
    act(() => {
      const stop = useStudyPeersStore.getState();
      expect(stop.room).not.toBeNull();
    });
    act(() => {
      // Simulate user clicking End.
      useVoiceStore.setState({ currentVoiceChannelId: 'vc-1' });
    });
    const now = Date.now();
    // End via control module directly:
    act(() => {
      receiveStudyMessage(encodeRoomMessage(null, 2, 'me:lucas', now), 'me:lucas');
    });
    published.length = 0;

    // Stale peer broadcasts rev=1 running: StudyController responds immediately with rev=2 ended.
    const stale = { ...startRoom({ focusMinutes: 25, shortBreakMinutes: 5, longBreakMinutes: 15, roundsBeforeLongBreak: 4 }, now), rev: 1, by: 'peer:alex' };
    act(() => {
      receiveStudyMessage(encodeRoomMessage(stale, 1, 'peer:alex', now), 'peer:alex');
    });
    expect(useStudyPeersStore.getState().room).toBeNull();
    const sent = published.map((p) => parseStudyMessage(p)).filter((m) => m?.type === 'study_room');
    expect(sent.at(-1)).toMatchObject({ type: 'study_room', rev: 2, state: 'ended' });
  });
});

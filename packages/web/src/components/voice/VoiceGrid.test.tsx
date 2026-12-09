import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { VoiceGrid } from './VoiceGrid';
import type { ParticipantInfo } from '../../hooks/useLiveKit';
import { useVoiceStore } from '../../stores/voiceStore';
import { useWatchPartyStore } from '../../stores/watchPartyStore';
import { useCinemaStore } from '../../stores/cinemaStore';

vi.mock('../../audio/AudioManager', () => ({
  AudioManager: { getInstance: () => ({}) },
}));

vi.mock('../../hooks/useLiveKit', async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    getActiveRoom: () => null,
    setCameraSubscription: vi.fn(),
    setStreamSubscription: vi.fn(),
  };
});

function participant(identity: string, isLocal: boolean) {
  return {
    identity,
    userId: identity,
    username: identity,
    homeUserId: null,
    isMuted: false,
    isDeafened: false,
    isCameraOn: false,
    isScreenSharing: false,
    isLocal,
    audioTrack: null,
    videoTrack: null,
    screenTrack: null,
    screenAudioTrack: null,
    lkVideoTrack: null,
    lkScreenTrack: null,
    cachedUser: null,
  } as any;
}

beforeEach(() => {
  useVoiceStore.setState({
    focusedParticipantId: 'ada',
    currentVoiceChannelId: 'voice-1',
    isDeafened: false,
    speakingParticipantIds: new Set(),
    spaceMutedUserIds: new Set(),
    spaceDeafenedUserIds: new Set(),
    permissionMutedUserIds: new Set(),
    unwatchedCameras: new Set(),
    participantMutes: new Map(),
  });
});

describe('VoiceGrid participant strip', () => {
  it('can show the participant strip again after hiding it', async () => {
    render(<VoiceGrid participants={[participant('ada', true), participant('bob', false)]} />);

    await userEvent.click(screen.getByText(/hide members/i));
    expect(screen.getByText(/show members/i)).toBeInTheDocument();

    await userEvent.click(screen.getByText(/show members/i));
    expect(screen.getByText(/hide members/i)).toBeInTheDocument();
  });
});

describe('VoiceGrid watch party stage', () => {
  beforeEach(() => {
    useCinemaStore.setState({ darkRoom: false, stage: null, reactions: [] });
    useWatchPartyStore.setState({
      current: {
        origin: '',
        channelId: 'voice-1',
        session: {
          sessionId: 'wp-1',
          channelId: 'voice-1',
          source: { kind: 'url', url: 'https://media.example/movies/night-of-the-film.mp4' },
          startedBy: 'ada',
          isPlaying: false,
          positionSec: 0,
          playbackRate: 1,
          updatedAt: Date.now(),
        },
      },
      lastAction: null,
      pendingStart: null,
      startError: null,
    });
  });

  it('puts the player on the stage, takes focus from the focused tile and keeps everyone in the strip', () => {
    render(<VoiceGrid participants={[participant('ada', true), participant('bob', false)]} />);

    expect(screen.getByText('night-of-the-film.mp4')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^play$/i })).toBeInTheDocument();
    expect(useVoiceStore.getState().focusedParticipantId).toBeNull();
    expect(useCinemaStore.getState().stage).toBe('watchParty');
    expect(screen.getByText(/hide members/i)).toBeInTheDocument();
  });

  it('frames the stage in dark room and releases the stage on unmount', async () => {
    const { unmount } = render(<VoiceGrid participants={[participant('ada', true)]} />);
    expect(screen.getByTestId('cinema-stage-frame')).not.toHaveClass('cinema-frame');

    await userEvent.click(screen.getByRole('button', { name: /turn on dark room/i }));
    expect(useCinemaStore.getState().darkRoom).toBe(true);
    expect(screen.getByTestId('cinema-stage-frame')).toHaveClass('cinema-frame');

    unmount();
    expect(useCinemaStore.getState().stage).toBeNull();
  });
});

describe('VoiceGrid audience strip', () => {
  function onCamera(identity: string, isLocal: boolean) {
    const track = { readyState: 'live', addEventListener: vi.fn(), removeEventListener: vi.fn() };
    return {
      ...participant(identity, isLocal),
      isCameraOn: true,
      videoTrack: track,
      lkVideoTrack: { attach: vi.fn(), detach: vi.fn() },
    } as unknown as ParticipantInfo;
  }

  beforeEach(() => {
    useVoiceStore.setState({ focusedParticipantId: null, speakingParticipantIds: new Set(['bob']) });
    useCinemaStore.setState({ darkRoom: false, stage: null, reactions: [], audienceVisible: true, audiencePosition: 'bottom' });
    useWatchPartyStore.setState({
      current: {
        origin: '',
        channelId: 'voice-1',
        session: {
          sessionId: 'wp-2',
          channelId: 'voice-1',
          source: { kind: 'url', url: 'https://media.example/film.mp4' },
          startedBy: 'ada',
          isPlaying: false,
          positionSec: 0,
          playbackRate: 1,
          updatedAt: Date.now(),
        },
      },
      lastAction: null,
      pendingStart: null,
      startError: null,
    });
  });

  it('seats the cameras that are on beside the stage, attaches each once, and counts the rest', () => {
    const bob = onCamera('bob', false);
    render(<VoiceGrid participants={[participant('ada', true), bob, participant('cy', false)]} />);

    const seats = screen.getAllByTestId('cinema-audience-seat');
    expect(seats).toHaveLength(1);
    expect(seats[0]).toHaveAttribute('data-speaking');
    expect(screen.getByRole('group', { name: /cameras/i })).toHaveTextContent('+2');
    // bob's camera is in the strip, not repeated in the members strip.
    expect(bob.lkVideoTrack.attach).toHaveBeenCalledTimes(1);
  });

  it('is not drawn without a camera on, nor when the viewer hides it', async () => {
    const { unmount } = render(<VoiceGrid participants={[participant('ada', true), participant('cy', false)]} />);
    expect(screen.queryByTestId('cinema-audience-seat')).toBeNull();
    unmount();

    render(<VoiceGrid participants={[participant('ada', true), onCamera('bob', false)]} />);
    await userEvent.click(screen.getByRole('button', { name: /hide cameras/i }));
    expect(useCinemaStore.getState().audienceVisible).toBe(false);
    expect(screen.queryByTestId('cinema-audience-seat')).toBeNull();
  });

  it('moves to the right of the stage and remembers it', async () => {
    render(<VoiceGrid participants={[participant('ada', true), onCamera('bob', false)]} />);
    await userEvent.click(screen.getByRole('button', { name: /move cameras to the side/i }));
    expect(useCinemaStore.getState().audiencePosition).toBe('right');
    expect(screen.getByRole('group', { name: /cameras/i })).toHaveClass('flex-col');
    const persisted = JSON.parse(localStorage.getItem('backspace-cinema') ?? '{}');
    expect(persisted.state).toMatchObject({ audiencePosition: 'right', audienceVisible: true });
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StreamTile } from './StreamTile';
import { useVoiceStore } from '../../stores/voiceStore';
import type { ParticipantInfo, StreamTile as StreamTileType } from '../../hooks/useLiveKit';

vi.mock('../../audio/AudioManager', () => ({
  AudioManager: { getInstance: () => ({ playSound: vi.fn() }) },
}));

const USER_ID = 'streamer-1';

function tileOf(overrides: Partial<ParticipantInfo>): StreamTileType {
  const participant = {
    identity: 'streamer-1@home',
    userId: USER_ID,
    username: 'streamer',
    isLocal: false,
    isScreenSharing: true,
    screenAudioTrack: null,
    hasScreenAudioPublication: true,
    ...overrides,
  } as unknown as ParticipantInfo;
  return { kind: 'stream', key: 'k', participant, screenTrack: null, screenAudioTrack: null, lkScreenTrack: null } as unknown as StreamTileType;
}

beforeEach(() => {
  useVoiceStore.setState({
    watchingStreams: new Set(),
    streamVolumes: new Map(),
    streamMutes: new Map(),
    streamDuckingActive: false,
  });
});

afterEach(cleanup);

describe('the stream tile tells a viewer that a stream has sound', () => {
  it('not watching: says the stream has sound and the Watch button is the one click', () => {
    render(<StreamTile tile={tileOf({})} large stats={null} />);
    expect(screen.getByTestId('stream-has-sound')).toHaveTextContent('This stream has sound — click to watch');
    expect(screen.getByRole('button', { name: 'Watch Stream' })).toBeInTheDocument();
    expect(screen.queryByTestId('stream-sound-off')).not.toBeInTheDocument();
  });

  it('says nothing for a stream that publishes no sound', () => {
    render(<StreamTile tile={tileOf({ hasScreenAudioPublication: false })} large stats={null} />);
    expect(screen.queryByTestId('stream-has-sound')).not.toBeInTheDocument();
  });

  it('watching with the stream muted: offers to turn the sound on, and one click does it', () => {
    useVoiceStore.setState({
      watchingStreams: new Set([USER_ID]),
      streamMutes: new Map([[USER_ID, true]]),
      streamVolumes: new Map([[USER_ID, 0]]),
    });
    render(<StreamTile tile={tileOf({})} large stats={null} />);
    const action = screen.getByTestId('stream-sound-off');
    expect(action).toHaveTextContent("This stream's sound is off — turn on");
    fireEvent.click(action);
    const state = useVoiceStore.getState();
    expect(state.streamMutes.get(USER_ID)).toBe(false);
    expect(state.streamVolumes.get(USER_ID)).toBe(100);
    expect(screen.queryByTestId('stream-sound-off')).not.toBeInTheDocument();
  });

  it('watching with the sound on: no hint at all', () => {
    useVoiceStore.setState({ watchingStreams: new Set([USER_ID]) });
    render(<StreamTile tile={tileOf({})} large stats={null} />);
    expect(screen.queryByTestId('stream-has-sound')).not.toBeInTheDocument();
    expect(screen.queryByTestId('stream-sound-off')).not.toBeInTheDocument();
  });
});

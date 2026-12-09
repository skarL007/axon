import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WatchPartySession } from '@backspace/shared';

const { startWatchPartyMock, addToWatchPartyQueueMock, stopWatchPartyMock } = vi.hoisted(() => ({
  startWatchPartyMock: vi.fn(() => true),
  addToWatchPartyQueueMock: vi.fn(() => true),
  stopWatchPartyMock: vi.fn(() => true),
}));

vi.mock('../../../audio/AudioManager', () => ({
  AudioManager: { getInstance: () => ({}) },
}));

vi.mock('../../../utils/watchPartyCommands', () => ({
  startWatchParty: (...args: unknown[]) => startWatchPartyMock(...args),
  addToWatchPartyQueue: (...args: unknown[]) => addToWatchPartyQueueMock(...args),
  stopWatchParty: () => stopWatchPartyMock(),
}));

import { WatchTogetherForm } from './WatchTogetherForm';
import { useWatchPartyStore } from '../../../stores/watchPartyStore';

function runningSession(): WatchPartySession {
  const source = { kind: 'youtube' as const, url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', title: 'Opening' };
  return {
    sessionId: 'sess-1',
    channelId: 'vc-1',
    source,
    startedBy: 'u-lucas',
    isPlaying: true,
    positionSec: 0,
    playbackRate: 1,
    updatedAt: Date.now(),
    queue: [{ id: 'item-1', source, addedBy: 'u-lucas', addedByName: 'Lucas' }],
    currentIndex: 0,
  };
}

beforeEach(() => {
  startWatchPartyMock.mockReset().mockReturnValue(true);
  addToWatchPartyQueueMock.mockReset().mockReturnValue(true);
  stopWatchPartyMock.mockReset().mockReturnValue(true);
  useWatchPartyStore.getState().reset();
});

describe('WatchTogetherForm multi-link selection', () => {
  it('stages pasted multi-line links with YouTube thumbnails, warns on invalid links, allows removal, and submits batch', () => {
    render(<WatchTogetherForm onClose={vi.fn()} variant="modal" />);

    const input = screen.getByLabelText('Video link');
    fireEvent.change(input, {
      target: {
        value: [
          'https://youtu.be/11111111111',
          'https://www.netflix.com/watch/80100172',
          'https://www.youtube.com/watch?v=22222222222',
          'https://www.youtube.com/shorts/33333333333',
        ].join('\n'),
      },
    });

    // 3 valid links staged with thumbnails + 1 invalid/protected link ignored warning.
    expect(screen.getByText('3 videos selected')).toBeInTheDocument();
    expect(screen.getByText('1 invalid or protected link was ignored.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start queue (3 videos)' })).toBeInTheDocument();

    const imgs = document.querySelectorAll('img');
    expect(Array.from(imgs).map((img) => img.getAttribute('src'))).toEqual([
      'https://i.ytimg.com/vi/11111111111/mqdefault.jpg',
      'https://i.ytimg.com/vi/22222222222/mqdefault.jpg',
      'https://i.ytimg.com/vi/33333333333/mqdefault.jpg',
    ]);

    // Remove the middle link and submit the remaining 2 links in batch.
    const removeButtons = screen.getAllByRole('button', { name: 'Remove link' });
    expect(removeButtons).toHaveLength(3);
    fireEvent.click(removeButtons[1]!);

    expect(screen.getByText('2 videos selected')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Start queue (2 videos)' }));

    expect(startWatchPartyMock).toHaveBeenCalledTimes(1);
    expect(startWatchPartyMock).toHaveBeenCalledWith(
      ['https://youtu.be/11111111111', 'https://www.youtube.com/shorts/33333333333'],
      undefined,
      undefined,
    );
  });

  it('supports building a selection via "+ Add to list" and adding a batch to an active queue', () => {
    useWatchPartyStore.setState({ current: { origin: '', channelId: 'vc-1', session: runningSession() } });
    render(<WatchTogetherForm onClose={vi.fn()} variant="modal" />);

    const input = screen.getByLabelText('Video link');
    fireEvent.change(input, { target: { value: 'https://youtu.be/aaaaaaaaaaa' } });
    fireEvent.click(screen.getByRole('button', { name: /Add to list/ }));

    fireEvent.change(input, { target: { value: 'https://youtu.be/bbbbbbbbbbb' } });
    fireEvent.click(screen.getByRole('button', { name: /Add to list/ }));

    expect(screen.getByText('2 videos selected')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add 2 videos to queue' }));

    expect(addToWatchPartyQueueMock).toHaveBeenCalledTimes(1);
    expect(addToWatchPartyQueueMock).toHaveBeenCalledWith(
      ['https://youtu.be/aaaaaaaaaaa', 'https://youtu.be/bbbbbbbbbbb'],
      undefined,
      { importPlaylist: true },
    );
  });
});

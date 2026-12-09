import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MemberWithUser, User, WatchPartyQueueItem } from '@backspace/shared';

const {
  addToWatchPartyQueueMock,
  removeFromWatchPartyQueueMock,
  reorderWatchPartyQueueMock,
  clearWatchPartyQueueMock,
  selectWatchPartyItemMock,
} = vi.hoisted(() => ({
  addToWatchPartyQueueMock: vi.fn(() => true),
  removeFromWatchPartyQueueMock: vi.fn(() => true),
  reorderWatchPartyQueueMock: vi.fn(() => true),
  clearWatchPartyQueueMock: vi.fn(() => true),
  selectWatchPartyItemMock: vi.fn(() => true),
}));

vi.mock('../../../audio/AudioManager', () => ({
  AudioManager: { getInstance: () => ({}) },
}));

vi.mock('../../../utils/watchPartyCommands', () => ({
  addToWatchPartyQueue: (...args: unknown[]) => addToWatchPartyQueueMock(...args),
  removeFromWatchPartyQueue: (...args: unknown[]) => removeFromWatchPartyQueueMock(...args),
  reorderWatchPartyQueue: (...args: unknown[]) => reorderWatchPartyQueueMock(...args),
  clearWatchPartyQueue: () => clearWatchPartyQueueMock(),
  selectWatchPartyItem: (...args: unknown[]) => selectWatchPartyItemMock(...args),
}));

import { WatchPartyPlaylistPanel } from './WatchPartyPlaylistPanel';
import { useAuthStore } from '../../../stores/authStore';
import { useSpaceStore } from '../../../stores/spaceStore';
import { useWatchPartyStore } from '../../../stores/watchPartyStore';

function makeUser(id: string, username: string, displayName: string): User {
  return {
    id,
    username,
    displayName,
    avatar: null,
    banner: null,
    accentColor: null,
    avatarColor: 'sky',
    bio: null,
    status: 'online',
    customStatus: null,
    isAdmin: false,
    createdAt: 1,
    homeInstance: null,
    homeUserId: null,
    replicatedInstances: [],
  };
}

function makeMember(spaceId: string, user: User): MemberWithUser {
  return {
    spaceId,
    userId: user.id,
    nickname: null,
    joinedAt: 1,
    user,
    roles: [],
  };
}

const lucas = makeUser('u-lucas', 'lucas', 'Lucas');
const alex = makeUser('u-alex', 'alex', 'Alex');

const collaborativeItems: WatchPartyQueueItem[] = [
  {
    id: 'item-1',
    source: { kind: 'youtube', url: 'https://www.youtube.com/watch?v=11111111111', title: 'Lofi Study Beats' },
    addedBy: 'u-lucas',
    addedByName: 'Lucas',
  },
  {
    id: 'item-2',
    source: { kind: 'youtube', url: 'https://www.youtube.com/watch?v=22222222222', title: 'Jazz Rain' },
    addedBy: 'u-alex',
    addedByName: 'Alex',
  },
  {
    id: 'item-3',
    source: { kind: 'youtube', url: 'https://www.youtube.com/watch?v=33333333333', title: 'Anime OST Mix' },
    addedBy: 'u-lucas',
    addedByName: 'Lucas',
  },
];

beforeEach(() => {
  addToWatchPartyQueueMock.mockReset().mockReturnValue(true);
  removeFromWatchPartyQueueMock.mockReset().mockReturnValue(true);
  reorderWatchPartyQueueMock.mockReset().mockReturnValue(true);
  clearWatchPartyQueueMock.mockReset().mockReturnValue(true);
  selectWatchPartyItemMock.mockReset().mockReturnValue(true);

  useWatchPartyStore.getState().reset();
  useAuthStore.setState({ user: lucas });
  useSpaceStore.setState({
    spaces: [{
      id: 'sp-1',
      name: 'Global',
      description: null,
      icon: null,
      banner: null,
      ownerId: 'u-lucas',
      createdAt: 1,
      origin: '',
      accentColor: null,
      isHome: true,
    } as never],
    members: [makeMember('sp-1', lucas), makeMember('sp-1', alex)],
    channelToSpaceMap: new Map([['vc-1', 'sp-1']]),
    channelOriginMap: new Map([['vc-1', '']]),
    dmChannels: [],
    dmAlternatives: new Map(),
  });
});

describe('WatchPartyPlaylistPanel collaborative attribution & multi-link batch add', () => {
  it('shows contributor name, avatar, self tag, summary, and filters between All and Mine', () => {
    render(
      <WatchPartyPlaylistPanel
        channelId="vc-1"
        items={collaborativeItems}
        currentIndex={0}
        isPlaying={true}
        activePlayerTitle={null}
        onSelectItem={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByText('2 people contributing')).toBeInTheDocument();
    expect(screen.getByText('Lofi Study Beats')).toBeInTheDocument();
    expect(screen.getByText('Jazz Rain')).toBeInTheDocument();
    expect(screen.getByText('Anime OST Mix')).toBeInTheDocument();

    // Both Lucas and Alex are attributed; Lucas rows get the "You" badge.
    expect(screen.getAllByText('Lucas').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('Alex')).toBeInTheDocument();
    expect(screen.getAllByText('You')).toHaveLength(2);

    // Filter to Mine (2): hides Alex's pick, keeps Lucas's 2 picks.
    fireEvent.click(screen.getByRole('button', { name: 'Mine (2)' }));
    expect(screen.getByText('Lofi Study Beats')).toBeInTheDocument();
    expect(screen.getByText('Anime OST Mix')).toBeInTheDocument();
    expect(screen.queryByText('Jazz Rain')).not.toBeInTheDocument();

    // Switch back to All (3): Alex's pick returns.
    fireEvent.click(screen.getByRole('button', { name: 'All (3)' }));
    expect(screen.getByText('Jazz Rain')).toBeInTheDocument();
  });

  it('automatically resets the Mine filter when only one contributor remains so the queue never dead-ends', () => {
    const { rerender } = render(
      <WatchPartyPlaylistPanel
        channelId="vc-1"
        items={collaborativeItems}
        currentIndex={0}
        isPlaying={true}
        activePlayerTitle={null}
        onSelectItem={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    // User filters to "Mine" while 2 contributors exist.
    fireEvent.click(screen.getByRole('button', { name: 'Mine (2)' }));
    expect(screen.queryByText('Jazz Rain')).not.toBeInTheDocument();

    // All of Lucas's items are removed, leaving only Alex's item (1 contributor).
    const onlyAlex = collaborativeItems.filter((item) => item.addedBy === 'u-alex');
    rerender(
      <WatchPartyPlaylistPanel
        channelId="vc-1"
        items={onlyAlex}
        currentIndex={0}
        isPlaying={true}
        activePlayerTitle={null}
        onSelectItem={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    // Filter pills disappear, and Alex's item is immediately visible (no emptyMine dead-end).
    expect(screen.queryByRole('button', { name: /Mine/ })).not.toBeInTheDocument();
    expect(screen.queryByText("You haven't added any videos yet.")).not.toBeInTheDocument();
    expect(screen.getByText('Jazz Rain')).toBeInTheDocument();

    // Re-adding a second contributor returns with "All" selected cleanly.
    rerender(
      <WatchPartyPlaylistPanel
        channelId="vc-1"
        items={collaborativeItems}
        currentIndex={0}
        isPlaying={true}
        activePlayerTitle={null}
        onSelectItem={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: 'All (3)' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Jazz Rain')).toBeInTheDocument();
  });

  it('stages pasted multi-line links inside the panel, removes one, and submits the remaining batch', () => {
    render(
      <WatchPartyPlaylistPanel
        channelId="vc-1"
        items={collaborativeItems}
        currentIndex={0}
        isPlaying={true}
        activePlayerTitle={null}
        onSelectItem={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    const input = screen.getByPlaceholderText('Paste 1 or more links (one per line)…');
    fireEvent.change(input, {
      target: {
        value: [
          'https://youtu.be/aaaaaaaaaaa',
          'https://youtu.be/bbbbbbbbbbb',
          'https://youtu.be/ccccccccccc',
        ].join('\n'),
      },
    });

    expect(screen.getByText('3 videos selected')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add (3)' })).toBeInTheDocument();

    const removeDraftButtons = screen.getAllByRole('button', { name: 'Remove link' });
    expect(removeDraftButtons).toHaveLength(3);
    fireEvent.click(removeDraftButtons[0]!);

    expect(screen.getByText('2 videos selected')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add (2)' }));

    expect(addToWatchPartyQueueMock).toHaveBeenCalledTimes(1);
    expect(addToWatchPartyQueueMock).toHaveBeenCalledWith(
      ['https://youtu.be/bbbbbbbbbbb', 'https://youtu.be/ccccccccccc'],
      undefined,
      { importPlaylist: true },
    );
  });
});

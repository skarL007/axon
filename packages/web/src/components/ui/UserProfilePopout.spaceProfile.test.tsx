import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { MemberWithUser, User } from '@backspace/shared';

// Reached transitively via spaceStore -> chatStore -> useWebSocket -> voiceStore.
vi.mock('../../audio/AudioManager', () => ({
  AudioManager: {
    getInstance: vi.fn().mockReturnValue({ setOutputDevice: vi.fn(), setVolume: vi.fn() }),
  },
}));
vi.mock('../../utils/mutuals', () => ({
  loadFederatedMutuals: vi.fn().mockResolvedValue({ mutualFriends: [], mutualSpaces: [] }),
}));

import { UserProfilePopout } from './UserProfilePopout';
import { useSpaceStore, type TaggedSpace } from '../../stores/spaceStore';

const SPACE_ID = 'space-1';
const SPACE: TaggedSpace = {
  id: SPACE_ID, name: 'Aether Drift', icon: null, banner: null, avatarColor: 'lavender',
  ownerId: 'u-owner', inviteCode: null, visibility: 'public', directoryListed: false,
  description: '', createdAt: 1, _instanceOrigin: '',
};

const MIRA: User = {
  id: 'mira', username: 'mira', displayName: 'Mira', avatar: null, banner: null,
  accentColor: null, avatarColor: null, bio: 'Main bio', status: 'online', customStatus: null,
  isAdmin: false, createdAt: 1, homeInstance: null, homeUserId: null, replicatedInstances: [],
};

function memberRow(profile: Partial<Pick<MemberWithUser, 'nickname' | 'avatar' | 'bio'>>): MemberWithUser {
  return { spaceId: SPACE_ID, userId: MIRA.id, nickname: null, avatar: null, bio: null, joinedAt: 1, user: MIRA, roles: [], ...profile };
}

const anchor = { top: 100, left: 100, right: 140, bottom: 140, width: 40, height: 40 };

function renderCard(member: { spaceId: string; userId: string } | null) {
  render(
    <MemoryRouter>
      <UserProfilePopout user={MIRA} member={member} onClose={() => {}} anchor={anchor} />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  useSpaceStore.setState({
    spaces: [SPACE],
    currentSpaceId: SPACE_ID,
    members: [memberRow({ nickname: 'Captain Mira', bio: 'Space bio' })],
  });
});

describe('UserProfilePopout: per-space profile', () => {
  it('opened from the space, shows the space profile with a hint that switches to the main one', () => {
    renderCard({ spaceId: SPACE_ID, userId: MIRA.id });
    expect(screen.getAllByText('Captain Mira').length).toBeGreaterThan(0);
    expect(screen.getByText('Space bio')).toBeTruthy();
    const hint = screen.getByTestId('space-profile-hint');
    expect(hint.textContent).toContain('Space profile');

    fireEvent.click(screen.getByRole('button', { name: 'View main profile' }));
    expect(screen.queryByText('Captain Mira')).toBeNull();
    expect(screen.getAllByText('Mira').length).toBeGreaterThan(0);
    expect(screen.getByText('Main bio')).toBeTruthy();
    expect(screen.getByTestId('space-profile-hint').textContent).toContain('Main profile');

    fireEvent.click(screen.getByRole('button', { name: 'View space profile' }));
    expect(screen.getAllByText('Captain Mira').length).toBeGreaterThan(0);
  });

  it('opened outside a space (DMs, friends), shows the main profile and no hint', () => {
    renderCard(null);
    expect(screen.queryByText('Captain Mira')).toBeNull();
    expect(screen.getByText('Main bio')).toBeTruthy();
    expect(screen.queryByTestId('space-profile-hint')).toBeNull();
  });

  it('shows no hint for a member without a per-space profile', () => {
    useSpaceStore.setState({ members: [memberRow({})] });
    renderCard({ spaceId: SPACE_ID, userId: MIRA.id });
    expect(screen.queryByTestId('space-profile-hint')).toBeNull();
    expect(screen.getByText('Main bio')).toBeTruthy();
  });
});

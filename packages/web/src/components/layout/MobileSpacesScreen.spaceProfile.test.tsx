import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Space, User } from '@backspace/shared';
import { useAuthStore } from '../../stores/authStore';
import { useContextMenuStore } from '../../stores/contextMenuStore';
import { useSpaceStore, type TaggedSpace } from '../../stores/spaceStore';
import { useUIStore } from '../../stores/uiStore';
import { MobileSpacesScreen } from './MobileSpacesScreen';

vi.mock('../events/SpaceEventsButton', () => ({ SpaceEventsButton: () => null }));
vi.mock('../events/VoiceChannelEventBadge', () => ({ VoiceChannelEventBadge: () => null }));
vi.mock('../../audio/AudioManager', () => ({
  AudioManager: {
    getInstance: vi.fn().mockReturnValue({
      setOutputDevice: vi.fn(),
      setVolume: vi.fn(),
    }),
  },
}));

const memberUser: User = {
  id: 'u-member',
  username: 'alex',
  displayName: 'Alex',
  avatar: null,
  banner: null,
  accentColor: null,
  avatarColor: null,
  bio: null,
  status: 'online',
  customStatus: null,
  isAdmin: false,
  createdAt: 1,
  homeInstance: null,
  homeUserId: null,
  replicatedInstances: [],
};

function makeSpace(id: string, name: string): TaggedSpace {
  return {
    id,
    name,
    ownerId: 'u-owner',
    icon: null,
    banner: null,
    avatarColor: null,
    visibility: 'private',
    description: null,
    directoryListed: false,
    createdAt: 1,
  } as Space as TaggedSpace;
}

const spaceA = makeSpace('space-a', 'Cinema');
const spaceB = makeSpace('space-b', 'Study');

beforeEach(() => {
  useAuthStore.setState({ user: memberUser });
  useUIStore.setState({ isMobile: true, activeModal: null, modalData: {} });
  useContextMenuStore.setState({ menu: null });
  useSpaceStore.setState({
    spaces: [spaceA, spaceB],
    currentSpaceId: spaceA.id,
    lastSelectedSpaceId: spaceA.id,
    channels: [],
    categories: [],
    members: [],
    folders: [],
    spaceLayout: null,
    // Regular member: no MANAGE_SPACE permission bit.
    spacePermissions: new Map([[spaceA.id, '0'], [spaceB.id, '0']]),
    channelPermissions: new Map(),
    channelToSpaceMap: new Map(),
    loadedSpaceIds: new Set([spaceA.id, spaceB.id]),
    loadingSpaceId: null,
    loadSpaceDetail: vi.fn().mockResolvedValue(undefined),
  });
});

afterEach(() => {
  useUIStore.setState({ isMobile: false, activeModal: null, modalData: {} });
  useContextMenuStore.setState({ menu: null });
  useAuthStore.setState({ user: null });
});

describe('MobileSpacesScreen direct space profile access', () => {
  it('exposes a direct space profile button in the mobile header even for non-admin members', () => {
    render(
      <MemoryRouter>
        <MobileSpacesScreen />
      </MemoryRouter>,
    );

    const editProfileBtn = screen.getByRole('button', { name: /edit space profile|editar perfil no espaço/i });
    fireEvent.click(editProfileBtn);

    const ui = useUIStore.getState();
    expect(ui.activeModal).toBe('spaceSettings');
    expect(ui.modalData).toEqual({ tab: 'profile' });
  });

  it('includes edit-space-profile in the mobile space strip context menu and switches space before opening', () => {
    render(
      <MemoryRouter>
        <MobileSpacesScreen />
      </MemoryRouter>,
    );

    const spaceBBtn = screen.getByRole('button', { name: 'Study' });
    fireEvent.contextMenu(spaceBBtn);

    const menuItems = useContextMenuStore.getState().menu?.items ?? [];
    const profileAction = menuItems.find((item) => item.type === 'action' && item.key === 'edit-space-profile');
    expect(profileAction).toBeDefined();
    if (profileAction && profileAction.type === 'action') {
      profileAction.onClick();
    }

    expect(useSpaceStore.getState().currentSpaceId).toBe(spaceB.id);
    expect(useUIStore.getState().activeModal).toBe('spaceSettings');
    expect(useUIStore.getState().modalData).toEqual({ tab: 'profile' });
  });
});

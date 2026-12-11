import { describe, it, expect, vi, beforeEach } from 'vitest';

// Stub AudioManager to avoid AudioWorkletNode reference error in jsdom.
// Reached transitively via the stores.
vi.mock('../../audio/AudioManager', () => ({
  AudioManager: {
    getInstance: vi.fn().mockReturnValue({
      setOutputDevice: vi.fn(),
      setVolume: vi.fn(),
    }),
  },
}));

import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { useAuthStore } from '../../stores/authStore';
import { useChatStore } from '../../stores/chatStore';
import { useSpaceStore } from '../../stores/spaceStore';
import { useUIStore } from '../../stores/uiStore';
import { SpaceSidebar } from './SpaceSidebar';

function renderAt(pathname: string) {
  return render(
    <MemoryRouter initialEntries={[pathname]}>
      <SpaceSidebar />
    </MemoryRouter>,
  );
}

function railButton(name: string): HTMLElement {
  return screen.getByTitle(name);
}

beforeEach(() => {
  useAuthStore.setState({ user: null });
  useChatStore.setState({ currentChannelId: null });
  useSpaceStore.setState({ spaces: [], currentSpaceId: null, channels: [], dmChannels: [], folders: [], spaceLayout: [] });
  useUIStore.setState({ showDms: false });
});

describe('SpaceSidebar @me item', () => {
  it('is active on /backspace, which is reached from the DM sidebar', () => {
    renderAt('/backspace');
    expect(railButton('Direct Messages')).toHaveAttribute('aria-current', 'page');
    expect(railButton('Explore Spaces')).not.toHaveAttribute('aria-current');
  });

  it('is not active on /explore, where the Explore action is', () => {
    renderAt('/explore');
    expect(railButton('Direct Messages')).not.toHaveAttribute('aria-current');
    expect(railButton('Explore Spaces')).toHaveAttribute('aria-current', 'page');
  });

  it('is active on the DM home', () => {
    useUIStore.setState({ showDms: true });
    renderAt('/channels/@me');
    expect(railButton('Direct Messages')).toHaveAttribute('aria-current', 'page');
  });

  it('shows the 1-click Admin Panel shortcut strictly to admin accounts', () => {
    useAuthStore.setState({
      user: {
        id: 'u-member',
        username: 'member',
        isAdmin: false,
        createdAt: 1,
        status: 'online',
      } as never,
    });
    const { rerender } = renderAt('/channels/@me');
    expect(screen.queryByTitle('Instance Admin Panel')).toBeNull();

    useAuthStore.setState({
      user: {
        id: 'u-admin',
        username: 'admin',
        isAdmin: true,
        createdAt: 1,
        status: 'online',
      } as never,
    });
    rerender(
      <MemoryRouter initialEntries={['/channels/@me']}>
        <SpaceSidebar />
      </MemoryRouter>,
    );
    const adminBtn = railButton('Instance Admin Panel');
    fireEvent.click(adminBtn);
    expect(useUIStore.getState().activeModal).toBe('userSettings');
    expect(useUIStore.getState().modalData).toEqual({ tab: 'instance' });
  });
});

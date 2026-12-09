import { describe, it, expect, afterEach, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import type { User } from '@backspace/shared';

import { Avatar } from './Avatar';
import { AvatarDecorationOverlay } from './AvatarDecoration';
import { useMotionStore } from '../../stores/motionStore';

function makeUser(overrides: Partial<User> = {}): User {
  return {
    id: 'u-1', username: 'ada', displayName: 'Ada', avatar: null, banner: null,
    accentColor: null, avatarColor: null, bio: null, status: 'online',
    customStatus: null, isAdmin: false, createdAt: 0, homeInstance: null,
    homeUserId: null, replicatedInstances: [],
    ...overrides,
  };
}

function decorationOf(container: HTMLElement): HTMLElement | null {
  return container.querySelector('[data-avatar-decoration]');
}

afterEach(() => {
  act(() => useMotionStore.getState().setReducedMotion(false));
  vi.unstubAllGlobals();
});

describe('avatar decorations', () => {
  it('draws the overlay at 1.2× the avatar without changing its box', async () => {
    const { container } = render(<Avatar name="Ada" size={40} user={makeUser({ avatarDecoration: 'hearts' })} />);
    const avatar = container.querySelector('[data-avatar]') as HTMLElement;
    expect(avatar.style.width).toBe('40px');
    const overlay = decorationOf(container)!;
    expect(overlay.dataset.avatarDecoration).toBe('hearts');
    expect(overlay.getAttribute('aria-hidden')).toBe('true');
    // (48 - 40) / 2 = 4px on every side.
    expect(overlay.style.inset).toBe('-4px');
    // The artwork is a lazily loaded chunk.
    await vi.waitFor(() => expect(overlay.querySelector('svg')).not.toBeNull());
  });

  it('includes the ring in the decorated size', () => {
    const { container } = render(<Avatar name="Ada" size={80} ring={{ width: 4, color: '#000' }} user={makeUser({ avatarDecoration: 'crown' })} />);
    expect(decorationOf(container)!.style.inset).toBe('-8.8px');
  });

  it('draws nothing for small avatars, none, unknown ids or when turned off', () => {
    expect(decorationOf(render(<Avatar name="Ada" size={24} user={makeUser({ avatarDecoration: 'stars' })} />).container)).toBeNull();
    expect(decorationOf(render(<Avatar name="Ada" size={40} user={makeUser({ avatarDecoration: 'none' })} />).container)).toBeNull();
    expect(decorationOf(render(<Avatar name="Ada" size={40} user={makeUser()} />).container)).toBeNull();
    expect(decorationOf(render(<AvatarDecorationOverlay decoration="disco_ball" size={40} />).container)).toBeNull();
    expect(decorationOf(render(<Avatar name="Ada" size={40} decoration={false} user={makeUser({ avatarDecoration: 'stars' })} />).container)).toBeNull();
  });

  it('waits for hover in lists and plays where asked', () => {
    const list = render(<Avatar name="Ada" size={40} user={makeUser({ avatarDecoration: 'sakura' })} />);
    expect(decorationOf(list.container)!.dataset.decorationMotion).toBe('hover');
    const card = render(<Avatar name="Ada" size={80} decoration="always" user={makeUser({ avatarDecoration: 'sakura' })} />);
    expect(decorationOf(card.container)!.dataset.decorationMotion).toBe('always');
  });

  it('stops animating under the app reduced-motion setting', () => {
    const { container } = render(<Avatar name="Ada" size={80} decoration="always" user={makeUser({ avatarDecoration: 'flames' })} />);
    expect(decorationOf(container)!.dataset.decorationMotion).toBe('always');
    act(() => useMotionStore.getState().setReducedMotion(true));
    expect(decorationOf(container)!.dataset.decorationMotion).toBe('static');
  });

  it('stops animating under the system reduced-motion preference', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('prefers-reduced-motion'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const { container } = render(<Avatar name="Ada" size={80} decoration="always" user={makeUser({ avatarDecoration: 'aurora' })} />);
    expect(decorationOf(container)!.dataset.decorationMotion).toBe('static');
  });
});

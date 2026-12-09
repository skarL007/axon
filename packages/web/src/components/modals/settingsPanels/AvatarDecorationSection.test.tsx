import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AVATAR_DECORATIONS, type User } from '@backspace/shared';

import { AvatarDecorationSection } from './AvatarDecorationSection';

const user: User = {
  id: 'u-1', username: 'ada', displayName: 'Ada', avatar: null, banner: null,
  accentColor: null, avatarColor: null, bio: null, status: 'online',
  customStatus: null, isAdmin: false, createdAt: 0, homeInstance: null,
  homeUserId: null, replicatedInstances: [],
};

describe('AvatarDecorationSection', () => {
  it('offers every decoration as one radio group, each previewing the own avatar', () => {
    const { container } = render(<AvatarDecorationSection value="none" onChange={() => {}} user={user} />);
    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(AVATAR_DECORATIONS.length);
    expect(new Set(radios.map(r => r.getAttribute('name')))).toEqual(new Set(['avatar-decoration']));
    expect(screen.getByRole('radio', { name: 'None' })).toBeChecked();
    expect(screen.getByRole('group', { name: 'Avatar decoration' })).toBeInTheDocument();
    // One preview per option; "none" previews the bare avatar.
    expect(container.querySelectorAll('[data-decoration-option] [data-avatar]')).toHaveLength(AVATAR_DECORATIONS.length);
    expect(container.querySelectorAll('[data-avatar-decoration]')).toHaveLength(AVATAR_DECORATIONS.length - 1);
    expect(container.querySelector('[data-decoration-option="hearts"] [data-avatar-decoration="hearts"]')).not.toBeNull();
  });

  it('animates the selected preview and leaves the others for hover', () => {
    const { container } = render(<AvatarDecorationSection value="stars" onChange={() => {}} user={user} />);
    expect(screen.getByRole('radio', { name: 'Stars' })).toBeChecked();
    expect((container.querySelector('[data-avatar-decoration="stars"]') as HTMLElement).dataset.decorationMotion).toBe('always');
    expect((container.querySelector('[data-avatar-decoration="crown"]') as HTMLElement).dataset.decorationMotion).toBe('hover');
  });

  it('reports the choice by click and by keyboard', async () => {
    const onChange = vi.fn();
    render(<AvatarDecorationSection value="none" onChange={onChange} user={user} />);
    await userEvent.click(screen.getByRole('radio', { name: 'Cat ears' }));
    expect(onChange).toHaveBeenLastCalledWith('cat_ears');

    screen.getByRole('radio', { name: 'Pixel frame' }).focus();
    await userEvent.keyboard(' ');
    expect(onChange).toHaveBeenLastCalledWith('pixel_frame');
  });
});

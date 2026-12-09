import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { MemberWithUser, SetSpaceAvatarRequest, UpdateSpaceProfileRequest, User } from '@backspace/shared';

// Stub AudioManager to avoid an AudioWorkletNode reference error in jsdom.
// Reached transitively via spaceStore -> chatStore -> useWebSocket -> voiceStore.
vi.mock('../../../audio/AudioManager', () => ({
  AudioManager: {
    getInstance: vi.fn().mockReturnValue({ setOutputDevice: vi.fn(), setVolume: vi.fn() }),
  },
}));

const updateMyProfile = vi.fn<(spaceId: string, body: UpdateSpaceProfileRequest) => Promise<MemberWithUser>>();
const setMyAvatar = vi.fn<(spaceId: string, body: SetSpaceAvatarRequest) => Promise<MemberWithUser>>();
const removeMyAvatar = vi.fn<(spaceId: string) => Promise<MemberWithUser>>();

vi.mock('../../../utils/crossStoreResolvers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../utils/crossStoreResolvers')>();
  return {
    ...actual,
    getApiForOrigin: () => ({
      spaces: { updateMyProfile, setMyAvatar, removeMyAvatar },
      uploads: { url: (filename: string) => `/api/uploads/${filename}` },
    }),
  };
});

const startUpload = vi.fn<(file: File, opts: { tray: boolean; origin?: string }) => Promise<string>>();
vi.mock('../../../utils/waitForTransfer', () => ({
  waitForTransferAttachment: vi.fn().mockResolvedValue({ attachmentId: 'att-1', filename: 'up.gif' }),
}));

import { SpaceProfilePanel } from './SpaceProfilePanel';
import { useSpaceStore, type TaggedSpace } from '../../../stores/spaceStore';
import { useAuthStore } from '../../../stores/authStore';
import { useTransferStore } from '../../../stores/transferStore';

const SPACE: TaggedSpace = {
  id: 'space-1', name: 'Aether Drift', icon: null, banner: null, avatarColor: 'lavender', ownerId: 'other',
  inviteCode: null, visibility: 'public', directoryListed: false, description: '', createdAt: 1, _instanceOrigin: '',
};

const ME: User = {
  id: 'me', username: 'alice', displayName: 'Alice', avatar: null, banner: null, accentColor: null,
  avatarColor: null, bio: 'Main bio', status: 'online', customStatus: null, isAdmin: false, createdAt: 1,
  homeInstance: null, homeUserId: null, replicatedInstances: [],
};

function row(profile: Partial<Pick<MemberWithUser, 'nickname' | 'avatar' | 'bio'>> = {}): MemberWithUser {
  return { spaceId: SPACE.id, userId: ME.id, nickname: null, avatar: null, bio: null, joinedAt: 1, user: ME, roles: [], ...profile };
}

function myRow(): MemberWithUser | undefined {
  return useSpaceStore.getState().members.find((m) => m.userId === ME.id);
}

beforeEach(() => {
  useAuthStore.setState({ user: ME });
  useSpaceStore.setState({ spaces: [SPACE], currentSpaceId: SPACE.id, members: [row()] });
  updateMyProfile.mockReset();
  setMyAvatar.mockReset();
  removeMyAvatar.mockReset();
  startUpload.mockReset().mockResolvedValue('tid-1');
  useTransferStore.setState({ startUpload } as unknown as Partial<ReturnType<typeof useTransferStore.getState>>);
});

describe('SpaceProfilePanel', () => {
  it('labels its fields and previews the nickname live, falling back to the main profile', () => {
    render(<SpaceProfilePanel spaceId={SPACE.id} />);
    const nickname = screen.getByLabelText('Nickname') as HTMLInputElement;
    expect(nickname.placeholder).toBe('Uses your display name: Alice');
    expect(nickname.maxLength).toBe(32);
    expect((screen.getByLabelText('About me') as HTMLTextAreaElement).maxLength).toBe(190);
    expect(screen.getByTestId('space-profile-preview-name').textContent).toBe('Alice');
    expect(screen.getByTestId('space-profile-preview-bio').textContent).toBe('Main bio');

    fireEvent.change(nickname, { target: { value: 'Captain' } });
    expect(screen.getByTestId('space-profile-preview-name').textContent).toBe('Captain');
    expect(screen.getByText('Using your main avatar')).toBeInTheDocument();
  });

  it('saves only the changed fields, trimmed, and applies the returned member', async () => {
    updateMyProfile.mockResolvedValue(row({ nickname: 'Captain' }));
    render(<SpaceProfilePanel spaceId={SPACE.id} />);
    const save = screen.getByRole('button', { name: 'Save changes' });
    expect(save).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Nickname'), { target: { value: '  Captain  ' } });
    expect(save).toBeEnabled();
    fireEvent.click(save);

    await waitFor(() => expect(myRow()?.nickname).toBe('Captain'));
    expect(updateMyProfile).toHaveBeenCalledWith(SPACE.id, { nickname: 'Captain' });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled());
  });

  it('resets to the main profile by sending nulls', async () => {
    useSpaceStore.setState({ members: [row({ nickname: 'Captain', bio: 'Space bio' })] });
    updateMyProfile.mockResolvedValue(row());
    render(<SpaceProfilePanel spaceId={SPACE.id} />);
    expect((screen.getByLabelText('Nickname') as HTMLInputElement).value).toBe('Captain');

    fireEvent.click(screen.getByRole('button', { name: 'Reset to main profile' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(updateMyProfile).toHaveBeenCalledWith(SPACE.id, { nickname: null, bio: null }));
    await waitFor(() => expect(myRow()?.nickname).toBeNull());
  });

  it('shows the server error', async () => {
    updateMyProfile.mockRejectedValue(Object.assign(new Error('nickname_too_long'), { code: 'nickname_too_long', status: 400 }));
    render(<SpaceProfilePanel spaceId={SPACE.id} />);
    fireEvent.change(screen.getByLabelText('Nickname'), { target: { value: 'Captain' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });

  it('uploads a GIF straight to the space (no crop) and sets it as the space avatar', async () => {
    setMyAvatar.mockResolvedValue(row({ avatar: 'up.gif' }));
    render(<SpaceProfilePanel spaceId={SPACE.id} />);
    const gif = new File([new Uint8Array([71, 73, 70])], 'wave.gif', { type: 'image/gif' });
    fireEvent.change(screen.getByTestId('space-profile-avatar-input'), { target: { files: [gif] } });

    await waitFor(() => expect(setMyAvatar).toHaveBeenCalledWith(SPACE.id, { attachmentId: 'att-1' }));
    expect(startUpload).toHaveBeenCalledWith(expect.any(File), { tray: false, origin: undefined });
    await waitFor(() => expect(myRow()?.avatar).toBe('up.gif'));
    expect(await screen.findByRole('button', { name: 'Remove avatar' })).toBeInTheDocument();
  });

  it('removes the space avatar', async () => {
    useSpaceStore.setState({ members: [row({ avatar: 'space.png' })] });
    removeMyAvatar.mockResolvedValue(row());
    render(<SpaceProfilePanel spaceId={SPACE.id} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove avatar' }));
    await waitFor(() => expect(removeMyAvatar).toHaveBeenCalledWith(SPACE.id));
    await waitFor(() => expect(myRow()?.avatar).toBeNull());
    expect(await screen.findByText('Using your main avatar')).toBeInTheDocument();
  });

  it('renders nothing for a space the caller is not a loaded member of', () => {
    useSpaceStore.setState({ members: [] });
    const { container } = render(<SpaceProfilePanel spaceId={SPACE.id} />);
    expect(container.innerHTML).toBe('');
  });
});

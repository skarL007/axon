import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { SpaceEmoji } from '@backspace/shared';
import { PermissionBits } from '../../../utils/permissions';

// Stub AudioManager to avoid an AudioWorkletNode reference error in jsdom.
// Reached transitively via spaceStore -> chatStore -> useWebSocket -> voiceStore.
vi.mock('../../../audio/AudioManager', () => ({
  AudioManager: {
    getInstance: vi.fn().mockReturnValue({ setOutputDevice: vi.fn(), setVolume: vi.fn() }),
  },
}));

const list = vi.fn<(spaceId: string) => Promise<SpaceEmoji[]>>();
const rename = vi.fn<(spaceId: string, emojiId: string, body: { name: string }) => Promise<SpaceEmoji>>();
const remove = vi.fn<(spaceId: string, emojiId: string) => Promise<void>>();

vi.mock('../../../utils/crossStoreResolvers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../utils/crossStoreResolvers')>();
  return {
    ...actual,
    getApiForOrigin: () => ({
      emojis: { list, rename, delete: remove, listMine: () => Promise.resolve([]) },
      uploads: { url: (filename: string) => `/api/uploads/${filename}` },
    }),
  };
});

import { EmojiPanel, emojiNameFromFileName } from './EmojiPanel';
import { useSpaceStore, type TaggedSpace } from '../../../stores/spaceStore';
import { resetEmojiStoreForTests, useEmojiStore } from '../../../stores/emojiStore';

const space: TaggedSpace = {
  id: 'space-1', name: 'Aether Drift', icon: null, banner: null, avatarColor: 'lavender', ownerId: 'user-1',
  inviteCode: null, visibility: 'public', directoryListed: false, description: '', createdAt: 1, _instanceOrigin: '',
};

function emoji(id: string, name: string): SpaceEmoji {
  return { id, spaceId: 'space-1', name, animated: false, filename: `emoji-${id}.webp`, createdBy: null, createdAt: Number(id), updatedAt: Number(id) };
}

function setPermissions(bits: bigint): void {
  useSpaceStore.setState({ spaces: [space], spacePermissions: new Map([['space-1', String(bits)]]) });
}

beforeEach(() => {
  resetEmojiStoreForTests();
  list.mockReset().mockResolvedValue([emoji('1', 'blob'), emoji('2', 'wave')]);
  rename.mockReset();
  remove.mockReset().mockResolvedValue(undefined);
});

describe('EmojiPanel', () => {
  it('shows the space emoji read-only to a member without MANAGE_EMOJIS', async () => {
    setPermissions(PermissionBits.VIEW_CHANNEL);
    render(<EmojiPanel spaceId="space-1" />);
    expect(await screen.findByRole('img', { name: ':blob:' })).toBeInTheDocument();
    expect(screen.getByText(':wave:')).toBeInTheDocument();
    expect(screen.getByText('2 / 200')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: /delete/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /choose image/i })).toBeNull();
  });

  it('lets a manager rename and delete, with a confirm step', async () => {
    setPermissions(PermissionBits.MANAGE_EMOJIS);
    rename.mockResolvedValue({ ...emoji('1', 'blobby'), updatedAt: 5 });
    render(<EmojiPanel spaceId="space-1" />);
    expect(await screen.findByRole('button', { name: /choose image/i })).toBeInTheDocument();

    const nameInput = screen.getByRole('textbox', { name: 'Name of :blob:' });
    fireEvent.change(nameInput, { target: { value: 'blobby' } });
    await act(async () => { fireEvent.blur(nameInput); });
    expect(rename).toHaveBeenCalledWith('space-1', '1', { name: 'blobby' });
    expect(useEmojiStore.getState().byOrigin['']?.emojis.find((e) => e.id === '1')?.name).toBe('blobby');

    const deleteButton = screen.getByRole('button', { name: 'Delete :wave:' });
    fireEvent.click(deleteButton);
    expect(remove).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Delete?' })); });
    expect(remove).toHaveBeenCalledWith('space-1', '2');
    expect(screen.queryByText(':wave:')).toBeNull();
  });

  it('refuses a rename that clashes with another emoji, ignoring case', async () => {
    setPermissions(PermissionBits.MANAGE_EMOJIS);
    render(<EmojiPanel spaceId="space-1" />);
    const nameInput = await screen.findByRole('textbox', { name: 'Name of :blob:' });
    fireEvent.change(nameInput, { target: { value: 'WAVE' } });
    await act(async () => { fireEvent.blur(nameInput); });
    expect(rename).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('WAVE');
  });

  it('derives a usable name from a file name', () => {
    expect(emojiNameFromFileName('party blob!.png')).toBe('party_blob');
    expect(emojiNameFromFileName('x.gif')).toBe('');
    expect(emojiNameFromFileName(`${'a'.repeat(40)}.webp`)).toHaveLength(32);
  });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { SoundboardSound, WatchPartySession } from '@backspace/shared';

const requestSoundboardPlay = vi.fn();
const startWatchParty = vi.fn<(url: string, title?: string) => boolean>(() => true);
const stopWatchParty = vi.fn(() => true);

vi.mock('../../audio/AudioManager', () => ({
  AudioManager: { getInstance: () => ({}) },
}));

vi.mock('../../utils/soundboardPlayback', () => ({
  requestSoundboardPlay: (...args: unknown[]) => requestSoundboardPlay(...args),
}));

vi.mock('../../utils/watchPartyCommands', () => ({
  startWatchParty: (url: string, title?: string) => startWatchParty(url, title),
  stopWatchParty: () => stopWatchParty(),
}));

import { MobileVoiceMoreSheet } from './MobileVoiceMoreSheet';
import { useSoundboardStore, soundboardKey, resetSoundboardStoreForTests } from '../../stores/soundboardStore';
import { useSpaceStore } from '../../stores/spaceStore';
import { useVoiceStore } from '../../stores/voiceStore';
import { useUIStore } from '../../stores/uiStore';
import { useWatchPartyStore } from '../../stores/watchPartyStore';
import { PermissionBits } from '../../utils/permissions';

const SPACE = 'space-1';
const CHANNEL = 'chan-1';

function sound(i: number, name = `Sound ${i}`, emoji: string | null = '🔔'): SoundboardSound {
  return { id: `s${i}`, spaceId: SPACE, name, emoji, volume: 100, filename: `s${i}.ogg`, mimetype: 'audio/ogg', size: 1, durationMs: 500, createdBy: null, createdAt: i, updatedAt: i };
}

function seedSounds(sounds: SoundboardSound[]): void {
  useSoundboardStore.setState({ bySpace: { [soundboardKey('', SPACE)]: { status: 'loaded', sounds } } });
}

function session(id: string): WatchPartySession {
  return {
    sessionId: id,
    channelId: CHANNEL,
    source: { kind: 'youtube', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
    startedBy: 'u1',
    isPlaying: true,
    positionSec: 0,
    playbackRate: 1,
    updatedAt: 0,
  };
}

function inSpaceChannel(perms: { speak?: boolean; manage?: boolean } = {}): void {
  const speak = perms.speak ?? true;
  useVoiceStore.setState({
    currentVoiceChannelId: CHANNEL,
    activeDmCall: null,
    soundboardMuted: false,
    spaceMutedUserIds: new Set(),
    permissionMutedUserIds: new Set(),
  });
  useSpaceStore.setState({
    currentSpaceId: SPACE,
    channelToSpaceMap: new Map([[CHANNEL, SPACE]]),
    channelOriginMap: new Map(),
    channelPermissions: new Map([[CHANNEL, speak ? String(PermissionBits.SPEAK) : '0']]),
    spacePermissions: new Map([[SPACE, perms.manage ? String(PermissionBits.MANAGE_SOUNDBOARD) : '0']]),
  });
}

beforeEach(() => {
  requestSoundboardPlay.mockClear();
  startWatchParty.mockClear();
  stopWatchParty.mockClear();
  resetSoundboardStoreForTests();
  useWatchPartyStore.getState().reset();
  useUIStore.setState({ activeModal: null, modalData: {} });
  inSpaceChannel();
});

describe('MobileVoiceMoreSheet', () => {
  it('lists Watch together and Soundboard in a space voice channel', () => {
    render(<MobileVoiceMoreSheet onClose={vi.fn()} />);
    expect(screen.getByRole('dialog', { name: 'More' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Watch together/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Soundboard/ })).toBeInTheDocument();
  });

  it('offers neither extra in a DM call, as desktop does', () => {
    useVoiceStore.setState({ currentVoiceChannelId: 'dm-1', activeDmCall: { dmChannelId: '1' } });
    render(<MobileVoiceMoreSheet onClose={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /Watch together/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Soundboard/ })).not.toBeInTheDocument();
  });

  it('marks Watch together as running while a party plays', () => {
    useWatchPartyStore.setState({ current: { origin: '', channelId: CHANNEL, session: session('w1') } });
    render(<MobileVoiceMoreSheet onClose={vi.fn()} />);
    expect(screen.getByRole('button', { name: /Watch party options/ })).toHaveTextContent('A video is playing in this channel now');
  });

  it('opens the sound grid with large tiles and plays a sound on tap', () => {
    seedSounds([sound(1, 'Air horn', '📯')]);
    render(<MobileVoiceMoreSheet onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /Soundboard/ }));
    expect(screen.getByRole('dialog', { name: 'Soundboard' })).toBeInTheDocument();
    const tile = screen.getByRole('button', { name: 'Play Air horn' });
    expect(tile).toHaveClass('min-h-[88px]');
    fireEvent.click(tile);
    expect(requestSoundboardPlay).toHaveBeenCalledWith(expect.objectContaining({ id: 's1' }));
  });

  it('shows the cooldown in the sheet header and disables the tiles until it runs out', () => {
    vi.useFakeTimers();
    try {
      seedSounds([sound(1)]);
      useSoundboardStore.setState({ cooldownUntil: { '': Date.now() + 1500 } });
      render(<MobileVoiceMoreSheet onClose={vi.fn()} initialView="soundboard" />);
      expect(screen.getByRole('status')).toHaveTextContent('Wait 1.5 s');
      expect(screen.getByRole('button', { name: 'Play Sound 1' })).toBeDisabled();
      act(() => { vi.advanceTimersByTime(1600); });
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Play Sound 1' })).not.toBeDisabled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('disables the grid while the user may not speak', () => {
    inSpaceChannel({ speak: false });
    seedSounds([sound(1)]);
    render(<MobileVoiceMoreSheet onClose={vi.fn()} initialView="soundboard" />);
    expect(screen.getByRole('button', { name: 'Play Sound 1' })).toBeDisabled();
    expect(screen.getByText(/You cannot play sounds/)).toBeInTheDocument();
  });

  it('shows the empty state and sends a manager to Space Settings, closing the sheet', () => {
    inSpaceChannel({ manage: true });
    seedSounds([]);
    const onClose = vi.fn();
    render(<MobileVoiceMoreSheet onClose={onClose} initialView="soundboard" />);
    expect(screen.getByText('The sound booth is empty')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add sounds' }));
    expect(onClose).toHaveBeenCalled();
    expect(useUIStore.getState().activeModal).toBe('spaceSettings');
    expect(useUIStore.getState().modalData).toEqual({ tab: 'soundboard' });
  });

  it('opens the watch together form, explains a bad link and starts a party with a good one', () => {
    render(<MobileVoiceMoreSheet onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /Watch together/ }));
    expect(screen.getByRole('dialog', { name: 'Watch together' })).toBeInTheDocument();

    const link = screen.getByLabelText('Video link');
    fireEvent.change(link, { target: { value: 'not a link' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Enter an http or https link to a video.');
    expect(startWatchParty).not.toHaveBeenCalled();

    fireEvent.change(link, { target: { value: 'https://youtu.be/dQw4w9WgXcQ' } });
    fireEvent.change(screen.getByLabelText('Title (optional)'), { target: { value: 'Sessão' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(startWatchParty).toHaveBeenCalledWith('https://youtu.be/dQw4w9WgXcQ', 'Sessão');
  });

  it('closes once the server confirms the new party', () => {
    const onClose = vi.fn();
    render(<MobileVoiceMoreSheet onClose={onClose} initialView="watchTogether" />);
    expect(onClose).not.toHaveBeenCalled();
    act(() => {
      useWatchPartyStore.setState({ current: { origin: '', channelId: CHANNEL, session: session('w2') }, pendingStart: null, startError: null });
    });
    expect(onClose).toHaveBeenCalled();
  });

  it('ends a running party from the sheet', () => {
    useWatchPartyStore.setState({ current: { origin: '', channelId: CHANNEL, session: session('w1') } });
    const onClose = vi.fn();
    render(<MobileVoiceMoreSheet onClose={onClose} initialView="watchTogether" />);
    fireEvent.click(screen.getByRole('button', { name: 'End watch party' }));
    expect(stopWatchParty).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('goes back to the menu, and closes from the menu on Escape or a backdrop tap', () => {
    const onClose = vi.fn();
    render(<MobileVoiceMoreSheet onClose={onClose} initialView="soundboard" />);
    fireEvent.click(screen.getByRole('button', { name: 'Back to more options' }));
    expect(screen.getByRole('dialog', { name: 'More' })).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('voice-more-backdrop'));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('falls back to the menu when the open extra stops being available', () => {
    render(<MobileVoiceMoreSheet onClose={vi.fn()} initialView="watchTogether" />);
    expect(screen.getByRole('dialog', { name: 'Watch together' })).toBeInTheDocument();
    act(() => { useVoiceStore.setState({ activeDmCall: { dmChannelId: '1' } }); });
    expect(screen.getByRole('dialog', { name: 'More' })).toBeInTheDocument();
  });

  it('keeps clear of the home indicator with the safe-area inset', () => {
    render(<MobileVoiceMoreSheet onClose={vi.fn()} />);
    expect(screen.getByRole('dialog', { name: 'More' }).style.paddingBottom).toBe('var(--safe-bottom)');
  });
});

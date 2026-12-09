import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import type { SoundboardSound } from '@backspace/shared';

const requestSoundboardPlay = vi.fn();

vi.mock('../../audio/AudioManager', () => ({
  AudioManager: { getInstance: () => ({}) },
}));

vi.mock('../../utils/soundboardPlayback', () => ({
  requestSoundboardPlay: (...args: unknown[]) => requestSoundboardPlay(...args),
}));

import { SoundboardPopover } from './SoundboardPopover';
import { useSoundboardStore, soundboardKey, resetSoundboardStoreForTests } from '../../stores/soundboardStore';
import { useSpaceStore } from '../../stores/spaceStore';
import { useVoiceStore } from '../../stores/voiceStore';
import { useUIStore } from '../../stores/uiStore';

const SPACE = 'space-1';

function sound(i: number, name = `Sound ${i}`, emoji: string | null = '🔔'): SoundboardSound {
  return { id: `s${i}`, spaceId: SPACE, name, emoji, volume: 100, filename: `s${i}.ogg`, mimetype: 'audio/ogg', size: 1, durationMs: 500, createdBy: null, createdAt: i, updatedAt: i };
}

function seed(sounds: SoundboardSound[]): void {
  useSoundboardStore.setState({ bySpace: { [soundboardKey('', SPACE)]: { status: 'loaded', sounds } } });
}

function renderPopover(props: Partial<{ restricted: boolean; canManage: boolean }> = {}) {
  const anchor = createRef<HTMLButtonElement>();
  render(
    <>
      <button ref={anchor}>anchor</button>
      <SoundboardPopover
        open
        onClose={vi.fn()}
        anchorRef={anchor}
        spaceId={SPACE}
        origin=""
        restricted={props.restricted ?? false}
        canManage={props.canManage ?? false}
      />
    </>,
  );
}

beforeEach(() => {
  requestSoundboardPlay.mockClear();
  resetSoundboardStoreForTests();
  useSpaceStore.setState({ currentSpaceId: SPACE });
  useVoiceStore.setState({ soundboardMuted: false });
  useUIStore.setState({ activeModal: null, modalData: {} });
});

describe('SoundboardPopover', () => {
  it('plays a sound on click', () => {
    seed([sound(1, 'Air horn', '📯')]);
    renderPopover();
    fireEvent.click(screen.getByRole('button', { name: 'Play Air horn' }));
    expect(requestSoundboardPlay).toHaveBeenCalledWith(expect.objectContaining({ id: 's1' }));
  });

  it('explains an empty soundboard and offers the settings to a manager', () => {
    seed([]);
    renderPopover({ canManage: true });
    expect(screen.getByText('The sound booth is empty')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add sounds' }));
    expect(useUIStore.getState().activeModal).toBe('spaceSettings');
    expect(useUIStore.getState().modalData).toEqual({ tab: 'soundboard' });
  });

  it('does not offer the settings to a member who cannot manage sounds', () => {
    seed([]);
    renderPopover({ canManage: false });
    expect(screen.queryByRole('button', { name: 'Add sounds' })).not.toBeInTheDocument();
  });

  it('shows a search field above twelve sounds and filters by name', () => {
    seed(Array.from({ length: 13 }, (_, i) => sound(i + 1, i === 4 ? 'Trombone' : `Sound ${i + 1}`)));
    renderPopover();
    const search = screen.getByRole('searchbox');
    fireEvent.change(search, { target: { value: 'tromb' } });
    expect(screen.getAllByRole('button', { name: /^Play / })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Play Trombone' })).toBeInTheDocument();
  });

  it('has no search field at twelve sounds', () => {
    seed(Array.from({ length: 12 }, (_, i) => sound(i + 1)));
    renderPopover();
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
  });

  it('disables the grid while restricted', () => {
    seed([sound(1)]);
    renderPopover({ restricted: true });
    const tile = screen.getByRole('button', { name: 'Play Sound 1' });
    expect(tile).toBeDisabled();
    fireEvent.click(tile);
    expect(requestSoundboardPlay).not.toHaveBeenCalled();
  });

  it('shows the cooldown and disables the grid until it runs out', () => {
    vi.useFakeTimers();
    try {
      seed([sound(1)]);
      useSoundboardStore.setState({ cooldownUntil: { '': Date.now() + 1500 } });
      renderPopover();
      expect(screen.getByRole('status')).toHaveTextContent('Wait 1.5 s');
      expect(screen.getByRole('button', { name: 'Play Sound 1' })).toBeDisabled();
      act(() => { vi.advanceTimersByTime(1600); });
      expect(screen.getByRole('button', { name: 'Play Sound 1' })).not.toBeDisabled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('explains a refusal from the server', () => {
    seed([sound(1)]);
    renderPopover();
    act(() => { useSoundboardStore.getState().recordRefusal('', 's1', 'soundboard_voice_restricted'); });
    expect(screen.getByRole('alert')).toHaveTextContent('muted by a moderator');
  });
});

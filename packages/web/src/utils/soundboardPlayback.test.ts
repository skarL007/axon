import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SoundboardSound } from '@backspace/shared';

const playUrlSound = vi.fn();
const loadUrlSound = vi.fn();
const wsSend = vi.fn();

vi.mock('../audio/AudioManager', () => ({
  AudioManager: { getInstance: () => ({ playUrlSound, loadUrlSound, evictUrlSound: vi.fn() }) },
}));

vi.mock('../hooks/useWebSocket', () => ({
  wsSend: (...args: unknown[]) => wsSend(...args),
}));

vi.mock('./crossStoreResolvers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./crossStoreResolvers')>();
  return {
    ...actual,
    getApiForOrigin: (origin: string) => ({
      uploads: { url: (filename: string) => `${origin || ''}/api/uploads/${filename}` },
    }),
  };
});

import { soundboardGain, playIncomingSoundboardSound, requestSoundboardPlay, isForCurrentVoiceChannel } from './soundboardPlayback';
import { useVoiceStore } from '../stores/voiceStore';
import { useSpaceStore } from '../stores/spaceStore';
import { useAuthStore } from '../stores/authStore';
import { resetSoundboardStoreForTests, useSoundboardStore } from '../stores/soundboardStore';

const REMOTE = 'https://remote.example';

function sound(overrides: Partial<SoundboardSound> = {}): SoundboardSound {
  return {
    id: 'snd', spaceId: 'space-r', name: 'Horn', emoji: '📯', volume: 50, filename: 'snd.ogg',
    mimetype: 'audio/ogg', size: 1, durationMs: 800, createdBy: 'u', createdAt: 1, updatedAt: 1, ...overrides,
  };
}

beforeEach(() => {
  playUrlSound.mockClear();
  wsSend.mockClear();
  resetSoundboardStoreForTests();
  useAuthStore.setState({ user: { id: 'home-me' } as never });
  useSpaceStore.setState({
    channelOriginMap: new Map([['vc-r', REMOTE], ['vc-other', REMOTE]]),
    channelToSpaceMap: new Map([['vc-r', 'space-r'], ['vc-other', 'space-r']]),
  });
  useVoiceStore.setState({
    currentVoiceChannelId: 'vc-r',
    isLiveKitConnected: true,
    isDeafened: false,
    spaceDeafenedUserIds: new Set(),
    soundboardVolume: 60,
    soundboardMuted: false,
  });
});

describe('soundboardGain', () => {
  it('multiplies the sound volume by the listener volume', () => {
    expect(soundboardGain(50, 60, false)).toBeCloseTo(0.3);
    expect(soundboardGain(100, 100, false)).toBe(1);
  });

  it('is silent when muted and never boosts past unity', () => {
    expect(soundboardGain(100, 100, true)).toBe(0);
    expect(soundboardGain(250, 400, false)).toBe(1);
    expect(soundboardGain(-5, 50, false)).toBe(0);
  });
});

describe('playIncomingSoundboardSound', () => {
  it('plays a sound from the current channel through its own origin, at the combined gain', () => {
    playIncomingSoundboardSound(REMOTE, 'vc-r', sound());
    expect(playUrlSound).toHaveBeenCalledWith(`${REMOTE}/api/uploads/snd.ogg`, expect.closeTo(0.3, 5));
  });

  it('ignores another channel, another origin, or a dropped connection', () => {
    playIncomingSoundboardSound(REMOTE, 'vc-other', sound());
    playIncomingSoundboardSound('', 'vc-r', sound());
    useVoiceStore.setState({ isLiveKitConnected: false });
    playIncomingSoundboardSound(REMOTE, 'vc-r', sound());
    expect(playUrlSound).not.toHaveBeenCalled();
    expect(isForCurrentVoiceChannel(REMOTE, 'vc-r')).toBe(false);
  });

  it('stays silent for a deafened listener or a muted soundboard', () => {
    useVoiceStore.setState({ isDeafened: true });
    playIncomingSoundboardSound(REMOTE, 'vc-r', sound());
    useVoiceStore.setState({ isDeafened: false, soundboardMuted: true });
    playIncomingSoundboardSound(REMOTE, 'vc-r', sound());
    expect(playUrlSound).not.toHaveBeenCalled();
  });
});

describe('requestSoundboardPlay', () => {
  it('sends soundboard_play over the WebSocket of the channel origin', () => {
    expect(requestSoundboardPlay(sound())).toBe('sent');
    expect(wsSend).toHaveBeenCalledWith({ type: 'soundboard_play', soundId: 'snd' }, REMOTE);
    // Nothing plays locally until the server broadcasts it back.
    expect(playUrlSound).not.toHaveBeenCalled();
  });

  it('refuses a sound of another space than the voice channel', () => {
    expect(requestSoundboardPlay(sound({ spaceId: 'elsewhere' }))).toBe('not_in_voice');
    expect(wsSend).not.toHaveBeenCalled();
  });

  it('holds back the fourth play of a burst without sending it', () => {
    for (let i = 0; i < 3; i++) expect(requestSoundboardPlay(sound())).toBe('sent');
    expect(requestSoundboardPlay(sound())).toBe('cooldown');
    expect(wsSend).toHaveBeenCalledTimes(3);
    expect(useSoundboardStore.getState().cooldownUntil[REMOTE]).toBeGreaterThan(Date.now());
  });
});

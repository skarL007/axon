import type { SoundboardSound } from '@backspace/shared';
import { AudioManager } from '../audio/AudioManager';
import { useVoiceStore } from '../stores/voiceStore';
import { useAuthStore } from '../stores/authStore';
import { useSpaceStore, getChannelOrigin, getMyUserIdForOrigin } from '../stores/spaceStore';
import { useSoundboardStore, soundFileUrl } from '../stores/soundboardStore';
import { wsSend } from '../hooks/useWebSocket';

/**
 * The gain a listener plays a soundboard sound at: the sound's own volume
 * (0–100, set by whoever manages the space's sounds) times the listener's
 * soundboard volume (0–100, their own setting), silent when they muted the
 * soundboard. Both factors are clamped so a stray value never boosts.
 */
export function soundboardGain(soundVolume: number, listenerVolume: number, listenerMuted: boolean): number {
  if (listenerMuted) return 0;
  const clamp = (v: number) => Math.max(0, Math.min(100, Number.isFinite(v) ? v : 0)) / 100;
  return clamp(soundVolume) * clamp(listenerVolume);
}

/** The id this client holds on `origin` (home id on `''`). */
function myIdOn(origin: string): string | undefined {
  return origin ? getMyUserIdForOrigin(origin) : useAuthStore.getState().user?.id;
}

/** Whether the local user is deafened, by themselves or by a moderator, in `spaceId` on `origin`. */
function isDeafenedIn(origin: string, spaceId: string): boolean {
  const voice = useVoiceStore.getState();
  if (voice.isDeafened) return true;
  const myId = myIdOn(origin);
  return !!myId && voice.spaceDeafenedUserIds.has(`${spaceId}:${myId}`);
}

/**
 * Decide whether a `soundboard_played` event from `origin` is for this client
 * right now: it must name the voice channel this client is connected to, as
 * that channel's own instance issued it. Another tab of the same account in a
 * different channel, or a stale event after leaving, is ignored.
 */
export function isForCurrentVoiceChannel(origin: string, channelId: string): boolean {
  const { currentVoiceChannelId, isLiveKitConnected } = useVoiceStore.getState();
  if (!currentVoiceChannelId || currentVoiceChannelId !== channelId || !isLiveKitConnected) return false;
  return getChannelOrigin(channelId) === origin;
}

/** Play a sound someone triggered in the local user's voice channel, mixed into the app's output. */
export function playIncomingSoundboardSound(origin: string, channelId: string, sound: SoundboardSound): void {
  if (!isForCurrentVoiceChannel(origin, channelId)) return;
  if (isDeafenedIn(origin, sound.spaceId)) return;
  const { soundboardVolume, soundboardMuted } = useVoiceStore.getState();
  const gain = soundboardGain(sound.volume, soundboardVolume, soundboardMuted);
  if (gain <= 0) return;
  void AudioManager.getInstance().playUrlSound(soundFileUrl(origin, sound), gain);
}

/**
 * Local preview in the settings panel: heard only by the person pressing it,
 * at the sound's volume times their own soundboard volume (a muted soundboard
 * still previews, since the press is an explicit request to hear it).
 */
export function previewSoundboardSound(origin: string, sound: SoundboardSound): void {
  const { soundboardVolume } = useVoiceStore.getState();
  const gain = soundboardGain(sound.volume, soundboardVolume, false);
  void AudioManager.getInstance().playUrlSound(soundFileUrl(origin, sound), gain);
}

/** Decode the sounds ahead of time so a play starts without a fetch. */
export function preloadSoundboardSounds(origin: string, sounds: readonly SoundboardSound[]): void {
  const audio = AudioManager.getInstance();
  for (const sound of sounds) void audio.loadUrlSound(soundFileUrl(origin, sound));
}

/** Drop a deleted sound's decoded buffer. */
export function forgetSoundboardSound(origin: string, sound: SoundboardSound): void {
  AudioManager.getInstance().evictUrlSound(soundFileUrl(origin, sound));
}

export type SoundboardPlayRequest = 'sent' | 'cooldown' | 'not_in_voice';

/**
 * Ask the space's instance to play `sound` for the local user's voice channel.
 * The request goes over that instance's WebSocket, which authenticated this
 * user with their id there, so the server checks permission, restrictions and
 * cooldown against the right identity. Nothing plays locally until the server
 * broadcasts `soundboard_played` back, so the player hears exactly what the
 * channel hears.
 */
export function requestSoundboardPlay(sound: SoundboardSound): SoundboardPlayRequest {
  const { currentVoiceChannelId } = useVoiceStore.getState();
  if (!currentVoiceChannelId) return 'not_in_voice';
  const spaceId = useSpaceStore.getState().channelToSpaceMap.get(currentVoiceChannelId);
  if (spaceId !== sound.spaceId) return 'not_in_voice';
  const origin = getChannelOrigin(currentVoiceChannelId);
  if (!useSoundboardStore.getState().takePlay(origin)) return 'cooldown';
  wsSend({ type: 'soundboard_play', soundId: sound.id }, origin);
  return 'sent';
}

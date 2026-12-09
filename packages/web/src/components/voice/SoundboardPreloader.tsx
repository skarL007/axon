import { useEffect } from 'react';
import { useVoiceStore } from '../../stores/voiceStore';
import { useSpaceStore, getChannelOrigin } from '../../stores/spaceStore';
import { useSoundboardStore } from '../../stores/soundboardStore';
import { preloadSoundboardSounds } from '../../utils/soundboardPlayback';

/**
 * Fetches and decodes the soundboard of the space whose voice channel the user
 * is connected to, as soon as the connection is up, so the first sound anyone
 * plays starts without a download. Sounds added later are decoded as their
 * `soundboard_sound_created` event arrives (see useWebSocket). Renders nothing.
 */
export function SoundboardPreloader() {
  const channelId = useVoiceStore((s) => s.currentVoiceChannelId);
  const connected = useVoiceStore((s) => s.isLiveKitConnected);
  const spaceId = useSpaceStore((s) => (channelId ? s.channelToSpaceMap.get(channelId) : undefined));

  useEffect(() => {
    if (!channelId || !connected || !spaceId) return;
    const origin = getChannelOrigin(channelId);
    let cancelled = false;
    useSoundboardStore.getState().load(origin, spaceId)
      .then((sounds) => {
        if (!cancelled) preloadSoundboardSounds(origin, sounds);
      })
      .catch((err: unknown) => {
        console.warn('[soundboard] could not load sounds for preloading:', err);
      });
    return () => {
      cancelled = true;
    };
  }, [channelId, connected, spaceId]);

  return null;
}

import { useMemo } from 'react';
import { useVoiceStore } from '../../stores/voiceStore';
import { useSpaceStore, getMyUserIdForOrigin } from '../../stores/spaceStore';
import { hasPermissionBit, PermissionBits } from '../../utils/permissions';

/**
 * The call extras beyond mute, camera and share: the soundboard and the watch
 * party. Desktop offers them in `VoiceControlBar`, mobile in the "More" sheet
 * of `MobileVoiceFullScreen`; both read their availability from here so the
 * two surfaces can never disagree about when an extra is offered.
 */

export interface SoundboardAccess {
  /** The voice channel's space; the soundboard belongs to it. */
  spaceId: string;
  /** Origin of the instance hosting the channel, which plays the sounds. */
  origin: string;
  /**
   * Moderator mute, permission mute or no SPEAK in the channel: the server
   * would refuse every play, so the grid is shown disabled with a note.
   */
  restricted: boolean;
  /** The viewer may add sounds in this space (MANAGE_SOUNDBOARD). */
  canManage: boolean;
}

/**
 * The soundboard is offered in space voice channels only, never in DM calls:
 * it is state of a space, played through that space's instance. Returns null
 * when it is not available here.
 */
export function useSoundboardAccess(): SoundboardAccess | null {
  const channelId = useVoiceStore((s) => s.currentVoiceChannelId);
  const isDmCall = useVoiceStore((s) => s.activeDmCall !== null);
  const spaceId = useSpaceStore((s) => (channelId ? s.channelToSpaceMap.get(channelId) ?? null : null));
  const channelPerms = useSpaceStore((s) => (channelId ? s.channelPermissions.get(channelId) : undefined));
  const spacePerms = useSpaceStore((s) => (spaceId ? s.spacePermissions.get(spaceId) : undefined));
  // Re-read whenever the origin map changes, so a federated channel resolves
  // the id this user holds on the hosting instance.
  const origin = useSpaceStore((s) => (channelId ? s.channelOriginMap.get(channelId) ?? '' : ''));
  // A selector (as in VoiceControlBar's mute state) so the id is re-resolved
  // whenever the space store changes, e.g. once the origin's ready arrives.
  const myOriginId = useSpaceStore(() => (channelId ? getMyUserIdForOrigin(origin) : undefined));
  const heldKey = spaceId && myOriginId ? `${spaceId}:${myOriginId}` : null;
  const isSpaceMuted = useVoiceStore((s) => (heldKey ? s.spaceMutedUserIds.has(heldKey) : false));
  const isPermissionMuted = useVoiceStore((s) => (heldKey ? s.permissionMutedUserIds.has(heldKey) : false));

  const canSpeak = hasPermissionBit(channelPerms, PermissionBits.SPEAK);
  const canManage = hasPermissionBit(spacePerms, PermissionBits.MANAGE_SOUNDBOARD);
  const available = channelId !== null && !isDmCall && spaceId !== null;
  const restricted = isSpaceMuted || isPermissionMuted || !canSpeak;

  return useMemo(
    () => (available && spaceId !== null ? { spaceId, origin, restricted, canManage } : null),
    [available, spaceId, origin, restricted, canManage],
  );
}

/**
 * "Watch together" is offered in a space voice channel only: a watch party is
 * state of a voice channel on its hosting instance, and a DM call has no such
 * channel (voice.md, "Cinema Mode", Federation).
 */
export function useCanWatchTogether(): boolean {
  return useVoiceStore((s) => s.currentVoiceChannelId !== null && s.activeDmCall === null);
}

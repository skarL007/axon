import { useMemo } from 'react';
import { useSpaceStore } from '../stores/spaceStore';
import { useVoiceStore } from '../stores/voiceStore';
import { effectiveSpaceUser } from '../utils/spaceProfile';
import { parseFederatedUsername } from '../utils/identity';
import { getCanonicalUserView } from '../utils/userViewLookup';
import type { ParticipantInfo } from './useLiveKit';
import type { User } from '@backspace/shared';

/**
 * Resolves display metadata (displayName, avatar, user) for a voice participant
 * by looking up member data from the space/DM stores.
 *
 * Reactive — re-renders when member data changes (e.g. user updates avatar mid-call).
 *
 * In a voice channel of the open space, the member's per-space nickname and
 * avatar are shown (utils/spaceProfile.ts). `user` stays the global profile,
 * since it is what a click opens. The loaded roster belongs to the open space,
 * so a call in another space shows the global profile rather than borrowing
 * this one's overrides.
 */
export function useVoiceParticipantMeta(participant: ParticipantInfo) {
  const members = useSpaceStore((s) => s.members);
  const dmChannels = useSpaceStore((s) => s.dmChannels);
  const voiceChannelId = useVoiceStore((s) => s.currentVoiceChannelId);
  const callSpaceOrigin = useSpaceStore((s) => {
    if (!voiceChannelId || !s.currentSpaceId) return null;
    const channel = s.channels.find(c => c.id === voiceChannelId);
    if (!channel || channel.spaceId !== s.currentSpaceId) return null;
    const spaceId = s.currentSpaceId;
    return s.spaces.find(sp => sp.id === spaceId)?._instanceOrigin ?? '';
  });

  return useMemo(() => {
    // 1. Try space members (primary — covers space voice channels)
    const member = members.find(m => m.userId === participant.userId);
    if (member?.user) {
      const canonical = getCanonicalUserView(member.user as User);
      const { baseName } = parseFederatedUsername(canonical.username);
      const shown = callSpaceOrigin === null ? canonical : effectiveSpaceUser(canonical, member, callSpaceOrigin);
      return {
        displayName: shown.displayName ?? baseName,
        avatar: shown.avatar ?? null,
        user: canonical,
      };
    }

    // 2. Fallback to DM channel members (covers DM calls)
    for (const dm of dmChannels) {
      const dmMember = dm.members?.find(m => m.id === participant.userId);
      if (dmMember) {
        const canonical = getCanonicalUserView(dmMember as User);
        const { baseName } = parseFederatedUsername(canonical.username);
        return {
          displayName: canonical.displayName ?? baseName,
          avatar: canonical.avatar ?? null,
          user: canonical,
        };
      }
    }

    // 3. Fallback to cached user from ParticipantInfo (federation carry-forward).
    // Route through the userViews cache: a User captured from federation handoff
    // can be a stale stub view, and the cache may hold a fresher home view.
    if (participant.cachedUser) {
      const canonical = getCanonicalUserView(participant.cachedUser);
      const { baseName } = parseFederatedUsername(canonical.username);
      return {
        displayName: canonical.displayName ?? baseName,
        avatar: canonical.avatar ?? null,
        user: canonical,
      };
    }

    // 4. Final fallback — parse username from LiveKit identity
    const { baseName } = parseFederatedUsername(participant.username);
    return { displayName: baseName, avatar: null, user: null as User | null };
  }, [members, dmChannels, callSpaceOrigin, participant.userId, participant.username, participant.cachedUser]);
}

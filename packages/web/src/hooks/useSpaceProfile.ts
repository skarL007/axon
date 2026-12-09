import { useMemo } from 'react';
import type { SpaceProfileTarget } from '@backspace/shared';
import { useSpaceStore } from '../stores/spaceStore';
import type { ProfileMemberContext } from '../stores/uiStore';
import { useProfileMember } from './useProfileMember';
import { effectiveSpaceUser } from '../utils/spaceProfile';

/** The origin of a loaded space ('' for the home instance). */
export function useSpaceOrigin(spaceId: string | null | undefined): string {
  return useSpaceStore((s) => (spaceId ? s.spaces.find((sp) => sp.id === spaceId)?._instanceOrigin ?? '' : ''));
}

/**
 * The user as shown in a space surface: their per-space nickname, avatar and
 * bio when `member` names a member of the loaded space, else `user` itself.
 * Pass no context (DMs, friends, settings) to always get the global profile.
 */
export function useSpaceProfileUser<T extends SpaceProfileTarget>(
  user: T,
  member: ProfileMemberContext | null | undefined,
): T {
  const row = useProfileMember(member);
  const origin = useSpaceOrigin(member?.spaceId);
  return useMemo(() => effectiveSpaceUser(user, row, origin), [user, row, origin]);
}

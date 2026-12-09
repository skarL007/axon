import { applySpaceProfile, hasSpaceProfile, type SpaceProfileFields, type SpaceProfileTarget } from '@backspace/shared';
import { resolveAssetUrl } from './assetUrls';

/**
 * Per-space profiles on the client.
 *
 * A member row carries the member's per-space nickname, avatar and bio (see
 * `Member` in @backspace/shared). Inside that space they win over the global
 * profile, field by field; everywhere else (DMs, friends, settings) the global
 * profile is shown. The row's avatar is a bare filename on the space's own
 * instance, so it is resolved against the space's origin here, the same way
 * remote user avatars are (`normalizeUserAssets`). A member row from an
 * instance that predates per-space profiles has none of the fields, which
 * reads as "no override".
 */

/** The member's per-space fields with the avatar resolved for `origin`. */
export function memberProfileForOrigin(member: SpaceProfileFields | null | undefined, origin: string): SpaceProfileFields | null {
  if (!member || !hasSpaceProfile(member)) return null;
  return {
    nickname: member.nickname ?? null,
    avatar: member.avatar ? (resolveAssetUrl(member.avatar, origin) ?? member.avatar) : null,
    bio: member.bio ?? null,
  };
}

/**
 * The user as shown inside the space `member` belongs to. Returns `user`
 * itself when there is no override, so memoised renders stay put.
 */
export function effectiveSpaceUser<T extends SpaceProfileTarget>(
  user: T,
  member: SpaceProfileFields | null | undefined,
  origin: string,
): T {
  return applySpaceProfile(user, memberProfileForOrigin(member, origin));
}

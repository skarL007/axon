/**
 * Per-space profiles: a member's nickname, avatar and bio inside one space.
 *
 * Each field overrides the user's global value in that space only, and null
 * (or a field an older server never sent) means "use the global one". The
 * limits match the global profile so a value valid in one place is valid in
 * the other. Avatar decorations, profile style, banner and colours stay
 * global: there is no per-space copy of them.
 */

/** Same limit as the global display name (`PATCH /api/users/@me`). */
export const SPACE_NICKNAME_MAX_LENGTH = 32;

/** Same limit as the global bio (`PATCH /api/users/@me`). */
export const SPACE_BIO_MAX_LENGTH = 190;

/** Image types a per-space avatar may be uploaded as (the user avatar's set). */
export const SPACE_AVATAR_MIMETYPES = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
] as const;

/**
 * The per-space fields of a member row. Optional because a space hosted on an
 * instance that predates per-space profiles sends none of them; an absent
 * field is the same as null.
 */
export interface SpaceProfileFields {
  nickname?: string | null;
  avatar?: string | null;
  bio?: string | null;
}

/** The profile fields a per-space profile can override on a user. */
export interface SpaceProfileTarget {
  displayName?: string | null;
  avatar?: string | null;
  bio?: string | null;
}

/** A non-empty string, or null for null, undefined and blank strings. */
function present(value: string | null | undefined): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

/** Whether a member row carries any per-space override. */
export function hasSpaceProfile(member: SpaceProfileFields | null | undefined): boolean {
  if (!member) return false;
  return present(member.nickname) !== null || present(member.avatar) !== null || present(member.bio) !== null;
}

/**
 * The user as shown inside a space: the member's per-space nickname, avatar
 * and bio over the global ones, field by field. Returns the input unchanged
 * (same reference) when the member has no override, so callers that memoise
 * on identity do not re-render for nothing. Never mutates the input.
 */
export function applySpaceProfile<T extends SpaceProfileTarget>(user: T, member: SpaceProfileFields | null | undefined): T {
  if (!member || !hasSpaceProfile(member)) return user;
  const nickname = present(member.nickname);
  const avatar = present(member.avatar);
  const bio = present(member.bio);
  return {
    ...user,
    ...(nickname !== null ? { displayName: nickname } : {}),
    ...(avatar !== null ? { avatar } : {}),
    ...(bio !== null ? { bio } : {}),
  };
}

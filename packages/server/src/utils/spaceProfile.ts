import { and, eq } from 'drizzle-orm';
import type { MemberWithUser } from '@backspace/shared';
import { getDb, schema } from '../db/index.js';
import { sanitizeUser } from './sanitize.js';
import { deleteUploadFile } from './fileCleanup.js';

/**
 * Per-space profiles (nickname, avatar, bio on `space_members`).
 *
 * Spaces are client-federated: a space and every one of its member rows live
 * on the space's own instance, and every member's client reads them from that
 * instance directly. So these rows are the single authoritative copy; nothing
 * is relayed server to server, and the avatar file is an upload of this
 * instance served from its own `/api/uploads/`.
 */

type MemberProfileRow = Pick<typeof schema.spaceMembers.$inferSelect, 'nickname' | 'avatar' | 'bio'>;

/** The per-space profile fields of a member row, as they go on the wire. */
export function memberProfileFields(row: MemberProfileRow): { nickname: string | null; avatar: string | null; bio: string | null } {
  return {
    nickname: row.nickname ?? null,
    avatar: row.avatar ?? null,
    bio: row.bio ?? null,
  };
}

/** The wire fields of a member that has just joined: no per-space profile yet. */
export const EMPTY_MEMBER_PROFILE = { nickname: null, avatar: null, bio: null } as const;

/**
 * Delete a per-space avatar file. Only bare filenames are this instance's
 * uploads; anything else is ignored.
 */
export function deleteSpaceAvatarFile(avatar: string | null | undefined): void {
  if (!avatar || avatar.startsWith('http')) return;
  deleteUploadFile(avatar);
}

/** The per-space avatar of one membership, read before the row is deleted. */
export function memberAvatarOf(spaceId: string, userId: string): string | null {
  const row = getDb().select({ avatar: schema.spaceMembers.avatar })
    .from(schema.spaceMembers)
    .where(and(eq(schema.spaceMembers.spaceId, spaceId), eq(schema.spaceMembers.userId, userId)))
    .get();
  return row?.avatar ?? null;
}

/** Every per-space avatar in a space, read before the space's rows are deleted. */
export function spaceMemberAvatars(spaceId: string): string[] {
  return getDb().select({ avatar: schema.spaceMembers.avatar })
    .from(schema.spaceMembers)
    .where(eq(schema.spaceMembers.spaceId, spaceId))
    .all()
    .flatMap((r) => (r.avatar ? [r.avatar] : []));
}

/** Every per-space avatar a user holds, read before their memberships go. */
export function userMemberAvatars(userId: string): string[] {
  return getDb().select({ avatar: schema.spaceMembers.avatar })
    .from(schema.spaceMembers)
    .where(eq(schema.spaceMembers.userId, userId))
    .all()
    .flatMap((r) => (r.avatar ? [r.avatar] : []));
}

/**
 * One member as `GET /api/spaces/:id/members` returns it: the row with its
 * per-space profile, the sanitized user and the member's roles (by position).
 * Undefined when the user is not a member or has no user row.
 */
export function buildMemberWithUser(spaceId: string, userId: string): MemberWithUser | undefined {
  const db = getDb();
  const row = db.select().from(schema.spaceMembers)
    .where(and(eq(schema.spaceMembers.spaceId, spaceId), eq(schema.spaceMembers.userId, userId)))
    .get();
  if (!row) return undefined;
  const user = db.select().from(schema.users).where(eq(schema.users.id, userId)).get();
  if (!user) return undefined;

  const assigned = new Set(
    db.select({ roleId: schema.memberRoles.roleId }).from(schema.memberRoles)
      .where(and(eq(schema.memberRoles.spaceId, spaceId), eq(schema.memberRoles.userId, userId)))
      .all()
      .map((r) => r.roleId),
  );
  const roles = db.select().from(schema.roles)
    .where(eq(schema.roles.spaceId, spaceId))
    .orderBy(schema.roles.position)
    .all()
    .filter((r) => assigned.has(r.id))
    .map((r) => ({
      id: r.id,
      spaceId: r.spaceId,
      name: r.name,
      color: r.color ?? '#b9bbbe',
      position: r.position ?? 0,
      createdAt: r.createdAt,
    }));

  return {
    spaceId: row.spaceId,
    userId: row.userId,
    ...memberProfileFields(row),
    joinedAt: row.joinedAt,
    user: sanitizeUser(user),
    roles,
  };
}

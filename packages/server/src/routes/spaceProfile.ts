import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { probeSafeImageMetadata } from '../utils/safeSharp.js';
import { and, eq } from 'drizzle-orm';
import {
  SPACE_AVATAR_MIMETYPES,
  SPACE_BIO_MAX_LENGTH,
  SPACE_NICKNAME_MAX_LENGTH,
  type MemberWithUser,
  type SetSpaceAvatarRequest,
  type UpdateSpaceProfileRequest,
} from '@backspace/shared';
import { getDb, schema } from '../db/index.js';
import { authenticate } from '../utils/auth.js';
import { isMember } from '../utils/permissions.js';
import { sendError } from '../utils/httpErrors.js';
import { config } from '../config.js';
import { connectionManager } from '../ws/handler.js';
import { deleteAttachmentByFilename } from '../utils/fileCleanup.js';
import { resizeProfileImage } from '../utils/thumbnail.js';
import { buildMemberWithUser, deleteSpaceAvatarFile } from '../utils/spaceProfile.js';

/**
 * Per-space profile edits are cheap writes that fan out a WS event to every
 * member of the space, so they get a tighter budget than the global limiter.
 */
const PROFILE_EDIT_RATE_LIMIT = { rateLimit: { max: 30, timeWindow: '1 minute' } };

/** Larger inputs are refused before sharp sees them (the resize pipeline's own cap). */
const MAX_AVATAR_INPUT_BYTES = 32 * 1024 * 1024;

type SpaceParams = { spaceId: string };

type FieldResult = { ok: true; value: string | null | undefined } | { ok: false; send: (reply: FastifyReply) => FastifyReply };

/**
 * One optional text field: undefined leaves it alone, null or blank resets it
 * to the global value, anything else is trimmed and length-checked.
 */
function parseTextField(
  raw: unknown,
  field: 'nickname' | 'bio',
  max: number,
): FieldResult {
  if (raw === undefined) return { ok: true, value: undefined };
  if (raw === null) return { ok: true, value: null };
  if (typeof raw !== 'string') {
    return { ok: false, send: (reply) => sendError(reply, 400, 'validation_failed', { field, reason: 'must be a string or null' }) };
  }
  const trimmed = raw.trim();
  if (trimmed.length > max) {
    const code = field === 'nickname' ? 'nickname_too_long' : 'bio_too_long';
    return { ok: false, send: (reply) => sendError(reply, 400, code, { max }) };
  }
  return { ok: true, value: trimmed.length > 0 ? trimmed : null };
}

function spaceExists(spaceId: string): boolean {
  return getDb().select({ id: schema.spaces.id }).from(schema.spaces).where(eq(schema.spaces.id, spaceId)).get() !== undefined;
}

/** 404 / 403 for a caller who cannot edit a profile in this space, else null. */
function guardMember(spaceId: string, userId: string, reply: FastifyReply): FastifyReply | null {
  if (!spaceExists(spaceId)) return sendError(reply, 404, 'space_not_found');
  if (!isMember(spaceId, userId)) return sendError(reply, 403, 'not_space_member');
  return null;
}

/** Tell every member (the caller's other sessions included) and answer with the row. */
function publishMember(spaceId: string, userId: string, reply: FastifyReply): FastifyReply {
  const member: MemberWithUser | undefined = buildMemberWithUser(spaceId, userId);
  if (!member) return sendError(reply, 500, 'member_update_failed');
  connectionManager.sendToSpace(spaceId, { type: 'member_updated', spaceId, member });
  return reply.code(200).send(member);
}

/** Whether the bytes decode as an image sharp can handle (animated frames included). */
async function isDecodableImage(filePath: string): Promise<boolean> {
  try {
    const stat = await fs.promises.stat(filePath);
    if (stat.size > MAX_AVATAR_INPUT_BYTES) return false;
    // Decode a buffer, not the path: libvips keeps file sources open, which
    // blocks the resize's rename on Windows-backed volumes (utils/thumbnail.ts).
    const meta = await probeSafeImageMetadata(await fs.promises.readFile(filePath), { animated: true });
    return typeof meta.width === 'number' && meta.width > 0;
  } catch {
    return false;
  }
}

/**
 * Per-space profile routes. A space lives on its own instance, so a client
 * reaches these through the space's origin and `request.userId` is the
 * caller's id there, which is also the member row's `user_id`.
 *
 * There is no moderator override: the permission model has no "manage
 * nicknames" bit, so only the member edits their own per-space profile. A
 * kick or ban removes the row and with it the profile.
 */
export async function spaceProfileRoutes(app: FastifyInstance): Promise<void> {
  // PATCH /api/spaces/:spaceId/members/@me/profile — nickname and bio
  app.patch<{ Params: SpaceParams; Body: UpdateSpaceProfileRequest }>('/api/spaces/:spaceId/members/@me/profile', {
    preHandler: authenticate,
    config: PROFILE_EDIT_RATE_LIMIT,
  }, async (request, reply) => {
    const { spaceId } = request.params;
    const userId = request.userId;
    const denied = guardMember(spaceId, userId, reply);
    if (denied) return denied;

    const body = (request.body ?? {}) as Record<string, unknown>;
    const nickname = parseTextField(body.nickname, 'nickname', SPACE_NICKNAME_MAX_LENGTH);
    if (!nickname.ok) return nickname.send(reply);
    const bio = parseTextField(body.bio, 'bio', SPACE_BIO_MAX_LENGTH);
    if (!bio.ok) return bio.send(reply);

    const update: { nickname?: string | null; bio?: string | null } = {};
    if (nickname.value !== undefined) update.nickname = nickname.value;
    if (bio.value !== undefined) update.bio = bio.value;
    if (Object.keys(update).length === 0) return sendError(reply, 400, 'no_fields_to_update');

    getDb().update(schema.spaceMembers).set(update)
      .where(and(eq(schema.spaceMembers.spaceId, spaceId), eq(schema.spaceMembers.userId, userId)))
      .run();

    return publishMember(spaceId, userId, reply);
  });

  // PUT /api/spaces/:spaceId/members/@me/avatar — set from an uploaded image
  app.put<{ Params: SpaceParams; Body: SetSpaceAvatarRequest }>('/api/spaces/:spaceId/members/@me/avatar', {
    preHandler: authenticate,
    config: PROFILE_EDIT_RATE_LIMIT,
  }, async (request, reply) => {
    const { spaceId } = request.params;
    const userId = request.userId;
    const db = getDb();
    const denied = guardMember(spaceId, userId, reply);
    if (denied) return denied;

    const attachmentId = (request.body as Partial<SetSpaceAvatarRequest> | undefined)?.attachmentId;
    if (typeof attachmentId !== 'string' || attachmentId.length === 0) {
      return sendError(reply, 400, 'space_avatar_attachment_required');
    }
    const attachment = db.select().from(schema.attachments)
      .where(eq(schema.attachments.id, attachmentId)).get();
    if (!attachment) return sendError(reply, 404, 'attachment_not_found');
    if (attachment.uploaderId !== userId) return sendError(reply, 403, 'attachment_not_owned');
    if (attachment.messageId !== null || attachment.dmMessageId !== null) {
      return sendError(reply, 400, 'attachment_invalid');
    }
    if (!SPACE_AVATAR_MIMETYPES.some((type) => type === attachment.mimetype)) {
      return sendError(reply, 400, 'space_avatar_format_unsupported');
    }

    const filename = path.basename(attachment.filename);
    const filePath = path.join(config.uploadDir, filename);
    if (!fs.existsSync(filePath)) return sendError(reply, 404, 'attachment_not_found');
    if (!(await isDecodableImage(filePath))) {
      return sendError(reply, 400, 'space_avatar_format_unsupported');
    }

    // The user avatar's pipeline: scale down to the avatar size, animated
    // frames kept, in place; no-op when already small enough.
    await resizeProfileImage(filePath, 'avatar');

    const previous = db.select({ avatar: schema.spaceMembers.avatar }).from(schema.spaceMembers)
      .where(and(eq(schema.spaceMembers.spaceId, spaceId), eq(schema.spaceMembers.userId, userId)))
      .get();
    db.update(schema.spaceMembers).set({ avatar: filename })
      .where(and(eq(schema.spaceMembers.spaceId, spaceId), eq(schema.spaceMembers.userId, userId)))
      .run();
    // The file now belongs to the member row; the attachment row (and its
    // thumbnail) would otherwise be swept as an unlinked upload.
    deleteAttachmentByFilename(filename);
    if (previous?.avatar && previous.avatar !== filename) deleteSpaceAvatarFile(previous.avatar);

    return publishMember(spaceId, userId, reply);
  });

  // DELETE /api/spaces/:spaceId/members/@me/avatar — back to the global avatar
  app.delete<{ Params: SpaceParams }>('/api/spaces/:spaceId/members/@me/avatar', {
    preHandler: authenticate,
    config: PROFILE_EDIT_RATE_LIMIT,
  }, async (request, reply) => {
    const { spaceId } = request.params;
    const userId = request.userId;
    const db = getDb();
    const denied = guardMember(spaceId, userId, reply);
    if (denied) return denied;

    const previous = db.select({ avatar: schema.spaceMembers.avatar }).from(schema.spaceMembers)
      .where(and(eq(schema.spaceMembers.spaceId, spaceId), eq(schema.spaceMembers.userId, userId)))
      .get();
    db.update(schema.spaceMembers).set({ avatar: null })
      .where(and(eq(schema.spaceMembers.spaceId, spaceId), eq(schema.spaceMembers.userId, userId)))
      .run();
    deleteSpaceAvatarFile(previous?.avatar);

    return publishMember(spaceId, userId, reply);
  });
}

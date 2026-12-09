import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { and, count, eq, ne, sql } from 'drizzle-orm';
import {
  EMOJI_MAX_PER_SPACE,
  EMOJI_MAX_FILE_BYTES,
  EMOJI_NAME_MIN_LENGTH,
  EMOJI_NAME_MAX_LENGTH,
  isValidEmojiName,
  type CreateSpaceEmojiRequest,
  type UpdateSpaceEmojiRequest,
} from '@backspace/shared';
import { getDb, schema } from '../db/index.js';
import { authenticate } from '../utils/auth.js';
import { hasPermission, isMember, PermissionBits } from '../utils/permissions.js';
import { sendError } from '../utils/httpErrors.js';
import { config } from '../config.js';
import { connectionManager } from '../ws/handler.js';
import { deleteUploadFile } from '../utils/fileCleanup.js';
import { emojiFilename, listMemberEmojis, listSpaceEmojis, processEmojiImage, toSpaceEmoji } from '../utils/emoji.js';

type FieldResult<T> = { ok: true; value: T } | { ok: false; send: (reply: FastifyReply) => FastifyReply };

function parseName(raw: unknown): FieldResult<string> {
  const name = typeof raw === 'string' ? raw.trim() : '';
  if (!isValidEmojiName(name)) {
    return {
      ok: false,
      send: (reply) => sendError(reply, 400, 'emoji_name_invalid', { min: EMOJI_NAME_MIN_LENGTH, max: EMOJI_NAME_MAX_LENGTH }),
    };
  }
  return { ok: true, value: name };
}

function spaceExists(spaceId: string): boolean {
  return getDb().select({ id: schema.spaces.id }).from(schema.spaces).where(eq(schema.spaces.id, spaceId)).get() !== undefined;
}

function emojiCount(spaceId: string): number {
  const row = getDb().select({ n: count() })
    .from(schema.spaceEmojis)
    .where(eq(schema.spaceEmojis.spaceId, spaceId))
    .get();
  return row?.n ?? 0;
}

/** Whether another emoji of the space already has `name`, ignoring case. */
function nameTaken(spaceId: string, name: string, exceptId?: string): boolean {
  const conditions = [
    eq(schema.spaceEmojis.spaceId, spaceId),
    sql`lower(${schema.spaceEmojis.name}) = ${name.toLowerCase()}`,
  ];
  if (exceptId) conditions.push(ne(schema.spaceEmojis.id, exceptId));
  return getDb().select({ id: schema.spaceEmojis.id }).from(schema.spaceEmojis).where(and(...conditions)).get() !== undefined;
}

/** The unique (space, lower(name)) index refused a write that raced past `nameTaken`. */
function isNameConflict(err: unknown): boolean {
  return err instanceof Error
    && 'code' in err
    && (err as { code?: unknown }).code === 'SQLITE_CONSTRAINT_UNIQUE'
    && err.message.includes('space_emojis');
}

function removeFile(filePath: string): void {
  try { fs.unlinkSync(filePath); } catch { /* the janitor reaps what is left */ }
}

/**
 * Custom emoji routes. An emoji belongs to a space and lives on that space's
 * own instance; a client reaches it through the space's origin
 * (`getApiForOrigin(space._instanceOrigin)`), and `request.userId` is the
 * caller's id on this instance, which is what every check below compares.
 */
export async function emojiRoutes(app: FastifyInstance): Promise<void> {
  // GET /api/users/@me/emojis — every emoji of every space the caller is a member of here
  app.get('/api/users/@me/emojis', {
    preHandler: authenticate,
  }, async (request, reply) => {
    return reply.code(200).send(listMemberEmojis(request.userId));
  });

  // GET /api/spaces/:id/emojis — every emoji of the space (members only)
  app.get<{ Params: { id: string } }>('/api/spaces/:id/emojis', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const { id } = request.params;
    if (!spaceExists(id)) return sendError(reply, 404, 'space_not_found');
    if (!isMember(id, request.userId) && !hasPermission(request.userId, id, PermissionBits.MANAGE_EMOJIS)) {
      return sendError(reply, 403, 'not_space_member');
    }
    return reply.code(200).send(listSpaceEmojis(id));
  });

  // POST /api/spaces/:id/emojis — turn an uploaded image attachment into an emoji
  app.post<{ Params: { id: string }; Body: CreateSpaceEmojiRequest }>('/api/spaces/:id/emojis', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const { id: spaceId } = request.params;
    const userId = request.userId;
    const body = (request.body ?? {}) as Partial<CreateSpaceEmojiRequest>;
    const db = getDb();

    if (!spaceExists(spaceId)) return sendError(reply, 404, 'space_not_found');
    if (!hasPermission(userId, spaceId, PermissionBits.MANAGE_EMOJIS)) {
      return sendError(reply, 403, 'missing_permission', { permission: 'MANAGE_EMOJIS' });
    }

    const name = parseName(body.name);
    if (!name.ok) return name.send(reply);
    if (nameTaken(spaceId, name.value)) return sendError(reply, 409, 'emoji_name_taken');

    if (emojiCount(spaceId) >= EMOJI_MAX_PER_SPACE) {
      return sendError(reply, 400, 'emoji_limit_reached', { max: EMOJI_MAX_PER_SPACE });
    }

    if (typeof body.attachmentId !== 'string' || body.attachmentId.length === 0) {
      return sendError(reply, 400, 'emoji_attachment_required');
    }
    const attachment = db.select().from(schema.attachments)
      .where(eq(schema.attachments.id, body.attachmentId)).get();
    if (!attachment) return sendError(reply, 404, 'attachment_not_found');
    if (attachment.uploaderId !== userId) return sendError(reply, 403, 'attachment_not_owned');
    if (attachment.messageId !== null || attachment.dmMessageId !== null) {
      return sendError(reply, 400, 'attachment_invalid');
    }

    const storedName = path.basename(attachment.filename);
    const sourcePath = path.join(config.uploadDir, storedName);
    let source: Buffer;
    try {
      if (fs.statSync(sourcePath).size > EMOJI_MAX_FILE_BYTES || attachment.size > EMOJI_MAX_FILE_BYTES) {
        return sendError(reply, 400, 'emoji_file_too_large', { max: EMOJI_MAX_FILE_BYTES / 1024 });
      }
      source = fs.readFileSync(sourcePath);
    } catch {
      return sendError(reply, 404, 'attachment_not_found');
    }

    const image = await processEmojiImage(source);
    if (!image.ok) return sendError(reply, 400, 'emoji_format_unsupported');

    // The emoji keeps the attachment's snowflake as its id, so its token is
    // stable from the first message it is used in.
    const emojiId = attachment.id;
    const filename = emojiFilename(emojiId);
    const targetPath = path.join(config.uploadDir, filename);
    fs.writeFileSync(targetPath, image.data);

    const now = Date.now();
    const row = {
      id: emojiId,
      spaceId,
      name: name.value,
      animated: image.animated,
      filename,
      createdBy: userId,
      createdAt: now,
      updatedAt: now,
    };

    let inserted: boolean;
    try {
      inserted = db.transaction((tx) => {
        // Checked again inside the write so two concurrent uploads cannot
        // both take the last slot.
        const current = tx.select({ n: count() }).from(schema.spaceEmojis)
          .where(eq(schema.spaceEmojis.spaceId, spaceId)).get();
        if ((current?.n ?? 0) >= EMOJI_MAX_PER_SPACE) return false;
        tx.insert(schema.spaceEmojis).values(row).run();
        // The image now lives in space_emojis; the attachment row would
        // otherwise be swept as an unlinked upload.
        tx.delete(schema.attachments).where(eq(schema.attachments.id, attachment.id)).run();
        return true;
      });
    } catch (err) {
      removeFile(targetPath);
      if (isNameConflict(err)) return sendError(reply, 409, 'emoji_name_taken');
      throw err;
    }
    if (!inserted) {
      removeFile(targetPath);
      return sendError(reply, 400, 'emoji_limit_reached', { max: EMOJI_MAX_PER_SPACE });
    }
    // The uploaded original (and its thumbnail) is referenced by nothing now.
    deleteUploadFile(storedName);

    const stored = db.select().from(schema.spaceEmojis).where(eq(schema.spaceEmojis.id, emojiId)).get();
    if (!stored) return sendError(reply, 500, 'internal_error');
    const emoji = toSpaceEmoji(stored);
    connectionManager.sendToSpace(spaceId, { type: 'space_emoji_created', emoji });
    return reply.code(201).send(emoji);
  });

  // PATCH /api/spaces/:id/emojis/:emojiId — rename
  app.patch<{ Params: { id: string; emojiId: string }; Body: UpdateSpaceEmojiRequest }>('/api/spaces/:id/emojis/:emojiId', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const { id: spaceId, emojiId } = request.params;
    const body = (request.body ?? {}) as Partial<UpdateSpaceEmojiRequest>;
    const db = getDb();

    if (!spaceExists(spaceId)) return sendError(reply, 404, 'space_not_found');
    if (!hasPermission(request.userId, spaceId, PermissionBits.MANAGE_EMOJIS)) {
      return sendError(reply, 403, 'missing_permission', { permission: 'MANAGE_EMOJIS' });
    }
    const existing = db.select().from(schema.spaceEmojis)
      .where(and(eq(schema.spaceEmojis.id, emojiId), eq(schema.spaceEmojis.spaceId, spaceId))).get();
    if (!existing) return sendError(reply, 404, 'emoji_not_found');

    if (body.name === undefined) return sendError(reply, 400, 'no_fields_to_update');
    const name = parseName(body.name);
    if (!name.ok) return name.send(reply);
    if (name.value === existing.name) return reply.code(200).send(toSpaceEmoji(existing));
    if (nameTaken(spaceId, name.value, emojiId)) return sendError(reply, 409, 'emoji_name_taken');

    try {
      db.update(schema.spaceEmojis)
        .set({ name: name.value, updatedAt: Date.now() })
        .where(eq(schema.spaceEmojis.id, emojiId))
        .run();
    } catch (err) {
      if (isNameConflict(err)) return sendError(reply, 409, 'emoji_name_taken');
      throw err;
    }

    const stored = db.select().from(schema.spaceEmojis).where(eq(schema.spaceEmojis.id, emojiId)).get();
    if (!stored) return sendError(reply, 404, 'emoji_not_found');
    const emoji = toSpaceEmoji(stored);
    connectionManager.sendToSpace(spaceId, { type: 'space_emoji_updated', emoji });
    return reply.code(200).send(emoji);
  });

  // DELETE /api/spaces/:id/emojis/:emojiId — remove an emoji and its file
  app.delete<{ Params: { id: string; emojiId: string } }>('/api/spaces/:id/emojis/:emojiId', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const { id: spaceId, emojiId } = request.params;
    const db = getDb();

    if (!spaceExists(spaceId)) return sendError(reply, 404, 'space_not_found');
    if (!hasPermission(request.userId, spaceId, PermissionBits.MANAGE_EMOJIS)) {
      return sendError(reply, 403, 'missing_permission', { permission: 'MANAGE_EMOJIS' });
    }
    const existing = db.select().from(schema.spaceEmojis)
      .where(and(eq(schema.spaceEmojis.id, emojiId), eq(schema.spaceEmojis.spaceId, spaceId))).get();
    if (!existing) return sendError(reply, 404, 'emoji_not_found');

    db.delete(schema.spaceEmojis).where(eq(schema.spaceEmojis.id, emojiId)).run();
    deleteUploadFile(existing.filename);

    connectionManager.sendToSpace(spaceId, { type: 'space_emoji_deleted', spaceId, emojiId });
    return reply.code(200).send({ success: true });
  });
}

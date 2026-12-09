import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { and, count, eq } from 'drizzle-orm';
import {
  SOUNDBOARD_MAX_SOUNDS,
  SOUNDBOARD_MAX_FILE_BYTES,
  SOUNDBOARD_MAX_DURATION_MS,
  SOUNDBOARD_DURATION_TOLERANCE_MS,
  SOUNDBOARD_NAME_MIN_LENGTH,
  SOUNDBOARD_NAME_MAX_LENGTH,
  SOUNDBOARD_VOLUME_MIN,
  SOUNDBOARD_VOLUME_MAX,
  SOUNDBOARD_VOLUME_DEFAULT,
  normalizeSoundboardName,
  isValidSoundboardEmoji,
  type CreateSoundboardSoundRequest,
  type UpdateSoundboardSoundRequest,
} from '@backspace/shared';
import { getDb, schema } from '../db/index.js';
import { authenticate } from '../utils/auth.js';
import { hasPermission, isMember, PermissionBits } from '../utils/permissions.js';
import { sendError } from '../utils/httpErrors.js';
import { config } from '../config.js';
import { connectionManager } from '../ws/handler.js';
import { deleteUploadFile } from '../utils/fileCleanup.js';
import { probeAudio, resolveDurationMs } from '../utils/audioProbe.js';
import { listSpaceSounds, toSoundboardSound } from '../utils/soundboard.js';

type FieldResult<T> = { ok: true; value: T } | { ok: false; send: (reply: FastifyReply) => FastifyReply };

function parseName(raw: unknown): FieldResult<string> {
  const name = typeof raw === 'string' ? normalizeSoundboardName(raw) : '';
  if (name.length < SOUNDBOARD_NAME_MIN_LENGTH || name.length > SOUNDBOARD_NAME_MAX_LENGTH) {
    return {
      ok: false,
      send: (reply) => sendError(reply, 400, 'soundboard_name_length', { min: SOUNDBOARD_NAME_MIN_LENGTH, max: SOUNDBOARD_NAME_MAX_LENGTH }),
    };
  }
  return { ok: true, value: name };
}

/** `null`, `''` and an absent field all mean "no emoji". */
function parseEmoji(raw: unknown): FieldResult<string | null> {
  if (raw === undefined || raw === null || raw === '') return { ok: true, value: null };
  if (typeof raw !== 'string' || !isValidSoundboardEmoji(raw)) {
    return { ok: false, send: (reply) => sendError(reply, 400, 'soundboard_emoji_invalid') };
  }
  return { ok: true, value: raw };
}

function parseVolume(raw: unknown): FieldResult<number> {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < SOUNDBOARD_VOLUME_MIN || raw > SOUNDBOARD_VOLUME_MAX) {
    return {
      ok: false,
      send: (reply) => sendError(reply, 400, 'soundboard_volume_invalid', { min: SOUNDBOARD_VOLUME_MIN, max: SOUNDBOARD_VOLUME_MAX }),
    };
  }
  return { ok: true, value: raw };
}

function spaceExists(spaceId: string): boolean {
  return getDb().select({ id: schema.spaces.id }).from(schema.spaces).where(eq(schema.spaces.id, spaceId)).get() !== undefined;
}

function soundCount(spaceId: string): number {
  const row = getDb().select({ n: count() })
    .from(schema.soundboardSounds)
    .where(eq(schema.soundboardSounds.spaceId, spaceId))
    .get();
  return row?.n ?? 0;
}

/**
 * Soundboard routes. Sounds belong to a space and live on that space's own
 * instance; a client reaches them through the space's origin
 * (`getApiForOrigin(space._instanceOrigin)`), and `request.userId` is the
 * caller's id on this instance, which is what every check below compares.
 */
export async function soundboardRoutes(app: FastifyInstance): Promise<void> {
  // GET /api/spaces/:id/soundboard — every sound of the space (members only)
  app.get<{ Params: { id: string } }>('/api/spaces/:id/soundboard', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const { id } = request.params;
    if (!spaceExists(id)) return sendError(reply, 404, 'space_not_found');
    if (!isMember(id, request.userId) && !hasPermission(request.userId, id, PermissionBits.MANAGE_SOUNDBOARD)) {
      return sendError(reply, 403, 'not_space_member');
    }
    return reply.code(200).send(listSpaceSounds(id));
  });

  // POST /api/spaces/:id/soundboard — turn an uploaded audio attachment into a sound
  app.post<{ Params: { id: string }; Body: CreateSoundboardSoundRequest }>('/api/spaces/:id/soundboard', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const { id: spaceId } = request.params;
    const userId = request.userId;
    const body = (request.body ?? {}) as Partial<CreateSoundboardSoundRequest>;
    const db = getDb();

    if (!spaceExists(spaceId)) return sendError(reply, 404, 'space_not_found');
    if (!hasPermission(userId, spaceId, PermissionBits.MANAGE_SOUNDBOARD)) {
      return sendError(reply, 403, 'missing_permission', { permission: 'MANAGE_SOUNDBOARD' });
    }

    const name = parseName(body.name);
    if (!name.ok) return name.send(reply);
    const emoji = parseEmoji(body.emoji);
    if (!emoji.ok) return emoji.send(reply);
    const volume = body.volume === undefined ? { ok: true as const, value: SOUNDBOARD_VOLUME_DEFAULT } : parseVolume(body.volume);
    if (!volume.ok) return volume.send(reply);

    if (soundCount(spaceId) >= SOUNDBOARD_MAX_SOUNDS) {
      return sendError(reply, 400, 'soundboard_limit_reached', { max: SOUNDBOARD_MAX_SOUNDS });
    }

    if (typeof body.attachmentId !== 'string' || body.attachmentId.length === 0) {
      return sendError(reply, 400, 'soundboard_attachment_required');
    }
    const attachment = db.select().from(schema.attachments)
      .where(eq(schema.attachments.id, body.attachmentId)).get();
    if (!attachment) return sendError(reply, 404, 'attachment_not_found');
    if (attachment.uploaderId !== userId) return sendError(reply, 403, 'attachment_not_owned');
    if (attachment.messageId !== null || attachment.dmMessageId !== null) {
      return sendError(reply, 400, 'attachment_invalid');
    }

    const maxKb = SOUNDBOARD_MAX_FILE_BYTES / 1024;
    const storedName = path.basename(attachment.filename);
    const filePath = path.join(config.uploadDir, storedName);
    let fileSize: number;
    try {
      fileSize = fs.statSync(filePath).size;
    } catch {
      return sendError(reply, 404, 'attachment_not_found');
    }
    if (fileSize > SOUNDBOARD_MAX_FILE_BYTES || attachment.size > SOUNDBOARD_MAX_FILE_BYTES) {
      return sendError(reply, 400, 'soundboard_file_too_large', { max: maxKb });
    }

    const probe = probeAudio(fs.readFileSync(filePath));
    if (!probe || !probe.supported) return sendError(reply, 400, 'soundboard_format_unsupported');
    const durationMs = resolveDurationMs(probe.durationMs, attachment.duration);
    if (durationMs === null) return sendError(reply, 400, 'soundboard_duration_unknown');
    if (durationMs > SOUNDBOARD_MAX_DURATION_MS + SOUNDBOARD_DURATION_TOLERANCE_MS) {
      return sendError(reply, 400, 'soundboard_duration_too_long', { max: SOUNDBOARD_MAX_DURATION_MS / 1000 });
    }

    // The file is served by extension once its attachment row is gone, so it
    // carries the extension of the container its bytes are in, whatever the
    // uploader named it.
    const canonicalName = `${path.basename(storedName, path.extname(storedName))}${probe.extension}`;
    const canonicalPath = path.join(config.uploadDir, canonicalName);
    const renamed = canonicalName !== storedName;
    if (renamed) fs.renameSync(filePath, canonicalPath);

    const now = Date.now();
    const row = {
      id: attachment.id,
      spaceId,
      name: name.value,
      emoji: emoji.value,
      volume: volume.value,
      filename: canonicalName,
      mimetype: probe.mimetype,
      size: fileSize,
      durationMs,
      createdBy: userId,
      createdAt: now,
      updatedAt: now,
    };

    let inserted: boolean;
    try {
      inserted = db.transaction((tx) => {
        // Checked again inside the write so two concurrent uploads cannot
        // both take the last slot.
        const current = tx.select({ n: count() }).from(schema.soundboardSounds)
          .where(eq(schema.soundboardSounds.spaceId, spaceId)).get();
        if ((current?.n ?? 0) >= SOUNDBOARD_MAX_SOUNDS) return false;
        tx.insert(schema.soundboardSounds).values(row).run();
        // The reference now lives in soundboard_sounds, as a space icon's
        // lives in spaces.icon; the attachment row would otherwise be swept
        // as an unlinked upload.
        tx.delete(schema.attachments).where(eq(schema.attachments.id, attachment.id)).run();
        return true;
      });
    } catch (err) {
      if (renamed) {
        try { fs.renameSync(canonicalPath, filePath); } catch { /* the janitor reaps what is left */ }
      }
      throw err;
    }
    if (!inserted) {
      if (renamed) {
        try { fs.renameSync(canonicalPath, filePath); } catch { /* the janitor reaps what is left */ }
      }
      return sendError(reply, 400, 'soundboard_limit_reached', { max: SOUNDBOARD_MAX_SOUNDS });
    }

    const stored = db.select().from(schema.soundboardSounds).where(eq(schema.soundboardSounds.id, row.id)).get();
    if (!stored) return sendError(reply, 500, 'internal_error');
    const sound = toSoundboardSound(stored);
    connectionManager.sendToSpace(spaceId, { type: 'soundboard_sound_created', sound });
    return reply.code(201).send(sound);
  });

  // PATCH /api/spaces/:id/soundboard/:soundId — rename, change emoji or volume
  app.patch<{ Params: { id: string; soundId: string }; Body: UpdateSoundboardSoundRequest }>('/api/spaces/:id/soundboard/:soundId', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const { id: spaceId, soundId } = request.params;
    const body = (request.body ?? {}) as UpdateSoundboardSoundRequest;
    const db = getDb();

    if (!spaceExists(spaceId)) return sendError(reply, 404, 'space_not_found');
    if (!hasPermission(request.userId, spaceId, PermissionBits.MANAGE_SOUNDBOARD)) {
      return sendError(reply, 403, 'missing_permission', { permission: 'MANAGE_SOUNDBOARD' });
    }
    const existing = db.select().from(schema.soundboardSounds)
      .where(and(eq(schema.soundboardSounds.id, soundId), eq(schema.soundboardSounds.spaceId, spaceId))).get();
    if (!existing) return sendError(reply, 404, 'soundboard_sound_not_found');

    const updates: Partial<typeof schema.soundboardSounds.$inferInsert> = {};
    if (body.name !== undefined) {
      const name = parseName(body.name);
      if (!name.ok) return name.send(reply);
      updates.name = name.value;
    }
    if (body.emoji !== undefined) {
      const emoji = parseEmoji(body.emoji);
      if (!emoji.ok) return emoji.send(reply);
      updates.emoji = emoji.value;
    }
    if (body.volume !== undefined) {
      const volume = parseVolume(body.volume);
      if (!volume.ok) return volume.send(reply);
      updates.volume = volume.value;
    }
    if (Object.keys(updates).length === 0) return sendError(reply, 400, 'no_fields_to_update');

    updates.updatedAt = Date.now();
    db.update(schema.soundboardSounds).set(updates).where(eq(schema.soundboardSounds.id, soundId)).run();

    const stored = db.select().from(schema.soundboardSounds).where(eq(schema.soundboardSounds.id, soundId)).get();
    if (!stored) return sendError(reply, 404, 'soundboard_sound_not_found');
    const sound = toSoundboardSound(stored);
    connectionManager.sendToSpace(spaceId, { type: 'soundboard_sound_updated', sound });
    return reply.code(200).send(sound);
  });

  // DELETE /api/spaces/:id/soundboard/:soundId — remove a sound and its file
  app.delete<{ Params: { id: string; soundId: string } }>('/api/spaces/:id/soundboard/:soundId', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const { id: spaceId, soundId } = request.params;
    const db = getDb();

    if (!spaceExists(spaceId)) return sendError(reply, 404, 'space_not_found');
    if (!hasPermission(request.userId, spaceId, PermissionBits.MANAGE_SOUNDBOARD)) {
      return sendError(reply, 403, 'missing_permission', { permission: 'MANAGE_SOUNDBOARD' });
    }
    const existing = db.select().from(schema.soundboardSounds)
      .where(and(eq(schema.soundboardSounds.id, soundId), eq(schema.soundboardSounds.spaceId, spaceId))).get();
    if (!existing) return sendError(reply, 404, 'soundboard_sound_not_found');

    db.delete(schema.soundboardSounds).where(eq(schema.soundboardSounds.id, soundId)).run();
    deleteUploadFile(existing.filename);

    connectionManager.sendToSpace(spaceId, { type: 'soundboard_sound_deleted', spaceId, soundId });
    return reply.code(200).send({ success: true });
  });
}

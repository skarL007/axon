import fs from 'fs';
import path from 'path';
import { eq, or } from 'drizzle-orm';
import { config } from '../config.js';
import { getDb, schema } from '../db/index.js';
import { thumbFilename } from './thumbnail.js';
import type { ErrorCode } from '@backspace/shared/src/errors';

const UPLOADS_PREFIX = '/api/uploads/';

/** Strip a leading `/api/uploads/` prefix if present and trim whitespace. */
export function stripUploadsPrefix(raw: string): string {
  const trimmed = raw.trim();
  return trimmed.startsWith(UPLOADS_PREFIX) ? trimmed.slice(UPLOADS_PREFIX.length) : trimmed;
}

/**
 * Validates that a string is a safe asset URL: empty/null (clearing), http/https,
 * `/api/uploads/<bare-filename>`, or a bare filename with no path traversal.
 */
export function isValidUploadAssetUrl(url: string | null | undefined): boolean {
  if (!url || url.trim().length === 0) return true;
  const trimmed = url.trim();
  if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) return true;
  if (trimmed.startsWith(UPLOADS_PREFIX)) {
    const rest = trimmed.slice(UPLOADS_PREFIX.length);
    return rest.length > 0 && !rest.includes('/') && !rest.includes('\\') && !rest.includes('..');
  }
  if (!trimmed.includes('/') && !trimmed.includes('\\') && !trimmed.includes('..')) return true;
  return false;
}

export type ClaimImageResult =
  | { ok: true; value: string | null; claimedLocal: boolean }
  | { ok: false; status: 400 | 403; code: ErrorCode };

/**
 * Validate and claim a profile/space image value (`avatar`, `banner`, `icon`).
 *
 * - Empty / null clears the field.
 * - `http://` / `https://` passes through without touching local storage.
 * - Re-sending the entity's own current local filename (with or without
 *   `/api/uploads/`) is an idempotent no-op.
 * - Any NEW local upload filename must match an unlinked image attachment row
 *   owned by `userId` (`uploaderId === userId`, `messageId === null`,
 *   `dmMessageId === null`, non-SVG `image/*`), preventing IDOR deletion or
 *   in-place overwrite of another user's files in `data/uploads/`.
 */
export function claimUploadedImage(
  raw: string | null | undefined,
  userId: string,
  currentValue: string | null | undefined,
  invalidUrlCode: ErrorCode,
): ClaimImageResult {
  if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim().length === 0)) {
    return { ok: true, value: null, claimedLocal: false };
  }
  if (typeof raw !== 'string' || !isValidUploadAssetUrl(raw)) {
    return { ok: false, status: 400, code: invalidUrlCode };
  }

  const trimmed = raw.trim();
  if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
    return { ok: true, value: trimmed, claimedLocal: false };
  }

  const normalized = stripUploadsPrefix(trimmed);
  if (
    !normalized ||
    normalized !== path.basename(normalized) ||
    normalized.includes('/') ||
    normalized.includes('\\') ||
    normalized.includes('..')
  ) {
    return { ok: false, status: 400, code: invalidUrlCode };
  }

  // Re-submitting the already-owned current filename (e.g. with `/api/uploads/` prefix)
  // is a safe no-op and must not fail ownership or trigger self-deletion.
  if (currentValue && !currentValue.startsWith('http') && stripUploadsPrefix(currentValue) === normalized) {
    return { ok: true, value: normalized, claimedLocal: false };
  }

  const db = getDb();
  const attachment = db
    .select()
    .from(schema.attachments)
    .where(eq(schema.attachments.filename, normalized))
    .get();

  if (!attachment) {
    return { ok: false, status: 400, code: 'attachment_invalid' };
  }
  if (attachment.uploaderId !== userId) {
    return { ok: false, status: 403, code: 'attachment_not_owned' };
  }
  if (attachment.messageId !== null || attachment.dmMessageId !== null) {
    return { ok: false, status: 400, code: 'attachment_invalid' };
  }
  if (!attachment.mimetype.startsWith('image/') || attachment.mimetype === 'image/svg+xml') {
    return { ok: false, status: 400, code: invalidUrlCode };
  }

  return { ok: true, value: normalized, claimedLocal: true };
}

/**
 * Defense-in-depth check: true if any row across users, spaces, space_members,
 * dm_channels, emojis, soundboard_sounds, or attachments still references `filename`.
 */
export function isUploadFileStillReferenced(filename: string): boolean {
  const safeName = path.basename(stripUploadsPrefix(filename));
  if (!safeName) return false;
  const prefixed = `${UPLOADS_PREFIX}${safeName}`;
  const db = getDb();

  if (db.select({ id: schema.users.id }).from(schema.users)
    .where(or(
      eq(schema.users.avatar, safeName),
      eq(schema.users.avatar, prefixed),
      eq(schema.users.banner, safeName),
      eq(schema.users.banner, prefixed),
    )).get()) {
    return true;
  }
  if (db.select({ id: schema.spaces.id }).from(schema.spaces)
    .where(or(
      eq(schema.spaces.icon, safeName),
      eq(schema.spaces.icon, prefixed),
      eq(schema.spaces.banner, safeName),
      eq(schema.spaces.banner, prefixed),
    )).get()) {
    return true;
  }
  if (db.select({ spaceId: schema.spaceMembers.spaceId }).from(schema.spaceMembers)
    .where(or(
      eq(schema.spaceMembers.avatar, safeName),
      eq(schema.spaceMembers.avatar, prefixed),
    )).get()) {
    return true;
  }
  if (db.select({ id: schema.dmChannels.id }).from(schema.dmChannels)
    .where(or(
      eq(schema.dmChannels.icon, safeName),
      eq(schema.dmChannels.icon, prefixed),
    )).get()) {
    return true;
  }
  if (db.select({ id: schema.spaceEmojis.id }).from(schema.spaceEmojis)
    .where(eq(schema.spaceEmojis.filename, safeName)).get()) {
    return true;
  }
  if (db.select({ id: schema.soundboardSounds.id }).from(schema.soundboardSounds)
    .where(eq(schema.soundboardSounds.filename, safeName)).get()) {
    return true;
  }
  if (db.select({ id: schema.attachments.id }).from(schema.attachments)
    .where(eq(schema.attachments.filename, safeName)).get()) {
    return true;
  }

  return false;
}

/** Delete an uploaded file from disk only if no DB row still references it. */
export function deleteUploadFileIfUnreferenced(filename: string): boolean {
  if (isUploadFileStillReferenced(filename)) return false;
  deleteUploadFile(filename);
  return true;
}

/**
 * Delete a single uploaded file by its stored filename.
 * Uses path.basename() to prevent directory traversal attacks.
 * Tolerates ENOENT (file already gone) but logs other errors.
 * Also attempts to delete the corresponding thumbnail if one exists.
 */
export function deleteUploadFile(filename: string): void {
  const safeName = path.basename(filename);
  const filePath = path.join(config.uploadDir, safeName);
  try {
    fs.unlinkSync(filePath);
  } catch (err: any) {
    if (err.code !== 'ENOENT') {
      console.error(`Failed to delete upload file ${safeName}:`, err.message);
    }
  }

  // Also attempt to delete the thumbnail variant
  const thumbName = thumbFilename(safeName);
  const thumbPath = path.join(config.uploadDir, thumbName);
  try {
    fs.unlinkSync(thumbPath);
  } catch {
    // Thumbnail may not exist — that's fine
  }
}

/**
 * Delete multiple uploaded files from disk.
 * Accepts rows with a `filename` property (e.g. attachment query results).
 */
export function deleteAttachmentFiles(rows: { filename: string }[]): void {
  for (const row of rows) {
    deleteUploadFile(row.filename);
  }
}

/**
 * Delete the attachment DB record for a given filename, plus its thumbnail.
 * Used when profile images (avatars, banners, icons) are set or replaced —
 * the file reference moves to users/spaces tables, making the attachment
 * record unnecessary. Idempotent (no-op if record doesn't exist).
 */
export function deleteAttachmentByFilename(filename: string): void {
  const db = getDb();
  const safeName = path.basename(filename);

  // Read the record first to get the thumbnail filename before deleting
  const record = db.select({
    id: schema.attachments.id,
    thumbnailFilename: schema.attachments.thumbnailFilename,
  }).from(schema.attachments)
    .where(eq(schema.attachments.filename, safeName))
    .get();
  if (!record) return;

  // Delete thumbnail from disk (profile images don't need thumbnails)
  if (record.thumbnailFilename) {
    const thumbPath = path.join(config.uploadDir, path.basename(record.thumbnailFilename));
    try { fs.unlinkSync(thumbPath); } catch { /* may not exist */ }
  }

  // Delete the attachment record
  db.delete(schema.attachments)
    .where(eq(schema.attachments.id, record.id))
    .run();
}

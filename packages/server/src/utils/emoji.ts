import { asc, eq, inArray } from 'drizzle-orm';
import { safeSharp, probeSafeImageMetadata } from './safeSharp.js';
import {
  EMOJI_FILE_FORMATS,
  EMOJI_IMAGE_SIZE,
  type SpaceEmoji,
} from '@backspace/shared';
import { getDb, schema } from '../db/index.js';

type EmojiRow = typeof schema.spaceEmojis.$inferSelect;

/** The wire shape of a stored emoji. */
export function toSpaceEmoji(row: EmojiRow): SpaceEmoji {
  return {
    id: row.id,
    spaceId: row.spaceId,
    name: row.name,
    animated: row.animated,
    filename: row.filename,
    createdBy: row.createdBy ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** Every emoji of a space, oldest first (the order the settings grid and the picker show). */
export function listSpaceEmojis(spaceId: string): SpaceEmoji[] {
  return getDb().select()
    .from(schema.spaceEmojis)
    .where(eq(schema.spaceEmojis.spaceId, spaceId))
    .orderBy(asc(schema.spaceEmojis.createdAt), asc(schema.spaceEmojis.id))
    .all()
    .map(toSpaceEmoji);
}

/**
 * Every emoji of every space `userId` (an id on this instance) is a member of
 * here, grouped by space in join order of the rows, each space's emoji oldest
 * first. What a member may use anywhere, DMs included.
 */
export function listMemberEmojis(userId: string): SpaceEmoji[] {
  const db = getDb();
  const spaceIds = db.select({ spaceId: schema.spaceMembers.spaceId })
    .from(schema.spaceMembers)
    .where(eq(schema.spaceMembers.userId, userId))
    .all()
    .map((row) => row.spaceId);
  if (spaceIds.length === 0) return [];
  return db.select()
    .from(schema.spaceEmojis)
    .where(inArray(schema.spaceEmojis.spaceId, spaceIds))
    .orderBy(asc(schema.spaceEmojis.spaceId), asc(schema.spaceEmojis.createdAt), asc(schema.spaceEmojis.id))
    .all()
    .map(toSpaceEmoji);
}

/** The stored file of an emoji: one canonical name per id, never an attachment's name. */
export function emojiFilename(emojiId: string): string {
  return `emoji-${emojiId}.webp`;
}

export type EmojiImageResult =
  | { ok: true; animated: boolean; data: Buffer; width: number; height: number }
  | { ok: false };

const ACCEPTED_FORMATS: ReadonlySet<string> = new Set(EMOJI_FILE_FORMATS);

/**
 * Read an uploaded image from its bytes and re-encode it as the stored emoji:
 * WebP that fits inside EMOJI_IMAGE_SIZE square, aspect ratio kept, never
 * enlarged, every frame kept for an animated GIF or WebP. The container is
 * whatever the bytes are, not what the file was called; anything other than
 * PNG, GIF, WebP or JPEG, or bytes sharp cannot decode, is refused.
 */
export async function processEmojiImage(input: Buffer): Promise<EmojiImageResult> {
  let format: string | undefined;
  let pages = 1;
  try {
    const meta = await probeSafeImageMetadata(input, { animated: true });
    format = meta.format;
    pages = meta.pages ?? 1;
  } catch {
    return { ok: false };
  }
  if (!format || !ACCEPTED_FORMATS.has(format)) return { ok: false };
  const animated = pages > 1 && (format === 'gif' || format === 'webp');

  try {
    // A still photo is turned upright from its EXIF orientation first.
    const source = animated ? safeSharp(input, { animated: true, pages }) : safeSharp(input).rotate();
    const { data, info } = await source
      .resize({ width: EMOJI_IMAGE_SIZE, height: EMOJI_IMAGE_SIZE, fit: 'inside', withoutEnlargement: true })
      .webp(animated ? { quality: 80, effort: 4, loop: 0 } : { quality: 90, alphaQuality: 100, effort: 4 })
      .toBuffer({ resolveWithObject: true });
    const height = animated && info.pageHeight ? info.pageHeight : info.height;
    return { ok: true, animated, data, width: info.width, height };
  } catch {
    return { ok: false };
  }
}

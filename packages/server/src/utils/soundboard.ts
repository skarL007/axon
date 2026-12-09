import { asc, eq } from 'drizzle-orm';
import { SoundboardCooldown, type SoundboardSound } from '@backspace/shared';
import { getDb, schema } from '../db/index.js';

export { SoundboardCooldown };

type SoundRow = typeof schema.soundboardSounds.$inferSelect;

/** The wire shape of a stored sound. */
export function toSoundboardSound(row: SoundRow): SoundboardSound {
  return {
    id: row.id,
    spaceId: row.spaceId,
    name: row.name,
    emoji: row.emoji ?? null,
    volume: row.volume,
    filename: row.filename,
    mimetype: row.mimetype,
    size: row.size,
    durationMs: row.durationMs,
    createdBy: row.createdBy ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** Every sound of a space, oldest first (the order the grid shows). */
export function listSpaceSounds(spaceId: string): SoundboardSound[] {
  return getDb().select()
    .from(schema.soundboardSounds)
    .where(eq(schema.soundboardSounds.spaceId, spaceId))
    .orderBy(asc(schema.soundboardSounds.createdAt), asc(schema.soundboardSounds.id))
    .all()
    .map(toSoundboardSound);
}

export function getSound(soundId: string): SoundboardSound | null {
  const row = getDb().select()
    .from(schema.soundboardSounds)
    .where(eq(schema.soundboardSounds.id, soundId))
    .get();
  return row ? toSoundboardSound(row) : null;
}

/**
 * The instance-wide cooldown the `soundboard_play` handler spends from, keyed
 * by the user's id on this instance (the id the WebSocket authenticated), so
 * one person playing from two tabs shares one bucket. In memory on purpose,
 * like voice rooms: a restart forgets cooldowns along with every voice session.
 */
export const soundboardCooldown = new SoundboardCooldown();

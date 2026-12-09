import type Database from 'better-sqlite3';
import {
  deriveLocalBadges,
  normalizeGrantedBadges,
  normalizeProfileBadges,
  ownsChosenStatus,
  type ProfileBadgeId,
} from '@backspace/shared';
import { getRawDb, type schema } from '../db/index.js';

type UserRow = typeof schema.users.$inferSelect;

/** The columns badge derivation reads. Outbox queries select exactly these. */
export type BadgeSourceRow = Pick<UserRow, 'homeInstance' | 'federationHomeOrphaned' | 'isAdmin' | 'isDeleted' | 'createdAt' | 'badges'>;

/**
 * Creation time of the instance's first local account, per open database.
 * Once a local account exists the value never changes (accounts are
 * tombstoned, never removed, so the first row stays), so it is read once per
 * database handle. "No local account yet" is not cached: the next
 * registration must be able to set it.
 */
const instanceEpochByDb = new WeakMap<Database.Database, number>();

function currentRawDb(): Database.Database | null {
  try {
    const raw = getRawDb();
    return raw && typeof raw === 'object' && typeof raw.prepare === 'function' ? raw : null;
  } catch {
    // The database is not open (or a test replaced the module): no epoch.
    return null;
  }
}

export function getInstanceEpoch(): number | null {
  const raw = currentRawDb();
  if (!raw) return null;
  const cached = instanceEpochByDb.get(raw);
  if (cached !== undefined) return cached;
  try {
    const row = raw.prepare('SELECT MIN(created_at) AS first FROM users WHERE home_instance IS NULL').get() as { first: number | null } | undefined;
    const first = row?.first;
    if (typeof first !== 'number') return null;
    instanceEpochByDb.set(raw, first);
    return first;
  } catch {
    return null;
  }
}

/**
 * The badges an account shows, in display order.
 *
 * An account this instance owns (native, or detached and now sovereign) gets
 * the derived badges plus the ones an admin granted here. A replicated
 * account shows exactly what its home instance reported in the profile sync:
 * nothing is derived for it, since being an admin or an early member is a
 * fact about its home. Tombstones show none.
 */
export function profileBadgesForRow(row: BadgeSourceRow): ProfileBadgeId[] {
  if (row.isDeleted === 1) return [];
  if (!ownsChosenStatus(row)) return normalizeProfileBadges(row.badges);
  const derived = deriveLocalBadges({
    isAdmin: row.isAdmin === 1,
    createdAt: row.createdAt,
    instanceEpoch: getInstanceEpoch(),
  });
  return normalizeProfileBadges([...derived, ...normalizeGrantedBadges(row.badges)]);
}

/** The stored form of a badge list: JSON text, or null when empty. */
export function serializeBadges(badges: readonly string[]): string | null {
  return badges.length > 0 ? JSON.stringify(badges) : null;
}

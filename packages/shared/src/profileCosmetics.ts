/**
 * Profile cosmetics: avatar decorations and profile badges.
 *
 * Both are open to everyone on Axon (every Nitro-style perk is free). The ids
 * below are wire values shared by the server, every client and every federated
 * peer: an id never changes meaning once shipped, and a receiver that meets an
 * id it does not know ignores it (an older peer or client simply shows less).
 */

// ─── Avatar decorations ─────────────────────────────────────────────────────

export const AVATAR_DECORATIONS = [
  'none',
  'hearts',
  'neon_ring',
  'sakura',
  'stars',
  'aurora',
  'snowflakes',
  'flames',
  'crown',
  'cat_ears',
  'pixel_frame',
] as const;
export type AvatarDecoration = (typeof AVATAR_DECORATIONS)[number];

export function isAvatarDecoration(value: unknown): value is AvatarDecoration {
  return AVATAR_DECORATIONS.some(decoration => decoration === value);
}

/** Unknown, missing or legacy values (an older peer sends none) read as 'none'. */
export function normalizeAvatarDecoration(value: unknown): AvatarDecoration {
  return AVATAR_DECORATIONS.find(decoration => decoration === value) ?? 'none';
}

// ─── Profile badges ─────────────────────────────────────────────────────────

/**
 * Badges the server computes for an account this instance owns. Never stored,
 * never granted, never derived for a replicated account (a remote user is not
 * an admin here); those show what their home instance reports.
 */
export const DERIVED_BADGES = ['instance_admin', 'early_member', 'axon_plus'] as const;
export type DerivedBadgeId = (typeof DERIVED_BADGES)[number];

/** Badges an instance admin grants and revokes (`PUT /api/admin/users/:id/badges`). */
export const GRANTABLE_BADGES = [
  'founder',
  'beloved',
  'bug_hunter',
  'artist',
  'gamer',
  'cinephile',
  'music_lover',
  'night_owl',
] as const;
export type GrantableBadgeId = (typeof GRANTABLE_BADGES)[number];

/** Every badge id, in display order (most important first). */
export const PROFILE_BADGES = [
  'instance_admin',
  'founder',
  'early_member',
  'beloved',
  'bug_hunter',
  'artist',
  'gamer',
  'cinephile',
  'music_lover',
  'night_owl',
  'axon_plus',
] as const;
export type ProfileBadgeId = (typeof PROFILE_BADGES)[number];

/** Most badges one account can be granted. */
export const MAX_GRANTED_BADGES = 12;

/**
 * The early_member rule: a local account created within this window of the
 * instance's first local account (the first account ever registered here,
 * deleted or not). A fixed window rather than "the first N accounts" keeps the
 * rule computable from one stored timestamp and stable as accounts are deleted.
 */
export const EARLY_MEMBER_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

export function isProfileBadgeId(value: unknown): value is ProfileBadgeId {
  return PROFILE_BADGES.some(badge => badge === value);
}

export function isGrantableBadgeId(value: unknown): value is GrantableBadgeId {
  return GRANTABLE_BADGES.some(badge => badge === value);
}

/** Accepts an array or its JSON text (the stored column form). Anything else is empty. */
function badgeCandidates(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string' || value.length === 0) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Known badge ids only, deduplicated, in display order. Unknown ids are dropped. */
export function normalizeProfileBadges(value: unknown): ProfileBadgeId[] {
  const present = new Set(badgeCandidates(value));
  return PROFILE_BADGES.filter(badge => present.has(badge));
}

/** Grantable badge ids only, deduplicated, in catalog order. */
export function normalizeGrantedBadges(value: unknown): GrantableBadgeId[] {
  const present = new Set(badgeCandidates(value));
  return GRANTABLE_BADGES.filter(badge => present.has(badge));
}

export interface DerivedBadgeInput {
  isAdmin: boolean;
  createdAt: number;
  /** Creation time of the instance's first local account; null when unknown. */
  instanceEpoch: number | null;
}

/** The derived badges of an account this instance owns. */
export function deriveLocalBadges(input: DerivedBadgeInput): DerivedBadgeId[] {
  const badges: DerivedBadgeId[] = [];
  if (input.isAdmin) badges.push('instance_admin');
  if (input.instanceEpoch !== null && input.createdAt - input.instanceEpoch <= EARLY_MEMBER_WINDOW_MS) {
    badges.push('early_member');
  }
  badges.push('axon_plus');
  return badges;
}

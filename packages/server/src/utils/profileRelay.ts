import type { FederationProfileUpdatePayload } from '@backspace/shared';
import type { schema } from '../db/index.js';
import { getOurOrigin } from './federationAuth.js';
import { appendMutationLog, isFederationRelayEnabled, queueOutboxEvent } from './federationOutbox.js';
import { profileBadgesForRow } from './profileBadges.js';

type UserRow = typeof schema.users.$inferSelect;

function absoluteAsset(value: string | null, origin: string): string | null {
  return value && !value.startsWith('http') ? `${origin}/api/uploads/${value}` : value;
}

/**
 * The `profile_update` payload for an account this instance is home to.
 * Assets go out as absolute URLs; badges go out computed (derived + granted),
 * because a receiver never derives badges for a remote user.
 */
export function buildLocalProfileUpdatePayload(row: UserRow, origin = getOurOrigin()): FederationProfileUpdatePayload {
  return {
    homeUserId: row.id,
    homeInstance: origin,
    profileUpdatedAt: row.profileUpdatedAt ?? Date.now(),
    username: row.username,
    displayName: row.displayName,
    avatar: absoluteAsset(row.avatar, origin),
    banner: absoluteAsset(row.banner, origin),
    accentColor: row.accentColor,
    avatarColor: row.avatarColor,
    profileStyle: row.profileStyle,
    avatarDecoration: row.avatarDecoration ?? null,
    badges: profileBadgesForRow(row),
    bio: row.bio,
  };
}

/**
 * Log and queue a `profile_update` for a native account: to every active peer,
 * or only to `targetPeerOrigins` when given. A no-op for a replicated account
 * (its home owns the profile) and while federation relay is disabled.
 */
export function queueLocalProfileRelay(row: UserRow, targetPeerOrigins?: string[]): void {
  if (row.homeInstance || !isFederationRelayEnabled()) return;
  const payload = JSON.stringify({ profileUpdate: buildLocalProfileUpdatePayload(row) });
  appendMutationLog(row.id, row.id, 'profile_update', payload, 'profile');
  if (targetPeerOrigins) {
    for (const origin of targetPeerOrigins) {
      queueOutboxEvent(row.id, row.id, 'profile_update', payload, [origin], 'profile');
    }
    return;
  }
  // entityId = the user's id, so rapid edits coalesce in the outbox.
  queueOutboxEvent(row.id, row.id, 'profile_update', payload, undefined, 'profile');
}

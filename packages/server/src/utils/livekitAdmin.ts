import { RoomServiceClient, TrackSource } from 'livekit-server-sdk';
import { and, eq } from 'drizzle-orm';
import { config } from '../config.js';
import { getDb, schema } from '../db/index.js';
import { computePermissions, PermissionBits } from './permissions.js';

const NUMERIC_SNOWFLAKE_RE = /^\d+$/;

/** Returns true if the value is purely numeric (snowflake-shaped). */
export function isNumericSnowflakeId(value: string): boolean {
  return NUMERIC_SNOWFLAKE_RE.test(value);
}

/** Canonical LiveKit room name for a space voice channel (disjoint from DM rooms). */
export function spaceVoiceRoomName(channelId: string): string {
  return `space-${channelId}`;
}

/**
 * Canonical LiveKit room name for a DM call (disjoint from space voice rooms).
 * Federated DMs use `dm-fed-<federatedId>`; local-only DMs use `dm-<dmChannelId>`.
 */
export function dmCallRoomName(federatedId: string | null | undefined, dmChannelId: string): string {
  if (federatedId) {
    return `dm-fed-${federatedId}`;
  }
  return `dm-${dmChannelId}`;
}

/** Canonical LiveKit room name for a federated DM call token minted on the host. */
export function federatedDmCallRoomName(federatedId: string): string {
  return `dm-fed-${federatedId}`;
}

/** Convert a LiveKit WebSocket URL (`ws://` / `wss://`) into an HTTP API base URL. */
export function livekitApiBaseUrl(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'wss:') {
      parsed.protocol = 'https:';
    } else if (parsed.protocol === 'ws:') {
      parsed.protocol = 'http:';
    } else if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}

export interface SpaceVoiceLiveKitGrants {
  canPublish: boolean;
  canPublishSources: TrackSource[];
  canSubscribe: boolean;
  canPublishData: boolean;
}

/**
 * Compute LiveKit media & data grants for a user in a space voice channel,
 * combining role/channel permissions (`SPEAK`, `STREAM`, `ADMINISTRATOR`) with
 * persistent moderator `voice_restrictions` (`mute`, `deafen`).
 */
export function computeSpaceVoiceLiveKitGrants(
  userId: string,
  spaceId: string,
  channelId: string,
): SpaceVoiceLiveKitGrants {
  const db = getDb();
  const perms = computePermissions(userId, spaceId, channelId);
  const isAdmin = (perms & PermissionBits.ADMINISTRATOR) !== 0n;
  const canSpeak = (perms & PermissionBits.SPEAK) !== 0n || isAdmin;
  const canStreamPerm = (perms & PermissionBits.STREAM) !== 0n || isAdmin;

  const restrictions = db.select({ restrictionType: schema.voiceRestrictions.restrictionType })
    .from(schema.voiceRestrictions)
    .where(and(
      eq(schema.voiceRestrictions.spaceId, spaceId),
      eq(schema.voiceRestrictions.userId, userId),
    ))
    .all();

  const isSpaceMuted = restrictions.some((r) => r.restrictionType === 'mute');
  const isSpaceDeafened = restrictions.some((r) => r.restrictionType === 'deafen');

  const canPublishMic = canSpeak && !isSpaceMuted;
  const canPublishCamera = canSpeak && !isSpaceMuted;
  const canPublishScreenShare = canStreamPerm && !isSpaceMuted;
  const canSubscribe = !isSpaceDeafened;
  const canPublishData = !isSpaceMuted && !isSpaceDeafened;

  const canPublishSources: TrackSource[] = [];
  if (canPublishMic) {
    canPublishSources.push(TrackSource.MICROPHONE);
  }
  if (canPublishCamera) {
    canPublishSources.push(TrackSource.CAMERA);
  }
  if (canPublishScreenShare) {
    canPublishSources.push(TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO);
  }

  return {
    canPublish: canPublishSources.length > 0,
    canPublishSources,
    canSubscribe,
    canPublishData,
  };
}

let cachedClient: { key: string; client: RoomServiceClient } | null = null;

function getRoomServiceClient(): RoomServiceClient | null {
  if (process.env.NODE_ENV === 'test') return null;
  const apiKey = config.livekit.apiKey;
  const apiSecret = config.livekit.apiSecret;
  const baseUrl = livekitApiBaseUrl(config.livekit.url);
  if (!baseUrl || !apiKey || !apiSecret) return null;

  const cacheKey = `${baseUrl}|${apiKey}`;
  if (cachedClient && cachedClient.key === cacheKey) {
    return cachedClient.client;
  }
  const client = new RoomServiceClient(baseUrl, apiKey, apiSecret);
  cachedClient = { key: cacheKey, client };
  return client;
}

function resolveParticipantIdentity(userId: string): string | null {
  try {
    const db = getDb();
    const user = db.select({ username: schema.users.username })
      .from(schema.users)
      .where(eq(schema.users.id, userId))
      .get();
    if (!user?.username) return null;
    return `${userId}:${user.username}`;
  } catch {
    return null;
  }
}

/**
 * Best-effort server-side eviction of a participant from a LiveKit space voice
 * room (on ban, kick, moderator voice disconnect, or channel deletion).
 * Silently no-ops in test environments or when LiveKit is unconfigured.
 */
export function removeLiveKitSpaceParticipant(channelId: string, userId: string): void {
  const client = getRoomServiceClient();
  if (!client) return;
  const identity = resolveParticipantIdentity(userId);
  if (!identity) return;

  void client.removeParticipant(spaceVoiceRoomName(channelId), identity).catch(() => {
    // Participant may already have disconnected or room may not exist yet.
  });
}

/**
 * Best-effort server-side update of an active LiveKit participant's publish /
 * subscribe permissions (on space mute, space deafen, or permission mute).
 * Silently no-ops in test environments or when LiveKit is unconfigured.
 */
export function syncLiveKitSpaceParticipantPermissions(
  spaceId: string,
  channelId: string,
  userId: string,
): void {
  const client = getRoomServiceClient();
  if (!client) return;
  const identity = resolveParticipantIdentity(userId);
  if (!identity) return;

  let grants: SpaceVoiceLiveKitGrants;
  try {
    grants = computeSpaceVoiceLiveKitGrants(userId, spaceId, channelId);
  } catch {
    return;
  }

  void client.updateParticipant(spaceVoiceRoomName(channelId), identity, {
    permission: {
      canPublish: grants.canPublish,
      canPublishSources: grants.canPublishSources,
      canSubscribe: grants.canSubscribe,
      canPublishData: grants.canPublishData,
    },
  }).catch(() => {
    // Participant may not be connected to LiveKit yet.
  });
}

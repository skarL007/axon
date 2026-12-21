import type { FastifyInstance } from 'fastify';
import { AccessToken, TrackSource } from 'livekit-server-sdk';
import { authenticate } from '../utils/auth.js';
import { sendError } from '../utils/httpErrors.js';
import { config } from '../config.js';
import { getChannelSpaceId, hasPermission, isDmMember, PermissionBits } from '../utils/permissions.js';
import type { LiveKitTokenRequest, LiveKitTokenResponse } from '@backspace/shared';
import { getDb, schema } from '../db/index.js';
import { eq } from 'drizzle-orm';
import {
  computeSpaceVoiceLiveKitGrants,
  dmCallRoomName,
  federatedDmCallRoomName,
  isNumericSnowflakeId,
  spaceVoiceRoomName,
} from '../utils/livekitAdmin.js';

/**
 * Generate a LiveKit token for a federated call participant.
 * Uses homeUserId as identity (stable across instances).
 * Short TTL (5 min) — must join quickly.
 */
export async function generateFederatedCallToken(
  federatedId: string,
  homeUserId: string,
  displayName: string,
): Promise<string> {
  if (!federatedId || isNumericSnowflakeId(federatedId)) {
    throw new Error('Invalid federated DM identifier for LiveKit room');
  }

  const token = new AccessToken(config.livekit.apiKey!, config.livekit.apiSecret!, {
    identity: `${homeUserId}:${displayName}`,
    ttl: '5m',
  });

  token.addGrant({
    room: federatedDmCallRoomName(federatedId),
    roomJoin: true,
    canPublish: true,
    canPublishSources: [
      TrackSource.MICROPHONE,
      TrackSource.CAMERA,
      TrackSource.SCREEN_SHARE,
      TrackSource.SCREEN_SHARE_AUDIO,
    ],
    canSubscribe: true,
    canPublishData: true,
  });

  return token.toJwt();
}

export async function livekitRoutes(app: FastifyInstance): Promise<void> {
  app.post<{ Body: LiveKitTokenRequest & { dmChannelId?: string } }>('/api/livekit/token', {
    preHandler: authenticate,
  }, async (request, reply) => {
    if (!config.livekit.apiKey || !config.livekit.apiSecret) {
      return sendError(reply, 503, 'voice_disabled');
    }

    const { channelId, dmChannelId } = (request.body ?? {}) as { channelId?: string; dmChannelId?: string };

    // Determine namespaced room name and grants based on channel type so DM
    // rooms and space voice rooms can never collide.
    let roomName: string;
    let canPublishSources: TrackSource[];
    let canSubscribe: boolean;
    let canPublishData: boolean;

    if (dmChannelId && typeof dmChannelId === 'string') {
      // DM call token
      if (!isDmMember(dmChannelId, request.userId)) {
        return sendError(reply, 403, 'not_dm_member');
      }

      const db = getDb();
      const channel = db.select({ federatedId: schema.dmChannels.federatedId })
        .from(schema.dmChannels)
        .where(eq(schema.dmChannels.id, dmChannelId))
        .get();

      if (channel?.federatedId && isNumericSnowflakeId(channel.federatedId)) {
        return sendError(reply, 400, 'validation_failed', {
          field: 'dmChannelId',
          reason: 'Invalid federated DM identifier',
        });
      }

      roomName = dmCallRoomName(channel?.federatedId, dmChannelId);
      canPublishSources = [
        TrackSource.MICROPHONE,
        TrackSource.CAMERA,
        TrackSource.SCREEN_SHARE,
        TrackSource.SCREEN_SHARE_AUDIO,
      ];
      canSubscribe = true;
      canPublishData = true;
    } else if (channelId && typeof channelId === 'string') {
      // Space voice channel token — verify channel exists AND is a voice channel
      const spaceId = getChannelSpaceId(channelId);
      if (!spaceId) {
        return sendError(reply, 404, 'channel_not_found');
      }
      const db = getDb();
      const channel = db.select({ type: schema.channels.type })
        .from(schema.channels)
        .where(eq(schema.channels.id, channelId))
        .get();
      if (channel && channel.type !== 'voice') {
        return sendError(reply, 400, 'validation_failed', { field: 'channelId', reason: 'Channel is not a voice channel' });
      }
      if (!hasPermission(request.userId, spaceId, PermissionBits.VIEW_CHANNEL | PermissionBits.CONNECT, channelId)) {
        return sendError(reply, 403, 'voice_connect_forbidden');
      }

      const grants = computeSpaceVoiceLiveKitGrants(request.userId, spaceId, channelId);
      canPublishSources = grants.canPublishSources;
      canSubscribe = grants.canSubscribe;
      canPublishData = grants.canPublishData;
      roomName = spaceVoiceRoomName(channelId);
    } else {
      return sendError(reply, 400, 'validation_failed');
    }

    const identity = `${request.userId}:${request.username}`;

    const token = new AccessToken(config.livekit.apiKey, config.livekit.apiSecret, {
      identity,
      ttl: '1h',
    });

    token.addGrant({
      room: roomName,
      roomJoin: true,
      canPublish: canPublishSources.length > 0,
      canPublishSources,
      canSubscribe,
      canPublishData,
    });

    const jwt = await token.toJwt();

    const livekitUrl = config.livekit.url ?? '';

    const response: LiveKitTokenResponse = {
      token: jwt,
      url: livekitUrl,
    };
    return reply.code(200).send(response);
  });
}

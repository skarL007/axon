import type { ErrorCode } from '@backspace/shared/src/errors.js';
import { connectionManager } from './handler.js';
import type { SpaceRoomMeta } from './handler.js';
import { computePermissions, PermissionBits } from '../utils/permissions.js';
import { getSound, soundboardCooldown } from '../utils/soundboard.js';

function refuse(userId: string, soundId: string, code: ErrorCode, retryAfterMs?: number): void {
  connectionManager.sendToUser(userId, {
    type: 'soundboard_play_refused',
    soundId,
    code,
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
  });
}

/**
 * `soundboard_play { soundId }`: play one of the space's sounds for everyone in
 * the sender's voice channel.
 *
 * The channel is never taken from the client: it is the space voice room the
 * sender is in on this instance, and the sound must belong to that room's
 * space. The sender must still hold CONNECT and SPEAK there and must not be
 * space-muted or permission-muted, the same restrictions that keep their
 * microphone off. The cooldown is spent last, so a refused attempt costs
 * nothing.
 *
 * The event goes to the room's participants only, not to the space: someone
 * outside the channel has nothing to hear. `userId` is the sender's id on this
 * instance, which is the id every participant's client already uses for this
 * room (they all joined it through this instance's WebSocket).
 */
export function handleSoundboardPlay(event: Record<string, unknown>, userId: string): void {
  const soundId = event.soundId;
  if (typeof soundId !== 'string' || soundId.length === 0 || soundId.length > 64) {
    connectionManager.sendToUser(userId, { type: 'error', message: 'soundId is required', code: 'validation_failed' });
    return;
  }

  const userRoom = connectionManager.getUserRoom(userId);
  if (!userRoom || userRoom.room.roomType !== 'space') {
    refuse(userId, soundId, 'soundboard_not_in_voice');
    return;
  }
  const { spaceId } = userRoom.room.metadata as SpaceRoomMeta;
  const channelId = userRoom.roomId;

  const sound = getSound(soundId);
  if (!sound || sound.spaceId !== spaceId) {
    refuse(userId, soundId, 'soundboard_sound_not_found');
    return;
  }

  const perms = computePermissions(userId, spaceId, channelId);
  const isAdmin = (perms & PermissionBits.ADMINISTRATOR) !== 0n;
  const canConnect = isAdmin || (perms & PermissionBits.CONNECT) !== 0n;
  const canSpeak = isAdmin || (perms & PermissionBits.SPEAK) !== 0n;
  if (!canConnect) {
    refuse(userId, soundId, 'soundboard_not_in_voice');
    return;
  }
  if (
    !canSpeak
    || connectionManager.isSpaceMuted(spaceId, userId)
    || connectionManager.isPermissionMuted(spaceId, userId)
  ) {
    refuse(userId, soundId, 'soundboard_voice_restricted');
    return;
  }

  const verdict = soundboardCooldown.tryConsume(userId);
  if (!verdict.ok) {
    refuse(userId, soundId, 'soundboard_cooldown', verdict.retryAfterMs);
    return;
  }

  const played = { type: 'soundboard_played' as const, spaceId, channelId, userId, sound };
  for (const participantId of userRoom.room.participants) {
    connectionManager.sendToUser(participantId, played);
  }
}

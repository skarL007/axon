import type { Room } from 'livekit-client';
import { useCinemaStore } from '../stores/cinemaStore';
import {
  encodeCinemaReaction,
  parseCinemaReaction,
  ReactionRateLimiter,
  type CinemaReactionEmoji,
} from './cinemaReactions';

/** The local button: five at once, then two a second. */
const sendLimiter = new ReactionRateLimiter(5, 2);
/** Per remote sender, a little looser than the button so latency jitter never drops honest bursts. */
const receiveLimiter = new ReactionRateLimiter(8, 3);

/**
 * Floats `emoji` over the local stage and sends it to everyone in the LiveKit
 * room. LiveKit does not echo data back to its sender, so the local copy is
 * added here. Returns false when the local budget is spent.
 */
export function sendCinemaReaction(room: Room | null, emoji: CinemaReactionEmoji): boolean {
  if (!sendLimiter.allow('self')) return false;
  useCinemaStore.getState().addReaction(emoji);
  if (room) {
    room.localParticipant.publishData(encodeCinemaReaction(emoji), { reliable: true }).catch((err: unknown) => {
      console.warn('[cinema] reaction could not be sent:', err);
    });
  }
  return true;
}

/**
 * Data-channel receiver, called from `useLiveKit.handleDataReceived`. Returns
 * true when the payload was a cinema reaction (handled or dropped), so the
 * caller stops trying other message types. A reaction is shown only while
 * this client has a stage to float it over, and only within the sender's
 * budget.
 */
export function receiveCinemaReaction(payload: Uint8Array, senderIdentity: string): boolean {
  const reaction = parseCinemaReaction(payload);
  if (!reaction) return false;
  if (useCinemaStore.getState().stage !== null && receiveLimiter.allow(senderIdentity)) {
    useCinemaStore.getState().addReaction(reaction.emoji);
  }
  return true;
}

/** Drops a departed participant's budget so the map does not grow over a long call. */
export function forgetCinemaReactionSender(senderIdentity: string): void {
  receiveLimiter.forget(senderIdentity);
}

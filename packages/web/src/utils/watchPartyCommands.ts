import type { ClientEvent } from '@backspace/shared';
import { wsSend } from '../hooks/useWebSocket';
import { getChannelOrigin } from '../stores/spaceStore';
import { useVoiceStore } from '../stores/voiceStore';
import { useWatchPartyStore } from '../stores/watchPartyStore';

/**
 * Sends watch party commands for the voice channel this client is in.
 *
 * Every command goes to the instance that hosts the channel
 * (`getChannelOrigin`), over the same socket `voice_join` used, so a space
 * channel homed on a federated instance is steered on that instance's server
 * with this user's identity there. Play, pause, seek and rate are applied
 * locally at once and corrected by the server's broadcast, which follows
 * within a round trip.
 */

/** How long the start / queue-add dialog waits for the server's answer before giving up. */
export const WATCH_PARTY_START_TIMEOUT_MS = 10_000;

/** A space voice channel (not a DM call) this client is connected to, with its origin. */
export function currentWatchPartyChannel(): { channelId: string; origin: string } | null {
  const { currentVoiceChannelId, activeDmCall } = useVoiceStore.getState();
  if (!currentVoiceChannelId || activeDmCall) return null;
  return { channelId: currentVoiceChannelId, origin: getChannelOrigin(currentVoiceChannelId) };
}

function send(build: (channelId: string) => ClientEvent): boolean {
  const target = currentWatchPartyChannel();
  if (!target) return false;
  wsSend(build(target.channelId), target.origin);
  return true;
}

let startTimer: ReturnType<typeof setTimeout> | null = null;
let queueAddTimer: ReturnType<typeof setTimeout> | null = null;

function normalizeWatchPartyCommandUrls(urlOrUrls: string | readonly string[]): string[] {
  if (typeof urlOrUrls === 'string') {
    const trimmed = urlOrUrls.trim();
    return trimmed.length > 0 ? [trimmed] : [];
  }
  return urlOrUrls
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

/**
 * Asks the server to start (or replace) the channel's watch party with one or
 * more links. The store's `pendingStart` is cleared by the server's
 * `watch_party_state` (action `start`) or `watch_party_error`; if neither
 * arrives in time — the hosting instance runs a version without watch parties,
 * or the socket is down — the dialog is told `no_response`.
 */
export function startWatchParty(
  urlOrUrls: string | readonly string[],
  title?: string,
  options?: { autoPlay?: boolean; importPlaylist?: boolean },
): boolean {
  const target = currentWatchPartyChannel();
  if (!target) return false;
  const urls = normalizeWatchPartyCommandUrls(urlOrUrls);
  if (urls.length === 0) return false;
  const store = useWatchPartyStore.getState();
  store.beginStart(target.channelId, target.origin);
  wsSend(
    {
      type: 'watch_party_start',
      channelId: target.channelId,
      url: urls[0]!,
      ...(urls.length > 1 ? { urls } : {}),
      ...(urls.length === 1 && title ? { title } : {}),
      ...(options?.autoPlay !== undefined ? { autoPlay: options.autoPlay } : {}),
      ...(options?.importPlaylist !== undefined ? { importPlaylist: options.importPlaylist } : {}),
    },
    target.origin,
  );
  if (startTimer) clearTimeout(startTimer);
  const requestedAt = useWatchPartyStore.getState().pendingStart?.requestedAt;
  startTimer = setTimeout(() => {
    startTimer = null;
    const pending = useWatchPartyStore.getState().pendingStart;
    if (pending && pending.requestedAt === requestedAt) {
      useWatchPartyStore.getState().failStart('no_response');
    }
  }, WATCH_PARTY_START_TIMEOUT_MS);
  return true;
}

/** Appends one or more videos / YouTube playlists to the running watch party's queue. */
export function addToWatchPartyQueue(
  urlOrUrls: string | readonly string[],
  title?: string,
  options?: { importPlaylist?: boolean },
): boolean {
  const target = currentWatchPartyChannel();
  if (!target) return false;
  const urls = normalizeWatchPartyCommandUrls(urlOrUrls);
  if (urls.length === 0) return false;
  const store = useWatchPartyStore.getState();
  store.beginQueueAdd(target.channelId, target.origin);
  wsSend(
    {
      type: 'watch_party_queue_add',
      channelId: target.channelId,
      url: urls[0]!,
      ...(urls.length > 1 ? { urls } : {}),
      ...(urls.length === 1 && title ? { title } : {}),
      ...(options?.importPlaylist !== undefined ? { importPlaylist: options.importPlaylist } : {}),
    },
    target.origin,
  );
  if (queueAddTimer) clearTimeout(queueAddTimer);
  const requestedAt = useWatchPartyStore.getState().pendingQueueAdd?.requestedAt;
  queueAddTimer = setTimeout(() => {
    queueAddTimer = null;
    const pending = useWatchPartyStore.getState().pendingQueueAdd;
    if (pending && pending.requestedAt === requestedAt) {
      useWatchPartyStore.getState().failQueueAdd('no_response');
    }
  }, WATCH_PARTY_START_TIMEOUT_MS);
  return true;
}

export function removeFromWatchPartyQueue(itemId: string): boolean {
  return send((channelId) => ({ type: 'watch_party_queue_remove', channelId, itemId }));
}

export function reorderWatchPartyQueue(itemId: string, toIndex: number): boolean {
  return send((channelId) => ({ type: 'watch_party_queue_reorder', channelId, itemId, toIndex }));
}

export function clearWatchPartyQueue(): boolean {
  return send((channelId) => ({ type: 'watch_party_queue_clear', channelId }));
}

export function nextWatchParty(options?: { expectedItemId?: string; autoAdvance?: boolean }): boolean {
  return send((channelId) => ({
    type: 'watch_party_next',
    channelId,
    ...(options?.expectedItemId ? { expectedItemId: options.expectedItemId } : {}),
    ...(options?.autoAdvance ? { autoAdvance: true } : {}),
  }));
}

export function prevWatchParty(): boolean {
  return send((channelId) => ({ type: 'watch_party_prev', channelId }));
}

export function selectWatchPartyItem(itemId: string): boolean {
  return send((channelId) => ({ type: 'watch_party_select', channelId, itemId }));
}

export function stopWatchParty(): boolean {
  return send((channelId) => ({ type: 'watch_party_stop', channelId }));
}

export function playWatchParty(positionSec: number): boolean {
  useWatchPartyStore.getState().applyOptimistic({ isPlaying: true, positionSec });
  return send((channelId) => ({ type: 'watch_party_play', channelId, positionSec }));
}

export function pauseWatchParty(positionSec: number): boolean {
  useWatchPartyStore.getState().applyOptimistic({ isPlaying: false, positionSec });
  return send((channelId) => ({ type: 'watch_party_pause', channelId, positionSec }));
}

export function seekWatchParty(positionSec: number): boolean {
  useWatchPartyStore.getState().applyOptimistic({ positionSec });
  return send((channelId) => ({ type: 'watch_party_seek', channelId, positionSec }));
}

export function setWatchPartyRate(playbackRate: number): boolean {
  useWatchPartyStore.getState().applyOptimistic({ playbackRate });
  return send((channelId) => ({ type: 'watch_party_rate', channelId, playbackRate }));
}

/** Asks for a fresh snapshot (and a fresh clock sample), e.g. when the tab becomes visible again. */
export function requestWatchPartySync(): boolean {
  return send((channelId) => ({ type: 'watch_party_sync', channelId }));
}

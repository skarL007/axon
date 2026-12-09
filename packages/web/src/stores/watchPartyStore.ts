import { create } from 'zustand';
import type { ServerEvent, WatchPartyAction, WatchPartySession } from '@backspace/shared';
import type { ErrorCode } from '@backspace/shared/src/errors';
import { liveWatchPartyPosition } from '@backspace/shared/src/watchParty';
import { useVoiceStore } from './voiceStore';
import { getChannelOrigin } from './spaceStore';
import { ClockOffsetEstimator } from '../utils/watchPartySync';

/**
 * The watch party of the voice channel this client sits in, as the server
 * last described it, plus the bookkeeping the start / queue dialogs need.
 *
 * Only one session is ever held: a client is in at most one voice channel,
 * and events for any other channel (a stale tab, a channel left a moment ago)
 * are ignored. Ids in the session are the hosting instance's ids — `origin`
 * says which — so compare them with the channel-scoped identity helpers
 * (`isSelfInChannel`, `useChannelUser`), never with a global user id.
 */

export interface WatchPartyView {
  origin: string;
  channelId: string;
  session: WatchPartySession;
}

export interface WatchPartyLastAction {
  action: Exclude<WatchPartyAction, 'snapshot' | 'start'>;
  actorId: string;
  /** Local ms, for showing the note briefly. */
  at: number;
}

interface PendingRequest {
  channelId: string;
  origin: string;
  requestedAt: number;
}

interface WatchPartyState {
  current: WatchPartyView | null;
  lastAction: WatchPartyLastAction | null;
  pendingStart: PendingRequest | null;
  startError: ErrorCode | 'no_response' | null;
  pendingQueueAdd: PendingRequest | null;
  queueAddError: ErrorCode | 'no_response' | null;
  /** Monotonic counter incremented whenever a pending queue add is confirmed. */
  queueAddConfirmedAt: number | null;
  applyStateEvent: (origin: string, event: Extract<ServerEvent, { type: 'watch_party_state' }>, receivedAtMs?: number) => void;
  /** Returns true when the error answered a pending start or queue-add (the form shows it), false otherwise. */
  applyErrorEvent: (origin: string, event: Extract<ServerEvent, { type: 'watch_party_error' }>) => boolean;
  /** Applies a local change ahead of the server's echo so the player reacts at once. */
  applyOptimistic: (change: Partial<Pick<WatchPartySession, 'isPlaying' | 'positionSec' | 'playbackRate'>>) => void;
  beginStart: (channelId: string, origin: string) => void;
  failStart: (reason: ErrorCode | 'no_response') => void;
  clearStartState: () => void;
  beginQueueAdd: (channelId: string, origin: string) => void;
  failQueueAdd: (reason: ErrorCode | 'no_response') => void;
  clearQueueAddState: () => void;
  reset: () => void;
}

const clocks = new Map<string, ClockOffsetEstimator>();

let channelGuardInstalled = false;

/**
 * Leaving the channel (or switching to another, or to a DM call) drops its
 * watch party at once; the next channel's state arrives with its voice_join
 * snapshot. Installed on first use rather than at module load: the voice
 * store and this one are both reached from useWebSocket's import graph, and a
 * module-level subscription would run before the voice store exists.
 */
function installChannelGuard(): void {
  if (channelGuardInstalled) return;
  channelGuardInstalled = true;
  useVoiceStore.subscribe((state, prev) => {
    if (state.currentVoiceChannelId === prev.currentVoiceChannelId) return;
    const { current, pendingStart, pendingQueueAdd } = useWatchPartyStore.getState();
    const stale = (current && current.channelId !== state.currentVoiceChannelId)
      || (pendingStart && pendingStart.channelId !== state.currentVoiceChannelId)
      || (pendingQueueAdd && pendingQueueAdd.channelId !== state.currentVoiceChannelId);
    if (stale) useWatchPartyStore.getState().reset();
  });
}

/** The clock-offset estimate for one hosting instance ('' is home). */
export function getWatchPartyClock(origin: string): ClockOffsetEstimator {
  let clock = clocks.get(origin);
  if (!clock) {
    clock = new ClockOffsetEstimator();
    clocks.set(origin, clock);
  }
  return clock;
}

/** Whether `channelId`, issued by `origin`, is the voice channel this client is in. */
function isCurrentVoiceChannel(origin: string, channelId: string): boolean {
  return useVoiceStore.getState().currentVoiceChannelId === channelId && getChannelOrigin(channelId) === origin;
}

const initialState = {
  current: null,
  lastAction: null,
  pendingStart: null,
  startError: null,
  pendingQueueAdd: null,
  queueAddError: null,
  queueAddConfirmedAt: null,
} satisfies Partial<WatchPartyState>;

export const useWatchPartyStore = create<WatchPartyState>()((set, get) => ({
  ...initialState,

  applyStateEvent: (origin, event, receivedAtMs = Date.now()) => {
    if (!isCurrentVoiceChannel(origin, event.channelId)) return;
    installChannelGuard();
    getWatchPartyClock(origin).addSample(event.serverNow, receivedAtMs);

    const pendingStart = get().pendingStart;
    const answersStart = pendingStart !== null
      && pendingStart.channelId === event.channelId
      && pendingStart.origin === origin
      && event.action === 'start';

    const pendingQueueAdd = get().pendingQueueAdd;
    const answersQueueAdd = pendingQueueAdd !== null
      && pendingQueueAdd.channelId === event.channelId
      && pendingQueueAdd.origin === origin
      && event.action === 'queue_add';

    // The note under the title ("Paused by Mira") names the latest change made
    // by someone. A new session starts without one; a snapshot of the same
    // session (a refresh when the tab comes back or background metadata) keeps it.
    const sameSession = event.session !== null && get().current?.session.sessionId === event.session.sessionId;
    const lastAction: WatchPartyLastAction | null = event.actorId && event.action !== 'snapshot' && event.action !== 'start'
      ? { action: event.action, actorId: event.actorId, at: receivedAtMs }
      : event.action === 'snapshot' && sameSession ? get().lastAction : null;

    set({
      current: event.session ? { origin, channelId: event.channelId, session: event.session } : null,
      lastAction,
      ...(answersStart ? { pendingStart: null, startError: null } : {}),
      ...(answersQueueAdd ? { pendingQueueAdd: null, queueAddError: null, queueAddConfirmedAt: receivedAtMs } : {}),
      ...(event.session === null ? { pendingQueueAdd: null } : {}),
    });
  },

  applyErrorEvent: (origin, event) => {
    const pendingStart = get().pendingStart;
    if (pendingStart && pendingStart.channelId === event.channelId && pendingStart.origin === origin) {
      set({ pendingStart: null, startError: event.code });
      return true;
    }
    const pendingQueueAdd = get().pendingQueueAdd;
    if (pendingQueueAdd && pendingQueueAdd.channelId === event.channelId && pendingQueueAdd.origin === origin) {
      set({ pendingQueueAdd: null, queueAddError: event.code });
      return true;
    }
    return false;
  },

  applyOptimistic: (change) => {
    const current = get().current;
    if (!current) return;
    const serverNow = getWatchPartyClock(current.origin).toServerTime(Date.now());
    const positionSec = change.positionSec ?? liveWatchPartyPosition(current.session, serverNow);
    set({
      current: {
        ...current,
        session: { ...current.session, ...change, positionSec, updatedAt: serverNow },
      },
    });
  },

  beginStart: (channelId, origin) => {
    installChannelGuard();
    set({ pendingStart: { channelId, origin, requestedAt: Date.now() }, startError: null });
  },
  failStart: (reason) => set({ pendingStart: null, startError: reason }),
  clearStartState: () => set({ pendingStart: null, startError: null }),

  beginQueueAdd: (channelId, origin) => {
    installChannelGuard();
    set({ pendingQueueAdd: { channelId, origin, requestedAt: Date.now() }, queueAddError: null });
  },
  failQueueAdd: (reason) => set({ pendingQueueAdd: null, queueAddError: reason }),
  clearQueueAddState: () => set({ pendingQueueAdd: null, queueAddError: null }),

  reset: () => set({ ...initialState }),
}));

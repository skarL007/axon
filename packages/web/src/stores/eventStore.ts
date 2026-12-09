import { create } from 'zustand';
import type {
  CreateSpaceEventRequest,
  SpaceEvent,
  SpaceEventReminderKind,
  SpaceEventRsvpCounts,
  SpaceEventRsvpStatus,
  UpdateSpaceEventRequest,
} from '@backspace/shared';
import { spaceEventEffectiveEnd } from '@backspace/shared/src/constants';
import { HttpError } from '../api/client';
import { getApiForOrigin } from '../utils/crossStoreResolvers';
import { useSpaceStore } from './spaceStore';

/**
 * Scheduled sessions ("Agenda"), per space.
 *
 * A session lives on its space's instance, so every request goes to
 * `getApiForOrigin(space._instanceOrigin)` and every id in a `SpaceEvent`
 * (event, channel, creator) is an id on that instance. The viewer's own answer
 * and whether they may manage it come computed from there (`myRsvp`,
 * `canManage`), so nothing here compares user ids across instances.
 *
 * Entries are keyed by origin and space id together: space ids are local to
 * their instance. A WebSocket event is applied only when the connection it
 * arrived on is the space's own origin. See docs/systems/spaces.md,
 * "Scheduled sessions" and docs/systems/client-federation.md.
 */

/**
 * - `unsupported`: the space's instance has no events API (a peer on an
 *   older version answers 404 with no error code), so the Agenda says so
 *   instead of showing an error.
 */
export type SpaceEventsStatus = 'idle' | 'loading' | 'ready' | 'unsupported' | 'error';

export interface SpaceEventsEntry {
  origin: string;
  spaceId: string;
  status: SpaceEventsStatus;
  /** The failure of the last load, for `describeError` at the surface. */
  error: unknown;
  /** Upcoming and live sessions, soonest first. Cancelled ones are removed. */
  events: SpaceEvent[];
}

/** A `space_event_reminder` as received, numbered so subscribers can tell new ones apart. */
export interface EventReminder {
  seq: number;
  origin: string;
  spaceId: string;
  eventId: string;
  channelId: string;
  title: string;
  startsAt: number;
  kind: SpaceEventReminderKind;
}

/** How many received reminders are kept; subscribers only look at the newest. */
const REMINDER_HISTORY = 20;

interface EventState {
  entries: Record<string, SpaceEventsEntry>;
  /**
   * Reminders received this session, oldest first. NotificationController
   * (toast and OS notification) and SoundController (cue) subscribe and act
   * on the ones with a `seq` they have not seen; both go through the alert
   * gate (`event_reminder`), so Do Not Disturb withholds them.
   */
  reminders: EventReminder[];

  /** WS `space_event_reminder` from `origin`. */
  receiveReminder: (origin: string, reminder: Omit<EventReminder, 'seq' | 'origin'>) => void;

  /** Fetch the space's upcoming sessions from its own instance. */
  loadSpaceEvents: (spaceId: string) => Promise<void>;
  /**
   * A connection to `origin` (re)authenticated: refetch every space of that
   * origin already loaded, since events sent while it was down were missed.
   */
  refreshOrigin: (origin: string) => void;
  createEvent: (spaceId: string, data: CreateSpaceEventRequest) => Promise<SpaceEvent>;
  updateEvent: (spaceId: string, eventId: string, data: UpdateSpaceEventRequest) => Promise<SpaceEvent>;
  cancelEvent: (spaceId: string, eventId: string) => Promise<void>;
  /** Set (or with null, withdraw) the viewer's answer. */
  setRsvp: (spaceId: string, eventId: string, status: SpaceEventRsvpStatus | null) => Promise<void>;

  /** WS `space_event_created` / `space_event_updated` from `origin`. */
  applyEventUpsert: (origin: string, spaceId: string, event: SpaceEvent) => void;
  /** WS `space_event_cancelled` from `origin`. */
  applyEventRemoved: (origin: string, spaceId: string, eventId: string) => void;
  /** WS `space_event_rsvp_updated` from `origin`; `myRsvp` undefined leaves the viewer's answer alone. */
  applyRsvpUpdate: (origin: string, spaceId: string, eventId: string, rsvpCounts: SpaceEventRsvpCounts, myRsvp?: SpaceEventRsvpStatus | null) => void;
  /** A voice channel was deleted or hidden: its sessions go with it. */
  removeChannelEvents: (origin: string, spaceId: string, channelId: string) => void;
  /** The viewer left or lost a space. */
  forgetSpace: (origin: string, spaceId: string) => void;
  reset: () => void;
}

export function spaceEventsKey(origin: string, spaceId: string): string {
  return `${origin}\u0000${spaceId}`;
}

/** The origin of a space the client knows, or null when it does not know the space. */
export function getSpaceOrigin(spaceId: string): string | null {
  const space = useSpaceStore.getState().spaces.find((s) => s.id === spaceId);
  return space ? space._instanceOrigin ?? '' : null;
}

/** Whether a WS event about `spaceId` that arrived on `origin` concerns the space the client knows by that id. */
export function isSpaceOnOrigin(spaceId: string, origin: string): boolean {
  return getSpaceOrigin(spaceId) === origin;
}

/** An instance without the events API answers a 404 that carries no error code. */
export function isEventsUnsupportedError(err: unknown): boolean {
  return err instanceof HttpError && err.status === 404 && err.code === undefined;
}

export function sortEvents(events: SpaceEvent[]): SpaceEvent[] {
  return [...events].sort((a, b) => a.startsAt - b.startsAt || a.id.localeCompare(b.id));
}

/** Not cancelled and not over at `now`: what the Agenda lists. */
export function isEventUpcoming(event: SpaceEvent, now: number): boolean {
  return event.cancelledAt === null && spaceEventEffectiveEnd(event) > now;
}

/** Started and not over. */
export function isEventLive(event: SpaceEvent, now: number): boolean {
  return event.cancelledAt === null && event.startsAt <= now && spaceEventEffectiveEnd(event) > now;
}

function emptyEntry(origin: string, spaceId: string): SpaceEventsEntry {
  return { origin, spaceId, status: 'idle', error: null, events: [] };
}

function requireOrigin(spaceId: string): string {
  const origin = getSpaceOrigin(spaceId);
  if (origin === null) throw new Error(`Unknown space ${spaceId}`);
  return origin;
}

export const useEventStore = create<EventState>((set, get) => {
  /** Apply `update` to the entry for (origin, spaceId), creating it when absent. */
  const patchEntry = (origin: string, spaceId: string, update: (entry: SpaceEventsEntry) => SpaceEventsEntry) => {
    set((state) => {
      const key = spaceEventsKey(origin, spaceId);
      const current = state.entries[key] ?? emptyEntry(origin, spaceId);
      return { entries: { ...state.entries, [key]: update(current) } };
    });
  };

  const upsert = (origin: string, spaceId: string, event: SpaceEvent) => {
    patchEntry(origin, spaceId, (entry) => {
      if (event.cancelledAt !== null) {
        return { ...entry, events: entry.events.filter((e) => e.id !== event.id) };
      }
      const others = entry.events.filter((e) => e.id !== event.id);
      return { ...entry, events: sortEvents([...others, event]) };
    });
  };

  return {
    entries: {},
    reminders: [],

    receiveReminder: (origin, reminder) => {
      if (!isSpaceOnOrigin(reminder.spaceId, origin)) return;
      set((state) => {
        const seq = (state.reminders.at(-1)?.seq ?? 0) + 1;
        return { reminders: [...state.reminders, { ...reminder, origin, seq }].slice(-REMINDER_HISTORY) };
      });
    },

    loadSpaceEvents: async (spaceId) => {
      const origin = getSpaceOrigin(spaceId);
      if (origin === null) return;
      patchEntry(origin, spaceId, (entry) => ({ ...entry, status: 'loading', error: null }));
      try {
        const events = await getApiForOrigin(origin).events.list(spaceId);
        patchEntry(origin, spaceId, (entry) => ({
          ...entry,
          status: 'ready',
          error: null,
          events: sortEvents(events.filter((e) => e.cancelledAt === null)),
        }));
      } catch (err) {
        patchEntry(origin, spaceId, (entry) => ({
          ...entry,
          status: isEventsUnsupportedError(err) ? 'unsupported' : 'error',
          error: err,
        }));
      }
    },

    refreshOrigin: (origin) => {
      for (const entry of Object.values(get().entries)) {
        if (entry.origin !== origin || entry.status === 'loading' || entry.status === 'idle') continue;
        if (!isSpaceOnOrigin(entry.spaceId, origin)) {
          get().forgetSpace(origin, entry.spaceId);
          continue;
        }
        void get().loadSpaceEvents(entry.spaceId);
      }
    },

    createEvent: async (spaceId, data) => {
      const origin = requireOrigin(spaceId);
      const event = await getApiForOrigin(origin).events.create(spaceId, data);
      upsert(origin, spaceId, event);
      return event;
    },

    updateEvent: async (spaceId, eventId, data) => {
      const origin = requireOrigin(spaceId);
      const event = await getApiForOrigin(origin).events.update(eventId, data);
      upsert(origin, spaceId, event);
      return event;
    },

    cancelEvent: async (spaceId, eventId) => {
      const origin = requireOrigin(spaceId);
      await getApiForOrigin(origin).events.cancel(eventId);
      get().applyEventRemoved(origin, spaceId, eventId);
    },

    setRsvp: async (spaceId, eventId, status) => {
      const origin = requireOrigin(spaceId);
      const client = getApiForOrigin(origin);
      const result = status === null ? await client.events.clearRsvp(eventId) : await client.events.setRsvp(eventId, status);
      get().applyRsvpUpdate(origin, spaceId, eventId, result.rsvpCounts, result.myRsvp);
    },

    applyEventUpsert: (origin, spaceId, event) => {
      if (!isSpaceOnOrigin(spaceId, origin)) return;
      upsert(origin, spaceId, event);
    },

    applyEventRemoved: (origin, spaceId, eventId) => {
      const key = spaceEventsKey(origin, spaceId);
      if (!get().entries[key]) return;
      patchEntry(origin, spaceId, (entry) => ({ ...entry, events: entry.events.filter((e) => e.id !== eventId) }));
    },

    applyRsvpUpdate: (origin, spaceId, eventId, rsvpCounts, myRsvp) => {
      const key = spaceEventsKey(origin, spaceId);
      if (!get().entries[key]) return;
      patchEntry(origin, spaceId, (entry) => ({
        ...entry,
        events: entry.events.map((e) => (e.id === eventId
          ? { ...e, rsvpCounts, ...(myRsvp !== undefined ? { myRsvp } : {}) }
          : e)),
      }));
    },

    removeChannelEvents: (origin, spaceId, channelId) => {
      const key = spaceEventsKey(origin, spaceId);
      if (!get().entries[key]) return;
      patchEntry(origin, spaceId, (entry) => ({ ...entry, events: entry.events.filter((e) => e.channelId !== channelId) }));
    },

    forgetSpace: (origin, spaceId) => {
      set((state) => {
        const key = spaceEventsKey(origin, spaceId);
        if (!state.entries[key]) return state;
        const rest = { ...state.entries };
        delete rest[key];
        return { entries: rest };
      });
    },

    reset: () => set({ entries: {}, reminders: [] }),
  };
});

const NO_EVENTS: SpaceEvent[] = [];

/** The loaded sessions of a space (possibly some already over: filter with `isEventUpcoming` at render time). */
export function useSpaceEventsEntry(spaceId: string | null): SpaceEventsEntry | null {
  return useEventStore((state) => {
    if (!spaceId) return null;
    const origin = getSpaceOrigin(spaceId);
    if (origin === null) return null;
    return state.entries[spaceEventsKey(origin, spaceId)] ?? null;
  });
}

/** The loaded sessions on one voice channel of a space, soonest first. */
export function useChannelEvents(spaceId: string | null, channelId: string): SpaceEvent[] {
  const entry = useSpaceEventsEntry(spaceId);
  const events = entry?.events ?? NO_EVENTS;
  return events.filter((e) => e.channelId === channelId);
}

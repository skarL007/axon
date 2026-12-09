import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { SpaceEvent } from '@backspace/shared';

vi.mock('../audio/AudioManager', () => ({
  AudioManager: {
    getInstance: vi.fn().mockReturnValue({ setOutputDevice: vi.fn(), setVolume: vi.fn() }),
  },
}));

import { useSpaceStore, type TaggedSpace } from './spaceStore';
import { useEventStore, spaceEventsKey, isEventLive, isEventUpcoming } from './eventStore';
import { HttpError, api, type BackspaceApiClient } from '../api/client';
import { setApiForOriginResolver } from '../utils/crossStoreResolvers';

const REMOTE = 'https://cinema.example';
const HOUR = 60 * 60 * 1000;

function space(id: string, origin: string): TaggedSpace {
  return {
    id, name: id, icon: null, banner: null, avatarColor: null, ownerId: 'o', inviteCode: null,
    visibility: 'private', directoryListed: false, description: '', createdAt: 1, _instanceOrigin: origin,
  };
}

function event(id: string, extra: Partial<SpaceEvent> = {}): SpaceEvent {
  return {
    id, spaceId: 'remote-space', channelId: 'voice-1', title: `Session ${id}`, description: '',
    startsAt: Date.now() + HOUR, endsAt: null, createdBy: 'stub-1', creator: null,
    createdAt: 1, updatedAt: 1, cancelledAt: null,
    rsvpCounts: { going: 1, maybe: 0, declined: 0 }, myRsvp: null, canManage: false,
    ...extra,
  };
}

/** A remote client whose events namespace records the calls it gets. */
function remoteClient(events: Partial<BackspaceApiClient['events']>): BackspaceApiClient {
  return { events } as unknown as BackspaceApiClient;
}

beforeEach(() => {
  useEventStore.getState().reset();
  useSpaceStore.setState({ spaces: [space('home-space', ''), space('remote-space', REMOTE)] });
  vi.restoreAllMocks();
});

describe('eventStore federation routing', () => {
  it("loads a remote space's sessions from that space's instance, never from home", async () => {
    const list = vi.fn().mockResolvedValue([event('b', { startsAt: Date.now() + 2 * HOUR }), event('a')]);
    setApiForOriginResolver((origin) => (origin === REMOTE ? remoteClient({ list }) : api));
    const homeList = vi.spyOn(api.events, 'list');

    await useEventStore.getState().loadSpaceEvents('remote-space');

    expect(list).toHaveBeenCalledWith('remote-space');
    expect(homeList).not.toHaveBeenCalled();
    const entry = useEventStore.getState().entries[spaceEventsKey(REMOTE, 'remote-space')];
    expect(entry?.status).toBe('ready');
    expect(entry?.events.map((e) => e.id)).toEqual(['a', 'b']);
  });

  it('writes an RSVP to the space instance and applies its answer', async () => {
    const setRsvp = vi.fn().mockResolvedValue({ eventId: 'a', myRsvp: 'maybe', rsvpCounts: { going: 1, maybe: 1, declined: 0 } });
    const list = vi.fn().mockResolvedValue([event('a')]);
    setApiForOriginResolver((origin) => (origin === REMOTE ? remoteClient({ list, setRsvp }) : api));
    await useEventStore.getState().loadSpaceEvents('remote-space');

    await useEventStore.getState().setRsvp('remote-space', 'a', 'maybe');

    expect(setRsvp).toHaveBeenCalledWith('a', 'maybe');
    const stored = useEventStore.getState().entries[spaceEventsKey(REMOTE, 'remote-space')]?.events[0];
    expect(stored?.myRsvp).toBe('maybe');
    expect(stored?.rsvpCounts.maybe).toBe(1);
  });

  it('marks an instance without the events API as unsupported (404 with no code)', async () => {
    const list = vi.fn().mockRejectedValue(HttpError.fromBody(404, { error: 'Not found', statusCode: 404 }));
    setApiForOriginResolver((origin) => (origin === REMOTE ? remoteClient({ list }) : api));
    await useEventStore.getState().loadSpaceEvents('remote-space');
    expect(useEventStore.getState().entries[spaceEventsKey(REMOTE, 'remote-space')]?.status).toBe('unsupported');
  });

  it('a real API error stays an error', async () => {
    const list = vi.fn().mockRejectedValue(HttpError.fromBody(403, { error: 'x', code: 'not_space_member', statusCode: 403 }));
    setApiForOriginResolver((origin) => (origin === REMOTE ? remoteClient({ list }) : api));
    await useEventStore.getState().loadSpaceEvents('remote-space');
    expect(useEventStore.getState().entries[spaceEventsKey(REMOTE, 'remote-space')]?.status).toBe('error');
  });
});

describe('eventStore WebSocket appliers', () => {
  it('ignores a session event that arrives on a connection other than the space origin', () => {
    useEventStore.getState().applyEventUpsert('', 'remote-space', event('spoof'));
    useEventStore.getState().applyEventUpsert('https://other.example', 'remote-space', event('spoof'));
    expect(useEventStore.getState().entries[spaceEventsKey('', 'remote-space')]).toBeUndefined();
    expect(useEventStore.getState().entries[spaceEventsKey(REMOTE, 'remote-space')]).toBeUndefined();

    useEventStore.getState().applyEventUpsert(REMOTE, 'remote-space', event('real'));
    expect(useEventStore.getState().entries[spaceEventsKey(REMOTE, 'remote-space')]?.events.map((e) => e.id)).toEqual(['real']);
  });

  it('an RSVP broadcast without myRsvp keeps the viewer answer; with it, replaces it', () => {
    const store = useEventStore.getState();
    store.applyEventUpsert(REMOTE, 'remote-space', event('a', { myRsvp: 'going' }));
    store.applyRsvpUpdate(REMOTE, 'remote-space', 'a', { going: 3, maybe: 0, declined: 0 });
    let stored = useEventStore.getState().entries[spaceEventsKey(REMOTE, 'remote-space')]?.events[0];
    expect(stored?.myRsvp).toBe('going');
    expect(stored?.rsvpCounts.going).toBe(3);
    store.applyRsvpUpdate(REMOTE, 'remote-space', 'a', { going: 2, maybe: 0, declined: 0 }, null);
    stored = useEventStore.getState().entries[spaceEventsKey(REMOTE, 'remote-space')]?.events[0];
    expect(stored?.myRsvp).toBeNull();
  });

  it('cancellation, a cancelled upsert and a deleted channel remove sessions', () => {
    const store = useEventStore.getState();
    store.applyEventUpsert(REMOTE, 'remote-space', event('a'));
    store.applyEventUpsert(REMOTE, 'remote-space', event('b', { channelId: 'voice-2' }));
    store.applyEventUpsert(REMOTE, 'remote-space', event('c'));
    store.applyEventRemoved(REMOTE, 'remote-space', 'a');
    store.applyEventUpsert(REMOTE, 'remote-space', event('c', { cancelledAt: Date.now() }));
    expect(useEventStore.getState().entries[spaceEventsKey(REMOTE, 'remote-space')]?.events.map((e) => e.id)).toEqual(['b']);
    store.removeChannelEvents(REMOTE, 'remote-space', 'voice-2');
    expect(useEventStore.getState().entries[spaceEventsKey(REMOTE, 'remote-space')]?.events).toEqual([]);
  });

  it('numbers reminders and drops those from the wrong origin', () => {
    const store = useEventStore.getState();
    const reminder = { spaceId: 'remote-space', eventId: 'a', channelId: 'voice-1', title: 'Noite de filme', startsAt: 1, kind: 'starting_soon' as const };
    store.receiveReminder('', reminder);
    store.receiveReminder(REMOTE, reminder);
    store.receiveReminder(REMOTE, { ...reminder, kind: 'started' });
    expect(useEventStore.getState().reminders.map((r) => [r.seq, r.kind, r.origin])).toEqual([
      [1, 'starting_soon', REMOTE],
      [2, 'started', REMOTE],
    ]);
  });
});

describe('session timing', () => {
  it('an open-ended session is live for two hours after it starts', () => {
    const now = Date.now();
    const started = event('a', { startsAt: now - HOUR });
    const stale = event('b', { startsAt: now - 3 * HOUR });
    expect(isEventLive(started, now)).toBe(true);
    expect(isEventUpcoming(stale, now)).toBe(false);
    expect(isEventUpcoming(event('c', { startsAt: now - 3 * HOUR, endsAt: now + HOUR }), now)).toBe(true);
  });
});

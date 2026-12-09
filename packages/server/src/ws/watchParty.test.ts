import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as schema from '../db/schema.js';
import { setWorkerId } from '../utils/snowflake.js';
import { PermissionBits, permissionsToString } from '@backspace/shared/src/permissions.js';
import type { WatchPartySession } from '@backspace/shared';
import {
  resetWatchPartyResolvers,
  setWatchPartyResolvers,
  WatchPartyRegistry,
} from './watchParty.js';
import { WATCH_PARTY_MAX_QUEUE_ITEMS } from '@backspace/shared/src/watchParty.js';

// Watch party (cinema mode): the server-authoritative session per voice
// channel. The registry's sync math, and the rule that only a participant of
// the voice room who still holds CONNECT may steer or receive it.

setWorkerId(1);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
type TestDb = ReturnType<typeof drizzle<typeof schema>>;

let testDb: TestDb;

vi.mock('../db/index.js', () => ({
  getDb: () => testDb,
  schema,
}));

function applyMigrations(db: Database.Database): void {
  const migrationsDir = path.resolve(__dirname, '../../drizzle');
  const files = fs.readdirSync(migrationsDir).filter(f => f.endsWith('.sql')).sort();
  for (const f of files) {
    const sql = fs.readFileSync(path.join(migrationsDir, f), 'utf8');
    for (const stmt of sql.split(/-->\s*statement-breakpoint/)) {
      const clean = stmt.trim();
      if (clean) db.exec(clean);
    }
  }
}

describe('WatchPartyRegistry', () => {
  function registry(start = 1_000_000) {
    let now = start;
    let ids = 0;
    const reg = new WatchPartyRegistry(() => now, () => `wp-${++ids}`);
    return { reg, advance: (ms: number) => { now += ms; }, now: () => now };
  }
  const source = { kind: 'youtube' as const, url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' };

  it('starts paused at the requested offset with rate 1 and a single-item queue', () => {
    const { reg, now } = registry();
    const s = reg.start('vc', 'u1', source, 42);
    expect(s).toEqual<WatchPartySession>({
      sessionId: 'wp-2',
      channelId: 'vc',
      source,
      startedBy: 'u1',
      isPlaying: false,
      positionSec: 42,
      playbackRate: 1,
      updatedAt: now(),
      queue: [{ id: 'wp-1', source, addedBy: 'u1', startAtSec: 42 }],
      currentIndex: 0,
    });
  });

  it('play rebases at the given position and pause freezes the live position', () => {
    const { reg, advance } = registry();
    reg.start('vc', 'u1', source);
    reg.play('vc', 10);
    advance(5_000);
    const paused = reg.pause('vc');
    expect(paused?.isPlaying).toBe(false);
    expect(paused?.positionSec).toBeCloseTo(15, 6);
    advance(60_000);
    // Paused time does not count.
    const resumed = reg.play('vc');
    expect(resumed?.positionSec).toBeCloseTo(15, 6);
    expect(resumed?.isPlaying).toBe(true);
  });

  it('a rate change counts the time already played at the old rate', () => {
    const { reg, advance } = registry();
    reg.start('vc', 'u1', source);
    reg.play('vc', 0);
    advance(10_000);
    const faster = reg.setRate('vc', 2);
    expect(faster?.positionSec).toBeCloseTo(10, 6);
    expect(faster?.playbackRate).toBe(2);
    advance(3_000);
    expect(reg.pause('vc')?.positionSec).toBeCloseTo(16, 6);
  });

  it('seek keeps play/pause as it is', () => {
    const { reg } = registry();
    reg.start('vc', 'u1', source);
    reg.play('vc', 0);
    expect(reg.seek('vc', 120)).toMatchObject({ isPlaying: true, positionSec: 120 });
    reg.pause('vc', 130);
    expect(reg.seek('vc', 5)).toMatchObject({ isPlaying: false, positionSec: 5 });
  });

  it('a restart replaces the session and controls on a missing session return null', () => {
    const { reg } = registry();
    const first = reg.start('vc', 'u1', source);
    const second = reg.start('vc', 'u2', { kind: 'url', url: 'https://media.example/film.mp4' });
    expect(second.sessionId).not.toBe(first.sessionId);
    expect(reg.get('vc')?.startedBy).toBe('u2');
    expect(reg.stop('vc')).toBe(true);
    expect(reg.stop('vc')).toBe(false);
    expect(reg.play('vc')).toBeNull();
    expect(reg.seek('vc', 1)).toBeNull();
    expect(reg.setRate('vc', 1.5)).toBeNull();
  });

  it('manages queue add, next, prev, select, reorder, remove and clear without breaking playback sync', () => {
    const { reg, advance } = registry();
    const s1 = { kind: 'youtube' as const, url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa', title: 'One' };
    const s2 = { kind: 'youtube' as const, url: 'https://www.youtube.com/watch?v=bbbbbbbbbbb', title: 'Two' };
    const s3 = { kind: 'url' as const, url: 'https://media.example/three.mp4', title: 'Three' };

    const started = reg.start('vc', 'u1', s1, 0, { autoPlay: true });
    const item1Id = started.queue![0]!.id;
    advance(5_000);

    const added = reg.addToQueue('vc', 'u2', [{ source: s2, startAtSec: 15 }, { source: s3 }]);
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    // Queue mutation preserves updatedAt and positionSec so live sync does not stutter.
    expect(added.session.updatedAt).toBe(started.updatedAt);
    expect(added.session.queue).toHaveLength(3);
    const [item2Id, item3Id] = added.addedItems.map((i) => i.id);

    // Concurrent auto-advance: first caller advances, second with the same expectedItemId is a stale no-op.
    const adv1 = reg.next('vc', { expectedItemId: item1Id, autoAdvance: true });
    expect(adv1.status).toBe('advanced');
    if (adv1.status !== 'advanced') return;
    expect(adv1.session.currentIndex).toBe(1);
    expect(adv1.session.source).toEqual(s2);
    expect(adv1.session.positionSec).toBe(15);
    expect(adv1.session.isPlaying).toBe(true);

    const advDuplicate = reg.next('vc', { expectedItemId: item1Id, autoAdvance: true });
    expect(advDuplicate.status).toBe('stale');

    // Auto-advance refuses to skip when paused.
    reg.pause('vc', 20);
    expect(reg.next('vc', { expectedItemId: item2Id, autoAdvance: true }).status).toBe('stale');

    // Reorder keeps currentIndex pointing at the active item (item2Id).
    const reordered = reg.reorderQueue('vc', item3Id!, 0);
    expect(reordered.status).toBe('updated');
    if (reordered.status !== 'updated') return;
    expect(reordered.session.queue!.map((i) => i.id)).toEqual([item3Id, item1Id, item2Id]);
    expect(reordered.session.currentIndex).toBe(2);

    // Prev moves back to item1 and starts playing.
    const prev = reg.prev('vc');
    expect(prev.status).toBe('moved');
    if (prev.status !== 'moved') return;
    expect(prev.session.currentIndex).toBe(1);
    expect(prev.session.source).toEqual(s1);
    expect(prev.session.isPlaying).toBe(true);

    // Removing an item before currentIndex shifts currentIndex down cleanly.
    const remBefore = reg.removeFromQueue('vc', item3Id!);
    expect(remBefore.status).toBe('updated');
    if (remBefore.status !== 'updated') return;
    expect(remBefore.session.currentIndex).toBe(0);
    expect(remBefore.session.queue!.map((i) => i.id)).toEqual([item1Id, item2Id]);

    // Removing the active item advances to the next item.
    const remActive = reg.removeFromQueue('vc', item1Id);
    expect(remActive.status).toBe('updated');
    if (remActive.status !== 'updated') return;
    expect(remActive.session.currentIndex).toBe(0);
    expect(remActive.session.source).toEqual(s2);

    // Removing the sole remaining item stops the session.
    expect(reg.removeFromQueue('vc', item2Id!)).toEqual({ status: 'stopped' });
    expect(reg.get('vc')).toBeNull();
  });

  it('merges a resolved YouTube playlist around the anchor item and enforces the queue cap', () => {
    const { reg } = registry();
    const anchorSource = { kind: 'youtube' as const, url: 'https://www.youtube.com/watch?v=video000002' };
    const started = reg.start('vc', 'u1', anchorSource);
    const anchorId = started.queue![0]!.id;

    const resolved = [
      { source: { kind: 'youtube' as const, url: 'https://www.youtube.com/watch?v=video000001', title: 'Track 1' } },
      { source: { kind: 'youtube' as const, url: 'https://www.youtube.com/watch?v=video000002', title: 'Track 2' } },
      { source: { kind: 'youtube' as const, url: 'https://www.youtube.com/watch?v=video000003', title: 'Track 3' } },
      { source: { kind: 'youtube' as const, url: 'https://www.youtube.com/watch?v=video000004', title: 'Track 4' } },
    ];

    const merged = reg.mergePlaylistAroundItem('vc', started.sessionId, anchorId, 'u1', resolved, { includePreceding: true });
    expect(merged).not.toBeNull();
    expect(merged!.currentIndex).toBe(1);
    expect(merged!.source.title).toBe('Track 2');
    expect(merged!.queue!.map((i) => i.source.title)).toEqual(['Track 1', 'Track 2', 'Track 3', 'Track 4']);
    expect(merged!.queue![1]!.id).toBe(anchorId);

    // Filling past WATCH_PARTY_MAX_QUEUE_ITEMS caps cleanly and then returns queue_full.
    const extras = Array.from({ length: WATCH_PARTY_MAX_QUEUE_ITEMS }, (_, idx) => ({
      source: { kind: 'url' as const, url: `https://media.example/v${idx}.mp4` },
    }));
    const filled = reg.addToQueue('vc', 'u1', extras);
    expect(filled.ok).toBe(true);
    expect(reg.get('vc')?.queue).toHaveLength(WATCH_PARTY_MAX_QUEUE_ITEMS);
    expect(reg.addToQueue('vc', 'u1', [{ source: { kind: 'url', url: 'https://media.example/overflow.mp4' } }])).toEqual({
      ok: false,
      reason: 'queue_full',
    });
  });

  it('keeps the active video selected when mergePlaylistAroundItem inserts tracks after an earlier anchor', () => {
    const { reg } = registry();
    const a = { kind: 'youtube' as const, url: 'https://www.youtube.com/watch?v=video00000A', title: 'A' };
    const b = { kind: 'youtube' as const, url: 'https://www.youtube.com/watch?v=video00000B', title: 'B' };
    const started = reg.start('vc', 'u1', a);
    const itemAId = started.queue![0]!.id;
    const addedB = reg.addToQueue('vc', 'u1', [{ source: b }]);
    expect(addedB.ok).toBe(true);
    if (!addedB.ok) return;
    const itemBId = addedB.addedItems[0]!.id;

    // Advance to B (currentIndex = 1), then resolve A's playlist asynchronously (anchorIdx = 0 < currentIndex).
    reg.select('vc', itemBId);
    expect(reg.get('vc')?.currentIndex).toBe(1);

    const merged = reg.mergePlaylistAroundItem('vc', started.sessionId, itemAId, 'u1', [
      { source: a },
      { source: { kind: 'youtube', url: 'https://www.youtube.com/watch?v=video00000C', title: 'C' } },
      { source: { kind: 'youtube', url: 'https://www.youtube.com/watch?v=video00000D', title: 'D' } },
    ]);
    expect(merged).not.toBeNull();
    expect(merged!.queue!.map((i) => i.source.title)).toEqual(['A', 'C', 'D', 'B']);
    expect(merged!.currentIndex).toBe(3);
    expect(merged!.source).toEqual(b);
  });
});

const SPACE_ID = 'sp-wp';
const ROOM = 'vc-wp';
const OTHER_ROOM = 'vc-wp-other';

function seedUser(id: string): void {
  testDb.insert(schema.users).values({ id, username: id, passwordHash: 'x', createdAt: Date.now() }).run();
}

function seedMember(userId: string): void {
  seedUser(userId);
  testDb.insert(schema.spaceMembers).values({ spaceId: SPACE_ID, userId, joinedAt: Date.now() }).run();
}

type FakeWs = { readyState: number; send: ReturnType<typeof vi.fn> };

function fakeWs(): FakeWs {
  return { readyState: 1, send: vi.fn() };
}

function sent(ws: FakeWs): Array<Record<string, unknown>> {
  return ws.send.mock.calls.map((c) => JSON.parse(c[0] as string) as Record<string, unknown>);
}

beforeEach(() => {
  const sqlite = new Database(':memory:');
  testDb = drizzle(sqlite, { schema });
  applyMigrations(sqlite);

  seedUser('owner');
  testDb.insert(schema.spaces).values({ id: SPACE_ID, name: 'Space', ownerId: 'owner', createdAt: Date.now() }).run();
  testDb.insert(schema.spaceMembers).values({ spaceId: SPACE_ID, userId: 'owner', joinedAt: Date.now() }).run();
  testDb.insert(schema.roles).values([
    { id: SPACE_ID, spaceId: SPACE_ID, name: '@everyone', position: 0, permissions: permissionsToString(PermissionBits.VIEW_CHANNEL | PermissionBits.CONNECT), createdAt: 1 },
  ]).run();
  for (const id of ['alice', 'bob', 'carol']) seedMember(id);
  for (const id of [ROOM, OTHER_ROOM]) {
    testDb.insert(schema.channels).values({ id, spaceId: SPACE_ID, name: id, type: 'voice', position: 0, createdAt: Date.now() }).run();
  }
});

const cleanups: Array<() => void> = [];

afterEach(async () => {
  const cm = (await import('./handler.js')).connectionManager;
  const { watchParties } = await import('./watchParty.js');
  for (const id of ['alice', 'bob', 'carol']) cm.leaveCurrentRoom(id);
  watchParties.clear(ROOM);
  watchParties.clear(OTHER_ROOM);
  while (cleanups.length > 0) cleanups.pop()?.();
  resetWatchPartyResolvers();
  vi.restoreAllMocks();
});

const ACTORS = ['alice', 'bob', 'carol'] as const;
type Actor = (typeof ACTORS)[number];

async function setup() {
  const cm = (await import('./handler.js')).connectionManager;
  const { handleClientEvent } = await import('./events.js');
  const { registerWatchPartyHooks, watchParties } = await import('./watchParty.js');
  cleanups.push(registerWatchPartyHooks());

  // alice and bob are in the voice room; carol is a space member who is not.
  cm.createRoom(ROOM, 'space', { type: 'space', spaceId: SPACE_ID });
  cm.joinRoom(ROOM, 'alice');
  cm.joinRoom(ROOM, 'bob');
  const sockets: Record<Actor, FakeWs> = { alice: fakeWs(), bob: fakeWs(), carol: fakeWs() };
  for (const id of ACTORS) {
    const ws = sockets[id];
    cm.addConnection(id, ws as never);
    cm.addUserSpace(id, SPACE_ID);
    cleanups.push(() => { cm.removeConnection(ws as never); });
  }
  const send = (actor: Actor, event: Record<string, unknown>) =>
    handleClientEvent(event, actor, actor, sockets[actor] as never, false);
  return { cm, sockets, send, watchParties };
}

function states(ws: FakeWs): Array<Record<string, unknown>> {
  return sent(ws).filter((e) => e.type === 'watch_party_state');
}

/** Everything about watch parties a socket was told (it also gets unrelated voice bootstrap). */
function watchPartyTraffic(ws: FakeWs): Array<Record<string, unknown>> {
  return sent(ws).filter((e) => typeof e.type === 'string' && e.type.startsWith('watch_party'));
}

describe('watch party over the WebSocket', () => {
  it('a participant starts a session that reaches the room and nobody else', async () => {
    const { sockets, send, watchParties } = await setup();
    send('alice', { type: 'watch_party_start', channelId: ROOM, url: 'https://youtu.be/dQw4w9WgXcQ?t=1m5s', title: '  Movie night  ' });

    const session = watchParties.get(ROOM);
    expect(session).toMatchObject({
      channelId: ROOM,
      startedBy: 'alice',
      isPlaying: false,
      positionSec: 65,
      source: { kind: 'youtube', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', title: 'Movie night' },
    });
    for (const id of ['alice', 'bob'] as const) {
      expect(states(sockets[id])).toContainEqual(expect.objectContaining({
        channelId: ROOM, action: 'start', actorId: 'alice', session: expect.objectContaining({ sessionId: session?.sessionId }),
      }));
    }
    expect(watchPartyTraffic(sockets.carol)).toHaveLength(0);
  });

  it('refuses control from a space member who is not in the voice room', async () => {
    const { sockets, send, watchParties } = await setup();
    send('alice', { type: 'watch_party_start', channelId: ROOM, url: 'https://media.example/film.mp4' });
    send('carol', { type: 'watch_party_pause', channelId: ROOM, positionSec: 3 });
    send('carol', { type: 'watch_party_start', channelId: ROOM, url: 'https://media.example/other.mp4' });

    const refusals = sent(sockets.carol).filter((e) => e.type === 'watch_party_error');
    expect(refusals).toHaveLength(2);
    expect(refusals[0]).toMatchObject({ channelId: ROOM, code: 'watch_party_not_in_channel' });
    expect(watchParties.get(ROOM)?.source.url).toBe('https://media.example/film.mp4');
    expect(states(sockets.carol)).toHaveLength(0);
  });

  it('a sync from a non-participant is answered with nothing at all', async () => {
    const { sockets, send } = await setup();
    send('alice', { type: 'watch_party_start', channelId: ROOM, url: 'https://media.example/film.mp4' });
    send('carol', { type: 'watch_party_sync', channelId: ROOM });
    expect(watchPartyTraffic(sockets.carol)).toHaveLength(0);

    send('bob', { type: 'watch_party_sync', channelId: ROOM });
    const snapshot = states(sockets.bob).find((e) => e.action === 'snapshot');
    expect(snapshot).toMatchObject({ channelId: ROOM, session: expect.objectContaining({ startedBy: 'alice' }) });
    expect(snapshot && 'actorId' in snapshot).toBe(false);
    expect(typeof snapshot?.serverNow).toBe('number');
  });

  it('refuses a participant who lost CONNECT, the same check voice_join makes', async () => {
    const { sockets, send, watchParties } = await setup();
    testDb.insert(schema.channelOverrides).values({
      channelId: ROOM, targetType: 'member', targetId: 'bob', allow: '0', deny: permissionsToString(PermissionBits.CONNECT),
    }).run();
    send('bob', { type: 'watch_party_start', channelId: ROOM, url: 'https://media.example/film.mp4' });
    expect(sent(sockets.bob)).toContainEqual({ type: 'watch_party_error', channelId: ROOM, code: 'voice_connect_forbidden' });
    expect(watchParties.get(ROOM)).toBeNull();
  });

  it('validates urls, positions and rates', async () => {
    const { sockets, send, watchParties } = await setup();
    send('alice', { type: 'watch_party_start', channelId: ROOM, url: 'javascript:alert(1)' });
    send('alice', { type: 'watch_party_start', channelId: ROOM, url: 'https://www.youtube.com/playlist?list=PL123' });
    send('alice', { type: 'watch_party_start', channelId: ROOM, url: 'https://www.netflix.com/watch/80100172' });
    send('alice', { type: 'watch_party_play', channelId: ROOM });
    send('alice', { type: 'watch_party_start', channelId: ROOM, url: 'https://media.example/film.mp4' });
    send('alice', { type: 'watch_party_seek', channelId: ROOM, positionSec: -1 });
    send('alice', { type: 'watch_party_seek', channelId: ROOM, positionSec: Number.NaN });
    send('alice', { type: 'watch_party_rate', channelId: ROOM, playbackRate: 16 });

    const codes = sent(sockets.alice).filter((e) => e.type === 'watch_party_error').map((e) => e.code);
    expect(codes).toEqual([
      'watch_party_invalid_url',
      'watch_party_unsupported_youtube_url',
      'watch_party_protected_service',
      'watch_party_no_session',
      'watch_party_invalid_request',
      'watch_party_invalid_request',
      'watch_party_invalid_request',
    ]);
    expect(watchParties.get(ROOM)).toMatchObject({ positionSec: 0, playbackRate: 1 });
  });

  it('play, seek, rate and stop are broadcast with the actor', async () => {
    const { sockets, send, watchParties } = await setup();
    send('alice', { type: 'watch_party_start', channelId: ROOM, url: 'https://media.example/film.mp4' });
    send('bob', { type: 'watch_party_play', channelId: ROOM, positionSec: 12 });
    send('bob', { type: 'watch_party_seek', channelId: ROOM, positionSec: 300 });
    send('alice', { type: 'watch_party_rate', channelId: ROOM, playbackRate: 1.5 });
    expect(watchParties.get(ROOM)).toMatchObject({ isPlaying: true, playbackRate: 1.5 });
    send('bob', { type: 'watch_party_stop', channelId: ROOM });

    const actions = states(sockets.alice).map((e) => [e.action, e.actorId]);
    expect(actions).toEqual([['start', 'alice'], ['play', 'bob'], ['seek', 'bob'], ['rate', 'alice'], ['stop', 'bob']]);
    expect(states(sockets.alice).at(-1)?.session).toBeNull();
    expect(watchParties.get(ROOM)).toBeNull();
  });

  it('voice_join hands the joiner a snapshot of the running session', async () => {
    const { cm, sockets, send } = await setup();
    send('alice', { type: 'watch_party_start', channelId: ROOM, url: 'https://media.example/film.mp4' });
    send('carol', { type: 'voice_join', channelId: ROOM });

    expect(cm.getUserRoom('carol')?.roomId).toBe(ROOM);
    const snapshot = states(sockets.carol).find((e) => e.action === 'snapshot');
    expect(snapshot).toMatchObject({ channelId: ROOM, session: expect.objectContaining({ startedBy: 'alice' }) });
  });

  it('a join elsewhere gets an empty snapshot, and the session ends when the room empties', async () => {
    const { sockets, send, watchParties } = await setup();
    send('alice', { type: 'watch_party_start', channelId: ROOM, url: 'https://media.example/film.mp4' });

    send('alice', { type: 'voice_join', channelId: OTHER_ROOM });
    const otherSnapshot = states(sockets.alice).find((e) => e.action === 'snapshot');
    expect(otherSnapshot).toMatchObject({ channelId: OTHER_ROOM, session: null });
    // bob is still in the room, so the party goes on.
    expect(watchParties.get(ROOM)).not.toBeNull();

    send('bob', { type: 'voice_leave' });
    expect(watchParties.get(ROOM)).toBeNull();
  });

  it('resolves pure YouTube playlist links and auto-advances without double-skipping', async () => {
    setWatchPartyResolvers({
      resolvePlaylist: vi.fn(async () => [
        { videoId: 'aaaaaaaaaaa', title: 'Episode 1' },
        { videoId: 'bbbbbbbbbbb', title: 'Episode 2' },
        { videoId: 'ccccccccccc', title: 'Episode 3' },
      ]),
    });
    const { sockets, send, watchParties } = await setup();

    send('alice', {
      type: 'watch_party_start',
      channelId: ROOM,
      url: 'https://www.youtube.com/playlist?list=PL1234567890abcdef',
      autoPlay: true,
    });
    await new Promise((r) => setTimeout(r, 10));

    const started = watchParties.get(ROOM);
    expect(started?.isPlaying).toBe(true);
    expect(started?.queue?.map((i) => i.source.title)).toEqual(['Episode 1', 'Episode 2', 'Episode 3']);
    const firstItemId = started!.queue![0]!.id;

    // Both alice and bob finish Episode 1 at the same moment and send autoAdvance.
    send('alice', { type: 'watch_party_next', channelId: ROOM, expectedItemId: firstItemId, autoAdvance: true });
    send('bob', { type: 'watch_party_next', channelId: ROOM, expectedItemId: firstItemId, autoAdvance: true });

    const afterAdvance = watchParties.get(ROOM);
    expect(afterAdvance?.currentIndex).toBe(1);
    expect(afterAdvance?.source.title).toBe('Episode 2');
    // Only one 'next' broadcast occurred, with actorId omitted for automatic advance.
    const nextEvents = states(sockets.alice).filter((e) => e.action === 'next');
    expect(nextEvents).toHaveLength(1);
    expect('actorId' in nextEvents[0]!).toBe(false);

    // Manual select & prev & clear & non-participant refusal.
    const thirdId = afterAdvance!.queue![2]!.id;
    send('bob', { type: 'watch_party_select', channelId: ROOM, itemId: thirdId });
    expect(watchParties.get(ROOM)?.currentIndex).toBe(2);
    send('alice', { type: 'watch_party_prev', channelId: ROOM });
    expect(watchParties.get(ROOM)?.currentIndex).toBe(1);
    send('carol', { type: 'watch_party_queue_clear', channelId: ROOM });
    expect(watchParties.get(ROOM)?.queue).toHaveLength(3);
    send('alice', { type: 'watch_party_queue_clear', channelId: ROOM });
    expect(watchParties.get(ROOM)?.queue).toHaveLength(1);
    expect(watchParties.get(ROOM)?.source.title).toBe('Episode 2');
  });

  it('starts a watch?v=&list= link immediately and enriches the playlist asynchronously', async () => {
    setWatchPartyResolvers({
      resolvePlaylist: vi.fn(async () => [
        { videoId: '11111111111', title: 'Part 1' },
        { videoId: '22222222222', title: 'Part 2' },
        { videoId: '33333333333', title: 'Part 3' },
      ]),
    });
    const { sockets, send, watchParties } = await setup();

    send('alice', {
      type: 'watch_party_start',
      channelId: ROOM,
      url: 'https://www.youtube.com/watch?v=22222222222&list=PL1234567890abcdef',
    });

    // Immediately started on Part 2 before the async playlist fetch settles.
    expect(watchParties.get(ROOM)?.source.url).toBe('https://www.youtube.com/watch?v=22222222222');
    expect(watchParties.get(ROOM)?.queue).toHaveLength(1);

    await new Promise((r) => setTimeout(r, 10));

    // Once resolved, Part 1 is before and Part 3 is up next, while currentIndex points at Part 2.
    const enriched = watchParties.get(ROOM);
    expect(enriched?.currentIndex).toBe(1);
    expect(enriched?.queue?.map((i) => i.source.title)).toEqual(['Part 1', 'Part 2', 'Part 3']);
    expect(states(sockets.bob).some((e) => e.action === 'snapshot' && (e.session as WatchPartySession)?.queue?.length === 3)).toBe(true);
  });

  it('reports watch_party_playlist_unavailable when a pure YouTube playlist yields no tracks', async () => {
    setWatchPartyResolvers({ resolvePlaylist: vi.fn(async () => []) });
    const { sockets, send, watchParties } = await setup();
    send('alice', { type: 'watch_party_start', channelId: ROOM, url: 'https://www.youtube.com/playlist?list=PL1234567890abcdef' });
    await new Promise((r) => setTimeout(r, 10));
    expect(sent(sockets.alice)).toContainEqual({
      type: 'watch_party_error',
      channelId: ROOM,
      code: 'watch_party_playlist_unavailable',
    });
    expect(watchParties.get(ROOM)).toBeNull();
  });

  it('starts a multi-link batch atomically, attributes contributors, and enriches titles in background', async () => {
    const titles: Record<string, string> = {
      '11111111111': 'Video One',
      '22222222222': 'Video Two',
      '33333333333': 'Video Three',
    };
    setWatchPartyResolvers({
      resolveTitle: vi.fn(async (videoId: string) => titles[videoId] ?? null),
    });

    // Give alice a space nickname and bob a display name so attribution priority is exercised.
    const { eq, and } = await import('drizzle-orm');
    testDb.update(schema.spaceMembers)
      .set({ nickname: 'Alice Nick' })
      .where(and(eq(schema.spaceMembers.spaceId, SPACE_ID), eq(schema.spaceMembers.userId, 'alice')))
      .run();
    testDb.update(schema.users)
      .set({ displayName: 'Bob Display' })
      .where(eq(schema.users.id, 'bob'))
      .run();

    const { sockets, send, watchParties } = await setup();
    send('alice', {
      type: 'watch_party_start',
      channelId: ROOM,
      urls: [
        'https://youtu.be/11111111111?t=12',
        'https://www.youtube.com/watch?v=22222222222',
        'https://www.youtube.com/shorts/33333333333',
      ],
      autoPlay: true,
    });

    const started = watchParties.get(ROOM);
    expect(started).not.toBeNull();
    expect(started?.isPlaying).toBe(true);
    expect(started?.currentIndex).toBe(0);
    expect(started?.positionSec).toBe(12);
    expect(started?.queue).toHaveLength(3);
    expect(started?.queue?.map((i) => ({ url: i.source.url, addedBy: i.addedBy, addedByName: i.addedByName }))).toEqual([
      { url: 'https://www.youtube.com/watch?v=11111111111', addedBy: 'alice', addedByName: 'Alice Nick' },
      { url: 'https://www.youtube.com/watch?v=22222222222', addedBy: 'alice', addedByName: 'Alice Nick' },
      { url: 'https://www.youtube.com/watch?v=33333333333', addedBy: 'alice', addedByName: 'Alice Nick' },
    ]);

    // Wait for background title enrichment snapshot.
    await new Promise((r) => setTimeout(r, 15));
    const enriched = watchParties.get(ROOM);
    expect(enriched?.queue?.map((i) => i.source.title)).toEqual(['Video One', 'Video Two', 'Video Three']);
    expect(enriched?.source.title).toBe('Video One');

    // Second participant (bob) appends multiple links collaboratively in one batch.
    send('bob', {
      type: 'watch_party_queue_add',
      channelId: ROOM,
      urls: [
        'https://media.example/clip-a.mp4',
        'https://media.example/clip-b.mp4',
      ],
    });

    const combined = watchParties.get(ROOM);
    expect(combined?.queue).toHaveLength(5);
    expect(combined?.queue?.slice(0, 3).every((i) => i.addedBy === 'alice' && i.addedByName === 'Alice Nick')).toBe(true);
    expect(combined?.queue?.slice(3).every((i) => i.addedBy === 'bob' && i.addedByName === 'Bob Display')).toBe(true);
    expect(states(sockets.alice).some((e) => e.action === 'queue_add' && e.actorId === 'bob')).toBe(true);
    expect(states(sockets.bob).some((e) => e.action === 'queue_add' && e.actorId === 'bob')).toBe(true);
  });

  it('rejects batches containing protected or invalid URLs and respects queue capacity', async () => {
    const { sockets, send, watchParties } = await setup();

    send('alice', {
      type: 'watch_party_start',
      channelId: ROOM,
      urls: ['https://youtu.be/11111111111', 'https://www.netflix.com/watch/80100172'],
    });
    expect(sent(sockets.alice)).toContainEqual({
      type: 'watch_party_error',
      channelId: ROOM,
      code: 'watch_party_protected_service',
    });
    expect(watchParties.get(ROOM)).toBeNull();

    send('alice', {
      type: 'watch_party_start',
      channelId: ROOM,
      urls: ['https://youtu.be/11111111111', 'not-a-valid-url'],
    });
    expect(sent(sockets.alice)).toContainEqual({
      type: 'watch_party_error',
      channelId: ROOM,
      code: 'watch_party_invalid_url',
    });
    expect(watchParties.get(ROOM)).toBeNull();

    // Fill to cap and ensure overflow batch refuses with watch_party_queue_full.
    const fiftyUrls = Array.from({ length: WATCH_PARTY_MAX_QUEUE_ITEMS }, (_, idx) => `https://media.example/v${idx}.mp4`);
    send('alice', { type: 'watch_party_start', channelId: ROOM, urls: fiftyUrls });
    expect(watchParties.get(ROOM)?.queue).toHaveLength(WATCH_PARTY_MAX_QUEUE_ITEMS);

    send('bob', {
      type: 'watch_party_queue_add',
      channelId: ROOM,
      urls: ['https://media.example/overflow-1.mp4', 'https://media.example/overflow-2.mp4'],
    });
    expect(sent(sockets.bob)).toContainEqual({
      type: 'watch_party_error',
      channelId: ROOM,
      code: 'watch_party_queue_full',
    });
  });

  it('enforces the per-user playlist token bucket strictly across multi-playlist and mixed batches', async () => {
    const resolvePlaylist = vi.fn(async (playlistId: string) => [
      { videoId: `${playlistId.slice(-11)}`, title: `Track ${playlistId}` },
    ]);
    setWatchPartyResolvers({ resolvePlaylist });
    const { sockets, send, watchParties } = await setup();

    // Pure multi-playlist batch with 6 distinct playlists must stop at PLAYLIST_RESOLVE_BURST (3).
    const sixPlaylists = Array.from({ length: 6 }, (_, i) => `https://www.youtube.com/playlist?list=PLbursttest0000${i}`);
    send('alice', { type: 'watch_party_start', channelId: ROOM, urls: sixPlaylists });
    await new Promise((r) => setTimeout(r, 15));

    expect(resolvePlaylist).toHaveBeenCalledTimes(3);
    expect(watchParties.get(ROOM)?.queue).toHaveLength(3);

    // An immediate follow-up pure playlist from alice must now be refused with rate_limited.
    send('alice', {
      type: 'watch_party_queue_add',
      channelId: ROOM,
      urls: ['https://www.youtube.com/playlist?list=PLbursttest99999'],
    });
    expect(sent(sockets.alice)).toContainEqual({
      type: 'watch_party_error',
      channelId: ROOM,
      code: 'rate_limited',
    });

    // Mixed batch from bob (1 video + 5 playlists) must also cap external lookups at 3.
    resolvePlaylist.mockClear();
    send('bob', {
      type: 'watch_party_queue_add',
      channelId: ROOM,
      urls: [
        'https://media.example/seed.mp4',
        ...Array.from({ length: 5 }, (_, i) => `https://www.youtube.com/playlist?list=PLmixedtest0000${i}`),
      ],
    });
    await new Promise((r) => setTimeout(r, 15));
    expect(resolvePlaylist).toHaveBeenCalledTimes(3);
  });
});

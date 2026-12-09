import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as schema from '../db/schema.js';
import { setWorkerId } from '../utils/snowflake.js';
import { PermissionBits, permissionsToString } from '@backspace/shared/src/permissions.js';
import { SOUNDBOARD_PLAY_BURST, SOUNDBOARD_PLAY_REFILL_MS } from '@backspace/shared';
import { SoundboardCooldown } from '../utils/soundboard.js';

// soundboard_play: the server decides who may play (in the room, allowed to
// speak, not restricted, within the cooldown) and who hears it (the room's
// participants, nobody else).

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

const SPACE_ID = 'sp-sb';
const OTHER_SPACE_ID = 'sp-sb-other';
const ROOM_A = 'vc-sb-a';
const ROOM_B = 'vc-sb-b';
const OTHER_ROOM = 'vc-other';
const now = 1_700_000_000_000;

const USERS = ['alice', 'bob', 'carol', 'dave', 'muted', 'mute-perm'] as const;
type TestUser = (typeof USERS)[number];

type FakeWs = { readyState: number; send: ReturnType<typeof vi.fn> };

function fakeWs(): FakeWs {
  return { readyState: 1, send: vi.fn() };
}

function received(ws: FakeWs): Array<Record<string, unknown>> {
  return ws.send.mock.calls.map((c) => JSON.parse(c[0] as string) as Record<string, unknown>);
}

beforeEach(() => {
  const sqlite = new Database(':memory:');
  testDb = drizzle(sqlite, { schema });
  applyMigrations(sqlite);

  testDb.insert(schema.users).values({ id: 'owner', username: 'owner', passwordHash: 'x', createdAt: now }).run();
  for (const id of USERS) testDb.insert(schema.users).values({ id, username: id, passwordHash: 'x', createdAt: now }).run();

  for (const spaceId of [SPACE_ID, OTHER_SPACE_ID]) {
    testDb.insert(schema.spaces).values({ id: spaceId, name: spaceId, ownerId: 'owner', createdAt: now }).run();
    testDb.insert(schema.roles).values({
      id: spaceId, spaceId, name: '@everyone', position: 0,
      permissions: permissionsToString(PermissionBits.VIEW_CHANNEL | PermissionBits.CONNECT | PermissionBits.SPEAK),
      createdAt: now,
    }).run();
  }
  for (const id of USERS) testDb.insert(schema.spaceMembers).values({ spaceId: SPACE_ID, userId: id, joinedAt: now }).run();
  testDb.insert(schema.spaceMembers).values({ spaceId: OTHER_SPACE_ID, userId: 'alice', joinedAt: now }).run();

  for (const [id, spaceId] of [[ROOM_A, SPACE_ID], [ROOM_B, SPACE_ID], [OTHER_ROOM, OTHER_SPACE_ID]] as const) {
    testDb.insert(schema.channels).values({ id, spaceId, name: id, type: 'voice', position: 0, createdAt: now }).run();
  }
  // mute-perm cannot speak in room A: a member override denies SPEAK.
  testDb.insert(schema.channelOverrides).values({
    channelId: ROOM_A, targetType: 'member', targetId: 'mute-perm',
    allow: '0', deny: permissionsToString(PermissionBits.SPEAK),
  }).run();

  for (const [id, spaceId] of [['snd-a', SPACE_ID], ['snd-other', OTHER_SPACE_ID]] as const) {
    testDb.insert(schema.soundboardSounds).values({
      id, spaceId, name: id, emoji: '🔔', volume: 60, filename: `${id}.ogg`,
      mimetype: 'audio/ogg', size: 1000, durationMs: 900, createdBy: 'owner', createdAt: now, updatedAt: now,
    }).run();
  }
});

afterEach(async () => {
  const cm = (await import('./handler.js')).connectionManager;
  for (const id of USERS) {
    cm.leaveCurrentRoom(id);
    cm.clearSpaceVoiceState(SPACE_ID, id);
    for (const ws of cm.getUserConnections(id)) cm.removeConnection(ws as never);
  }
  (await import('../utils/soundboard.js')).soundboardCooldown.reset();
  vi.restoreAllMocks();
});

/**
 * alice, bob, muted and mute-perm are in room A; carol is in room B of the
 * same space; dave is a member of the space who is in no voice channel.
 */
async function setup() {
  const cm = (await import('./handler.js')).connectionManager;
  const { handleClientEvent } = await import('./events.js');
  cm.createRoom(ROOM_A, 'space', { type: 'space', spaceId: SPACE_ID });
  cm.createRoom(ROOM_B, 'space', { type: 'space', spaceId: SPACE_ID });
  const sockets = {} as Record<TestUser, FakeWs>;
  for (const id of USERS) {
    sockets[id] = fakeWs();
    cm.addConnection(id, sockets[id] as never);
    cm.addUserSpace(id, SPACE_ID);
  }
  for (const id of ['alice', 'bob', 'muted', 'mute-perm'] as const) cm.joinRoom(ROOM_A, id);
  cm.joinRoom(ROOM_B, 'carol');
  cm.setSpaceMuted(SPACE_ID, 'muted', true);
  for (const ws of Object.values(sockets)) ws.send.mockClear();
  const play = (actor: TestUser, soundId: string) =>
    handleClientEvent({ type: 'soundboard_play', soundId }, actor, actor, sockets[actor] as never, false);
  return { cm, sockets, play };
}

const played = (ws: FakeWs) => received(ws).filter((e) => e.type === 'soundboard_played');
const refused = (ws: FakeWs) => received(ws).filter((e) => e.type === 'soundboard_play_refused');

describe('soundboard_play broadcast scope', () => {
  it('reaches every participant of the room, the player included, and nobody else', async () => {
    const { sockets, play } = await setup();
    play('alice', 'snd-a');

    for (const id of ['alice', 'bob', 'muted', 'mute-perm'] as const) {
      expect(played(sockets[id])).toEqual([
        expect.objectContaining({ spaceId: SPACE_ID, channelId: ROOM_A, userId: 'alice', sound: expect.objectContaining({ id: 'snd-a', volume: 60 }) }),
      ]);
    }
    // Same space, other voice channel; same space, no voice channel.
    expect(played(sockets.carol)).toHaveLength(0);
    expect(played(sockets.dave)).toHaveLength(0);
  });

  it('a player in another channel reaches only that channel', async () => {
    const { sockets, play } = await setup();
    play('carol', 'snd-a');
    expect(played(sockets.carol)).toHaveLength(1);
    expect(played(sockets.alice)).toHaveLength(0);
    expect(played(sockets.bob)).toHaveLength(0);
  });
});

describe('soundboard_play enforcement', () => {
  it('refuses a member who is not in a voice channel', async () => {
    const { sockets, play } = await setup();
    play('dave', 'snd-a');
    expect(refused(sockets.dave)).toEqual([{ type: 'soundboard_play_refused', soundId: 'snd-a', code: 'soundboard_not_in_voice' }]);
    expect(played(sockets.alice)).toHaveLength(0);
  });

  it('refuses a sound of another space than the room', async () => {
    const { sockets, play } = await setup();
    play('alice', 'snd-other');
    expect(refused(sockets.alice)).toEqual([expect.objectContaining({ code: 'soundboard_sound_not_found' })]);
    play('alice', 'does-not-exist');
    expect(refused(sockets.alice)).toHaveLength(2);
    expect(played(sockets.bob)).toHaveLength(0);
  });

  it('refuses a space-muted member', async () => {
    const { sockets, play } = await setup();
    play('muted', 'snd-a');
    expect(refused(sockets.muted)).toEqual([expect.objectContaining({ code: 'soundboard_voice_restricted' })]);
    expect(played(sockets.alice)).toHaveLength(0);
  });

  it('refuses a member who may not speak in the channel', async () => {
    const { sockets, play } = await setup();
    play('mute-perm', 'snd-a');
    expect(refused(sockets['mute-perm'])).toEqual([expect.objectContaining({ code: 'soundboard_voice_restricted' })]);
  });

  it(`allows a burst of ${SOUNDBOARD_PLAY_BURST}, then refuses with the wait`, async () => {
    const { sockets, play } = await setup();
    for (let i = 0; i < SOUNDBOARD_PLAY_BURST; i++) play('alice', 'snd-a');
    play('alice', 'snd-a');

    expect(played(sockets.bob)).toHaveLength(SOUNDBOARD_PLAY_BURST);
    const refusals = refused(sockets.alice);
    expect(refusals).toHaveLength(1);
    expect(refusals[0]).toMatchObject({ code: 'soundboard_cooldown' });
    const wait = refusals[0]?.retryAfterMs as number;
    expect(wait).toBeGreaterThan(0);
    expect(wait).toBeLessThanOrEqual(SOUNDBOARD_PLAY_REFILL_MS);
  });

  it('the cooldown is per member', async () => {
    const { sockets, play } = await setup();
    for (let i = 0; i <= SOUNDBOARD_PLAY_BURST; i++) play('alice', 'snd-a');
    play('bob', 'snd-a');
    expect(refused(sockets.bob)).toHaveLength(0);
    expect(played(sockets.alice).filter((e) => e.userId === 'bob')).toHaveLength(1);
  });

  it('a refused attempt does not spend the cooldown', async () => {
    const { sockets, play } = await setup();
    for (let i = 0; i < 5; i++) play('alice', 'snd-other');
    for (let i = 0; i < SOUNDBOARD_PLAY_BURST; i++) play('alice', 'snd-a');
    expect(played(sockets.bob)).toHaveLength(SOUNDBOARD_PLAY_BURST);
  });
});

describe('SoundboardCooldown', () => {
  it('refills one play per interval up to the burst', () => {
    const cd = new SoundboardCooldown(3, 2000);
    const t0 = 1_000_000;
    expect(cd.tryConsume('u', t0)).toEqual({ ok: true });
    expect(cd.tryConsume('u', t0)).toEqual({ ok: true });
    expect(cd.tryConsume('u', t0)).toEqual({ ok: true });
    expect(cd.tryConsume('u', t0)).toEqual({ ok: false, retryAfterMs: 2000 });
    expect(cd.tryConsume('u', t0 + 500)).toEqual({ ok: false, retryAfterMs: 1500 });
    expect(cd.tryConsume('u', t0 + 2000)).toEqual({ ok: true });
    expect(cd.tryConsume('u', t0 + 2000)).toEqual({ ok: false, retryAfterMs: 2000 });
    // Long idle refills to the burst, never beyond it.
    for (let i = 0; i < 3; i++) expect(cd.tryConsume('u', t0 + 60_000)).toEqual({ ok: true });
    expect(cd.tryConsume('u', t0 + 60_000).ok).toBe(false);
  });

  it('keeps one bucket per key', () => {
    const cd = new SoundboardCooldown(1, 2000);
    expect(cd.tryConsume('a', 0).ok).toBe(true);
    expect(cd.tryConsume('a', 0).ok).toBe(false);
    expect(cd.tryConsume('b', 0).ok).toBe(true);
  });
});

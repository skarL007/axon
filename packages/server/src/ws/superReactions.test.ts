import { describe, it, expect, vi, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as schema from '../db/schema.js';
import { setWorkerId } from '../utils/snowflake.js';
import { PermissionBits, permissionsToString } from '@backspace/shared/src/permissions.js';
import { SUPER_REACTION_BURST, SUPER_REACTION_REFILL_MS, type ServerEvent } from '@backspace/shared';

// Super reactions over the WebSocket: one row per user per emoji per message,
// `burst` saying which kind. A super add over a normal row upgrades it, a
// normal add over a super row changes nothing, remove removes whichever the
// user has, and super adds are rate limited per user. The DM path relays the
// flag to peers.

setWorkerId(1);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
type TestDb = ReturnType<typeof drizzle<typeof schema>>;

let testDb: TestDb;

vi.mock('../db/index.js', () => ({
  getDb: () => testDb,
  schema,
}));

const queueOutboxEvent = vi.fn();
const appendMutationLog = vi.fn();
vi.mock('../utils/federationOutbox.js', async (importActual) => {
  const actual = await importActual<typeof import('../utils/federationOutbox.js')>();
  return {
    ...actual,
    queueOutboxEvent: (...args: unknown[]) => queueOutboxEvent(...args),
    appendMutationLog: (...args: unknown[]) => appendMutationLog(...args),
    getGroupDmTargetOrigins: () => ['https://peer.example'],
  };
});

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

const SPACE_ID = 'sp-super';
const CHANNEL_ID = 'ch-super';
const MESSAGE_ID = 'msg-super';
const DM_CHANNEL_ID = 'dm-super';
const DM_MESSAGE_ID = 'dm-msg-super';
const now = 1_700_000_000_000;

let channelEvents: ServerEvent[];
let dmEvents: ServerEvent[];
let userEvents: Array<{ userId: string; event: ServerEvent }>;

beforeEach(async () => {
  const sqlite = new Database(':memory:');
  testDb = drizzle(sqlite, { schema });
  applyMigrations(sqlite);
  for (const id of ['alice', 'bob']) {
    testDb.insert(schema.users).values({ id, username: id, passwordHash: 'x', createdAt: now }).run();
  }
  testDb.insert(schema.spaces).values({ id: SPACE_ID, name: 'super', ownerId: 'alice', createdAt: now }).run();
  testDb.insert(schema.roles).values({
    id: SPACE_ID, spaceId: SPACE_ID, name: '@everyone', position: 0,
    permissions: permissionsToString(PermissionBits.VIEW_CHANNEL | PermissionBits.ADD_REACTIONS),
    createdAt: now,
  }).run();
  for (const userId of ['alice', 'bob']) {
    testDb.insert(schema.spaceMembers).values({ spaceId: SPACE_ID, userId, joinedAt: now }).run();
  }
  testDb.insert(schema.channels).values({ id: CHANNEL_ID, spaceId: SPACE_ID, name: 'general', type: 'text', position: 0, createdAt: now }).run();
  testDb.insert(schema.messages).values({ id: MESSAGE_ID, channelId: CHANNEL_ID, userId: 'alice', content: 'hi', createdAt: now }).run();

  testDb.insert(schema.dmChannels).values({ id: DM_CHANNEL_ID, createdAt: now }).run();
  for (const userId of ['alice', 'bob']) {
    testDb.insert(schema.dmMembers).values({ dmChannelId: DM_CHANNEL_ID, userId, closed: 0 }).run();
  }
  testDb.insert(schema.dmMessages).values({ id: DM_MESSAGE_ID, dmChannelId: DM_CHANNEL_ID, userId: 'alice', content: 'hi', createdAt: now }).run();

  const { connectionManager } = await import('./handler.js');
  const { superReactionCooldown } = await import('../utils/reactions.js');
  superReactionCooldown.reset();
  channelEvents = [];
  dmEvents = [];
  userEvents = [];
  vi.restoreAllMocks();
  queueOutboxEvent.mockReset();
  appendMutationLog.mockReset();
  vi.spyOn(connectionManager, 'sendToChannel').mockImplementation((_s: string, _c: string, event: ServerEvent) => {
    channelEvents.push(event);
  });
  vi.spyOn(connectionManager, 'sendToDmMembers').mockImplementation((_c: string, event: ServerEvent) => {
    dmEvents.push(event);
  });
  vi.spyOn(connectionManager, 'sendToUser').mockImplementation((userId: string, event: ServerEvent) => {
    userEvents.push({ userId, event });
  });
});

async function send(event: Record<string, unknown>, userId = 'bob'): Promise<void> {
  const { handleClientEvent } = await import('./events.js');
  const ws = { readyState: 1, send: vi.fn() };
  handleClientEvent(event, userId, userId, ws as never, false);
}

const add = (emoji: string, burst?: boolean, messageId = MESSAGE_ID, userId = 'bob') =>
  send({ type: 'reaction_add', messageId, emoji, ...(burst === undefined ? {} : { burst }) }, userId);
const remove = (emoji: string, messageId = MESSAGE_ID, userId = 'bob') =>
  send({ type: 'reaction_remove', messageId, emoji }, userId);

function spaceRows() {
  return testDb.select().from(schema.reactions).all().map(r => ({ id: r.id, userId: r.userId, emoji: r.emoji, burst: r.burst }));
}
function dmRows() {
  return testDb.select().from(schema.dmReactions).all().map(r => ({ id: r.id, userId: r.userId, emoji: r.emoji, burst: r.burst }));
}
function added(events: ServerEvent[]) {
  return events.filter((e): e is Extract<ServerEvent, { type: 'reaction_added' }> => e.type === 'reaction_added');
}

describe('super reactions on a space message', () => {
  it('stores a super reaction and broadcasts it with burst', async () => {
    await add('🎉', true);
    expect(spaceRows()).toEqual([{ id: expect.any(String), userId: 'bob', emoji: '🎉', burst: true }]);
    const [event] = added(channelEvents);
    expect(event?.reaction).toMatchObject({ userId: 'bob', emoji: '🎉', burst: true });
  });

  it('treats a missing burst flag as a normal reaction', async () => {
    await add('🎉');
    expect(spaceRows()).toEqual([{ id: expect.any(String), userId: 'bob', emoji: '🎉', burst: false }]);
    expect(added(channelEvents)[0]?.reaction.burst).toBe(false);
  });

  it('upgrades the normal reaction in place and broadcasts the upgrade', async () => {
    await add('🎉', false);
    const [normal] = spaceRows();
    await add('🎉', true);
    expect(spaceRows()).toEqual([{ id: normal!.id, userId: 'bob', emoji: '🎉', burst: true }]);
    const events = added(channelEvents);
    expect(events).toHaveLength(2);
    expect(events[1]!.reaction).toMatchObject({ id: normal!.id, burst: true });
  });

  it('ignores a normal add over a super reaction, and a repeated super add', async () => {
    await add('🎉', true);
    await add('🎉', false);
    await add('🎉', true);
    expect(spaceRows()).toEqual([{ id: expect.any(String), userId: 'bob', emoji: '🎉', burst: true }]);
    expect(added(channelEvents)).toHaveLength(1);
  });

  it('keeps one row per user and emoji for normal duplicates too', async () => {
    await add('👍');
    await add('👍');
    expect(spaceRows()).toHaveLength(1);
    expect(added(channelEvents)).toHaveLength(1);
  });

  it('removes whichever reaction the user has', async () => {
    await add('🎉', true);
    await add('👍', false);
    await remove('🎉');
    await remove('👍');
    expect(spaceRows()).toEqual([]);
    expect(channelEvents.filter(e => e.type === 'reaction_removed')).toHaveLength(2);
  });

  it('works with custom emoji tokens', async () => {
    await add('<a:party:42>', true);
    expect(spaceRows()).toEqual([{ id: expect.any(String), userId: 'bob', emoji: '<a:party:42>', burst: true }]);
  });

  it('rate limits super reactions per user and says how long to wait', async () => {
    for (let i = 0; i < SUPER_REACTION_BURST; i++) {
      testDb.insert(schema.messages).values({ id: `m-${i}`, channelId: CHANNEL_ID, userId: 'alice', content: 'x', createdAt: now }).run();
      await add('🎉', true, `m-${i}`);
    }
    expect(spaceRows()).toHaveLength(SUPER_REACTION_BURST);
    await add('🔥', true);
    expect(spaceRows()).toHaveLength(SUPER_REACTION_BURST);
    const refusal = userEvents.find(e => e.event.type === 'reaction_refused');
    expect(refusal?.userId).toBe('bob');
    expect(refusal?.event).toMatchObject({
      type: 'reaction_refused', messageId: MESSAGE_ID, emoji: '🔥', burst: true, code: 'super_reaction_rate_limited',
    });
    const retryAfterMs = (refusal?.event as { retryAfterMs?: number }).retryAfterMs ?? 0;
    expect(retryAfterMs).toBeGreaterThan(0);
    expect(retryAfterMs).toBeLessThanOrEqual(SUPER_REACTION_REFILL_MS);

    // Normal reactions are not limited, and another user has their own bucket.
    await add('🔥', false);
    await add('🔥', true, MESSAGE_ID, 'alice');
    expect(spaceRows().filter(r => r.emoji === '🔥')).toEqual([
      { id: expect.any(String), userId: 'bob', emoji: '🔥', burst: false },
      { id: expect.any(String), userId: 'alice', emoji: '🔥', burst: true },
    ]);
  });

  it('does not spend the limit on a super add that changes nothing', async () => {
    await add('🎉', true);
    for (let i = 0; i < SUPER_REACTION_BURST * 2; i++) await add('🎉', true);
    expect(userEvents.filter(e => e.event.type === 'reaction_refused')).toEqual([]);
  });
});

describe('super reactions on a DM message', () => {
  it('stores, broadcasts and relays a super reaction with burst', async () => {
    await add('🎉', true, DM_MESSAGE_ID);
    expect(dmRows()).toEqual([{ id: expect.any(String), userId: 'bob', emoji: '🎉', burst: true }]);
    expect(added(dmEvents)[0]?.reaction).toMatchObject({ emoji: '🎉', burst: true });

    expect(queueOutboxEvent).toHaveBeenCalledTimes(1);
    const [, channelId, eventType, payload, origins] = queueOutboxEvent.mock.calls[0]!;
    expect(channelId).toBe(DM_CHANNEL_ID);
    expect(eventType).toBe('reaction_add');
    expect(JSON.parse(payload as string).reaction).toMatchObject({ emoji: '🎉', burst: true, homeUserId: 'bob' });
    expect(origins).toEqual(['https://peer.example']);
    expect(JSON.parse(appendMutationLog.mock.calls[0]![3] as string)).toMatchObject({ emoji: '🎉', burst: true });
  });

  it('relays a normal reaction without the flag, as older instances do', async () => {
    await add('🎉', undefined, DM_MESSAGE_ID);
    const payload = JSON.parse(queueOutboxEvent.mock.calls[0]![3] as string) as { reaction: Record<string, unknown> };
    expect('burst' in payload.reaction).toBe(false);
  });

  it('relays an upgrade under its own outbox entity', async () => {
    await add('🎉', false, DM_MESSAGE_ID);
    const [row] = dmRows();
    await add('🎉', true, DM_MESSAGE_ID);
    expect(dmRows()).toEqual([{ id: row!.id, userId: 'bob', emoji: '🎉', burst: true }]);
    expect(queueOutboxEvent).toHaveBeenCalledTimes(2);
    const [firstEntity] = queueOutboxEvent.mock.calls[0]!;
    const [secondEntity, , , secondPayload] = queueOutboxEvent.mock.calls[1]!;
    expect(firstEntity).toBe(row!.id);
    expect(secondEntity).not.toBe(row!.id);
    expect(JSON.parse(secondPayload as string).reaction.burst).toBe(true);
    expect(added(dmEvents)[1]?.reaction).toMatchObject({ id: row!.id, burst: true });
  });

  it('ignores a normal add over a super reaction without relaying anything', async () => {
    await add('🎉', true, DM_MESSAGE_ID);
    await add('🎉', false, DM_MESSAGE_ID);
    expect(queueOutboxEvent).toHaveBeenCalledTimes(1);
    expect(added(dmEvents)).toHaveLength(1);
  });

  it('removes a super reaction', async () => {
    await add('🎉', true, DM_MESSAGE_ID);
    await remove('🎉', DM_MESSAGE_ID);
    expect(dmRows()).toEqual([]);
    expect(dmEvents.some(e => e.type === 'reaction_removed')).toBe(true);
  });
});

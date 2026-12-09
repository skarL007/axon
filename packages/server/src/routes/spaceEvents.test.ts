import { describe, it, expect, beforeEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { and, eq } from 'drizzle-orm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ServerEvent, SpaceEvent, SpaceEventRsvpResponse } from '@backspace/shared';
import { PermissionBits, DEFAULT_EVERYONE_PERMISSIONS } from '@backspace/shared/src/permissions.js';
import {
  SPACE_EVENT_DESCRIPTION_MAX_LENGTH,
  SPACE_EVENT_REMINDER_LEAD_MS,
  SPACE_EVENT_TITLE_MAX_LENGTH,
} from '@backspace/shared/src/constants.js';
import * as schema from '../db/schema.js';
import { setWorkerId } from '../utils/snowflake.js';

setWorkerId(1);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

type TestDb = ReturnType<typeof drizzle<typeof schema>>;
let sqlite: Database.Database;
let testDb: TestDb;
let currentUserId = 'member';
const sent: Array<{ userId: string; event: ServerEvent }> = [];
let online: Map<string, Set<string>> = new Map();

vi.mock('../db/index.js', () => ({
  getDb: () => testDb,
  getRawDb: () => sqlite,
  schema,
}));

vi.mock('../utils/auth.js', () => ({
  authenticate: async (req: { userId?: string }) => {
    req.userId = currentUserId;
  },
}));

vi.mock('../ws/handler.js', () => ({
  connectionManager: {
    sendToUser: (userId: string, event: ServerEvent) => { sent.push({ userId, event }); },
    getUserSpaceEntries: () => online.entries(),
  },
}));

function applyMigrations(db: Database.Database): void {
  const migrationsDir = path.resolve(__dirname, '../../drizzle');
  const files = fs.readdirSync(migrationsDir).filter(f => f.endsWith('.sql')).sort();
  for (const f of files) {
    const sqlText = fs.readFileSync(path.join(migrationsDir, f), 'utf8');
    for (const stmt of sqlText.split(/-->\s*statement-breakpoint/)) {
      const clean = stmt.trim();
      if (clean) db.exec(clean);
    }
  }
}

const SPACE_ID = 'space-1';
const OTHER_SPACE_ID = 'space-2';
const VOICE_ID = 'voice-1';
const VOICE_2_ID = 'voice-2';
const PRIVATE_VOICE_ID = 'voice-private';
const TEXT_ID = 'text-1';
const OTHER_SPACE_VOICE_ID = 'voice-other';
const HOUR = 60 * 60 * 1000;

interface ErrorBody {
  error: string;
  code?: string;
  statusCode: number;
  details?: Record<string, string | number>;
}

let app: FastifyInstance;

function addUser(id: string, extra: Partial<typeof schema.users.$inferInsert> = {}): void {
  testDb.insert(schema.users).values({ id, username: id, passwordHash: 'x', createdAt: 1, ...extra }).run();
}

function addMember(userId: string, spaceId = SPACE_ID): void {
  testDb.insert(schema.spaceMembers).values({ spaceId, userId, joinedAt: 1 }).run();
}

function addChannel(id: string, type: 'voice' | 'text', spaceId = SPACE_ID): void {
  testDb.insert(schema.channels).values({ id, spaceId, name: id, type, createdAt: 1 }).run();
}

async function buildApp(): Promise<FastifyInstance> {
  const { spaceEventRoutes } = await import('./spaceEvents.js');
  const f = Fastify();
  await f.register(spaceEventRoutes);
  return f;
}

async function createEvent(as: string, payload: Record<string, unknown>) {
  currentUserId = as;
  return app.inject({ method: 'POST', url: `/api/spaces/${SPACE_ID}/events`, payload });
}

function validPayload(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { channelId: VOICE_ID, title: 'Noite de filme', description: 'Pipoca', startsAt: Date.now() + 2 * HOUR, ...extra };
}

beforeEach(async () => {
  sqlite = new Database(':memory:');
  sqlite.pragma('foreign_keys = ON');
  applyMigrations(sqlite);
  testDb = drizzle(sqlite, { schema });
  sent.length = 0;
  currentUserId = 'member';

  for (const id of ['owner', 'host', 'member', 'member2', 'outsider']) addUser(id);
  // A federated member acting through their replicated row on this instance.
  addUser('remote-stub', { username: 'ana@other.example', homeUserId: 'ana-home-id', homeInstance: 'https://other.example', passwordHash: '!federation-replicated' });

  testDb.insert(schema.spaces).values({ id: SPACE_ID, name: 'Cinema', ownerId: 'owner', createdAt: 1 }).run();
  testDb.insert(schema.spaces).values({ id: OTHER_SPACE_ID, name: 'Other', ownerId: 'owner', createdAt: 1 }).run();
  // @everyone has the defaults (no MANAGE_EVENTS); "Hosts" holds MANAGE_EVENTS.
  testDb.insert(schema.roles).values({ id: SPACE_ID, spaceId: SPACE_ID, name: '@everyone', position: 0, permissions: DEFAULT_EVERYONE_PERMISSIONS.toString(), createdAt: 1 }).run();
  testDb.insert(schema.roles).values({ id: 'role-hosts', spaceId: SPACE_ID, name: 'Hosts', position: 1, permissions: PermissionBits.MANAGE_EVENTS.toString(), createdAt: 1 }).run();
  for (const id of ['owner', 'host', 'member', 'member2', 'remote-stub']) addMember(id);
  addMember('owner', OTHER_SPACE_ID);
  testDb.insert(schema.memberRoles).values({ spaceId: SPACE_ID, userId: 'host', roleId: 'role-hosts' }).run();

  addChannel(VOICE_ID, 'voice');
  addChannel(VOICE_2_ID, 'voice');
  addChannel(PRIVATE_VOICE_ID, 'voice');
  addChannel(TEXT_ID, 'text');
  addChannel(OTHER_SPACE_VOICE_ID, 'voice', OTHER_SPACE_ID);
  // The private channel denies VIEW_CHANNEL to @everyone and allows it to Hosts.
  testDb.insert(schema.channelOverrides).values({ channelId: PRIVATE_VOICE_ID, targetType: 'role', targetId: SPACE_ID, allow: '0', deny: PermissionBits.VIEW_CHANNEL.toString() }).run();
  testDb.insert(schema.channelOverrides).values({ channelId: PRIVATE_VOICE_ID, targetType: 'role', targetId: 'role-hosts', allow: PermissionBits.VIEW_CHANNEL.toString(), deny: '0' }).run();

  online = new Map([
    ['owner', new Set([SPACE_ID, OTHER_SPACE_ID])],
    ['host', new Set([SPACE_ID])],
    ['member', new Set([SPACE_ID])],
    ['member2', new Set([SPACE_ID])],
    ['outsider', new Set<string>()],
  ]);

  app = await buildApp();
});

describe('parseSpaceEventFields (validation rules)', () => {
  const now = 1_800_000_000_000;

  it('accepts a complete create body and normalizes the text fields', async () => {
    const { parseSpaceEventFields } = await import('./spaceEvents.js');
    const result = parseSpaceEventFields({ channelId: 'c', title: '  Noite de filme  ', description: '  x ', startsAt: now + 1000 }, 'create', now);
    expect(result).toEqual({ ok: true, value: { channelId: 'c', title: 'Noite de filme', description: 'x', startsAt: now + 1000, endsAt: null } });
  });

  it.each([
    [{ title: 'x', startsAt: now + 1 }, 'invalid_body'],
    [{ channelId: 'c', startsAt: now + 1 }, 'event_title_required'],
    [{ channelId: 'c', title: '   ', startsAt: now + 1 }, 'event_title_required'],
    [{ channelId: 'c', title: 'x'.repeat(SPACE_EVENT_TITLE_MAX_LENGTH + 1), startsAt: now + 1 }, 'event_title_length'],
    [{ channelId: 'c', title: 'x', description: 'd'.repeat(SPACE_EVENT_DESCRIPTION_MAX_LENGTH + 1), startsAt: now + 1 }, 'event_description_too_long'],
    [{ channelId: 'c', title: 'x', description: 5, startsAt: now + 1 }, 'invalid_body'],
    [{ channelId: 'c', title: 'x', startsAt: 'tomorrow' }, 'event_start_invalid'],
    [{ channelId: 'c', title: 'x', startsAt: now + 0.5 }, 'event_start_invalid'],
    [{ channelId: 'c', title: 'x', startsAt: now }, 'event_start_in_past'],
    [{ channelId: 'c', title: 'x', startsAt: now + 400 * 24 * HOUR }, 'event_start_too_far'],
    [{ channelId: 'c', title: 'x', startsAt: now + HOUR, endsAt: 'later' }, 'event_end_invalid'],
    [{ channelId: 'c', title: 'x', startsAt: now + HOUR, endsAt: now + HOUR }, 'event_end_before_start'],
  ])('refuses %j with %s', async (body, code) => {
    const { parseSpaceEventFields } = await import('./spaceEvents.js');
    const result = parseSpaceEventFields(body, 'create', now);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe(code);
  });

  it('an update checks the end against the stored start and lets a live session keep its start', async () => {
    const { parseSpaceEventFields } = await import('./spaceEvents.js');
    const existing = { startsAt: now - HOUR, endsAt: null };
    expect(parseSpaceEventFields({ endsAt: now - 2 * HOUR }, 'update', now, existing))
      .toEqual({ ok: false, error: { status: 400, code: 'event_end_before_start' } });
    expect(parseSpaceEventFields({ title: 'Renamed', startsAt: now - HOUR }, 'update', now, existing))
      .toEqual({ ok: true, value: { title: 'Renamed' } });
    expect(parseSpaceEventFields({ startsAt: now - 1 }, 'update', now, existing))
      .toEqual({ ok: false, error: { status: 400, code: 'event_start_in_past' } });
  });
});

describe('POST /api/spaces/:id/events', () => {
  it('a MANAGE_EVENTS holder schedules a session, is RSVPd going, and the audience is told', async () => {
    const res = await createEvent('host', validPayload());
    expect(res.statusCode).toBe(201);
    const event = res.json<SpaceEvent>();
    expect(event.title).toBe('Noite de filme');
    expect(event.createdBy).toBe('host');
    expect(event.creator?.username).toBe('host');
    expect(event.myRsvp).toBe('going');
    expect(event.rsvpCounts).toEqual({ going: 1, maybe: 0, declined: 0 });
    expect(event.canManage).toBe(true);

    const created = sent.filter(s => s.event.type === 'space_event_created');
    expect(created.map(s => s.userId).sort()).toEqual(['host', 'member', 'member2', 'owner']);
    const memberCopy = created.find(s => s.userId === 'member')?.event;
    expect(memberCopy && memberCopy.type === 'space_event_created' && memberCopy.event.canManage).toBe(false);
    expect(memberCopy && memberCopy.type === 'space_event_created' && memberCopy.event.myRsvp).toBe(null);
  });

  it('the owner can schedule without a role (owner holds every permission)', async () => {
    expect((await createEvent('owner', validPayload())).statusCode).toBe(201);
  });

  it('a member without MANAGE_EVENTS is refused with missing_permission', async () => {
    const res = await createEvent('member', validPayload());
    expect(res.statusCode).toBe(403);
    expect(res.json<ErrorBody>()).toMatchObject({ code: 'missing_permission', details: { permission: 'MANAGE_EVENTS' } });
  });

  it('a channel override can grant MANAGE_EVENTS on one channel only', async () => {
    testDb.insert(schema.channelOverrides).values({ channelId: VOICE_2_ID, targetType: 'member', targetId: 'member', allow: PermissionBits.MANAGE_EVENTS.toString(), deny: '0' }).run();
    expect((await createEvent('member', validPayload({ channelId: VOICE_2_ID }))).statusCode).toBe(201);
    expect((await createEvent('member', validPayload({ channelId: VOICE_ID }))).statusCode).toBe(403);
  });

  it('refuses a text channel, a channel of another space and an unknown channel', async () => {
    const text = await createEvent('host', validPayload({ channelId: TEXT_ID }));
    expect(text.statusCode).toBe(400);
    expect(text.json<ErrorBody>().code).toBe('event_channel_not_voice');
    const foreign = await createEvent('owner', validPayload({ channelId: OTHER_SPACE_VOICE_ID }));
    expect(foreign.statusCode).toBe(400);
    expect(foreign.json<ErrorBody>().code).toBe('channel_not_in_space');
    const missing = await createEvent('host', validPayload({ channelId: 'nope' }));
    expect(missing.statusCode).toBe(404);
    expect(missing.json<ErrorBody>().code).toBe('channel_not_found');
  });

  it('validation errors use the shared wire contract with details', async () => {
    const res = await createEvent('host', validPayload({ title: 'x'.repeat(101) }));
    expect(res.statusCode).toBe(400);
    expect(res.json<ErrorBody>()).toEqual({
      error: 'Session title must be between 1 and 100 characters',
      code: 'event_title_length',
      statusCode: 400,
      details: { min: 1, max: 100 },
    });
    const past = await createEvent('host', validPayload({ startsAt: Date.now() - 1000 }));
    expect(past.json<ErrorBody>().code).toBe('event_start_in_past');
  });

  it('a non-member is refused before anything else', async () => {
    const res = await createEvent('outsider', validPayload());
    expect(res.statusCode).toBe(403);
    expect(res.json<ErrorBody>().code).toBe('not_space_member');
  });

  it('a session inside the reminder window gets no "starting soon" (stamped at creation)', async () => {
    const soon = await createEvent('host', validPayload({ startsAt: Date.now() + SPACE_EVENT_REMINDER_LEAD_MS / 2 }));
    const later = await createEvent('host', validPayload());
    const soonRow = testDb.select().from(schema.spaceEvents).where(eq(schema.spaceEvents.id, soon.json<SpaceEvent>().id)).get();
    const laterRow = testDb.select().from(schema.spaceEvents).where(eq(schema.spaceEvents.id, later.json<SpaceEvent>().id)).get();
    expect(soonRow?.remindedSoonAt).not.toBeNull();
    expect(laterRow?.remindedSoonAt).toBeNull();
    expect(laterRow?.remindedStartAt).toBeNull();
  });
});

describe('visibility', () => {
  it('a session on a channel the viewer cannot see is absent from the list and 404 to read', async () => {
    const hidden = (await createEvent('host', validPayload({ channelId: PRIVATE_VOICE_ID, title: 'Hosts only' }))).json<SpaceEvent>();
    const open = (await createEvent('host', validPayload({ startsAt: Date.now() + 3 * HOUR }))).json<SpaceEvent>();

    // Only Hosts and the owner were told about the private one.
    const privateCreated = sent.filter(s => s.event.type === 'space_event_created' && s.event.event.id === hidden.id);
    expect(privateCreated.map(s => s.userId).sort()).toEqual(['host', 'owner']);

    currentUserId = 'member';
    const list = await app.inject({ method: 'GET', url: `/api/spaces/${SPACE_ID}/events` });
    expect(list.statusCode).toBe(200);
    expect(list.json<SpaceEvent[]>().map(e => e.id)).toEqual([open.id]);
    const read = await app.inject({ method: 'GET', url: `/api/events/${hidden.id}` });
    expect(read.statusCode).toBe(404);
    expect(read.json<ErrorBody>().code).toBe('event_not_found');
    const rsvp = await app.inject({ method: 'PUT', url: `/api/events/${hidden.id}/rsvp`, payload: { status: 'going' } });
    expect(rsvp.statusCode).toBe(404);

    currentUserId = 'host';
    const hostList = await app.inject({ method: 'GET', url: `/api/spaces/${SPACE_ID}/events` });
    expect(hostList.json<SpaceEvent[]>().map(e => e.id)).toEqual([hidden.id, open.id]);
  });

  it('the list leaves out cancelled and finished sessions and needs membership', async () => {
    const keep = (await createEvent('host', validPayload())).json<SpaceEvent>();
    const cancel = (await createEvent('host', validPayload())).json<SpaceEvent>();
    await app.inject({ method: 'POST', url: `/api/events/${cancel.id}/cancel` });
    // A session that ended an hour ago, written directly (the API refuses past starts).
    testDb.insert(schema.spaceEvents).values({
      id: 'old', spaceId: SPACE_ID, channelId: VOICE_ID, title: 'Old', description: '',
      startsAt: Date.now() - 3 * HOUR, endsAt: Date.now() - HOUR, createdBy: 'host',
      createdAt: 1, updatedAt: 1,
    }).run();
    currentUserId = 'member';
    const list = await app.inject({ method: 'GET', url: `/api/spaces/${SPACE_ID}/events` });
    expect(list.json<SpaceEvent[]>().map(e => e.id)).toEqual([keep.id]);
    currentUserId = 'outsider';
    const refused = await app.inject({ method: 'GET', url: `/api/spaces/${SPACE_ID}/events` });
    expect(refused.statusCode).toBe(403);
    expect(refused.json<ErrorBody>().code).toBe('not_space_member');
  });
});

describe('editing and cancelling', () => {
  it('the creator edits their own session even after losing MANAGE_EVENTS; others need the permission', async () => {
    const event = (await createEvent('host', validPayload())).json<SpaceEvent>();
    testDb.delete(schema.memberRoles).where(eq(schema.memberRoles.userId, 'host')).run();

    currentUserId = 'host';
    const own = await app.inject({ method: 'PATCH', url: `/api/events/${event.id}`, payload: { title: 'Sessão dupla' } });
    expect(own.statusCode).toBe(200);
    expect(own.json<SpaceEvent>().title).toBe('Sessão dupla');
    expect(sent.some(s => s.event.type === 'space_event_updated' && s.userId === 'member')).toBe(true);

    currentUserId = 'member';
    const other = await app.inject({ method: 'PATCH', url: `/api/events/${event.id}`, payload: { title: 'Hijack' } });
    expect(other.statusCode).toBe(403);
    expect(other.json<ErrorBody>().code).toBe('missing_permission');
    const otherCancel = await app.inject({ method: 'POST', url: `/api/events/${event.id}/cancel` });
    expect(otherCancel.statusCode).toBe(403);

    currentUserId = 'owner';
    const ownerEdit = await app.inject({ method: 'PATCH', url: `/api/events/${event.id}`, payload: { description: '' } });
    expect(ownerEdit.statusCode).toBe(200);
  });

  it('the creator cannot move their session to a channel where they may not schedule', async () => {
    testDb.insert(schema.channelOverrides).values({ channelId: VOICE_2_ID, targetType: 'role', targetId: 'role-hosts', allow: '0', deny: PermissionBits.MANAGE_EVENTS.toString() }).run();
    const event = (await createEvent('host', validPayload())).json<SpaceEvent>();
    currentUserId = 'host';
    const res = await app.inject({ method: 'PATCH', url: `/api/events/${event.id}`, payload: { channelId: VOICE_2_ID } });
    expect(res.statusCode).toBe(403);
  });

  it('moving to a channel some members cannot see tells them it is gone', async () => {
    const event = (await createEvent('host', validPayload())).json<SpaceEvent>();
    sent.length = 0;
    currentUserId = 'host';
    const res = await app.inject({ method: 'PATCH', url: `/api/events/${event.id}`, payload: { channelId: PRIVATE_VOICE_ID } });
    expect(res.statusCode).toBe(200);
    const updatedTo = sent.filter(s => s.event.type === 'space_event_updated').map(s => s.userId).sort();
    const cancelledTo = sent.filter(s => s.event.type === 'space_event_cancelled').map(s => s.userId).sort();
    expect(updatedTo).toEqual(['host', 'owner']);
    expect(cancelledTo).toEqual(['member', 'member2']);
  });

  it('rescheduling clears the reminder claims; a cancelled session refuses edits and answers', async () => {
    const event = (await createEvent('host', validPayload())).json<SpaceEvent>();
    testDb.update(schema.spaceEvents).set({ remindedSoonAt: 5, remindedStartAt: 6 }).where(eq(schema.spaceEvents.id, event.id)).run();
    currentUserId = 'host';
    const moved = await app.inject({ method: 'PATCH', url: `/api/events/${event.id}`, payload: { startsAt: Date.now() + 5 * HOUR } });
    expect(moved.statusCode).toBe(200);
    const row = testDb.select().from(schema.spaceEvents).where(eq(schema.spaceEvents.id, event.id)).get();
    expect(row?.remindedSoonAt).toBeNull();
    expect(row?.remindedStartAt).toBeNull();

    const cancelled = await app.inject({ method: 'POST', url: `/api/events/${event.id}/cancel` });
    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json<SpaceEvent>().cancelledAt).not.toBeNull();
    expect(sent.filter(s => s.event.type === 'space_event_cancelled').map(s => s.userId).sort()).toEqual(['host', 'member', 'member2', 'owner']);

    const again = await app.inject({ method: 'POST', url: `/api/events/${event.id}/cancel` });
    expect(again.statusCode).toBe(409);
    expect(again.json<ErrorBody>().code).toBe('event_cancelled');
    const edit = await app.inject({ method: 'PATCH', url: `/api/events/${event.id}`, payload: { title: 'x' } });
    expect(edit.json<ErrorBody>().code).toBe('event_cancelled');
    currentUserId = 'member';
    const rsvp = await app.inject({ method: 'PUT', url: `/api/events/${event.id}/rsvp`, payload: { status: 'going' } });
    expect(rsvp.statusCode).toBe(409);
    expect(rsvp.json<ErrorBody>().code).toBe('event_cancelled');
  });

  it('an empty patch is no_fields_to_update', async () => {
    const event = (await createEvent('host', validPayload())).json<SpaceEvent>();
    const res = await app.inject({ method: 'PATCH', url: `/api/events/${event.id}`, payload: {} });
    expect(res.statusCode).toBe(400);
    expect(res.json<ErrorBody>().code).toBe('no_fields_to_update');
  });
});

describe('RSVP', () => {
  it('upserts one row per member and keeps the counts right', async () => {
    const event = (await createEvent('host', validPayload())).json<SpaceEvent>();
    currentUserId = 'member';
    sent.length = 0;
    const first = await app.inject({ method: 'PUT', url: `/api/events/${event.id}/rsvp`, payload: { status: 'maybe' } });
    expect(first.statusCode).toBe(200);
    expect(first.json<SpaceEventRsvpResponse>()).toEqual({ eventId: event.id, myRsvp: 'maybe', rsvpCounts: { going: 1, maybe: 1, declined: 0 } });

    const second = await app.inject({ method: 'PUT', url: `/api/events/${event.id}/rsvp`, payload: { status: 'declined' } });
    expect(second.json<SpaceEventRsvpResponse>().rsvpCounts).toEqual({ going: 1, maybe: 0, declined: 1 });
    const rows = testDb.select().from(schema.spaceEventRsvps)
      .where(and(eq(schema.spaceEventRsvps.eventId, event.id), eq(schema.spaceEventRsvps.userId, 'member'))).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.status).toBe('declined');

    // Everyone gets the counts; only the member who answered gets myRsvp.
    const updates = sent.filter(s => s.event.type === 'space_event_rsvp_updated');
    const toMember = updates.filter(s => s.userId === 'member').map(s => s.event);
    const toOwner = updates.filter(s => s.userId === 'owner').map(s => s.event);
    expect(toMember.every(e => e.type === 'space_event_rsvp_updated' && 'myRsvp' in e)).toBe(true);
    expect(toOwner.every(e => e.type === 'space_event_rsvp_updated' && !('myRsvp' in e))).toBe(true);

    const read = await app.inject({ method: 'GET', url: `/api/events/${event.id}` });
    expect(read.json<SpaceEvent>().myRsvp).toBe('declined');

    const cleared = await app.inject({ method: 'DELETE', url: `/api/events/${event.id}/rsvp` });
    expect(cleared.json<SpaceEventRsvpResponse>()).toEqual({ eventId: event.id, myRsvp: null, rsvpCounts: { going: 1, maybe: 0, declined: 0 } });
  });

  it('refuses an unknown status', async () => {
    const event = (await createEvent('host', validPayload())).json<SpaceEvent>();
    currentUserId = 'member';
    const res = await app.inject({ method: 'PUT', url: `/api/events/${event.id}/rsvp`, payload: { status: 'yes' } });
    expect(res.statusCode).toBe(400);
    expect(res.json<ErrorBody>().code).toBe('event_rsvp_status_invalid');
  });

  it('a federated member answers as their replicated row on the space instance', async () => {
    const event = (await createEvent('host', validPayload())).json<SpaceEvent>();
    currentUserId = 'remote-stub';
    const res = await app.inject({ method: 'PUT', url: `/api/events/${event.id}/rsvp`, payload: { status: 'going' } });
    expect(res.statusCode).toBe(200);
    expect(res.json<SpaceEventRsvpResponse>().rsvpCounts.going).toBe(2);
    const row = testDb.select().from(schema.spaceEventRsvps).where(eq(schema.spaceEventRsvps.userId, 'remote-stub')).get();
    expect(row?.status).toBe('going');
  });

  it('a member who leaves no longer counts', async () => {
    const event = (await createEvent('host', validPayload())).json<SpaceEvent>();
    currentUserId = 'member';
    await app.inject({ method: 'PUT', url: `/api/events/${event.id}/rsvp`, payload: { status: 'going' } });
    testDb.delete(schema.spaceMembers).where(and(eq(schema.spaceMembers.spaceId, SPACE_ID), eq(schema.spaceMembers.userId, 'member'))).run();
    currentUserId = 'owner';
    const read = await app.inject({ method: 'GET', url: `/api/events/${event.id}` });
    expect(read.json<SpaceEvent>().rsvpCounts.going).toBe(1);
  });

  it('refuses answers once the session is over', async () => {
    testDb.insert(schema.spaceEvents).values({
      id: 'done', spaceId: SPACE_ID, channelId: VOICE_ID, title: 'Done', description: '',
      startsAt: Date.now() - 3 * HOUR, endsAt: Date.now() - HOUR, createdBy: 'host', createdAt: 1, updatedAt: 1,
    }).run();
    currentUserId = 'member';
    const res = await app.inject({ method: 'PUT', url: '/api/events/done/rsvp', payload: { status: 'going' } });
    expect(res.statusCode).toBe(409);
    expect(res.json<ErrorBody>().code).toBe('event_ended');
  });
});

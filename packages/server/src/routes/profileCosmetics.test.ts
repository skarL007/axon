import { describe, it, expect, beforeEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';
import {
  EARLY_MEMBER_WINDOW_MS,
  deriveLocalBadges,
  normalizeAvatarDecoration,
  normalizeProfileBadges,
  type FederationRelayEvent,
  type FederationProfileUpdatePayload,
} from '@backspace/shared';
import * as schema from '../db/schema.js';
import { setWorkerId } from '../utils/snowflake.js';
import { signJwt } from '../utils/auth.js';
import { connectionManager } from '../ws/handler.js';

setWorkerId(27);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

type TestDb = ReturnType<typeof drizzle<typeof schema>>;
let sqlite: Database.Database;
let testDb: TestDb;

vi.mock('../db/index.js', () => ({
  getDb: () => testDb,
  getRawDb: () => sqlite,
  schema,
}));

vi.mock('../ws/handler.js', () => ({
  connectionManager: {
    sendToUser: vi.fn(),
    sendToSpace: vi.fn(),
    sendToDmMembers: vi.fn(),
    sendToAdmins: vi.fn(),
    setUserShowActivity: vi.fn(),
    clearUserActivities: vi.fn(),
    getUserStatus: vi.fn(() => 'online'),
    forceDisconnectUser: vi.fn(),
    getAllOnlineUserIds: () => [],
    evictFederatedCallsForHost: vi.fn(),
    federatedCalls: new Map(),
    isUserOnline: vi.fn(),
    lateBindFederatedCall: vi.fn(),
  },
}));

function applyMigrations(db: Database.Database): void {
  const dir = path.resolve(__dirname, '../../drizzle');
  for (const f of fs.readdirSync(dir).filter(name => name.endsWith('.sql')).sort()) {
    const sqlText = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const stmt of sqlText.split(/-->\s*statement-breakpoint/)) {
      const clean = stmt.trim();
      if (clean) db.exec(clean);
    }
  }
}

const DAY = 24 * 60 * 60 * 1000;
const EPOCH = Date.UTC(2026, 0, 1);
const ADMIN_ID = 'admin-1';
const USER_ID = 'user-1';
const LATE_ID = 'late-1';
const REMOTE_ID = 'remote-1';

function token(userId: string, username: string): Record<string, string> {
  return { Authorization: `Bearer ${signJwt({ userId, username })}` };
}
const asAdmin = (): Record<string, string> => token(ADMIN_ID, 'admin');
const asUser = (): Record<string, string> => token(USER_ID, 'alice');

function row(id: string): typeof schema.users.$inferSelect {
  const found = testDb.select().from(schema.users).where(eq(schema.users.id, id)).get();
  if (!found) throw new Error(`no user ${id}`);
  return found;
}

beforeEach(() => {
  vi.mocked(connectionManager.sendToUser).mockClear();
  sqlite = new Database(':memory:');
  sqlite.pragma('foreign_keys = ON');
  applyMigrations(sqlite);
  testDb = drizzle(sqlite, { schema });
  testDb.insert(schema.users).values([
    { id: ADMIN_ID, username: 'admin', passwordHash: 'x', isAdmin: 1, createdAt: EPOCH },
    { id: USER_ID, username: 'alice', passwordHash: 'x', isAdmin: 0, createdAt: EPOCH + 10 * DAY },
    { id: LATE_ID, username: 'bob', passwordHash: 'x', isAdmin: 0, createdAt: EPOCH + 45 * DAY },
    {
      id: REMOTE_ID,
      username: 'carol@orbit.test',
      displayName: 'carol',
      passwordHash: '!federation-replicated',
      // A remote admin, created before this instance existed: still nothing derived.
      isAdmin: 0,
      homeInstance: 'orbit.test',
      homeUserId: 'home-carol',
      profileUpdatedAt: 1000,
      createdAt: EPOCH - DAY,
    },
  ]).run();
});

describe('badge derivation rules', () => {
  it('derives admin, early member and Axon+ from the shared rule', () => {
    expect(deriveLocalBadges({ isAdmin: true, createdAt: EPOCH, instanceEpoch: EPOCH })).toEqual(['instance_admin', 'early_member', 'axon_plus']);
    expect(deriveLocalBadges({ isAdmin: false, createdAt: EPOCH + EARLY_MEMBER_WINDOW_MS, instanceEpoch: EPOCH })).toEqual(['early_member', 'axon_plus']);
    expect(deriveLocalBadges({ isAdmin: false, createdAt: EPOCH + EARLY_MEMBER_WINDOW_MS + 1, instanceEpoch: EPOCH })).toEqual(['axon_plus']);
    expect(deriveLocalBadges({ isAdmin: false, createdAt: EPOCH, instanceEpoch: null })).toEqual(['axon_plus']);
  });

  it('normalizes badge lists: known ids only, deduplicated, display order', () => {
    expect(normalizeProfileBadges(['axon_plus', 'from_the_future', 'founder', 'founder', 7])).toEqual(['founder', 'axon_plus']);
    expect(normalizeProfileBadges('["beloved","instance_admin"]')).toEqual(['instance_admin', 'beloved']);
    expect(normalizeProfileBadges('not json')).toEqual([]);
    expect(normalizeAvatarDecoration('sparkly_unknown')).toBe('none');
  });

  it('computes local badges from the first local account and never for a remote one', async () => {
    const { profileBadgesForRow } = await import('../utils/profileBadges.js');
    expect(profileBadgesForRow(row(ADMIN_ID))).toEqual(['instance_admin', 'early_member', 'axon_plus']);
    expect(profileBadgesForRow(row(USER_ID))).toEqual(['early_member', 'axon_plus']);
    expect(profileBadgesForRow(row(LATE_ID))).toEqual(['axon_plus']);
    expect(profileBadgesForRow(row(REMOTE_ID))).toEqual([]);

    testDb.update(schema.users).set({ badges: '["instance_admin","beloved","alien_badge"]' }).where(eq(schema.users.id, REMOTE_ID)).run();
    expect(profileBadgesForRow(row(REMOTE_ID))).toEqual(['instance_admin', 'beloved']);

    // Stored derived ids on a local row are ignored: only granted ones count.
    testDb.update(schema.users).set({ badges: '["instance_admin","artist"]' }).where(eq(schema.users.id, LATE_ID)).run();
    expect(profileBadgesForRow(row(LATE_ID))).toEqual(['artist', 'axon_plus']);
  });
});

describe('sanitizeUser and the profile snapshot', () => {
  it('carries the decoration and the computed badges', async () => {
    const { sanitizeUser } = await import('../utils/sanitize.js');
    testDb.update(schema.users).set({ avatarDecoration: 'sakura', badges: '["beloved"]' }).where(eq(schema.users.id, USER_ID)).run();
    const user = sanitizeUser(row(USER_ID));
    expect(user.avatarDecoration).toBe('sakura');
    expect(user.badges).toEqual(['early_member', 'beloved', 'axon_plus']);

    const legacy = sanitizeUser(row(LATE_ID));
    expect(legacy.avatarDecoration).toBe('none');
  });

  it('shows nothing on a tombstone', async () => {
    const { sanitizeUser } = await import('../utils/sanitize.js');
    testDb.update(schema.users).set({ isDeleted: 1, avatarDecoration: 'crown', badges: '["founder"]' }).where(eq(schema.users.id, USER_ID)).run();
    const user = sanitizeUser(row(USER_ID));
    expect(user.badges).toBeUndefined();
    expect(user.avatarDecoration).toBeUndefined();
  });

  it('puts both fields in the relay snapshot', async () => {
    const { buildProfileSnapshot } = await import('./social.js');
    testDb.update(schema.users).set({ avatarDecoration: 'stars' }).where(eq(schema.users.id, ADMIN_ID)).run();
    const snapshot = buildProfileSnapshot(row(ADMIN_ID));
    expect(snapshot.avatarDecoration).toBe('stars');
    expect(snapshot.badges).toEqual(['instance_admin', 'early_member', 'axon_plus']);
  });

  it('puts both fields in the outgoing profile_update', async () => {
    const { buildLocalProfileUpdatePayload } = await import('../utils/profileRelay.js');
    testDb.update(schema.users).set({ avatarDecoration: 'flames', badges: '["gamer"]' }).where(eq(schema.users.id, LATE_ID)).run();
    const payload = buildLocalProfileUpdatePayload(row(LATE_ID), 'https://nova.test');
    expect(payload.avatarDecoration).toBe('flames');
    expect(payload.badges).toEqual(['gamer', 'axon_plus']);
  });
});

describe('PATCH /api/users/@me avatarDecoration', () => {
  async function usersApp(): Promise<FastifyInstance> {
    const { userRoutes } = await import('./users.js');
    const app = Fastify({ logger: false });
    await app.register(userRoutes);
    await app.ready();
    return app;
  }

  it('stores a catalog decoration and returns it with badges', async () => {
    const app = await usersApp();
    const res = await app.inject({ method: 'PATCH', url: '/api/users/@me', headers: asUser(), payload: { avatarDecoration: 'neon_ring' } });
    expect(res.statusCode).toBe(200);
    expect(res.json().avatarDecoration).toBe('neon_ring');
    expect(res.json().badges).toEqual(['early_member', 'axon_plus']);
    expect(row(USER_ID).avatarDecoration).toBe('neon_ring');
    // Profile observers (and the user's other tabs) get the change.
    expect(vi.mocked(connectionManager.sendToUser)).toHaveBeenCalledWith(USER_ID, expect.objectContaining({ type: 'user_updated' }));
  });

  it('rejects ids outside the catalog without writing', async () => {
    const app = await usersApp();
    for (const value of ['rainbow_unicorn', 42, null]) {
      const res = await app.inject({ method: 'PATCH', url: '/api/users/@me', headers: asUser(), payload: { avatarDecoration: value } });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('avatar_decoration_unknown');
    }
    expect(row(USER_ID).avatarDecoration).toBeNull();
  });

  it('clears with none', async () => {
    const app = await usersApp();
    await app.inject({ method: 'PATCH', url: '/api/users/@me', headers: asUser(), payload: { avatarDecoration: 'crown' } });
    const res = await app.inject({ method: 'PATCH', url: '/api/users/@me', headers: asUser(), payload: { avatarDecoration: 'none' } });
    expect(res.json().avatarDecoration).toBe('none');
  });

  it('is a home-managed field for a replicated account', async () => {
    const app = await usersApp();
    const res = await app.inject({ method: 'PATCH', url: '/api/users/@me', headers: token(REMOTE_ID, 'carol@orbit.test'), payload: { avatarDecoration: 'crown' } });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('profile_managed_by_home');
  });
});

describe('PUT /api/admin/users/:id/badges', () => {
  async function adminApp(): Promise<FastifyInstance> {
    const { adminRoutes } = await import('./admin.js');
    const app = Fastify({ logger: false });
    await app.register(adminRoutes);
    await app.ready();
    return app;
  }
  const put = (app: FastifyInstance, id: string, payload: unknown, headers = asAdmin()) =>
    app.inject({ method: 'PUT', url: `/api/admin/users/${id}/badges`, headers, payload: payload as Record<string, unknown> });

  it('requires an authenticated admin', async () => {
    const app = await adminApp();
    expect((await app.inject({ method: 'PUT', url: `/api/admin/users/${USER_ID}/badges`, payload: { badges: [] } })).statusCode).toBe(401);
    expect((await put(app, USER_ID, { badges: ['founder'] }, asUser())).statusCode).toBe(403);
    expect(row(USER_ID).badges).toBeNull();
  });

  it('validates the body', async () => {
    const app = await adminApp();
    const notArray = await put(app, USER_ID, { badges: 'founder' });
    expect(notArray.statusCode).toBe(400);
    expect(notArray.json().code).toBe('validation_failed');

    const unknown = await put(app, USER_ID, { badges: ['founder', 'space_wizard'] });
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json().code).toBe('badge_unknown');
    expect(unknown.json().details).toEqual({ id: 'space_wizard' });

    // Derived badges cannot be granted.
    const derived = await put(app, USER_ID, { badges: ['instance_admin'] });
    expect(derived.json().code).toBe('badge_unknown');

    const flood = await put(app, USER_ID, { badges: Array.from({ length: 100 }, () => 'founder') });
    expect(flood.statusCode).toBe(400);
    expect(flood.json().code).toBe('badge_limit_exceeded');
    expect(row(USER_ID).badges).toBeNull();
  });

  it('dedupes, stores in catalog order and broadcasts the new profile', async () => {
    const app = await adminApp();
    const res = await put(app, USER_ID, { badges: ['night_owl', 'beloved', 'beloved', 'founder'] });
    expect(res.statusCode).toBe(200);
    expect(res.json().grantedBadges).toEqual(['founder', 'beloved', 'night_owl']);
    expect(JSON.parse(row(USER_ID).badges ?? '[]')).toEqual(['founder', 'beloved', 'night_owl']);
    expect(row(USER_ID).profileUpdatedAt).toBeGreaterThan(0);

    const event = vi.mocked(connectionManager.sendToUser).mock.calls.find(([uid]) => uid === USER_ID)?.[1] as { type: string; user: { badges: string[] } } | undefined;
    expect(event?.type).toBe('user_updated');
    expect(event?.user.badges).toEqual(['founder', 'early_member', 'beloved', 'night_owl', 'axon_plus']);

    const list = await app.inject({ url: '/api/admin/users?search=alice', headers: asAdmin() });
    expect(list.json().users.find((u: { id: string }) => u.id === USER_ID).grantedBadges).toEqual(['founder', 'beloved', 'night_owl']);

    const cleared = await put(app, USER_ID, { badges: [] });
    expect(cleared.json().grantedBadges).toEqual([]);
    expect(row(USER_ID).badges).toBeNull();
  });

  it('refuses replicated and deleted accounts', async () => {
    const app = await adminApp();
    const remote = await put(app, REMOTE_ID, { badges: ['founder'] });
    expect(remote.statusCode).toBe(403);
    expect(remote.json().code).toBe('federated_user_badges_managed_by_home');

    testDb.update(schema.users).set({ isDeleted: 1 }).where(eq(schema.users.id, LATE_ID)).run();
    const deleted = await put(app, LATE_ID, { badges: ['founder'] });
    expect(deleted.statusCode).toBe(400);
    expect(deleted.json().code).toBe('deleted_user_badge_change');

    expect((await put(app, 'nobody', { badges: [] })).statusCode).toBe(404);
  });
});

describe('federation profile sync', () => {
  function profileUpdate(messageId: string, fields: Partial<FederationProfileUpdatePayload>, at: number): FederationRelayEvent {
    return {
      eventType: 'profile_update',
      contextType: 'profile',
      messageId,
      encryptionVersion: 0,
      timestamp: Date.now(),
      profileUpdate: {
        homeUserId: 'home-carol',
        homeInstance: 'orbit.test',
        profileUpdatedAt: at,
        username: 'carol',
        displayName: 'carol',
        avatar: null,
        banner: null,
        accentColor: null,
        avatarColor: null,
        bio: null,
        ...fields,
      },
    };
  }

  it('stores the home-reported decoration and badges, dropping unknown ids', async () => {
    const fed = await import('./federation.js');
    const accepted: string[] = [];
    await fed.processProfileUpdateEvent(
      profileUpdate('p1', { avatarDecoration: 'aurora', badges: ['instance_admin', 'beloved', 'badge_from_the_future'] }, 2000),
      'orbit.test', testDb, accepted, [],
    );
    expect(accepted).toEqual(['p1']);
    const { sanitizeUser } = await import('../utils/sanitize.js');
    const user = sanitizeUser(row(REMOTE_ID));
    expect(user.avatarDecoration).toBe('aurora');
    // The home's list, not derived here (carol is not an admin of this instance).
    expect(user.badges).toEqual(['instance_admin', 'beloved']);
  });

  it('tolerates a peer that predates the fields', async () => {
    const fed = await import('./federation.js');
    testDb.update(schema.users).set({ avatarDecoration: 'hearts', badges: '["artist"]' }).where(eq(schema.users.id, REMOTE_ID)).run();
    await fed.processProfileUpdateEvent(profileUpdate('p2', { displayName: 'Carol' }, 3000), 'orbit.test', testDb, [], []);
    const after = row(REMOTE_ID);
    expect(after.displayName).toBe('Carol');
    expect(after.avatarDecoration).toBe('hearts');
    expect(after.badges).toBe('["artist"]');

    // A stub that never heard of the fields reads as none.
    const { sanitizeUser } = await import('../utils/sanitize.js');
    testDb.update(schema.users).set({ avatarDecoration: null, badges: null }).where(eq(schema.users.id, REMOTE_ID)).run();
    expect(sanitizeUser(row(REMOTE_ID)).avatarDecoration).toBe('none');
    expect(sanitizeUser(row(REMOTE_ID)).badges).toEqual([]);
  });

  it('fills empty fields from a relayed snapshot without overwriting', async () => {
    const fed = await import('./federation.js');
    await fed.hydrateReplicatedUserProfile(row(REMOTE_ID), { avatarDecoration: 'cat_ears', badges: ['founder'] }, testDb);
    expect(row(REMOTE_ID).avatarDecoration).toBe('cat_ears');
    expect(row(REMOTE_ID).badges).toBe('["founder"]');
    await fed.hydrateReplicatedUserProfile(row(REMOTE_ID), { avatarDecoration: 'crown', badges: ['gamer'] }, testDb);
    expect(row(REMOTE_ID).avatarDecoration).toBe('cat_ears');
    expect(row(REMOTE_ID).badges).toBe('["founder"]');
  });
});

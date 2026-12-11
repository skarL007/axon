import { describe, it, expect, beforeEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { eq } from 'drizzle-orm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as schema from '../db/schema.js';
import { setWorkerId } from '../utils/snowflake.js';
import { signJwt } from '../utils/auth.js';

setWorkerId(2);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

type TestDb = ReturnType<typeof drizzle<typeof schema>>;
let sqlite: Database.Database;
let testDb: TestDb;
let app: FastifyInstance;
const ADMIN_ID = 'admin-guest-test';
let adminAuthHeader: Record<string, string>;

vi.mock('../db/index.js', () => ({
  getDb: () => testDb,
  getRawDb: () => sqlite,
  schema,
}));

vi.mock('../ws/handler.js', () => ({
  connectionManager: {
    addUserSpace: vi.fn(),
    sendToSpace: vi.fn(),
    sendToUser: vi.fn(),
  },
}));

function applyMigrations(db: Database.Database): void {
  const migrationsDir = path.resolve(__dirname, '../../drizzle');
  const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    const sqlText = fs.readFileSync(path.join(migrationsDir, f), 'utf8');
    const statements = sqlText.split(/-->\s*statement-breakpoint/);
    for (const stmt of statements) {
      const clean = stmt.trim();
      if (clean) db.exec(clean);
    }
  }
}

async function buildApp(): Promise<FastifyInstance> {
  const { authRoutes } = await import('./auth.js');
  const { invitesRoutes } = await import('./invites.js');
  const { spaceRoutes } = await import('./spaces.js');
  const { adminRoutes } = await import('./admin.js');
  const { settingsRoutes } = await import('./settings.js');
  const f = Fastify();
  await f.register(authRoutes);
  await f.register(invitesRoutes);
  await f.register(spaceRoutes);
  await f.register(adminRoutes);
  await f.register(settingsRoutes);
  return f;
}

beforeEach(async () => {
  sqlite = new Database(':memory:');
  sqlite.pragma('foreign_keys = ON');
  applyMigrations(sqlite);
  testDb = drizzle(sqlite, { schema });

  testDb.insert(schema.users).values({
    id: ADMIN_ID,
    username: 'owner',
    passwordHash: '$2a$10$invalidhashplaceholder000000000000000000000000000000000',
    isAdmin: 1,
    createdAt: Date.now(),
  }).run();

  const adminToken = signJwt({ userId: ADMIN_ID, username: 'owner', iatMs: Date.now() });
  adminAuthHeader = { authorization: `Bearer ${adminToken}` };

  app = await buildApp();
});

describe('POST /api/auth/guest — registration invite links & security', () => {
  it('rejects requests without an inviteToken or spaceInviteCode', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/guest',
      payload: {},
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('invite_required');
  });

  it('refuses guest join when allowGuest is false (default fail-closed)', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/admin/invites',
      headers: adminAuthHeader,
      payload: { name: 'Standard Invite', maxUses: 5, expiresAt: Date.now() + 86_400_000 },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json();
    expect(created.allowGuest).toBe(false);

    const checkRes = await app.inject({
      method: 'GET',
      url: `/api/auth/check-invite?token=${created.token}`,
    });
    expect(checkRes.statusCode).toBe(200);
    expect(checkRes.json()).toEqual({ valid: true, name: 'Standard Invite', allowGuest: false });

    const guestRes = await app.inject({
      method: 'POST',
      url: '/api/auth/guest',
      payload: { inviteToken: created.token, nickname: 'Visitante' },
    });
    expect(guestRes.statusCode).toBe(403);
    expect(guestRes.json().code).toBe('guest_not_allowed');
  });

  it('allows guest join with custom or random nickname, enforces maxUses, blocks password login, and denies ALL admin routes', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/admin/invites',
      headers: adminAuthHeader,
      payload: { name: 'Guest Link', maxUses: 2, expiresAt: Date.now() + 86_400_000, allowGuest: true },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json();
    expect(created.allowGuest).toBe(true);

    const checkRes = await app.inject({
      method: 'GET',
      url: `/api/auth/check-invite?token=${created.token}`,
    });
    expect(checkRes.json()).toEqual({ valid: true, name: 'Guest Link', allowGuest: true });

    // 1. Custom nickname
    const guest1 = await app.inject({
      method: 'POST',
      url: '/api/auth/guest',
      payload: { inviteToken: created.token, nickname: '  Luna Gamer  ' },
    });
    expect(guest1.statusCode).toBe(201);
    const body1 = guest1.json();
    expect(body1.token).toBeTruthy();
    expect(body1.user.isGuest).toBe(true);
    expect(body1.user.isAdmin).toBe(false);
    expect(body1.user.displayName).toBe('Luna Gamer');
    expect(body1.user.username).toMatch(/^guest_[0-9a-f]{8}$/);

    // 1b. Security: guest JWT must be rejected with 403 on EVERY admin endpoint
    const guestAuthHeader = { authorization: `Bearer ${body1.token}` };
    const adminChecks = [
      { method: 'GET' as const, url: '/api/admin/invites' },
      { method: 'POST' as const, url: '/api/admin/invites', payload: { name: 'Pwn', allowGuest: true } },
      { method: 'GET' as const, url: '/api/admin/users' },
      { method: 'GET' as const, url: '/api/settings/instance' },
      { method: 'PATCH' as const, url: '/api/settings/instance', payload: { registrationOpen: true } },
    ];
    for (const req of adminChecks) {
      const denied = await app.inject({ ...req, headers: guestAuthHeader });
      expect(denied.statusCode, `${req.method} ${req.url}`).toBe(403);
      expect(denied.json().code).toBe('forbidden');
    }

    // 2. Random nickname (blank or control/BiDi-only nickname)
    const guest2 = await app.inject({
      method: 'POST',
      url: '/api/auth/guest',
      payload: { inviteToken: created.token, nickname: ' \u202E\u200B\u0007  ' },
    });
    expect(guest2.statusCode).toBe(201);
    const body2 = guest2.json();
    expect(body2.user.isGuest).toBe(true);
    expect(body2.user.displayName).toMatch(/^[A-Za-z0-9]+$/);
    expect(body2.user.displayName.length).toBeGreaterThanOrEqual(4);

    // 3. Exhausted invite rejects 3rd guest
    const guest3 = await app.inject({
      method: 'POST',
      url: '/api/auth/guest',
      payload: { inviteToken: created.token },
    });
    expect(guest3.statusCode).toBe(403);
    expect(guest3.json().code).toBe('invite_invalid');

    // 4. Guest cannot log in via password
    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: body1.user.username, password: '!guest-no-password' },
    });
    expect(loginRes.statusCode).toBe(401);
    expect(loginRes.json().code).toBe('invalid_credentials');
  });

  it('rejects revoked, expired, and unknown invite tokens cleanly', async () => {
    // Unknown token
    const unknown = await app.inject({
      method: 'POST',
      url: '/api/auth/guest',
      payload: { inviteToken: 'nonexistent-token-123456' },
    });
    expect(unknown.statusCode).toBe(403);
    expect(unknown.json().code).toBe('invite_invalid');

    // Revoked invite
    const createdRevoke = (await app.inject({
      method: 'POST',
      url: '/api/admin/invites',
      headers: adminAuthHeader,
      payload: { name: 'To Revoke', maxUses: 5, expiresAt: null, allowGuest: true },
    })).json();
    const revokeRes = await app.inject({
      method: 'POST',
      url: `/api/admin/invites/${createdRevoke.id}/revoke`,
      headers: adminAuthHeader,
      payload: {},
    });
    expect(revokeRes.statusCode).toBe(200);
    const afterRevoke = await app.inject({
      method: 'POST',
      url: '/api/auth/guest',
      payload: { inviteToken: createdRevoke.token, nickname: 'LateGuest' },
    });
    expect(afterRevoke.statusCode).toBe(403);
    expect(afterRevoke.json().code).toBe('invite_invalid');

    // Expired invite
    const createdExpired = (await app.inject({
      method: 'POST',
      url: '/api/admin/invites',
      headers: adminAuthHeader,
      payload: { name: 'Expired Invite', maxUses: 5, expiresAt: Date.now() + 60_000, allowGuest: true },
    })).json();
    testDb
      .update(schema.inviteLinks)
      .set({ expiresAt: Date.now() - 1000 })
      .where(eq(schema.inviteLinks.id, createdExpired.id))
      .run();
    const afterExpire = await app.inject({
      method: 'POST',
      url: '/api/auth/guest',
      payload: { inviteToken: createdExpired.token, nickname: 'ExpiredGuest' },
    });
    expect(afterExpire.statusCode).toBe(403);
    expect(afterExpire.json().code).toBe('invite_invalid');
  });

  it('rejects too-short, oversized, and non-string nicknames, and strips BiDi/control characters', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/admin/invites',
      headers: adminAuthHeader,
      payload: { name: 'Guest Link', maxUses: null, expiresAt: null, allowGuest: true },
    });
    const created = createRes.json();

    const tooShort = await app.inject({
      method: 'POST',
      url: '/api/auth/guest',
      payload: { inviteToken: created.token, nickname: 'x' },
    });
    expect(tooShort.statusCode).toBe(400);
    expect(tooShort.json().code).toBe('guest_nickname_invalid');

    const tooLong = await app.inject({
      method: 'POST',
      url: '/api/auth/guest',
      payload: { inviteToken: created.token, nickname: 'A'.repeat(33) },
    });
    expect(tooLong.statusCode).toBe(400);
    expect(tooLong.json().code).toBe('guest_nickname_invalid');

    const nonString = await app.inject({
      method: 'POST',
      url: '/api/auth/guest',
      payload: { inviteToken: created.token, nickname: 12345 },
    });
    expect(nonString.statusCode).toBe(400);
    expect(nonString.json().code).toBe('guest_nickname_invalid');

    // BiDi / control characters stripped while keeping printable characters
    const sanitized = await app.inject({
      method: 'POST',
      url: '/api/auth/guest',
      payload: { inviteToken: created.token, nickname: '\u202EMaria\u0000\u200B Silva' },
    });
    expect(sanitized.statusCode).toBe(201);
    expect(sanitized.json().user.displayName).toBe('Maria Silva');
  });
});

describe('POST /api/auth/guest — space invite codes & security', () => {
  const SPACE_ID = 'space-guest-1';
  const INVITE_CODE = 'ab12cd34';

  beforeEach(() => {
    testDb.insert(schema.spaces).values({
      id: SPACE_ID,
      name: 'Sala dos Amigos',
      ownerId: ADMIN_ID,
      inviteCode: INVITE_CODE,
      visibility: 'private',
      allowGuestJoin: 0,
      createdAt: Date.now(),
    }).run();
    testDb.insert(schema.spaceMembers).values({
      spaceId: SPACE_ID,
      userId: ADMIN_ID,
      joinedAt: Date.now(),
    }).run();
  });

  it('rejects unknown space invite codes with 404', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/guest',
      payload: { spaceInviteCode: 'zzzz9999', nickname: 'Anon' },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe('invite_not_found');
  });

  it('blocks guest space join by default, allows after owner enables allowGuestJoin, and denies space mutation by guest', async () => {
    const previewBefore = await app.inject({
      method: 'GET',
      url: `/api/spaces/invite/${INVITE_CODE}/preview`,
    });
    expect(previewBefore.statusCode).toBe(200);
    expect(previewBefore.json().allowGuestJoin).toBe(false);

    const blocked = await app.inject({
      method: 'POST',
      url: '/api/auth/guest',
      payload: { spaceInviteCode: INVITE_CODE, nickname: 'Joao' },
    });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().code).toBe('guest_not_allowed');

    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/spaces/${SPACE_ID}`,
      headers: adminAuthHeader,
      payload: { allowGuestJoin: true },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().allowGuestJoin).toBe(true);

    const previewAfter = await app.inject({
      method: 'GET',
      url: `/api/spaces/invite/${INVITE_CODE}/preview`,
    });
    expect(previewAfter.json().allowGuestJoin).toBe(true);

    const joined = await app.inject({
      method: 'POST',
      url: '/api/auth/guest',
      payload: { spaceInviteCode: INVITE_CODE, nickname: 'Joao' },
    });
    expect(joined.statusCode).toBe(201);
    const body = joined.json();
    expect(body.token).toBeTruthy();
    expect(body.user.isGuest).toBe(true);
    expect(body.user.displayName).toBe('Joao');
    expect(body.space.id).toBe(SPACE_ID);

    // Guest cannot mutate space settings
    const guestMutate = await app.inject({
      method: 'PATCH',
      url: `/api/spaces/${SPACE_ID}`,
      headers: { authorization: `Bearer ${body.token}` },
      payload: { name: 'Hacked Space' },
    });
    expect(guestMutate.statusCode).toBe(403);

    const membership = testDb
      .select()
      .from(schema.spaceMembers)
      .where(eq(schema.spaceMembers.userId, body.user.id))
      .get();
    expect(membership?.spaceId).toBe(SPACE_ID);
  });

  it('auto-clears allowGuestJoin when space switches to request-only visibility', async () => {
    await app.inject({
      method: 'PATCH',
      url: `/api/spaces/${SPACE_ID}`,
      headers: adminAuthHeader,
      payload: { allowGuestJoin: true },
    });

    const badPatch = await app.inject({
      method: 'PATCH',
      url: `/api/spaces/${SPACE_ID}`,
      headers: adminAuthHeader,
      payload: { visibility: 'request', allowGuestJoin: true },
    });
    expect(badPatch.statusCode).toBe(400);
    expect(badPatch.json().code).toBe('join_request_required');

    const reqPatch = await app.inject({
      method: 'PATCH',
      url: `/api/spaces/${SPACE_ID}`,
      headers: adminAuthHeader,
      payload: { visibility: 'request' },
    });
    expect(reqPatch.statusCode).toBe(200);
    expect(reqPatch.json().allowGuestJoin).toBe(false);

    const blocked = await app.inject({
      method: 'POST',
      url: '/api/auth/guest',
      payload: { spaceInviteCode: INVITE_CODE },
    });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().code).toBe('guest_not_allowed');
  });
});

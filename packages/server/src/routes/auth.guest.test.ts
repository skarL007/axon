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

setWorkerId(2);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

type TestDb = ReturnType<typeof drizzle<typeof schema>>;
let sqlite: Database.Database;
let testDb: TestDb;
let app: FastifyInstance;
const ADMIN_ID = 'admin-guest-test';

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

vi.mock('../utils/auth.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/auth.js')>();
  return {
    ...actual,
    authenticate: async (req: { userId?: string }) => {
      req.userId = ADMIN_ID;
    },
    requireAdmin: async () => {},
  };
});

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
  const f = Fastify();
  await f.register(authRoutes);
  await f.register(invitesRoutes);
  await f.register(spaceRoutes);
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

  app = await buildApp();
});

describe('POST /api/auth/guest — registration invite links', () => {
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

  it('allows guest join with custom nickname or random nickname, consumes maxUses, and blocks password login', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/admin/invites',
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

    // 2. Random nickname (blank nickname)
    const guest2 = await app.inject({
      method: 'POST',
      url: '/api/auth/guest',
      payload: { inviteToken: created.token, nickname: '   ' },
    });
    expect(guest2.statusCode).toBe(201);
    const body2 = guest2.json();
    expect(body2.user.isGuest).toBe(true);
    expect(body2.user.displayName).toBeTruthy();
    expect(body2.user.displayName.length).toBeGreaterThanOrEqual(2);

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

  it('rejects too-short custom nicknames', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/admin/invites',
      payload: { name: 'Guest Link', maxUses: null, expiresAt: null, allowGuest: true },
    });
    const created = createRes.json();

    const badRes = await app.inject({
      method: 'POST',
      url: '/api/auth/guest',
      payload: { inviteToken: created.token, nickname: 'x' },
    });
    expect(badRes.statusCode).toBe(400);
    expect(badRes.json().code).toBe('guest_nickname_invalid');
  });
});

describe('POST /api/auth/guest — space invite codes', () => {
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

  it('blocks guest space join by default and allows it after owner enables allowGuestJoin', async () => {
    // Preview reports allowGuestJoin: false initially
    const previewBefore = await app.inject({
      method: 'GET',
      url: `/api/spaces/invite/${INVITE_CODE}/preview`,
    });
    expect(previewBefore.statusCode).toBe(200);
    expect(previewBefore.json().allowGuestJoin).toBe(false);

    // Guest attempt is refused while disabled
    const blocked = await app.inject({
      method: 'POST',
      url: '/api/auth/guest',
      payload: { spaceInviteCode: INVITE_CODE, nickname: 'Joao' },
    });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().code).toBe('guest_not_allowed');

    // Owner enables allowGuestJoin
    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/spaces/${SPACE_ID}`,
      payload: { allowGuestJoin: true },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().allowGuestJoin).toBe(true);

    // Preview now reports allowGuestJoin: true
    const previewAfter = await app.inject({
      method: 'GET',
      url: `/api/spaces/invite/${INVITE_CODE}/preview`,
    });
    expect(previewAfter.json().allowGuestJoin).toBe(true);

    // Guest joins space with custom nick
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

    // Verify space_members row was created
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
      payload: { allowGuestJoin: true },
    });

    // Cannot explicitly set both request visibility and allowGuestJoin=true
    const badPatch = await app.inject({
      method: 'PATCH',
      url: `/api/spaces/${SPACE_ID}`,
      payload: { visibility: 'request', allowGuestJoin: true },
    });
    expect(badPatch.statusCode).toBe(400);
    expect(badPatch.json().code).toBe('join_request_required');

    // Switching visibility to 'request' auto-clears allowGuestJoin
    const reqPatch = await app.inject({
      method: 'PATCH',
      url: `/api/spaces/${SPACE_ID}`,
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

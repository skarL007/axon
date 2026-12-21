import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify from 'fastify';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { and, eq } from 'drizzle-orm';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import jwt from 'jsonwebtoken';
import { TrackSource } from 'livekit-server-sdk';
import * as schema from '../db/schema.js';
import { setWorkerId } from '../utils/snowflake.js';
import { signJwt } from '../utils/auth.js';
import { PermissionBits, permissionsToString, computePermissions } from '../utils/permissions.js';
import { ensureDefaults } from '../db/migrate.js';
import { probeSafeImageMetadata } from '../utils/safeSharp.js';
import { classifyUrl } from '../utils/embedClassifier.js';
import { fetchSpaceInviteSnapshot, getLocalInviteSnapshot } from '../utils/spaceInviteSnapshot.js';
import { registerEmptyBodyParser, registerGlobalErrorHandler } from '../utils/serverHardening.js';
import { tombstoneUser } from '../utils/userDeletion.js';

setWorkerId(21);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

type TestDb = ReturnType<typeof drizzle<typeof schema>>;
let sqlite: Database.Database;
let testDb: TestDb;
let tmpUploadDir: string;
let mockMaxUploadSize = 100 * 1024 * 1024;

const verifyAttachProofMock = vi.fn();
vi.mock('../utils/federationAttach.js', () => ({
  verifyAttachProofWithPeer: (...args: unknown[]) => verifyAttachProofMock(...args),
}));

vi.mock('dns', () => ({
  default: { promises: { lookup: async () => [{ address: '93.184.216.34', family: 4 }] } },
}));

vi.mock('../db/index.js', () => ({
  getDb: () => testDb,
  getRawDb: () => sqlite,
  schema,
}));

vi.mock('../config.js', async () => {
  const actual = await vi.importActual<typeof import('../config.js')>('../config.js');
  return {
    config: new Proxy(actual.config, {
      get(target, prop: string) {
        if (prop === 'uploadDir') return tmpUploadDir;
        if (prop === 'maxUploadSize') return mockMaxUploadSize;
        if (prop === 'livekit') {
          return {
            apiKey: 'test-lk-key',
            apiSecret: 'test-lk-secret-which-is-at-least-32-chars-long',
            url: 'wss://lk.local.example',
          };
        }
        return (target as Record<string, unknown>)[prop];
      },
    }),
  };
});

function applyMigrations(db: Database.Database): void {
  const migrationsDir = path.resolve(__dirname, '../../drizzle');
  const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    const sqlText = fs.readFileSync(path.join(migrationsDir, f), 'utf8');
    for (const stmt of sqlText.split(/-->\s*statement-breakpoint/)) {
      const clean = stmt.trim();
      if (clean) db.exec(clean);
    }
  }
}

beforeEach(() => {
  verifyAttachProofMock.mockReset();
  mockMaxUploadSize = 100 * 1024 * 1024;
  sqlite = new Database(':memory:');
  sqlite.pragma('foreign_keys = ON');
  applyMigrations(sqlite);
  testDb = drizzle(sqlite, { schema });
  tmpUploadDir = path.join(os.tmpdir(), `axon-deep-audit-${crypto.randomBytes(6).toString('hex')}`);
  fs.mkdirSync(tmpUploadDir, { recursive: true });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  sqlite.close();
  try { fs.rmSync(tmpUploadDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

describe('[C-1] Unauthenticated federated identity pre-hijacking', () => {
  it('never persists unverified homeUserId when registrationOpen=true and no stub exists yet', async () => {
    const now = Date.now();
    testDb.insert(schema.instanceSettings).values({
      id: 1,
      registrationOpen: 1,
      federatedRegistrationOpen: 1,
      updatedAt: now,
    }).run();
    testDb.insert(schema.federationPeers).values({
      id: 'peer-1',
      origin: 'https://peer.example',
      hmacSecret: 'a'.repeat(64),
      status: 'active',
      createdAt: now,
    }).run();

    const { authRoutes } = await import('./auth.js');
    const app = Fastify({ logger: false });
    await app.register(authRoutes);

    try {
      // Attacker tries to pre-claim victim-home-999 before victim ever connects here
      const attackerRes = await app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: {
          username: 'mallory@peer.example',
          password: 'password123',
          homeInstance: 'peer.example',
          homeUserId: 'victim-home-999',
        },
      });
      expect(attackerRes.statusCode).toBe(201);
      const attackerBody = attackerRes.json() as { user: { id: string; homeUserId: string | null } };
      expect(attackerBody.user.homeUserId).toBeNull();

      // Legitimate victim later registers with cryptographic S2S attachProof
      verifyAttachProofMock.mockResolvedValue({
        valid: true,
        homeUserId: 'victim-home-999',
        username: 'victim',
      });
      const victimRes = await app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: {
          username: 'victim@peer.example',
          password: 'password123',
          homeInstance: 'peer.example',
          homeUserId: 'victim-home-999',
          attachProof: 'b'.repeat(64),
        },
      });
      expect(victimRes.statusCode).toBe(201);
      const victimBody = victimRes.json() as { user: { id: string; homeUserId: string | null } };
      expect(victimBody.user.homeUserId).toBe('victim-home-999');
    } finally {
      await app.close();
    }
  }, 15_000);
});

describe('[H-1] Cross-tenant LiveKit room isolation & federatedId validation', () => {
  it('rejects purely numeric snowflake federatedId in processMemberAddEvent and namespaces DM vs Space LiveKit rooms', async () => {
    const now = Date.now();
    const { processMemberAddEvent } = await import('./federation/events/membership.js');

    const accepted: string[] = [];
    const rejected: Array<{ messageId: string; reason: string }> = [];
    await processMemberAddEvent({
      eventType: 'member_add',
      contextType: 'dm',
      messageId: 'evt-numeric-fed',
      federatedId: '1234567890123456789',
      encryptionVersion: 0,
      timestamp: now,
      membership: {
        user: { homeUserId: 'u-1', homeInstance: 'peer.example' },
        addedBy: { homeUserId: 'u-owner', homeInstance: 'peer.example' },
      },
      group: {
        name: null,
        icon: null,
        metadataUpdatedAt: now,
        owner: { homeUserId: 'u-owner', homeInstance: 'peer.example' },
        members: [
          { homeUserId: 'u-owner', homeInstance: 'peer.example' },
          { homeUserId: 'u-1', homeInstance: 'peer.example' },
        ],
      },
    }, 'https://peer.example', testDb, accepted, rejected);

    expect(accepted).toEqual([]);
    expect(rejected).toEqual([{ messageId: 'evt-numeric-fed', reason: 'invalid_target' }]);

    // Even if a pre-existing row somehow had a numeric federatedId, /api/livekit/token refuses it,
    // and valid DM rooms are strictly namespaced away from space voice rooms.
    testDb.insert(schema.users).values({
      id: 'u-lk-1',
      username: 'lkuser',
      passwordHash: 'x',
      createdAt: now,
    }).run();
    testDb.insert(schema.spaces).values({
      id: 'sp-1',
      name: 'Space',
      ownerId: 'u-lk-1',
      createdAt: now,
    }).run();
    testDb.insert(schema.spaceMembers).values({ spaceId: 'sp-1', userId: 'u-lk-1', joinedAt: now }).run();
    testDb.insert(schema.channels).values({
      id: '987654321012345678',
      spaceId: 'sp-1',
      name: 'secret-voice',
      type: 'voice',
      position: 0,
      createdAt: now,
    }).run();
    testDb.insert(schema.dmChannels).values([
      { id: 'dm-bad', federatedId: '987654321012345678', ownerId: 'u-lk-1', createdAt: now },
      { id: 'dm-good', federatedId: '550e8400-e29b-41d4-a716-446655440000', ownerId: 'u-lk-1', createdAt: now },
    ]).run();
    testDb.insert(schema.dmMembers).values([
      { dmChannelId: 'dm-bad', userId: 'u-lk-1' },
      { dmChannelId: 'dm-good', userId: 'u-lk-1' },
    ]).run();

    const { livekitRoutes } = await import('./livekit.js');
    const app = Fastify({ logger: false });
    await app.register(livekitRoutes);

    try {
      const token = signJwt({ userId: 'u-lk-1', username: 'lkuser' });

      const badDmRes = await app.inject({
        method: 'POST',
        url: '/api/livekit/token',
        headers: { authorization: `Bearer ${token}` },
        payload: { dmChannelId: 'dm-bad' },
      });
      expect(badDmRes.statusCode).toBe(400);

      const goodDmRes = await app.inject({
        method: 'POST',
        url: '/api/livekit/token',
        headers: { authorization: `Bearer ${token}` },
        payload: { dmChannelId: 'dm-good' },
      });
      expect(goodDmRes.statusCode).toBe(200);
      const dmRoom = (jwt.decode((goodDmRes.json() as { token: string }).token) as { video?: { room?: string } }).video?.room;

      const spaceRes = await app.inject({
        method: 'POST',
        url: '/api/livekit/token',
        headers: { authorization: `Bearer ${token}` },
        payload: { channelId: '987654321012345678' },
      });
      expect(spaceRes.statusCode).toBe(200);
      const spaceRoom = (jwt.decode((spaceRes.json() as { token: string }).token) as { video?: { room?: string } }).video?.room;

      expect(dmRoom).toBe('dm-fed-550e8400-e29b-41d4-a716-446655440000');
      expect(spaceRoom).toBe('space-987654321012345678');
      expect(dmRoom).not.toBe(spaceRoom);
    } finally {
      await app.close();
    }
  });
});

describe('[H-2] Opt-in guest join hardening & privilege containment', () => {
  it('blocks closed-registration bypass via allowGuestJoin, issues 24h guest JWT, exposes isGuest in admin list, and restricts guest actions', async () => {
    const now = Date.now();
    testDb.insert(schema.instanceSettings).values({
      id: 1,
      instanceName: 'ClosedHub',
      registrationOpen: 0,
      updatedAt: now,
    }).run();
    testDb.insert(schema.users).values([
      { id: 'u-admin', username: 'admin', passwordHash: 'x', isAdmin: 1, createdAt: now },
      { id: 'u-owner', username: 'spaceowner', passwordHash: 'x', isAdmin: 0, createdAt: now },
    ]).run();
    testDb.insert(schema.spaces).values({
      id: 'sp-closed',
      name: 'OwnedSpace',
      ownerId: 'u-owner',
      inviteCode: 'SPINV1',
      visibility: 'private',
      allowGuestJoin: 0,
      createdAt: now,
    }).run();
    testDb.insert(schema.spaceMembers).values({ spaceId: 'sp-closed', userId: 'u-owner', joinedAt: now }).run();

    // Admin-issued registration invite WITH allowGuest=1 still works on closed instance
    const invToken = 'g'.repeat(22);
    testDb.insert(schema.inviteLinks).values({
      id: 'inv-guest',
      token: invToken,
      name: 'Guest invite',
      createdBy: 'u-admin',
      createdAt: now,
      maxUses: 5,
      usedCount: 0,
      allowGuest: 1,
    }).run();

    const { authRoutes } = await import('./auth.js');
    const { spaceRoutes } = await import('./spaces.js');
    const { adminRoutes } = await import('./admin.js');
    const { userRoutes } = await import('./users.js');
    const app = Fastify({ logger: false });
    await app.register(authRoutes);
    await app.register(spaceRoutes);
    await app.register(adminRoutes);
    await app.register(userRoutes);

    try {
      const adminTok = signJwt({ userId: 'u-admin', username: 'admin' });
      const ownerTok = signJwt({ userId: 'u-owner', username: 'spaceowner' });

      // 1. Non-admin space owner cannot enable allowGuestJoin when registrationOpen=false
      const patchRes = await app.inject({
        method: 'PATCH',
        url: '/api/spaces/sp-closed',
        headers: { authorization: `Bearer ${ownerTok}` },
        payload: { allowGuestJoin: true },
      });
      expect(patchRes.statusCode).toBe(403);
      expect(patchRes.json().code).toBe('guest_not_allowed');

      // 2. Even if allowGuestJoin=1 was set previously before registration closed, spaceInviteCode guest join is blocked
      testDb.update(schema.spaces).set({ allowGuestJoin: 1 }).where(eq(schema.spaces.id, 'sp-closed')).run();
      expect(getLocalInviteSnapshot('SPINV1')?.allowGuestJoin).toBe(false);

      const spaceGuestRes = await app.inject({
        method: 'POST',
        url: '/api/auth/guest',
        payload: { nickname: 'SneakyGuest', spaceInviteCode: 'SPINV1' },
      });
      expect(spaceGuestRes.statusCode).toBe(403);
      expect(spaceGuestRes.json().code).toBe('guest_not_allowed');

      // 3. Admin-issued guest invite succeeds and issues a 24h JWT
      const guestRes = await app.inject({
        method: 'POST',
        url: '/api/auth/guest',
        payload: { nickname: 'ValidGuest', inviteToken: invToken },
      });
      expect(guestRes.statusCode).toBe(201);
      const guestBody = guestRes.json() as { token: string; user: { id: string; isGuest: boolean } };
      expect(guestBody.user.isGuest).toBe(true);
      const decoded = jwt.decode(guestBody.token) as { exp: number; iat: number };
      expect(decoded.exp - decoded.iat).toBe(24 * 60 * 60);

      // 4. Guest blocked from creating spaces, minting attach proofs, and requesting federation credentials
      const createSpaceRes = await app.inject({
        method: 'POST',
        url: '/api/spaces',
        headers: { authorization: `Bearer ${guestBody.token}` },
        payload: { name: 'Guest Space' },
      });
      expect(createSpaceRes.statusCode).toBe(403);
      expect(createSpaceRes.json().code).toBe('guest_not_allowed');

      const attachProofRes = await app.inject({
        method: 'POST',
        url: '/api/auth/attach-proof',
        headers: { authorization: `Bearer ${guestBody.token}` },
        payload: { targetDomain: 'peer.example' },
      });
      expect(attachProofRes.statusCode).toBe(403);
      expect(attachProofRes.json().code).toBe('guest_not_allowed');

      const fedCredRes = await app.inject({
        method: 'POST',
        url: '/api/users/@me/federation-credential',
        headers: { authorization: `Bearer ${guestBody.token}` },
        payload: { origin: 'https://peer.example' },
      });
      expect(fedCredRes.statusCode).toBe(403);
      expect(fedCredRes.json().code).toBe('guest_not_allowed');

      // 5. Admin cannot promote guest to admin or reset guest password; admin list exposes isGuest
      const promoteRes = await app.inject({
        method: 'PATCH',
        url: `/api/admin/users/${guestBody.user.id}/role`,
        headers: { authorization: `Bearer ${adminTok}` },
        payload: { isAdmin: true },
      });
      expect(promoteRes.statusCode).toBe(403);
      expect(promoteRes.json().code).toBe('guest_not_allowed');

      const resetRes = await app.inject({
        method: 'POST',
        url: `/api/admin/users/${guestBody.user.id}/reset-password`,
        headers: { authorization: `Bearer ${adminTok}` },
      });
      expect(resetRes.statusCode).toBe(400);
      expect(resetRes.json().code).toBe('guest_not_allowed');

      const listRes = await app.inject({
        method: 'GET',
        url: '/api/admin/users',
        headers: { authorization: `Bearer ${adminTok}` },
      });
      expect(listRes.statusCode).toBe(200);
      const listBody = listRes.json() as { users: Array<{ id: string; isGuest?: boolean }> };
      const guestEntry = listBody.users.find((u) => u.id === guestBody.user.id);
      const adminEntry = listBody.users.find((u) => u.id === 'u-admin');
      expect(guestEntry?.isGuest).toBe(true);
      expect(adminEntry?.isGuest).toBe(false);
    } finally {
      await app.close();
    }
  });
});

describe('[H-4] Private category visibility, delete override inheritance, channel-layout auth, and voice presence scoping', () => {
  it('hides private categories, blocks unauthorized layout/delete bypasses, preserves overrides on delete, and scopes voice WS broadcasts', async () => {
    const now = Date.now();
    const spaceId = 'sp-priv';
    testDb.insert(schema.users).values([
      { id: 'u-owner', username: 'owner', passwordHash: 'x', createdAt: now },
      { id: 'u-mod', username: 'chanmod', passwordHash: 'x', createdAt: now },
      { id: 'u-mem', username: 'member', passwordHash: 'x', createdAt: now },
    ]).run();
    testDb.insert(schema.spaces).values({ id: spaceId, name: 'PrivSpace', ownerId: 'u-owner', createdAt: now }).run();
    testDb.insert(schema.roles).values([
      {
        id: spaceId,
        spaceId,
        name: '@everyone',
        position: 0,
        permissions: permissionsToString(PermissionBits.VIEW_CHANNEL | PermissionBits.CONNECT | PermissionBits.SPEAK),
        createdAt: now,
      },
      {
        id: 'role-mod',
        spaceId,
        name: 'ChannelMod',
        position: 1,
        permissions: permissionsToString(PermissionBits.MANAGE_CHANNELS),
        createdAt: now,
      },
    ]).run();
    testDb.insert(schema.spaceMembers).values([
      { spaceId, userId: 'u-owner', joinedAt: now },
      { spaceId, userId: 'u-mod', joinedAt: now },
      { spaceId, userId: 'u-mem', joinedAt: now },
    ]).run();
    testDb.insert(schema.memberRoles).values({ spaceId, userId: 'u-mod', roleId: 'role-mod' }).run();
    testDb.insert(schema.channelCategories).values([
      { id: 'cat-pub', spaceId, name: 'Public', position: 0, createdAt: now },
      { id: 'cat-secret', spaceId, name: 'Executive-Secret', position: 1, createdAt: now },
    ]).run();
    testDb.insert(schema.categoryOverrides).values({
      categoryId: 'cat-secret',
      targetType: 'role',
      targetId: spaceId,
      allow: '0',
      deny: permissionsToString(PermissionBits.VIEW_CHANNEL),
    }).run();
    testDb.insert(schema.channels).values([
      { id: 'ch-pub', spaceId, categoryId: 'cat-pub', name: 'general', type: 'text', position: 0, createdAt: now },
      { id: 'ch-secret-text', spaceId, categoryId: 'cat-secret', name: 'boardroom', type: 'text', position: 0, createdAt: now },
      { id: 'ch-secret-voice', spaceId, categoryId: 'cat-secret', name: 'exec-voice', type: 'voice', position: 1, createdAt: now },
    ]).run();

    const { spaceRoutes } = await import('./spaces.js');
    const { channelRoutes } = await import('./channels.js');
    const { connectionManager } = await import('../ws/handler.js');
    const app = Fastify({ logger: false });
    await app.register(spaceRoutes);
    await app.register(channelRoutes);

    try {
      const ownerTok = signJwt({ userId: 'u-owner', username: 'owner' });
      const modTok = signJwt({ userId: 'u-mod', username: 'chanmod' });
      const memTok = signJwt({ userId: 'u-mem', username: 'member' });

      // 1. Unauthorized member & mod do NOT see cat-secret in GET /api/spaces/:id
      const memSpaceRes = await app.inject({
        method: 'GET',
        url: `/api/spaces/${spaceId}`,
        headers: { authorization: `Bearer ${memTok}` },
      });
      expect(memSpaceRes.statusCode).toBe(200);
      const memCatIds = (memSpaceRes.json() as { categories: Array<{ id: string }> }).categories.map((c) => c.id);
      expect(memCatIds).toEqual(['cat-pub']);

      // Owner DOES see cat-secret
      const ownerSpaceRes = await app.inject({
        method: 'GET',
        url: `/api/spaces/${spaceId}`,
        headers: { authorization: `Bearer ${ownerTok}` },
      });
      expect((ownerSpaceRes.json() as { categories: Array<{ id: string }> }).categories.map((c) => c.id).sort())
        .toEqual(['cat-pub', 'cat-secret']);

      // 2. Mod with space-level MANAGE_CHANNELS cannot move ch-secret-text out of cat-secret via channel-layout
      const layoutBypassRes = await app.inject({
        method: 'PATCH',
        url: `/api/spaces/${spaceId}/channel-layout`,
        headers: { authorization: `Bearer ${modTok}` },
        payload: {
          channels: [{ id: 'ch-secret-text', position: 0, categoryId: null }],
          categories: [],
        },
      });
      expect(layoutBypassRes.statusCode).toBe(403);

      // 3. Mod cannot delete private cat-secret they cannot view
      const modDeleteCatRes = await app.inject({
        method: 'DELETE',
        url: '/api/categories/cat-secret',
        headers: { authorization: `Bearer ${modTok}` },
      });
      expect(modDeleteCatRes.statusCode).toBe(403);

      // 4. Live WS voice broadcasts on ch-secret-voice reach owner ONLY, NEVER u-mem
      const ownerWs = { readyState: 1, send: vi.fn() };
      const memWs = { readyState: 1, send: vi.fn() };
      connectionManager.addConnection('u-owner', ownerWs as never);
      connectionManager.addConnection('u-mem', memWs as never);
      connectionManager.addUserSpace('u-owner', spaceId);
      connectionManager.addUserSpace('u-mem', spaceId);
      connectionManager.createRoom('ch-secret-voice', 'space', { type: 'space', spaceId });
      connectionManager.joinRoom('ch-secret-voice', 'u-owner');

      connectionManager.sendToRoom('ch-secret-voice', {
        type: 'voice_state_update',
        channelId: 'ch-secret-voice',
        userId: 'u-owner',
        action: 'join',
      });
      expect(ownerWs.send).toHaveBeenCalled();
      expect(memWs.send).not.toHaveBeenCalled();

      connectionManager.destroyRoom('ch-secret-voice');
      connectionManager.removeConnection(ownerWs as never);
      connectionManager.removeConnection(memWs as never);

      // 5. When owner deletes cat-secret, category deny overrides are inherited by orphaned ch-secret-text
      const ownerDeleteCatRes = await app.inject({
        method: 'DELETE',
        url: '/api/categories/cat-secret',
        headers: { authorization: `Bearer ${ownerTok}` },
      });
      expect(ownerDeleteCatRes.statusCode).toBe(200);

      // u-mem STILL cannot view ch-secret-text after cat-secret is deleted!
      const memPermsAfter = computePermissions('u-mem', spaceId, 'ch-secret-text');
      expect((memPermsAfter & PermissionBits.VIEW_CHANNEL)).toBe(0n);
    } finally {
      await app.close();
    }
  });
});

describe('[H-6] Voice move preserves mute/deafen restrictions & LiveKit token denies camera/data when muted', () => {
  it('reloads voiceRestrictions and recomputes SPEAK permission mute on handleVoiceMove', async () => {
    const now = Date.now();
    const spaceId = 'sp-vmove';
    testDb.insert(schema.users).values([
      { id: 'vm-owner', username: 'vmowner', passwordHash: 'x', createdAt: now },
      { id: 'vm-target', username: 'vmtarget', passwordHash: 'x', createdAt: now },
    ]).run();
    testDb.insert(schema.spaces).values({ id: spaceId, name: 'MoveSpace', ownerId: 'vm-owner', createdAt: now }).run();
    testDb.insert(schema.roles).values({
      id: spaceId,
      spaceId,
      name: '@everyone',
      position: 0,
      permissions: permissionsToString(PermissionBits.VIEW_CHANNEL | PermissionBits.CONNECT | PermissionBits.SPEAK | PermissionBits.STREAM),
      createdAt: now,
    }).run();
    testDb.insert(schema.spaceMembers).values([
      { spaceId, userId: 'vm-owner', joinedAt: now },
      { spaceId, userId: 'vm-target', joinedAt: now },
    ]).run();
    testDb.insert(schema.channels).values([
      { id: 'vc-a', spaceId, name: 'voice-a', type: 'voice', position: 0, createdAt: now },
      { id: 'vc-b', spaceId, name: 'voice-b-quiet', type: 'voice', position: 1, createdAt: now },
    ]).run();
    // Deny SPEAK in vc-b
    testDb.insert(schema.channelOverrides).values({
      channelId: 'vc-b',
      targetType: 'role',
      targetId: spaceId,
      allow: '0',
      deny: permissionsToString(PermissionBits.SPEAK),
    }).run();
    // Persistent space mute + deafen on vm-target
    testDb.insert(schema.voiceRestrictions).values([
      { spaceId, userId: 'vm-target', restrictionType: 'mute', moderatorId: 'vm-owner', createdAt: now },
      { spaceId, userId: 'vm-target', restrictionType: 'deafen', moderatorId: 'vm-owner', createdAt: now },
    ]).run();

    const { connectionManager } = await import('../ws/handler.js');
    const { handleClientEvent } = await import('../ws/events.js');

    const ownerWs = { readyState: 1, send: vi.fn() };
    const targetWs = { readyState: 1, send: vi.fn() };
    connectionManager.addConnection('vm-owner', ownerWs as never);
    connectionManager.addConnection('vm-target', targetWs as never);
    connectionManager.addUserSpace('vm-owner', spaceId);
    connectionManager.addUserSpace('vm-target', spaceId);
    connectionManager.createRoom('vc-a', 'space', { type: 'space', spaceId });
    connectionManager.joinRoom('vc-a', 'vm-target');
    connectionManager.setVoiceWs('vm-target', targetWs as never);
    connectionManager.setSpaceMuted(spaceId, 'vm-target', true);
    connectionManager.setSpaceDeafened(spaceId, 'vm-target', true);
    connectionManager.setVoiceUserStatus('vm-target', false, false, false, false);

    try {
      handleClientEvent(
        { type: 'voice_move', userId: 'vm-target', targetChannelId: 'vc-b' },
        'vm-owner',
        'vmowner',
        ownerWs as never,
        false,
      );

      // Restrictions MUST still be active after move (leaveRoom must not have permanently wiped them)
      expect(connectionManager.isSpaceMuted(spaceId, 'vm-target')).toBe(true);
      expect(connectionManager.isSpaceDeafened(spaceId, 'vm-target')).toBe(true);
      expect(connectionManager.isPermissionMuted(spaceId, 'vm-target')).toBe(true);

      const targetEvents = targetWs.send.mock.calls.map((c) => JSON.parse(c[0] as string) as { type: string; isMuted?: boolean; isDeafened?: boolean });
      expect(targetEvents.some((e) => e.type === 'voice_space_muted')).toBe(true);
      expect(targetEvents.some((e) => e.type === 'voice_space_deafened')).toBe(true);
      expect(targetEvents.some((e) => e.type === 'voice_permission_muted')).toBe(true);
      expect(targetEvents.some((e) => e.type === 'watch_party_state')).toBe(true);
      const statusEv = targetEvents.find((e) => e.type === 'voice_status_update');
      expect(statusEv?.isMuted).toBe(true);
      expect(statusEv?.isDeafened).toBe(true);

      // LiveKit token for a space-muted user must deny CAMERA, SCREEN_SHARE, and canPublishData
      const { livekitRoutes } = await import('./livekit.js');
      const app = Fastify({ logger: false });
      await app.register(livekitRoutes);
      try {
        const targetTok = signJwt({ userId: 'vm-target', username: 'vmtarget' });
        const lkRes = await app.inject({
          method: 'POST',
          url: '/api/livekit/token',
          headers: { authorization: `Bearer ${targetTok}` },
          payload: { channelId: 'vc-a' },
        });
        expect(lkRes.statusCode).toBe(200);
        const decoded = jwt.decode((lkRes.json() as { token: string }).token) as {
          video?: { canPublish?: boolean; canPublishSources?: Array<number | string>; canPublishData?: boolean; canSubscribe?: boolean };
        };
        expect(decoded.video?.canPublish).toBe(false);
        expect(decoded.video?.canPublishSources ?? []).not.toContain(TrackSource.CAMERA);
        expect(decoded.video?.canPublishSources ?? []).not.toContain('camera');
        expect(decoded.video?.canPublishData).toBe(false);
        expect(decoded.video?.canSubscribe).toBe(false);
      } finally {
        await app.close();
      }
    } finally {
      connectionManager.destroyRoom('vc-a');
      connectionManager.destroyRoom('vc-b');
      connectionManager.removeConnection(ownerWs as never);
      connectionManager.removeConnection(targetWs as never);
    }
  });
});

describe('[H-8] Bounded federated file downloads & path/redirect/extension hardening', () => {
  it('blocks non-/api/uploads/ paths, rejects redirects, and aborts streaming payloads exceeding maxUploadSize', async () => {
    const now = Date.now();
    mockMaxUploadSize = 64;
    testDb.insert(schema.instanceSettings).values({
      id: 1,
      maxUploadSizeBytes: 64,
      updatedAt: now,
    }).run();
    testDb.insert(schema.users).values({ id: 'fu-1', username: 'fu1', passwordHash: 'x', createdAt: now }).run();
    testDb.insert(schema.dmChannels).values({ id: 'fdm-1', createdAt: now }).run();
    testDb.insert(schema.dmMessages).values({ id: 'fmsg-1', dmChannelId: 'fdm-1', userId: 'fu-1', content: 'hi', createdAt: now }).run();

    // 1. Non-/api/uploads/ sourceUrl is rejected immediately as SSRF mismatch
    testDb.insert(schema.federationFileQueue).values({
      id: 'fq-bad-path',
      dmMessageId: 'fmsg-1',
      peerOrigin: 'https://peer.example',
      sourceUrl: 'https://peer.example/api/admin/export',
      originalName: 'secret.json',
      mimetype: 'application/json',
      size: 10,
      status: 'pending',
      attempts: 0,
      nextRetryAt: now - 1000,
      expiresAt: now + 86_400_000,
      createdAt: now,
    }).run();

    // 2. Oversized streaming download (lies about entry.size=10, streams 200 bytes > maxUploadSize=64)
    testDb.insert(schema.federationFileQueue).values({
      id: 'fq-oversized-stream',
      dmMessageId: 'fmsg-1',
      peerOrigin: 'https://peer.example',
      sourceUrl: 'https://peer.example/api/uploads/lying-file.bin',
      originalName: 'evil.exe/../../sh',
      mimetype: 'application/octet-stream',
      size: 10,
      status: 'pending',
      attempts: 0,
      nextRetryAt: now - 1000,
      expiresAt: now + 86_400_000,
      createdAt: now,
    }).run();

    // 3. Redirect response must be rejected (redirect: 'error')
    testDb.insert(schema.federationFileQueue).values({
      id: 'fq-redirect',
      dmMessageId: 'fmsg-1',
      peerOrigin: 'https://peer.example',
      sourceUrl: 'https://peer.example/api/uploads/redir.png',
      originalName: 'redir.png',
      mimetype: 'image/png',
      size: 10,
      status: 'pending',
      attempts: 0,
      nextRetryAt: now - 1000,
      expiresAt: now + 86_400_000,
      createdAt: now,
    }).run();

    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.endsWith('/lying-file.bin')) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(50).fill(65));
            controller.enqueue(new Uint8Array(50).fill(66));
            controller.enqueue(new Uint8Array(100).fill(67));
            controller.close();
          },
        });
        return new Response(stream, { status: 200 });
      }
      if (u.endsWith('/redir.png')) {
        return new Response(null, { status: 302, headers: { location: 'https://evil.example/payload' } });
      }
      return new Response('not found', { status: 404 });
    }));

    const { processFileQueueTickForTest } = await import('../utils/federationWorker.js');
    await processFileQueueTickForTest();

    const badPathRow = testDb.select().from(schema.federationFileQueue).where(eq(schema.federationFileQueue.id, 'fq-bad-path')).get();
    expect(badPathRow?.status).toBe('rejected');
    expect(badPathRow?.rejectionReason).toBe('ssrf_hostname_mismatch');

    const oversizedRow = testDb.select().from(schema.federationFileQueue).where(eq(schema.federationFileQueue.id, 'fq-oversized-stream')).get();
    expect(oversizedRow?.status).toBe('rejected');
    expect(oversizedRow?.rejectionReason).toBe('size_limit_exceeded');
    // Partial file must have been cleaned up
    expect(fs.readdirSync(tmpUploadDir)).toEqual([]);

    const redirRow = testDb.select().from(schema.federationFileQueue).where(eq(schema.federationFileQueue.id, 'fq-redirect')).get();
    expect(redirRow?.status).not.toBe('completed');
  });
});

describe('[Item 9] High-impact medium/low quick wins', () => {
  it('ensureDefaults skips federated, guest, and deleted users when promoting earliest local user to admin', () => {
    const now = Date.now();
    testDb.insert(schema.users).values([
      { id: 'u-fed', username: 'fed@other.example', passwordHash: 'x', homeInstance: 'other.example', isGuest: 0, isDeleted: 0, createdAt: now - 4000 },
      { id: 'u-guest', username: 'guest_1', passwordHash: '!guest-no-password', isGuest: 1, isDeleted: 0, createdAt: now - 3000 },
      { id: 'u-del', username: '!deleted:u-del', passwordHash: 'x', isGuest: 0, isDeleted: 1, createdAt: now - 2000 },
      { id: 'u-local', username: 'realuser', passwordHash: 'x', isGuest: 0, isDeleted: 0, createdAt: now - 1000 },
    ]).run();

    ensureDefaults(sqlite);

    expect(testDb.select().from(schema.users).where(eq(schema.users.id, 'u-fed')).get()?.isAdmin).toBe(0);
    expect(testDb.select().from(schema.users).where(eq(schema.users.id, 'u-guest')).get()?.isAdmin).toBe(0);
    expect(testDb.select().from(schema.users).where(eq(schema.users.id, 'u-del')).get()?.isAdmin).toBe(0);
    expect(testDb.select().from(schema.users).where(eq(schema.users.id, 'u-local')).get()?.isAdmin).toBe(1);
  });

  it('fetchSpaceInviteSnapshot rejects oversized (>64 KiB) payloads, non-http icons, and invalid origins', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('x'.repeat(70_000), { status: 200 })));
    expect(await fetchSpaceInviteSnapshot('https://z.example', 'code1')).toBeNull();

    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      spaceId: 'S1',
      spaceName: 'A'.repeat(200),
      icon: 'javascript:alert(1)',
      avatarColor: 'not-a-color',
      memberCount: -5,
    }), { status: 200, headers: { 'content-type': 'application/json' } })));
    const snap = await fetchSpaceInviteSnapshot('https://z.example/ignored/path?foo=1', 'code1');
    expect(snap).not.toBeNull();
    expect(snap?.spaceName.length).toBe(100);
    expect(snap?.icon).toBeNull();
    expect(snap?.avatarColor).toBeNull();
    expect(snap?.memberCount).toBe(0);
  });

  it('probeSafeImageMetadata rejects padded SVG payloads via raster format allowlist', async () => {
    const paddedSvg = Buffer.from(`${' '.repeat(2048)}<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>`);
    await expect(probeSafeImageMetadata(paddedSvg)).rejects.toThrow();
  });

  it('GET /api/uploads/:filename returns 404 (not 500) for subdirectories inside uploadDir', async () => {
    fs.mkdirSync(path.join(tmpUploadDir, 'subdir'), { recursive: true });
    const { uploadRoutes } = await import('./uploads.js');
    const app = Fastify({ logger: false });
    await app.register(uploadRoutes);
    try {
      const res = await app.inject({ method: 'GET', url: '/api/uploads/subdir' });
      expect(res.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it('PATCH /api/social/requests/:id rejects non-pending requests and social/explore searches escape LIKE wildcards', async () => {
    const now = Date.now();
    testDb.insert(schema.instanceSettings).values({ id: 1, discoveryEnabled: 1, updatedAt: now }).run();
    testDb.insert(schema.users).values([
      { id: 's-u1', username: 'alice', passwordHash: 'x', discoverable: 1, createdAt: now },
      { id: 's-u2', username: 'bob_real', passwordHash: 'x', discoverable: 1, createdAt: now },
      { id: 's-u3', username: '100%_match', passwordHash: 'x', discoverable: 1, createdAt: now },
    ]).run();
    testDb.insert(schema.friendRequests).values({
      id: 'fr-done',
      fromId: 's-u2',
      toId: 's-u1',
      status: 'declined',
      createdAt: now,
    }).run();
    testDb.insert(schema.spaces).values([
      { id: 'sp-norm', name: 'Normal Space', ownerId: 's-u1', visibility: 'public', createdAt: now },
      { id: 'sp-pct', name: '100% Real', ownerId: 's-u1', visibility: 'public', createdAt: now },
      { id: 'sp-ban', name: 'Gated', ownerId: 's-u1', visibility: 'request', createdAt: now },
    ]).run();
    testDb.insert(schema.bans).values({ spaceId: 'sp-ban', userId: 's-u2', bannedBy: 's-u1', createdAt: now }).run();
    testDb.insert(schema.joinRequests).values({
      id: 'jr-banned',
      spaceId: 'sp-ban',
      userId: 's-u2',
      status: 'pending',
      createdAt: now,
    }).run();

    const { socialRoutes } = await import('./social.js');
    const { exploreRoutes } = await import('./explore.js');
    const app = Fastify({ logger: false });
    await app.register(socialRoutes);
    await app.register(exploreRoutes);

    try {
      const u1Tok = signJwt({ userId: 's-u1', username: 'alice' });

      // Already-declined friend request cannot be re-accepted
      const patchReq = await app.inject({
        method: 'PATCH',
        url: '/api/social/requests/fr-done',
        headers: { authorization: `Bearer ${u1Tok}` },
        payload: { status: 'accepted' },
      });
      expect(patchReq.statusCode).toBe(400);
      expect(patchReq.json().code).toBe('friend_request_not_pending');

      // Social search '%' matches only literal '%', not bob_real
      const searchRes = await app.inject({
        method: 'GET',
        url: '/api/social/search?q=%25',
        headers: { authorization: `Bearer ${u1Tok}` },
      });
      expect(searchRes.statusCode).toBe(200);
      expect((searchRes.json() as Array<{ username: string }>).map((u) => u.username)).toEqual(['100%_match']);

      // Explore search '%' matches only '100% Real', not 'Normal Space'
      const exploreRes = await app.inject({
        method: 'GET',
        url: '/api/spaces/explore?q=%25',
        headers: { authorization: `Bearer ${u1Tok}` },
      });
      expect(exploreRes.statusCode).toBe(200);
      expect((exploreRes.json() as { spaces: Array<{ name: string }> }).spaces.map((s) => s.name)).toEqual(['100% Real']);

      // Banned user's join request cannot be accepted
      const acceptBanRes = await app.inject({
        method: 'PATCH',
        url: '/api/spaces/sp-ban/join-requests/jr-banned',
        headers: { authorization: `Bearer ${u1Tok}` },
        payload: { action: 'accept' },
      });
      expect(acceptBanRes.statusCode).toBe(403);
      expect(acceptBanRes.json().code).toBe('user_banned');
    } finally {
      await app.close();
    }
  });

  it('rejects constructor prototype-pollution JSON, validates YouTube IDs, caps origins in federation-identity/delete, blocks linked DM icon attachments, and batches >1000 message purges', async () => {
    const now = Date.now();
    // 1. constructor prototype pollution rejected with 400
    const appJson = Fastify({ logger: false });
    registerEmptyBodyParser(appJson);
    registerGlobalErrorHandler(appJson);
    appJson.post('/echo', async (req) => req.body);
    try {
      const protoRes = await appJson.inject({
        method: 'POST',
        url: '/echo',
        headers: { 'content-type': 'application/json' },
        payload: '{"constructor":{"prototype":{"polluted":true}}}',
      });
      expect(protoRes.statusCode).toBe(400);
    } finally {
      await appJson.close();
    }

    // 2. YouTube videoId validation
    const validYt = classifyUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    expect(validYt.embedType).toBe('video');
    expect(validYt.provider).toBe('youtube');
    expect(classifyUrl('https://www.youtube.com/watch?v=short').embedType).toBe('generic');
    expect(classifyUrl('https://youtu.be/bad!id12345').embedType).toBe('generic');

    // 3. Origins cap (>25) on federation-identity/delete & linked attachment rejection on group DM icon
    testDb.insert(schema.users).values([
      { id: 'd-u1', username: 'du1', passwordHash: 'x', createdAt: now },
      { id: 'd-u2', username: 'du2', passwordHash: 'x', createdAt: now },
      { id: 'd-u3', username: 'du3', passwordHash: 'x', createdAt: now },
    ]).run();
    testDb.insert(schema.dmChannels).values({ id: 'gdm-1', ownerId: 'd-u1', createdAt: now }).run();
    testDb.insert(schema.dmMembers).values([
      { dmChannelId: 'gdm-1', userId: 'd-u1' },
      { dmChannelId: 'gdm-1', userId: 'd-u2' },
      { dmChannelId: 'gdm-1', userId: 'd-u3' },
    ]).run();
    testDb.insert(schema.dmMessages).values({ id: 'dmmsg-1', dmChannelId: 'gdm-1', userId: 'd-u1', content: 'pic', createdAt: now }).run();
    testDb.insert(schema.attachments).values({
      id: 'att-linked',
      dmMessageId: 'dmmsg-1',
      uploaderId: 'd-u1',
      filename: 'linked.png',
      originalName: 'linked.png',
      mimetype: 'image/png',
      size: 128,
      createdAt: now,
    }).run();

    const { userRoutes } = await import('./users.js');
    const { dmRoutes } = await import('./dm.js');
    const app = Fastify({ logger: false });
    await app.register(userRoutes);
    await app.register(dmRoutes);
    try {
      const tok = signJwt({ userId: 'd-u1', username: 'du1' });
      const tooManyOrigins = Array.from({ length: 26 }, (_, i) => `https://peer${i}.example`);
      const delRes = await app.inject({
        method: 'POST',
        url: '/api/users/@me/federation-identity/delete',
        headers: { authorization: `Bearer ${tok}` },
        payload: { origins: tooManyOrigins, mode: 'leave' },
      });
      expect(delRes.statusCode).toBe(400);

      const iconRes = await app.inject({
        method: 'PATCH',
        url: '/api/dm/gdm-1',
        headers: { authorization: `Bearer ${tok}` },
        payload: { icon: 'linked.png' },
      });
      expect(iconRes.statusCode).toBe(400);
      expect(iconRes.json().code).toBe('attachment_invalid');
    } finally {
      await app.close();
    }

    // 4. Batched tombstoneUser purge handles >1000 messages without hitting SQLite variable limit
    testDb.insert(schema.spaces).values({ id: 'sp-bulk', name: 'Bulk', ownerId: 'd-u2', createdAt: now }).run();
    testDb.insert(schema.channels).values({ id: 'ch-bulk', spaceId: 'sp-bulk', name: 'chat', type: 'text', position: 0, createdAt: now }).run();
    const bulkMessages = Array.from({ length: 1050 }, (_, i) => ({
      id: `bulk-msg-${i}`,
      channelId: 'ch-bulk',
      userId: 'd-u3',
      content: `msg ${i}`,
      createdAt: now + i,
    }));
    testDb.insert(schema.messages).values(bulkMessages).run();

    expect(() => tombstoneUser('d-u3', { purgeContent: true })).not.toThrow();
    const remaining = testDb.select().from(schema.messages).where(and(eq(schema.messages.channelId, 'ch-bulk'), eq(schema.messages.userId, 'd-u3'))).all();
    expect(remaining).toHaveLength(0);
  });
});

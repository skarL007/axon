import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';
import * as schema from '../db/schema.js';
import { hashPassword, signJwt } from '../utils/auth.js';
import { setWorkerId } from '../utils/snowflake.js';

setWorkerId(12);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

type TestDb = ReturnType<typeof drizzle<typeof schema>>;
let sqlite: Database.Database;
let testDb: TestDb;
let tmpUploadDir: string;
let app: FastifyInstance;

vi.mock('../db/index.js', () => ({
  getDb: () => testDb,
  getRawDb: () => sqlite,
  schema,
}));

vi.mock('../config.js', async () => {
  const real = await import('../config.js');
  return {
    config: new Proxy(real.config, {
      get(target, prop: string) {
        if (prop === 'uploadDir') return tmpUploadDir;
        if (prop === 'tusUploadDir') return path.join(tmpUploadDir, '.tus');
        return (target as Record<string, unknown>)[prop];
      },
    }),
  };
});

vi.mock('../utils/thumbnail.js', () => ({
  resizeProfileImage: vi.fn().mockResolvedValue(undefined),
  generateThumbnail: vi.fn().mockResolvedValue(null),
  isResizableImage: vi.fn().mockReturnValue(false),
  probeImageDimensions: vi.fn().mockResolvedValue(null),
  probeMediaMeta: vi.fn().mockResolvedValue(null),
  generateVideoThumbnail: vi.fn().mockResolvedValue(null),
}));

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

const ADMIN_ID = 'admin-u';
const USER_A = 'user-a';
const USER_B = 'user-b';

beforeEach(async () => {
  tmpUploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'axon-idor-test-'));
  sqlite = new Database(':memory:');
  sqlite.pragma('foreign_keys = ON');
  applyMigrations(sqlite);
  testDb = drizzle(sqlite, { schema });

  const pwHash = await hashPassword('InitialPass123!');
  const now = Date.now();
  testDb.insert(schema.users).values([
    { id: ADMIN_ID, username: 'admin_root', displayName: 'Admin', passwordHash: pwHash, isAdmin: 1, createdAt: now },
    { id: USER_A, username: 'alice_100%', displayName: 'Alice 100%', passwordHash: pwHash, isAdmin: 0, createdAt: now },
    { id: USER_B, username: 'bob_normal', displayName: 'Bob Normal', passwordHash: pwHash, isAdmin: 0, createdAt: now },
  ]).run();

  const { userRoutes } = await import('./users.js');
  const { spaceRoutes } = await import('./spaces.js');
  const { adminRoutes } = await import('./admin.js');

  app = Fastify({ logger: false });
  await app.register(userRoutes);
  await app.register(spaceRoutes);
  await app.register(adminRoutes);
});

afterEach(async () => {
  await app.close();
  vi.restoreAllMocks();
  fs.rmSync(tmpUploadDir, { recursive: true, force: true });
});

describe('[S-C2 + S-M8] Upload IDOR protection and avatar/banner lifecycle', () => {
  it('blocks User B from hijacking User A upload via PATCH /api/users/@me or space icon/banner and preserves disk file', async () => {
    const victimFile = 'victim-secret.png';
    fs.writeFileSync(path.join(tmpUploadDir, victimFile), 'png-bytes');
    testDb.insert(schema.attachments).values({
      id: 'att-victim',
      filename: victimFile,
      originalName: 'victim.png',
      mimetype: 'image/png',
      size: 9,
      uploaderId: USER_A,
      createdAt: Date.now(),
    }).run();

    const tokenB = signJwt({ userId: USER_B, username: 'bob_normal' });

    // 1. User B tries to claim User A's upload as avatar
    const hijackAvatar = await app.inject({
      method: 'PATCH',
      url: '/api/users/@me',
      headers: { authorization: `Bearer ${tokenB}` },
      payload: { avatar: `/api/uploads/${victimFile}` },
    });
    expect(hijackAvatar.statusCode).toBe(403);
    expect(fs.existsSync(path.join(tmpUploadDir, victimFile))).toBe(true);

    // 2. User B tries to claim User A's upload when creating a space
    const hijackSpace = await app.inject({
      method: 'POST',
      url: '/api/spaces',
      headers: { authorization: `Bearer ${tokenB}` },
      payload: { name: 'Attacker Space', icon: `/api/uploads/${victimFile}` },
    });
    expect(hijackSpace.statusCode).toBe(403);
    expect(fs.existsSync(path.join(tmpUploadDir, victimFile))).toBe(true);

    // 3. Path traversal in upload URL is rejected with 400
    const travRes = await app.inject({
      method: 'PATCH',
      url: '/api/users/@me',
      headers: { authorization: `Bearer ${tokenB}` },
      payload: { avatar: '/api/uploads/../backspace.db' },
    });
    expect(travRes.statusCode).toBe(400);

    // 4. SVG upload is rejected for profile images
    const svgFile = 'xss.svg';
    fs.writeFileSync(path.join(tmpUploadDir, svgFile), '<svg/>');
    testDb.insert(schema.attachments).values({
      id: 'att-svg',
      filename: svgFile,
      originalName: 'xss.svg',
      mimetype: 'image/svg+xml',
      size: 6,
      uploaderId: USER_B,
      createdAt: Date.now(),
    }).run();
    const svgRes = await app.inject({
      method: 'PATCH',
      url: '/api/users/@me',
      headers: { authorization: `Bearer ${tokenB}` },
      payload: { avatar: `/api/uploads/${svgFile}` },
    });
    expect(svgRes.statusCode).toBe(400);
  });

  it('claims own uploaded avatar & banner cleanly and does NOT self-delete when re-submitting /api/uploads/<own>', async () => {
    const avatarFile = 'alice-av.png';
    const bannerFile = 'alice-bn.png';
    fs.writeFileSync(path.join(tmpUploadDir, avatarFile), 'av');
    fs.writeFileSync(path.join(tmpUploadDir, bannerFile), 'bn');
    testDb.insert(schema.attachments).values([
      { id: 'att-av', filename: avatarFile, originalName: 'av.png', mimetype: 'image/png', size: 2, uploaderId: USER_A, createdAt: Date.now() },
      { id: 'att-bn', filename: bannerFile, originalName: 'bn.png', mimetype: 'image/png', size: 2, uploaderId: USER_A, createdAt: Date.now() },
    ]).run();

    const tokenA = signJwt({ userId: USER_A, username: 'alice_100%' });

    const setRes = await app.inject({
      method: 'PATCH',
      url: '/api/users/@me',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {
        avatar: `/api/uploads/${avatarFile}`,
        banner: `/api/uploads/${bannerFile}`,
      },
    });
    expect(setRes.statusCode).toBe(200);
    // Both attachment rows consumed after claiming
    expect(testDb.select().from(schema.attachments).where(eq(schema.attachments.filename, avatarFile)).get()).toBeUndefined();
    expect(testDb.select().from(schema.attachments).where(eq(schema.attachments.filename, bannerFile)).get()).toBeUndefined();
    expect(fs.existsSync(path.join(tmpUploadDir, avatarFile))).toBe(true);
    expect(fs.existsSync(path.join(tmpUploadDir, bannerFile))).toBe(true);

    // Re-submit own current avatar with `/api/uploads/` prefix — must NOT delete own file!
    const resubmit = await app.inject({
      method: 'PATCH',
      url: '/api/users/@me',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {
        avatar: `/api/uploads/${avatarFile}`,
        displayName: 'Alice Updated',
      },
    });
    expect(resubmit.statusCode).toBe(200);
    expect(fs.existsSync(path.join(tmpUploadDir, avatarFile))).toBe(true);
  });
});

describe('[S-M2] Same-millisecond password revocation & WS disconnect', () => {
  it('POST /api/users/@me/change-password revokes old token immediately, returns valid new token, and disconnects WS', async () => {
    const { connectionManager } = await import('../ws/handler.js');
    const disconnectSpy = vi.spyOn(connectionManager, 'forceDisconnectUser');

    const oldToken = signJwt({ userId: USER_B, username: 'bob_normal' });

    const res = await app.inject({
      method: 'POST',
      url: '/api/users/@me/change-password',
      headers: { authorization: `Bearer ${oldToken}` },
      payload: { currentPassword: 'InitialPass123!', newPassword: 'NewStrongPassword456!' },
    });
    expect(res.statusCode).toBe(200);
    expect(disconnectSpy).toHaveBeenCalledWith(USER_B);

    const { token: newToken } = res.json() as { token: string };
    expect(newToken).toBeTruthy();

    // Old token must be rejected IMMEDIATELY (even within the same second!)
    const oldMe = await app.inject({
      method: 'GET',
      url: '/api/users/@me',
      headers: { authorization: `Bearer ${oldToken}` },
    });
    expect(oldMe.statusCode).toBe(401);

    // New token must be accepted immediately
    const newMe = await app.inject({
      method: 'GET',
      url: '/api/users/@me',
      headers: { authorization: `Bearer ${newToken}` },
    });
    expect(newMe.statusCode).toBe(200);
  });

  it('POST /api/admin/users/:id/reset-password revokes target token immediately and disconnects WS', async () => {
    const { connectionManager } = await import('../ws/handler.js');
    const disconnectSpy = vi.spyOn(connectionManager, 'forceDisconnectUser');

    const targetToken = signJwt({ userId: USER_B, username: 'bob_normal' });
    const adminToken = signJwt({ userId: ADMIN_ID, username: 'admin_root' });

    const resetRes = await app.inject({
      method: 'POST',
      url: `/api/admin/users/${USER_B}/reset-password`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(resetRes.statusCode).toBe(200);
    expect(disconnectSpy).toHaveBeenCalledWith(USER_B);

    const afterReset = await app.inject({
      method: 'GET',
      url: '/api/users/@me',
      headers: { authorization: `Bearer ${targetToken}` },
    });
    expect(afterReset.statusCode).toBe(401);
  });
});

describe('[S-A4 + S-M5] Admin LIKE wildcard escaping and error sanitization', () => {
  it('GET /api/admin/users escapes % and _ literally', async () => {
    const adminToken = signJwt({ userId: ADMIN_ID, username: 'admin_root' });

    const pctRes = await app.inject({
      method: 'GET',
      url: '/api/admin/users?q=%25',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(pctRes.statusCode).toBe(200);
    const pctUsers = (pctRes.json() as { users: Array<{ username: string }> }).users;
    expect(pctUsers.map((u) => u.username)).toEqual(['alice_100%']);
  });
});

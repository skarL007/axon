import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import * as schema from '../db/schema.js';
import { setWorkerId } from '../utils/snowflake.js';
import { signJwt } from '../utils/auth.js';

setWorkerId(12);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

type TestDb = ReturnType<typeof drizzle<typeof schema>>;
let sqlite: Database.Database;
let testDb: TestDb;
let app: FastifyInstance;
let tmpRoot: string;
let backupTmpDir: string;
let uploadTmpDir: string;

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
        if (prop === 'uploadDir') return uploadTmpDir;
        if (prop === 'tusUploadDir') return path.join(uploadTmpDir, '.tus');
        if (prop === 'backup') {
          return {
            ...target.backup,
            dir: backupTmpDir,
            offsiteCmd: undefined,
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

async function buildApp(): Promise<FastifyInstance> {
  const { adminRoutes } = await import('./admin.js');
  const f = Fastify();
  await f.register(adminRoutes);
  return f;
}

const ADMIN_ID = 'panel-admin-1';
const USER_ID = 'panel-user-1';
const GUEST_ID = 'panel-guest-1';

beforeEach(async () => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'axon-panel-test-'));
  backupTmpDir = path.join(tmpRoot, 'backups');
  uploadTmpDir = path.join(tmpRoot, 'uploads');
  fs.mkdirSync(backupTmpDir, { recursive: true });
  fs.mkdirSync(uploadTmpDir, { recursive: true });

  sqlite = new Database(':memory:');
  sqlite.pragma('foreign_keys = ON');
  applyMigrations(sqlite);
  testDb = drizzle(sqlite, { schema });

  const now = Date.now();
  testDb.insert(schema.users).values([
    {
      id: ADMIN_ID,
      username: 'paneladmin',
      displayName: 'Panel Admin',
      passwordHash: '$2b$04$dummyhashsupersecretvalue1234567890123456789012',
      isAdmin: 1,
      isGuest: 0,
      createdAt: now,
    },
    {
      id: USER_ID,
      username: 'panelmember',
      displayName: 'Panel Member',
      passwordHash: '$2b$04$dummyhashsupersecretvalue1234567890123456789012',
      isAdmin: 0,
      isGuest: 0,
      createdAt: now,
    },
    {
      id: GUEST_ID,
      username: 'guest_abc123',
      displayName: 'Guest Visitor',
      passwordHash: '$2b$04$dummyhashsupersecretvalue1234567890123456789012',
      isAdmin: 0,
      isGuest: 1,
      createdAt: now,
    },
  ]).run();

  app = await buildApp();
});

afterEach(async () => {
  await app.close();
  sqlite.close();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

function authHeader(userId: string, username: string) {
  return { authorization: `Bearer ${signJwt({ userId, username })}` };
}

describe('Integrated Admin Server Panel & Backups API', () => {
  it('blocks unauthenticated, standard user, and guest callers with 401/403', async () => {
    const unauth = await app.inject({ method: 'GET', url: '/api/admin/server-panel' });
    expect(unauth.statusCode).toBe(401);

    const member = await app.inject({
      method: 'GET',
      url: '/api/admin/server-panel',
      headers: authHeader(USER_ID, 'panelmember'),
    });
    expect(member.statusCode).toBe(403);

    const guest = await app.inject({
      method: 'GET',
      url: '/api/admin/server-panel',
      headers: authHeader(GUEST_ID, 'guest_abc123'),
    });
    expect(guest.statusCode).toBe(403);

    const guestBackup = await app.inject({
      method: 'POST',
      url: '/api/admin/backups',
      headers: authHeader(GUEST_ID, 'guest_abc123'),
    });
    expect(guestBackup.statusCode).toBe(403);
  });

  it('returns live telemetry for admin without leaking secrets or absolute host paths', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/server-panel',
      headers: authHeader(ADMIN_ID, 'paneladmin'),
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe('online');
    expect(typeof body.version).toBe('string');
    expect(body.activity.totalUsers).toBe(3);
    expect(body.activity.adminUsers).toBe(1);
    expect(body.activity.guestUsers).toBe(1);
    expect(body.services.api).toBe('ok');
    expect(body.services.database).toBe('ok');
    expect(body.resources.cpuCores).toBeGreaterThanOrEqual(1);
    expect(body.resources.memoryTotalBytes).toBeGreaterThan(0);

    const raw = JSON.stringify(body);
    expect(raw).not.toContain('dummyhashsupersecretvalue');
    expect(raw).not.toContain(backupTmpDir);
    expect(raw).not.toContain(process.env.JWT_SECRET ?? '__never__');
  });

  it('creates and downloads WAL-safe SQLite backups for admin and rejects path traversal', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/admin/backups',
      headers: authHeader(ADMIN_ID, 'paneladmin'),
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json();
    expect(created.backup.filename).toMatch(/^backspace-[A-Za-z0-9T]+-manual\.db$/);
    expect(created.backup.bytes).toBeGreaterThan(0);
    expect(created.backups.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(created)).not.toContain(backupTmpDir);

    const dlRes = await app.inject({
      method: 'GET',
      url: `/api/admin/backups/${created.backup.filename}`,
      headers: authHeader(ADMIN_ID, 'paneladmin'),
    });
    expect(dlRes.statusCode).toBe(200);
    expect(dlRes.headers['content-type']).toBe('application/octet-stream');
    expect(dlRes.headers['x-content-type-options']).toBe('nosniff');
    expect(dlRes.rawPayload.subarray(0, 15).toString('utf8')).toBe('SQLite format 3');

    const traversal = await app.inject({
      method: 'GET',
      url: '/api/admin/backups/..%2Fbackspace.db',
      headers: authHeader(ADMIN_ID, 'paneladmin'),
    });
    expect(traversal.statusCode).toBe(400);

    const guestDl = await app.inject({
      method: 'GET',
      url: `/api/admin/backups/${created.backup.filename}`,
      headers: authHeader(GUEST_ID, 'guest_abc123'),
    });
    expect(guestDl.statusCode).toBe(403);
  });
});

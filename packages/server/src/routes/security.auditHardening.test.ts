import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { and, eq } from 'drizzle-orm';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import * as schema from '../db/schema.js';
import { ensureDefaults } from '../db/migrate.js';
import { setWorkerId } from '../utils/snowflake.js';
import { signJwt } from '../utils/auth.js';
import {
  DEFAULT_EVERYONE_PERMISSIONS,
  PermissionBits,
  permissionsToString,
} from '@backspace/shared/src/permissions.js';
import { isSvgOrXmlPayload, safeSharp, probeSafeImageMetadata } from '../utils/safeSharp.js';
import { runWithMediaLimit, MAX_CONCURRENT_MEDIA_JOBS } from '../utils/thumbnail.js';
import { registerEmptyBodyParser } from '../utils/serverHardening.js';

setWorkerId(27);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

type TestDb = ReturnType<typeof drizzle<typeof schema>>;
let sqlite: Database.Database;
let testDb: TestDb;
let tmpDir: string;

vi.mock('../db/index.js', () => ({
  getDb: () => testDb,
  getRawDb: () => sqlite,
  schema,
}));

vi.mock('../config.js', async () => {
  const real = await vi.importActual<typeof import('../config.js')>('../config.js');
  return {
    config: new Proxy(real.config, {
      get(target, prop: string) {
        if (prop === 'uploadDir') return tmpDir ?? target.uploadDir;
        if (prop === 'tusUploadDir') return tmpDir ? path.join(tmpDir, '.tus') : target.tusUploadDir;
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

function bearer(userId: string, username: string): Record<string, string> {
  return { authorization: `Bearer ${signJwt({ userId, username })}` };
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'axon-sec-audit-'));
  sqlite = new Database(':memory:');
  sqlite.pragma('foreign_keys = ON');
  applyMigrations(sqlite);
  ensureDefaults(sqlite);
  testDb = drizzle(sqlite, { schema });
});

afterEach(async () => {
  sqlite.close();
  await new Promise((r) => setTimeout(r, 30));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('Sec-01 #1 & Sec-01 #2: Auth identity protection & secure autoAcceptPeering default', () => {
  it('fresh database defaults auto_accept_peering to 0 (manual approval)', () => {
    const row = testDb.select().from(schema.instanceSettings).where(eq(schema.instanceSettings.id, 1)).get();
    expect(row?.autoAcceptPeering).toBe(0);
  });

  it('PATCH /api/users/@me forbids modifying homeUserId (403)', async () => {
    testDb.insert(schema.users).values({
      id: 'u-fed',
      username: 'alice@orbit.test',
      passwordHash: 'x',
      homeInstance: 'orbit.test',
      homeUserId: 'original-home-id',
      createdAt: Date.now(),
    }).run();

    const { userRoutes } = await import('./users.js');
    const app = Fastify({ logger: false });
    await app.register(userRoutes);

    const res = await app.inject({
      method: 'PATCH',
      url: '/api/users/@me',
      headers: bearer('u-fed', 'alice@orbit.test'),
      payload: { homeUserId: 'victim-home-id' },
    });
    expect(res.statusCode).toBe(403);
    const updated = testDb.select().from(schema.users).where(eq(schema.users.id, 'u-fed')).get();
    expect(updated?.homeUserId).toBe('original-home-id');
    await app.close();
  });

  it('POST /api/auth/register rejects local domain as homeInstance and enforces active (homeInstance, homeUserId) uniqueness', async () => {
    const { authRoutes } = await import('./auth.js');
    const { getOurOrigin } = await import('../utils/federationAuth.js');
    const { extractDomain } = await import('./federation.js');
    const localDomain = extractDomain(getOurOrigin()).toLowerCase();

    const app = Fastify({ logger: false });
    await app.register(authRoutes);

    // 1. Self-domain spoofing rejected (400)
    const selfRes = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        username: `spoof@${localDomain}`,
        password: 'password123',
        homeInstance: localDomain,
        homeUserId: '12345',
      },
    });
    expect(selfRes.statusCode).toBe(400);

    // 2. Duplicate (homeInstance, homeUserId) of an existing active user rejected (409)
    testDb.insert(schema.users).values({
      id: 'active-fed',
      username: 'alice@peer.test',
      passwordHash: 'real-bcrypt-hash',
      homeInstance: 'peer.test',
      homeUserId: 'alice-home-1',
      createdAt: Date.now(),
    }).run();

    const dupRes = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        username: 'mallory@peer.test',
        password: 'password123',
        homeInstance: 'peer.test',
        homeUserId: 'alice-home-1',
      },
    });
    expect(dupRes.statusCode).toBe(409);

    await app.close();
  });
});

describe('Sec-01 #1/#2/#3/#5/#6 (HIGH #3, #4, #5, #7, #8): Roles, VIEW_CHANNEL, Voice cleanup & Message mutations', () => {
  const SPACE_ID = 'sec-space-1';
  const TEXT_CH = 'sec-ch-text';
  const PRIV_CH = 'sec-ch-priv';
  const VOICE_CH = 'sec-ch-voice';
  const ROLE_MOD = 'sec-role-mod';
  const DM_ID = 'sec-dm-1';
  const now = 1_700_000_000_000;

  let app: FastifyInstance;

  beforeEach(async () => {
    for (const [id, username] of [
      ['owner', 'owner'],
      ['member', 'member'],
      ['other', 'other'],
    ] as const) {
      testDb.insert(schema.users).values({ id, username, passwordHash: 'x', createdAt: now }).run();
    }

    testDb.insert(schema.spaces).values({
      id: SPACE_ID, name: 'Sec Space', ownerId: 'owner', inviteCode: 'sec-inv', visibility: 'public', createdAt: now,
    }).run();
    testDb.insert(schema.spaceMembers).values([
      { spaceId: SPACE_ID, userId: 'owner', joinedAt: now },
      { spaceId: SPACE_ID, userId: 'member', joinedAt: now },
    ]).run();
    testDb.insert(schema.roles).values([
      { id: SPACE_ID, spaceId: SPACE_ID, name: '@everyone', position: 0, permissions: permissionsToString(DEFAULT_EVERYONE_PERMISSIONS), createdAt: now },
      { id: ROLE_MOD, spaceId: SPACE_ID, name: 'Mod', position: 1, permissions: permissionsToString(PermissionBits.MANAGE_MESSAGES | PermissionBits.KICK_MEMBERS), createdAt: now },
    ]).run();
    testDb.insert(schema.memberRoles).values({ spaceId: SPACE_ID, userId: 'member', roleId: ROLE_MOD }).run();
    testDb.insert(schema.channels).values([
      { id: TEXT_CH, spaceId: SPACE_ID, name: 'general', type: 'text', position: 0, createdAt: now },
      { id: PRIV_CH, spaceId: SPACE_ID, name: 'secret', type: 'text', position: 1, createdAt: now },
      { id: VOICE_CH, spaceId: SPACE_ID, name: 'lounge', type: 'voice', position: 2, createdAt: now },
    ]).run();
    // Deny VIEW_CHANNEL on PRIV_CH for @everyone
    testDb.insert(schema.channelOverrides).values({
      channelId: PRIV_CH,
      targetType: 'role',
      targetId: SPACE_ID,
      allow: '0',
      deny: permissionsToString(PermissionBits.VIEW_CHANNEL),
    }).run();

    // Seed DM channel with a user message and a system message
    testDb.insert(schema.dmChannels).values({ id: DM_ID, ownerId: 'owner', createdAt: now }).run();
    testDb.insert(schema.dmMembers).values([
      { dmChannelId: DM_ID, userId: 'owner', closed: 0 },
      { dmChannelId: DM_ID, userId: 'member', closed: 0 },
    ]).run();
    testDb.insert(schema.dmMessages).values([
      { id: 'dm-msg-user', dmChannelId: DM_ID, userId: 'member', content: 'hello', type: 'user', createdAt: now },
      { id: 'dm-msg-sys', dmChannelId: DM_ID, userId: 'member', content: 'member joined', type: 'system', createdAt: now + 1 },
    ]).run();

    const { spaceRoutes } = await import('./spaces.js');
    const { messageRoutes } = await import('./messages.js');
    const { dmRoutes } = await import('./dm.js');
    app = Fastify({ logger: false });
    await app.register(spaceRoutes);
    await app.register(messageRoutes);
    await app.register(dmRoutes);
  });

  afterEach(async () => {
    await app.close();
  });

  it('[HIGH #3 & #7] kicking/leaving deletes member_roles, clears WS space subscription, and evicts active voice room', async () => {
    const { connectionManager } = await import('../ws/handler.js');
    connectionManager.setUserSpaces('member', [SPACE_ID]);
    connectionManager.createRoom(VOICE_CH, 'space', { type: 'space', spaceId: SPACE_ID });
    connectionManager.joinRoom(VOICE_CH, 'member');
    expect(connectionManager.getUserSpaces('member').has(SPACE_ID)).toBe(true);
    expect(connectionManager.getUserRoom('member')?.roomId).toBe(VOICE_CH);

    const kickRes = await app.inject({
      method: 'DELETE',
      url: `/api/spaces/${SPACE_ID}/members/member`,
      headers: bearer('owner', 'owner'),
    });
    expect(kickRes.statusCode).toBe(200);

    // member_roles must be purged
    const rolesLeft = testDb.select().from(schema.memberRoles)
      .where(and(eq(schema.memberRoles.spaceId, SPACE_ID), eq(schema.memberRoles.userId, 'member'))).all();
    expect(rolesLeft).toHaveLength(0);

    // WS space subscription & voice room must be cleaned up
    expect(connectionManager.getUserSpaces('member').has(SPACE_ID)).toBe(false);
    expect(connectionManager.getUserRoom('member')).toBeNull();
  });

  it('[HIGH #4] VIEW_CHANNEL denial blocks REST messages, computePermissions dependent bits, and WS voice_join on text channels', async () => {
    const { computePermissions } = await import('../utils/permissions.js');
    const { handleClientEvent } = await import('../ws/events.js');
    const { connectionManager } = await import('../ws/handler.js');

    // Dependent bits cleared when VIEW_CHANNEL is denied
    expect(computePermissions('member', SPACE_ID, PRIV_CH)).toBe(0n);

    // REST POST message into private channel rejected with 403
    const postRes = await app.inject({
      method: 'POST',
      url: `/api/channels/${PRIV_CH}/messages`,
      headers: bearer('member', 'member'),
      payload: { content: 'sneaky message' },
    });
    expect(postRes.statusCode).toBe(403);

    // WS voice_join into a TEXT channel rejected
    handleClientEvent({ type: 'voice_join', channelId: TEXT_CH }, 'member', 'member', {} as never, false);
    expect(connectionManager.getUserRoom('member')).toBeNull();
  });

  it('[HIGH #8] kicked user cannot edit/delete old space messages; non-DM member and system messages cannot be edited/deleted', async () => {
    // Member posts a message in TEXT_CH while still a member
    const createRes = await app.inject({
      method: 'POST',
      url: `/api/channels/${TEXT_CH}/messages`,
      headers: bearer('member', 'member'),
      payload: { content: 'before kick' },
    });
    expect(createRes.statusCode).toBe(201);
    const msgId = createRes.json<{ id: string }>().id;

    // Owner kicks member
    const kickRes = await app.inject({
      method: 'DELETE',
      url: `/api/spaces/${SPACE_ID}/members/member`,
      headers: bearer('owner', 'owner'),
    });
    expect(kickRes.statusCode).toBe(200);

    // Kicked user can no longer PATCH or DELETE their old space message
    const editAfterKick = await app.inject({
      method: 'PATCH',
      url: `/api/messages/${msgId}`,
      headers: bearer('member', 'member'),
      payload: { content: 'vandalized after kick' },
    });
    expect(editAfterKick.statusCode).toBe(403);

    const delAfterKick = await app.inject({
      method: 'DELETE',
      url: `/api/messages/${msgId}`,
      headers: bearer('member', 'member'),
    });
    expect(delAfterKick.statusCode).toBe(403);

    // System DM message cannot be edited or deleted even by its userId while still in DM
    const sysEdit = await app.inject({
      method: 'PATCH',
      url: '/api/dm/messages/dm-msg-sys',
      headers: bearer('member', 'member'),
      payload: { content: 'spoofed system event' },
    });
    expect(sysEdit.statusCode).toBe(403);

    const sysDel = await app.inject({
      method: 'DELETE',
      url: '/api/dm/messages/dm-msg-sys',
      headers: bearer('member', 'member'),
    });
    expect(sysDel.statusCode).toBe(403);

    // Remove member from DM -> can no longer edit or delete their old DM user message
    testDb.delete(schema.dmMembers).where(and(eq(schema.dmMembers.dmChannelId, DM_ID), eq(schema.dmMembers.userId, 'member'))).run();
    const dmEditRemoved = await app.inject({
      method: 'PATCH',
      url: '/api/dm/messages/dm-msg-user',
      headers: bearer('member', 'member'),
      payload: { content: 'edited after kick' },
    });
    expect(dmEditRemoved.statusCode).toBe(403);

    const dmDelRemoved = await app.inject({
      method: 'DELETE',
      url: '/api/dm/messages/dm-msg-user',
      headers: bearer('member', 'member'),
    });
    expect(dmDelRemoved.statusCode).toBe(403);
  });
});

describe('Sec-04 #11/#12/#14: Tus path traversal, Empty-body fast-fail, Media cap & SVG/MIME hardening', () => {
  it('[HIGH #11] rejects path traversal uploadId in /api/files/* with 404 before touching filesystem', async () => {
    testDb.insert(schema.users).values({ id: 'u1', username: 'u1', passwordHash: 'x', createdAt: Date.now() }).run();
    // Place a sensitive file right outside .tus/
    fs.writeFileSync(path.join(tmpDir, 'secret-outside'), 'TOP_SECRET');
    fs.mkdirSync(path.join(tmpDir, '.tus'), { recursive: true });

    const { filesRoutes } = await import('./files.js');
    const app = Fastify({ logger: false });
    await app.register(filesRoutes);
    await app.listen({ port: 0, host: '127.0.0.1' });
    const addr = app.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    try {
      const token = signJwt({ userId: 'u1', username: 'u1' });
      for (const badPath of ['/api/files/..%2Fsecret-outside', '/api/files/not-a-valid-hex-id']) {
        const res = await new Promise<{ status: number; body: string }>((resolve, reject) => {
          const req = http.request({
            hostname: '127.0.0.1',
            port,
            path: badPath,
            method: 'GET',
            headers: { Authorization: `Bearer ${token}` },
          }, (r) => {
            const chunks: Buffer[] = [];
            r.on('data', (c) => chunks.push(c));
            r.on('end', () => resolve({ status: r.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
          });
          req.on('error', reject);
          req.end();
        });
        expect(res.status).toBe(404);
        expect(res.body).not.toContain('TOP_SECRET');
      }
    } finally {
      await app.close();
    }
  });

  it('[HIGH #12] empty-body parser rejects non-empty body immediately with 415 without draining, while accepting 0-byte body', async () => {
    const app = Fastify({ logger: false });
    registerEmptyBodyParser(app);
    app.post('/empty-ok', async () => ({ ok: true }));

    // 0-byte body with no Content-Type passes
    const emptyRes = await app.inject({ method: 'POST', url: '/empty-ok' });
    expect(emptyRes.statusCode).toBe(200);

    // Non-empty body with no Content-Type rejects with 415 immediately
    const nonEmptyRes = await app.inject({
      method: 'POST',
      url: '/empty-ok',
      headers: { 'content-length': '12' },
      payload: 'hello world!',
    });
    expect(nonEmptyRes.statusCode).toBe(415);

    await app.close();
  });

  it('[HIGH #14] runWithMediaLimit caps concurrent media jobs to 3', async () => {
    expect(MAX_CONCURRENT_MEDIA_JOBS).toBe(3);
    let active = 0;
    let peak = 0;
    const jobs = Array.from({ length: 8 }, () =>
      runWithMediaLimit(async () => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 15));
        active -= 1;
      }),
    );
    await Promise.all(jobs);
    expect(peak).toBeLessThanOrEqual(3);
    expect(peak).toBe(3);
  });

  it('[HIGH #14] blocks SVG/XML payloads before sharp and normalizes MIME parameters in GET /api/uploads/:filename', async () => {
    const svgBuf = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const xmlBuf = Buffer.from('<?xml version="1.0"?><!DOCTYPE svg><svg/>');
    expect(isSvgOrXmlPayload(svgBuf)).toBe(true);
    expect(isSvgOrXmlPayload(xmlBuf)).toBe(true);
    expect(() => safeSharp(svgBuf)).toThrow(/SVG\/XML/);
    await expect(probeSafeImageMetadata(xmlBuf)).rejects.toThrow(/SVG\/XML/);

    // Verify GET /api/uploads/:filename forces attachment on parameterized SVG MIME
    // AND on disguised SVG bytes saved with mimetype = image/png.
    fs.writeFileSync(path.join(tmpDir, 'param.svg'), svgBuf);
    fs.writeFileSync(path.join(tmpDir, 'disguised.png'), svgBuf);
    testDb.insert(schema.attachments).values([
      {
        id: 'att-param',
        filename: 'param.svg',
        originalName: 'param.svg',
        mimetype: 'image/svg+xml; charset=utf-8',
        size: svgBuf.length,
        createdAt: Date.now(),
      },
      {
        id: 'att-disguised',
        filename: 'disguised.png',
        originalName: 'disguised.png',
        mimetype: 'image/png',
        size: svgBuf.length,
        createdAt: Date.now(),
      },
    ]).run();

    const { uploadRoutes } = await import('./uploads.js');
    const app = Fastify({ logger: false });
    await app.register(uploadRoutes);

    const paramRes = await app.inject({ method: 'GET', url: '/api/uploads/param.svg' });
    expect(paramRes.statusCode).toBe(200);
    expect(paramRes.headers['content-type']).toBe('image/svg+xml');
    expect(paramRes.headers['content-disposition']).toMatch(/^attachment;/);

    const disguisedRes = await app.inject({ method: 'GET', url: '/api/uploads/disguised.png' });
    expect(disguisedRes.statusCode).toBe(200);
    expect(disguisedRes.headers['content-type']).toBe('application/octet-stream');
    expect(disguisedRes.headers['content-disposition']).toMatch(/^attachment;/);

    await app.close();
  });

  it('[HIGH #13] WebSocket closes with 1008 after 20 invalid-frame violations and terminates stalled >4MiB bufferedAmount sockets', async () => {
    const websocketPlugin = (await import('@fastify/websocket')).default;
    const { registerWebSocket, connectionManager, MAX_WS_BUFFERED_BYTES } = await import('../ws/handler.js');
    const WebSocketClient = (await import('ws')).default;

    testDb.insert(schema.users).values({
      id: 'ws-u1',
      username: 'ws_u1',
      passwordHash: 'x',
      createdAt: Date.now(),
    }).run();

    const app = Fastify({ logger: false });
    await app.register(websocketPlugin);
    await app.register(registerWebSocket);
    await app.listen({ port: 0, host: '127.0.0.1' });
    const addr = app.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    try {
      // 1. Verify backpressure guard terminates a stalled socket (> 4 MiB bufferedAmount)
      const fakeStalledWs = {
        readyState: 1,
        bufferedAmount: MAX_WS_BUFFERED_BYTES + 1,
        send: vi.fn(),
        terminate: vi.fn(),
      };
      connectionManager.sendToWs(fakeStalledWs as never, { type: 'pong' } as never);
      expect(fakeStalledWs.send).not.toHaveBeenCalled();
      expect(fakeStalledWs.terminate).toHaveBeenCalledTimes(1);

      // 2. Authenticate a real WS client and send 20 malformed JSON frames -> closed with 1008
      const token = signJwt({ userId: 'ws-u1', username: 'ws_u1' });
      const closeCode = await new Promise<number>((resolve, reject) => {
        const ws = new WebSocketClient(`ws://127.0.0.1:${port}/ws`);
        const timeout = setTimeout(() => reject(new Error('WS close timeout')), 5000);
        ws.on('open', () => {
          ws.send(JSON.stringify({ type: 'auth', token }));
        });
        ws.on('message', (data) => {
          const msg = JSON.parse(data.toString('utf8')) as { type: string };
          if (msg.type === 'ready') {
            for (let i = 0; i < 20; i++) {
              ws.send('{invalid-json');
            }
          }
        });
        ws.on('close', (code) => {
          clearTimeout(timeout);
          resolve(code);
        });
        ws.on('error', (err) => {
          clearTimeout(timeout);
          reject(err);
        });
      });
      expect(closeCode).toBe(1008);
    } finally {
      await app.close();
    }
  });
});

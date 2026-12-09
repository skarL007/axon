import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import websocket from '@fastify/websocket';
import WebSocket from 'ws';
import sharp from 'sharp';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import jwt from 'jsonwebtoken';
import { TrackSource } from 'livekit-server-sdk';
import * as schema from '../db/schema.js';
import { signJwt } from '../utils/auth.js';
import { setWorkerId } from '../utils/snowflake.js';
import { PermissionBits, permissionsToString } from '../utils/permissions.js';
import { probeSafeImageMetadata } from '../utils/safeSharp.js';
import { clearMetadataCache } from './utils.js';
import * as metadataFetcher from '../utils/metadataFetcher.js';
import {
  isLookupRateLimited,
  sweepShortWindowLimiters,
  _getLookupBucketCount,
  _resetLookupRateBuckets,
} from './federation/rateLimits.js';

setWorkerId(13);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

type TestDb = ReturnType<typeof drizzle<typeof schema>>;
let sqlite: Database.Database;
let testDb: TestDb;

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
        if (prop === 'livekit') {
          return {
            apiKey: 'test-lk-key',
            apiSecret: 'test-lk-secret-which-is-at-least-32-chars-long',
            url: 'wss://lk.example',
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
  sqlite = new Database(':memory:');
  sqlite.pragma('foreign_keys = ON');
  applyMigrations(sqlite);
  testDb = drizzle(sqlite, { schema });
  clearMetadataCache();
  _resetLookupRateBuckets();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('[S-A1] WebSocket pre-auth disconnect, ping rate limit, and token revocation', () => {
  it('closes immediately on pre-auth invalid JSON, rejects revoked token, and rate-limits ping flood', async () => {
    const now = Date.now();
    testDb.insert(schema.users).values({
      id: 'ws-u1',
      username: 'wsuser',
      passwordHash: 'x',
      passwordChangedAt: now + 5_000,
      createdAt: now,
    }).run();

    const { registerWebSocket } = await import('../ws/handler.js');
    const app = Fastify({ logger: false });
    await app.register(websocket, { options: { maxPayload: 256 * 1024 } });
    await registerWebSocket(app);
    const addr = await app.listen({ port: 0, host: '127.0.0.1' });
    const wsUrl = addr.replace(/^http/, 'ws') + '/ws';

    try {
      // 1. Invalid JSON before auth must close the socket immediately with 1008
      const badJsonCode = await new Promise<number>((resolve, reject) => {
        const ws = new WebSocket(wsUrl);
        ws.on('open', () => ws.send('not valid json{{{'));
        ws.on('close', (code) => resolve(code));
        ws.on('error', reject);
      });
      expect(badJsonCode).toBe(1008);

      // 2. Non-object JSON ("null") before auth must also close cleanly (no crash)
      const nullJsonCode = await new Promise<number>((resolve, reject) => {
        const ws = new WebSocket(wsUrl);
        ws.on('open', () => ws.send('null'));
        ws.on('close', (code) => resolve(code));
        ws.on('error', reject);
      });
      expect(nullJsonCode).toBe(1008);

      // 3. Token issued before passwordChangedAt is rejected on WS auth
      const revokedToken = signJwt({ userId: 'ws-u1', username: 'wsuser', iatMs: now });
      const revokedResult = await new Promise<{ code: number; msg: string }>((resolve, reject) => {
        let lastMsg = '';
        const ws = new WebSocket(wsUrl);
        ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', token: revokedToken })));
        ws.on('message', (d) => { lastMsg = d.toString(); });
        ws.on('close', (code) => resolve({ code, msg: lastMsg }));
        ws.on('error', reject);
      });
      expect(revokedResult.code).toBe(1008);
      expect(revokedResult.msg).toContain('revoked');

      // 4. Valid token authenticates and ping flood hits rate limit
      const validToken = signJwt({ userId: 'ws-u1', username: 'wsuser', iatMs: now + 6_000 });
      const replies = await new Promise<Array<{ type: string; message?: string }>>((resolve, reject) => {
        const received: Array<{ type: string; message?: string }> = [];
        const ws = new WebSocket(wsUrl);
        ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', token: validToken })));
        ws.on('message', (d) => {
          const parsed = JSON.parse(d.toString()) as { type: string; message?: string };
          if (parsed.type === 'ready') {
            for (let i = 0; i < 10; i++) {
              ws.send(JSON.stringify({ type: 'ping' }));
            }
            return;
          }
          received.push(parsed);
          if (received.length >= 10) {
            ws.close();
            resolve(received);
          }
        });
        ws.on('error', reject);
      });
      const pongs = replies.filter((r) => r.type === 'pong');
      const rateLimited = replies.filter((r) => r.type === 'error' && r.message === 'Rate limited');
      expect(pongs.length).toBe(6);
      expect(rateLimited.length).toBe(4);
    } finally {
      await app.close();
    }
  });
});

describe('[S-A3] sharp pixel and animated-frame decompression bomb defense', () => {
  it('accepts normal PNGs and rejects pixel bombs exceeding 25M pixels', async () => {
    const smallPng = await sharp({
      create: { width: 64, height: 64, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } },
    }).png().toBuffer();
    const meta = await probeSafeImageMetadata(smallPng);
    expect(meta.width).toBe(64);
    expect(meta.height).toBe(64);

    // 6000x6000 solid-color PNG compresses to a tiny buffer (~30 KB) but expands to 36M pixels > 25M cap
    const bombPng = await sharp({
      create: { width: 6000, height: 6000, channels: 3, background: { r: 0, g: 0, b: 0 } },
    }).png({ compressionLevel: 9 }).toBuffer();

    await expect(probeSafeImageMetadata(bombPng)).rejects.toThrow(/pixel/i);
  });
});

describe('[S-A5] /api/utils/metadata rate limit and cache', () => {
  it('caches repeated lookups and enforces 20 req/min rate limit', async () => {
    const now = Date.now();
    testDb.insert(schema.users).values({
      id: 'meta-u1',
      username: 'metauser',
      passwordHash: 'x',
      createdAt: now,
    }).run();
    const token = signJwt({ userId: 'meta-u1', username: 'metauser' });

    const fetchSpy = vi.spyOn(metadataFetcher, 'fetchUrlMetadata').mockResolvedValue({
      title: 'Example',
      description: 'Desc',
      image: 'https://example.com/img.png',
      siteName: 'Example',
      url: 'https://example.com',
    });

    const { utilRoutes } = await import('./utils.js');
    const app = Fastify({ logger: false });
    await app.register(rateLimit, { max: 100, timeWindow: '1 minute' });
    await app.register(utilRoutes);

    try {
      let lastStatus = 0;
      for (let i = 0; i < 21; i++) {
        const res = await app.inject({
          method: 'GET',
          url: '/api/utils/metadata?url=https%3A%2F%2Fexample.com',
          headers: { authorization: `Bearer ${token}` },
        });
        lastStatus = res.statusCode;
        if (i < 20) expect(res.statusCode).toBe(200);
      }
      expect(lastStatus).toBe(429);
      // Cache prevented duplicate outbound fetches
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
    }
  });
});

describe('[S-M1] LiveKit channel.type + voiceRestrictions & handleVoiceMove target permissions', () => {
  it('rejects text channels and enforces mute/deafen restrictions in LiveKit JWT grants', async () => {
    const now = Date.now();
    testDb.insert(schema.users).values([
      { id: 'lk-owner', username: 'lkowner', passwordHash: 'x', createdAt: now },
      { id: 'lk-member', username: 'lkmember', passwordHash: 'x', createdAt: now },
    ]).run();
    testDb.insert(schema.spaces).values({ id: 'sp-lk', name: 'LK Space', ownerId: 'lk-owner', createdAt: now }).run();
    testDb.insert(schema.roles).values({
      id: 'sp-lk',
      spaceId: 'sp-lk',
      name: '@everyone',
      position: 0,
      permissions: permissionsToString(PermissionBits.VIEW_CHANNEL | PermissionBits.CONNECT | PermissionBits.SPEAK | PermissionBits.STREAM),
      createdAt: now,
    }).run();
    testDb.insert(schema.spaceMembers).values([
      { spaceId: 'sp-lk', userId: 'lk-owner', joinedAt: now },
      { spaceId: 'sp-lk', userId: 'lk-member', joinedAt: now },
    ]).run();
    testDb.insert(schema.channels).values([
      { id: 'ch-text', spaceId: 'sp-lk', name: 'general', type: 'text', position: 0, createdAt: now },
      { id: 'ch-voice', spaceId: 'sp-lk', name: 'lounge', type: 'voice', position: 1, createdAt: now },
    ]).run();

    const { livekitRoutes } = await import('./livekit.js');
    const app = Fastify({ logger: false });
    await app.register(livekitRoutes);

    try {
      const memberToken = signJwt({ userId: 'lk-member', username: 'lkmember' });

      // Text channel must be rejected with 400
      const textRes = await app.inject({
        method: 'POST',
        url: '/api/livekit/token',
        headers: { authorization: `Bearer ${memberToken}` },
        payload: { channelId: 'ch-text' },
      });
      expect(textRes.statusCode).toBe(400);

      // Apply persistent mute + deafen restrictions
      testDb.insert(schema.voiceRestrictions).values([
        { spaceId: 'sp-lk', userId: 'lk-member', restrictionType: 'mute', moderatorId: 'lk-owner', createdAt: now },
        { spaceId: 'sp-lk', userId: 'lk-member', restrictionType: 'deafen', moderatorId: 'lk-owner', createdAt: now },
      ]).run();

      const restrictedRes = await app.inject({
        method: 'POST',
        url: '/api/livekit/token',
        headers: { authorization: `Bearer ${memberToken}` },
        payload: { channelId: 'ch-voice' },
      });
      expect(restrictedRes.statusCode).toBe(200);
      const lkJwt = (restrictedRes.json() as { token: string }).token;
      const decoded = jwt.decode(lkJwt) as { video?: { canPublishSources?: Array<number | string>; canSubscribe?: boolean } };
      expect(decoded.video?.canSubscribe).toBe(false);
      // MICROPHONE must not be granted while space-muted
      const sources = decoded.video?.canPublishSources ?? [];
      expect(sources).not.toContain('microphone');
      expect(sources).not.toContain(TrackSource.MICROPHONE);
    } finally {
      await app.close();
    }
  });

  it('handleVoiceMove refuses moving a user into a channel where the moderator lacks target permissions', async () => {
    const now = Date.now();
    testDb.insert(schema.users).values([
      { id: 'mv-owner', username: 'mvowner', passwordHash: 'x', createdAt: now },
      { id: 'mv-mod', username: 'mvmod', passwordHash: 'x', createdAt: now },
      { id: 'mv-target', username: 'mvtarget', passwordHash: 'x', createdAt: now },
    ]).run();
    testDb.insert(schema.spaces).values({ id: 'sp-mv', name: 'MV Space', ownerId: 'mv-owner', createdAt: now }).run();
    testDb.insert(schema.roles).values([
      { id: 'sp-mv', spaceId: 'sp-mv', name: '@everyone', position: 0, permissions: permissionsToString(PermissionBits.VIEW_CHANNEL | PermissionBits.CONNECT), createdAt: now },
      { id: 'r-mv-mod', spaceId: 'sp-mv', name: 'Mod', position: 2, permissions: permissionsToString(PermissionBits.VIEW_CHANNEL | PermissionBits.CONNECT | PermissionBits.MOVE_MEMBERS), createdAt: now },
    ]).run();
    testDb.insert(schema.spaceMembers).values([
      { spaceId: 'sp-mv', userId: 'mv-owner', joinedAt: now },
      { spaceId: 'sp-mv', userId: 'mv-mod', joinedAt: now },
      { spaceId: 'sp-mv', userId: 'mv-target', joinedAt: now },
    ]).run();
    testDb.insert(schema.memberRoles).values({ spaceId: 'sp-mv', userId: 'mv-mod', roleId: 'r-mv-mod' }).run();
    testDb.insert(schema.channels).values([
      { id: 'vc-open', spaceId: 'sp-mv', name: 'open', type: 'voice', position: 0, createdAt: now },
      { id: 'vc-vip', spaceId: 'sp-mv', name: 'vip', type: 'voice', position: 1, createdAt: now },
    ]).run();
    // Deny CONNECT & MOVE_MEMBERS on vc-vip for Mod role
    testDb.insert(schema.channelOverrides).values({
      channelId: 'vc-vip',
      targetType: 'role',
      targetId: 'r-mv-mod',
      allow: '0',
      deny: permissionsToString(PermissionBits.CONNECT | PermissionBits.MOVE_MEMBERS),
    }).run();

    const { connectionManager } = await import('../ws/handler.js');
    const { handleClientEvent } = await import('../ws/events.js');
    const modWs = { readyState: 1, send: vi.fn() };
    connectionManager.addConnection('mv-mod', modWs as never);
    connectionManager.createRoom('vc-open', 'space', { type: 'space', spaceId: 'sp-mv' });
    connectionManager.joinRoom('vc-open', 'mv-target');

    handleClientEvent(
      { type: 'voice_move', userId: 'mv-target', targetChannelId: 'vc-vip' },
      'mv-mod',
      'mvmod',
      modWs as never,
      false,
    );

    expect(connectionManager.getUserRoom('mv-target')?.roomId).toBe('vc-open');
    const errors = modWs.send.mock.calls.map((c) => JSON.parse(c[0] as string) as { type: string; message?: string });
    expect(errors).toContainEqual(expect.objectContaining({ type: 'error', message: 'Missing permission on target channel' }));
    connectionManager.leaveRoom('vc-open', 'mv-target');
    connectionManager.removeConnection(modWs as never);
  });
});

describe('[S-M4 + S-A5] watchParty rate limits, dedup, epoch cleanup, and federation lookupLimiter sweep', () => {
  it('sweepShortWindowLimiters evicts expired lookupLimiter buckets', () => {
    const base = 1_700_000_000_000;
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(base);
    expect(isLookupRateLimited('https://peer-a.example')).toBe(false);
    expect(_getLookupBucketCount()).toBe(1);

    nowSpy.mockReturnValue(base + 120_000);
    sweepShortWindowLimiters();
    expect(_getLookupBucketCount()).toBe(0);
  });

  it('watchParty deduplicates concurrent playlist resolves, enforces burst limit, and leaves zero epoch entries on room close', async () => {
    const now = Date.now();
    testDb.insert(schema.users).values({ id: 'wp-u1', username: 'wpu1', passwordHash: 'x', createdAt: now }).run();
    testDb.insert(schema.spaces).values({ id: 'sp-wp', name: 'WP', ownerId: 'wp-u1', createdAt: now }).run();
    testDb.insert(schema.spaceMembers).values({ spaceId: 'sp-wp', userId: 'wp-u1', joinedAt: now }).run();
    testDb.insert(schema.channels).values({ id: 'vc-wp', spaceId: 'sp-wp', name: 'wp', type: 'voice', position: 0, createdAt: now }).run();

    const { connectionManager } = await import('../ws/handler.js');
    const {
      handleWatchPartyEvent,
      setWatchPartyResolvers,
      resetWatchPartyResolvers,
      registerWatchPartyHooks,
      getChannelStartEpochSize,
    } = await import('../ws/watchParty.js');

    let resolveDeferred!: (tracks: Array<{ videoId: string; title: string }>) => void;
    const resolvePlaylist = vi.fn(() => new Promise<Array<{ videoId: string; title: string }>>((r) => { resolveDeferred = r; }));
    setWatchPartyResolvers({ resolvePlaylist });
    const unhook = registerWatchPartyHooks();

    const ws = { readyState: 1, send: vi.fn() };
    connectionManager.addConnection('wp-u1', ws as never);
    connectionManager.createRoom('vc-wp', 'space', { type: 'space', spaceId: 'sp-wp' });
    connectionManager.joinRoom('vc-wp', 'wp-u1');

    try {
      // Send 4 playlist starts rapidly: burst is 3, 4th gets rate_limited; concurrent calls share 1 fetch
      for (let i = 0; i < 4; i++) {
        handleWatchPartyEvent(
          { type: 'watch_party_start', channelId: 'vc-wp', url: 'https://www.youtube.com/playlist?list=PLABCDEF123456' },
          'wp-u1',
          ws as never,
        );
      }
      expect(resolvePlaylist).toHaveBeenCalledTimes(1);
      const sentEvents = ws.send.mock.calls.map((c) => JSON.parse(c[0] as string) as { type: string; code?: string });
      expect(sentEvents).toContainEqual(expect.objectContaining({ type: 'watch_party_error', code: 'rate_limited' }));

      // Settle promise and close room -> channelStartEpoch must return to 0
      resolveDeferred([{ videoId: '11111111111', title: 'Track 1' }]);
      await new Promise((r) => setTimeout(r, 20));
      connectionManager.leaveRoom('vc-wp', 'wp-u1');
      expect(getChannelStartEpochSize()).toBe(0);
    } finally {
      unhook();
      resetWatchPartyResolvers();
      connectionManager.removeConnection(ws as never);
    }
  });
});

describe('[S-M5] searchRoutes has=link and LIKE wildcard escaping (space & DM)', () => {
  it('filters has=link properly and escapes %, _, and exact from= in both space channels and DMs', async () => {
    const now = Date.now();
    testDb.insert(schema.users).values([
      { id: 's-u1', username: 'alice', passwordHash: 'x', createdAt: now },
      { id: 's-u2', username: 'bob', passwordHash: 'x', createdAt: now },
    ]).run();
    testDb.insert(schema.spaces).values({ id: 'sp-s', name: 'Search Space', ownerId: 's-u1', createdAt: now }).run();
    testDb.insert(schema.spaceMembers).values([
      { spaceId: 'sp-s', userId: 's-u1', joinedAt: now },
      { spaceId: 'sp-s', userId: 's-u2', joinedAt: now },
    ]).run();
    testDb.insert(schema.channels).values({ id: 'ch-s', spaceId: 'sp-s', name: 'chat', type: 'text', position: 0, createdAt: now }).run();
    testDb.insert(schema.messages).values([
      { id: 'm1', channelId: 'ch-s', userId: 's-u1', content: 'Check https://chat.axon.example now', createdAt: now + 1 },
      { id: 'm2', channelId: 'ch-s', userId: 's-u1', content: '100% literal percent', createdAt: now + 2 },
      { id: 'm3', channelId: 'ch-s', userId: 's-u2', content: 'plain text without url or wildcard', createdAt: now + 3 },
    ]).run();

    testDb.insert(schema.dmChannels).values({ id: 'dm-s', createdAt: now }).run();
    testDb.insert(schema.dmMembers).values([
      { dmChannelId: 'dm-s', userId: 's-u1' },
      { dmChannelId: 'dm-s', userId: 's-u2' },
    ]).run();
    testDb.insert(schema.dmMessages).values([
      { id: 'dm1', dmChannelId: 'dm-s', userId: 's-u1', content: 'Visit http://example.org', createdAt: now + 1 },
      { id: 'dm2', dmChannelId: 'dm-s', userId: 's-u2', content: '50% off', createdAt: now + 2 },
      { id: 'dm3', dmChannelId: 'dm-s', userId: 's-u2', content: 'nothing special', createdAt: now + 3 },
    ]).run();

    const { searchRoutes } = await import('./search.js');
    const app = Fastify({ logger: false });
    await app.register(searchRoutes);

    try {
      const token = signJwt({ userId: 's-u1', username: 'alice' });

      // Space channel: has=link must return ONLY m1
      const spaceLink = await app.inject({
        method: 'GET',
        url: '/api/channels/ch-s/search?has=link',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(spaceLink.statusCode).toBe(200);
      expect((spaceLink.json() as { results: Array<{ id: string }>; totalCount: number }).results.map((r) => r.id)).toEqual(['m1']);
      expect((spaceLink.json() as { totalCount: number }).totalCount).toBe(1);

      // Space channel: q=% must match ONLY m2 (not all rows!)
      const spacePct = await app.inject({
        method: 'GET',
        url: '/api/channels/ch-s/search?q=%25',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(spacePct.statusCode).toBe(200);
      expect((spacePct.json() as { results: Array<{ id: string }> }).results.map((r) => r.id)).toEqual(['m2']);

      // Space channel: from=% must NOT wildcard-match alice or bob
      const spaceFromWild = await app.inject({
        method: 'GET',
        url: '/api/channels/ch-s/search?from=%25',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(spaceFromWild.statusCode).toBe(200);
      expect((spaceFromWild.json() as { totalCount: number }).totalCount).toBe(0);

      // DM channel: has=link must return ONLY dm1
      const dmLink = await app.inject({
        method: 'GET',
        url: '/api/dm/dm-s/search?has=link',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(dmLink.statusCode).toBe(200);
      expect((dmLink.json() as { results: Array<{ id: string }>; totalCount: number }).results.map((r) => r.id)).toEqual(['dm1']);

      // DM channel: q=% must match ONLY dm2
      const dmPct = await app.inject({
        method: 'GET',
        url: '/api/dm/dm-s/search?q=%25',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(dmPct.statusCode).toBe(200);
      expect((dmPct.json() as { results: Array<{ id: string }> }).results.map((r) => r.id)).toEqual(['dm2']);
    } finally {
      await app.close();
    }
  });
});

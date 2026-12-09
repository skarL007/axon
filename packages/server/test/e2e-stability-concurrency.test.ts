import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import Database from 'better-sqlite3';
import { copyFile, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import WebSocket from 'ws';
import { bootSingleInstance, type SingleInstanceHarness } from './helpers/singleInstanceHarness.js';
import { registerLocal, type TestUser } from './helpers/testUsers.js';
import { connectWs } from './helpers/wsListener.js';
import { resolveTestRunRoot, spawnInstance, stopInstance } from './helpers/twoInstanceHarness.js';

vi.setConfig({ testTimeout: 60_000 });

describe('E2E Stability: SQLite WAL concurrency, WS churn & maxPayload, SIGTERM checkpoint & Backup/Restore', () => {
  let h: SingleInstanceHarness;
  let admin: TestUser;
  let channelId = '';

  beforeAll(async () => {
    h = await bootSingleInstance();
    admin = await registerLocal(h.instance, 'stab_admin');

    const spRes = await fetch(`${h.instance.origin}/api/spaces`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${admin.token}` },
      body: JSON.stringify({ name: 'Stability Space' }),
    });
    expect(spRes.status).toBe(201);
    const sp = await spRes.json() as { id: string };

    const details = await (await fetch(`${h.instance.origin}/api/spaces/${sp.id}`, {
      headers: { Authorization: `Bearer ${admin.token}` },
    })).json() as { channels: Array<{ id: string; type: string }> };
    channelId = details.channels.find((c) => c.type === 'text')!.id;
  }, 90_000);

  afterAll(async () => {
    await h?.cleanup();
  });

  it('handles 25 concurrent message writes + parallel reads on SQLite WAL without SQLITE_BUSY or 5xx', async () => {
    const writes = Array.from({ length: 25 }, (_, i) =>
      fetch(`${h.instance.origin}/api/channels/${channelId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${admin.token}` },
        body: JSON.stringify({ content: `concurrent-msg-${i}` }),
      }),
    );
    const reads = Array.from({ length: 10 }, () =>
      fetch(`${h.instance.origin}/api/channels/${channelId}/messages?limit=30`, {
        headers: { Authorization: `Bearer ${admin.token}` },
      }),
    );

    const results = await Promise.all([...writes, ...reads]);
    for (const res of results) {
      expect(res.status).toBeLessThan(500);
    }
    const writeStatuses = results.slice(0, 25).map((r) => r.status);
    expect(writeStatuses.every((s) => s === 201)).toBe(true);
  });

  it('survives 20 rapid WS connect/disconnect cycles and rejects oversized WS frames (>256 KiB) cleanly (S-A1)', async () => {
    for (let i = 0; i < 20; i++) {
      const ws = await connectWs(h.instance.origin, admin.token);
      ws.send({ type: 'ping' });
      ws.close();
    }

    // Oversized WS payload (>256 KiB) must be disconnected cleanly by server maxPayload guard.
    const wsUrl = `${h.instance.origin.replace(/^http/, 'ws')}/ws`;
    const closeCode = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Oversized WS frame did not close socket')), 5_000);
      const ws = new WebSocket(wsUrl);
      ws.once('open', () => {
        ws.send(JSON.stringify({ type: 'auth', token: admin.token, pad: 'X'.repeat(300 * 1024) }));
      });
      ws.once('close', (code) => {
        clearTimeout(timer);
        resolve(code);
      });
      ws.once('error', () => {
        // Error before close is also acceptable on abrupt maxPayload rejection.
      });
    });
    expect(closeCode).toBeGreaterThanOrEqual(1000);

    // Server must remain completely healthy after oversized frame.
    const health = await fetch(`${h.instance.origin}/api/health`);
    expect(health.status).toBe(200);
  });

  it('checkpoints SQLite cleanly on SIGTERM restart and boots a fresh server from an isolated backup copy', async () => {
    // Open an active WS to verify SIGTERM does not hang on open sockets (S-M3).
    const activeWs = await connectWs(h.instance.origin, admin.token);
    try {
      await h.restart();
    } finally {
      activeWs.close();
    }

    // Verify DB passes PRAGMA integrity_check and still contains all 25 messages after restart.
    const db = new Database(h.instance.dbPath, { readonly: true });
    let integrity = '';
    try {
      const row = db.pragma('integrity_check') as Array<{ integrity_check: string }>;
      integrity = row[0]?.integrity_check ?? '';
    } finally {
      db.close();
    }
    expect(integrity).toBe('ok');

    // Create a clean SQLite backup via online backup API into an isolated restore directory,
    // then boot an independent server process against the restored DB and verify persisted data.
    const restoreDir = path.join(resolveTestRunRoot(), `restore-${crypto.randomBytes(4).toString('hex')}`);
    const restoreDbPath = path.join(restoreDir, 'restored.db');
    const restoreUploads = path.join(restoreDir, 'uploads');
    await mkdir(restoreUploads, { recursive: true });

    const srcDb = new Database(h.instance.dbPath, { readonly: true });
    try {
      await srcDb.backup(restoreDbPath);
    } catch {
      // Fallback if better-sqlite3 backup is unavailable: copy after clean restart checkpoint.
      await copyFile(h.instance.dbPath, restoreDbPath);
    } finally {
      srcDb.close();
    }

    const restored = await spawnInstance({
      domain: 'restored.test.local',
      dbPath: restoreDbPath,
      storagePath: restoreUploads,
      jwtSecret: h.instance.jwtSecret,
      logPath: path.join(restoreDir, 'restored.log'),
      disableRateLimits: true,
    });
    try {
      const msgsRes = await fetch(`${restored.origin}/api/channels/${channelId}/messages?limit=50`, {
        headers: { Authorization: `Bearer ${admin.token}` },
      });
      expect(msgsRes.status).toBe(200);
      const msgs = await msgsRes.json() as Array<{ content: string }>;
      expect(msgs.filter((m) => m.content.startsWith('concurrent-msg-'))).toHaveLength(25);
    } finally {
      await stopInstance(restored);
      await rm(restoreDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});
